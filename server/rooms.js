const mediasoup = require('mediasoup');
const msConfig = require('./mediasoup-config');
const config = require('./config');
const { startStereoCapture, startPlayback, allocatePlaybackPort } = require('./audio-bridge');

// SSRC fixo por sala pro producer de captura (tem que bater com o que o
// ffmpeg usa em audio-bridge.js: esquerdo=11111111, direito=22222222).
const CAPTURE_SSRC_BY_CHANNEL = { 0: 11111111, 1: 22222222 };

class Room {
  constructor(worker, roomCfg) {
    this.worker = worker;
    this.id = roomCfg.id;
    this.name = roomCfg.name;
    this.cfg = roomCfg; // { id, name, channel, capturePort }
    this.router = null;

    this.roomMicProducer = null; // áudio vindo do canal desta sala na placa
    this.captureTransport = null;

    // socketId -> { name, transports:{send,recv}, micProducer, consumers:Map }
    this.participants = new Map();

    // producerId -> { proc, transport, consumer } pontes que tocam o mic de
    // um participante no canal físico desta sala
    this.playbackBridges = new Map();
  }

  /** Cria o router e o producer que vai representar o mic físico da sala
   *  (o ffmpeg de captura é iniciado depois, uma única vez, pelo RoomManager). */
  async init() {
    this.router = await this.worker.createRouter({ mediaCodecs: msConfig.routerMediaCodecs });

    this.captureTransport = await this.router.createPlainTransport({
      listenIp: '127.0.0.1',
      rtcpMux: false,
      comedia: true, // aprende a porta de origem no primeiro pacote RTP do ffmpeg
    });

    this.roomMicProducer = await this.captureTransport.produce({
      kind: 'audio',
      rtpParameters: {
        codecs: [{
          mimeType: 'audio/opus',
          payloadType: config.opusPayloadType,
          clockRate: 48000,
          channels: 1,
          parameters: { useinbandfec: 1 },
        }],
        encodings: [{ ssrc: CAPTURE_SSRC_BY_CHANNEL[this.cfg.channel] }],
      },
    });
  }

  /** Chamado pelo RoomManager depois que o ffmpeg de captura compartilhado já
   *  está mandando pacotes pra esta porta. */
  async connectCapture() {
    await this.captureTransport.connect({ ip: '127.0.0.1', port: this.cfg.capturePort });
  }

  addParticipant(socketId, name) {
    this.participants.set(socketId, {
      name,
      sendTransport: null,
      recvTransport: null,
      micProducer: null,
      consumers: new Map(), // producerId -> consumer
    });
  }

  getParticipant(socketId) {
    return this.participants.get(socketId);
  }

  async removeParticipant(socketId) {
    const p = this.participants.get(socketId);
    if (!p) return;
    if (p.micProducer) await this._teardownPlaybackBridge(p.micProducer.id);
    p.sendTransport?.close();
    p.recvTransport?.close();
    this.participants.delete(socketId);
  }

  listParticipants() {
    return [...this.participants.entries()].map(([id, p]) => ({ id, name: p.name, speaking: !!p.micProducer }));
  }

  /** Cria a ponte física: fala do cliente -> canal desta sala no alto-falante */
  async _setupPlaybackBridge(producer) {
    const port = allocatePlaybackPort();
    const plainTransport = await this.router.createPlainTransport({
      listenIp: '127.0.0.1',
      rtcpMux: false,
      comedia: false,
    });
    await plainTransport.connect({ ip: '127.0.0.1', port });

    const consumer = await plainTransport.consume({
      producerId: producer.id,
      rtpCapabilities: this.router.rtpCapabilities,
      paused: false,
    });

    const proc = startPlayback({
      device: this.cfg.playbackDevice || config.audioInterface.playbackDevice,
      port,
      payloadType: consumer.rtpParameters.codecs[0].payloadType,
      channel: this.cfg.channel,
    });

    this.playbackBridges.set(producer.id, { proc, transport: plainTransport, consumer });
  }

  async _teardownPlaybackBridge(producerId) {
    const bridge = this.playbackBridges.get(producerId);
    if (!bridge) return;
    bridge.consumer.close();
    bridge.transport.close();
    bridge.proc.kill('SIGTERM');
    this.playbackBridges.delete(producerId);
  }

  async close() {
    for (const bridge of this.playbackBridges.values()) bridge.proc.kill('SIGTERM');
    this.router?.close();
  }
}

class RoomManager {
  constructor() {
    this.rooms = new Map();
    this.captureProc = null;
  }

  async init() {
    this.worker = await mediasoup.createWorker(msConfig.workerSettings);
    this.worker.on('died', () => {
      console.error('mediasoup worker morreu, encerrando processo');
      process.exit(1);
    });

    for (const roomCfg of Object.values(config.rooms)) {
      const room = new Room(this.worker, roomCfg);
      await room.init();
      this.rooms.set(room.id, room);
    }

    // um único ffmpeg lê a placa estéreo e manda: canal 0 -> sala do channel:0,
    // canal 1 -> sala do channel:1.
    const roomByChannel = {};
    for (const room of this.rooms.values()) roomByChannel[room.cfg.channel] = room;

    this.captureProc = startStereoCapture({
      device: config.audioInterface.captureDevice,
      ports: {
        left: roomByChannel[0].cfg.capturePort,
        right: roomByChannel[1].cfg.capturePort,
      },
      payloadType: config.opusPayloadType,
    });

    for (const room of this.rooms.values()) {
      await room.connectCapture();
      console.log(`Sala "${room.name}" pronta (canal ${room.cfg.channel === 0 ? 'esquerdo' : 'direito'} de ${config.audioInterface.captureDevice})`);
    }
  }

  get(roomId) {
    return this.rooms.get(roomId);
  }

  list() {
    return [...this.rooms.values()].map((r) => ({
      id: r.id,
      name: r.name,
      participants: r.listParticipants(),
    }));
  }

  async closeAll() {
    this.captureProc?.kill('SIGTERM');
    for (const room of this.rooms.values()) await room.close();
  }
}

module.exports = { RoomManager, Room };
