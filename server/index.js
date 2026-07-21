const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const config = require('./config');
const msConfig = require('./mediasoup-config');
const { RoomManager } = require('./rooms');

async function main() {
  const app = express();
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: '*' } });

  const roomManager = new RoomManager();
  await roomManager.init();

  function broadcastRoomsToAdmins() {
    io.of('/admin').emit('rooms', roomManager.list());
  }

  // ---------- Namespace do cliente ----------
  io.of('/client').on('connection', (socket) => {
    let currentRoomId = null;

    socket.on('get-rooms', (cb) => {
      cb(roomManager.list().map((r) => ({ id: r.id, name: r.name, count: r.participants.length })));
    });

    socket.on('join', async ({ roomId, name }, cb) => {
      const room = roomManager.get(roomId);
      if (!room) return cb({ error: 'Sala inexistente' });

      currentRoomId = roomId;
      room.addParticipant(socket.id, name || 'Anônimo');
      socket.join(roomId);

      cb({
        rtpCapabilities: room.router.rtpCapabilities,
        roomMicProducerId: room.roomMicProducer.id,
        otherProducers: [...room.participants.entries()]
          .filter(([id, p]) => id !== socket.id && p.micProducer)
          .map(([id, p]) => ({ participantId: id, producerId: p.micProducer.id, name: p.name })),
      });

      broadcastRoomsToAdmins();
    });

    socket.on('create-transport', async ({ direction }, cb) => {
      const room = roomManager.get(currentRoomId);
      if (!room) return cb({ error: 'Não está em uma sala' });
      const participant = room.getParticipant(socket.id);

      const transport = await room.router.createWebRtcTransport(msConfig.webRtcTransportOptions);
      if (direction === 'send') participant.sendTransport = transport;
      else participant.recvTransport = transport;

      transport.on('dtlsstatechange', (state) => {
        if (state === 'closed' || state === 'failed') transport.close();
      });

      cb({
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters,
      });
    });

    socket.on('connect-transport', async ({ transportId, dtlsParameters, direction }, cb) => {
      const room = roomManager.get(currentRoomId);
      const participant = room.getParticipant(socket.id);
      const transport = direction === 'send' ? participant.sendTransport : participant.recvTransport;
      await transport.connect({ dtlsParameters });
      cb({ ok: true });
    });

    socket.on('produce', async ({ kind, rtpParameters }, cb) => {
      const room = roomManager.get(currentRoomId);
      const participant = room.getParticipant(socket.id);
      const producer = await participant.sendTransport.produce({ kind, rtpParameters });
      participant.micProducer = producer;

      // ponte física: fala do cliente -> alto-falante da sala
      await room._setupPlaybackBridge(producer);

      // avisa os outros participantes da sala que há um novo áudio para consumir
      socket.to(currentRoomId).emit('new-producer', {
        participantId: socket.id,
        producerId: producer.id,
        name: participant.name,
      });

      producer.on('transportclose', () => { participant.micProducer = null; });

      cb({ id: producer.id });
      broadcastRoomsToAdmins();
    });

    socket.on('consume', async ({ producerId, rtpCapabilities }, cb) => {
      const room = roomManager.get(currentRoomId);
      if (!room.router.canConsume({ producerId, rtpCapabilities })) {
        return cb({ error: 'Não é possível consumir esse produtor' });
      }
      const participant = room.getParticipant(socket.id);
      const consumer = await participant.recvTransport.consume({
        producerId,
        rtpCapabilities,
        paused: false,
      });
      participant.consumers.set(consumer.id, consumer);

      cb({
        id: consumer.id,
        producerId,
        kind: consumer.kind,
        rtpParameters: consumer.rtpParameters,
      });
    });

    socket.on('set-mute', async ({ muted }) => {
      const room = roomManager.get(currentRoomId);
      const participant = room?.getParticipant(socket.id);
      if (!participant?.micProducer) return;
      if (muted) await participant.micProducer.pause();
      else await participant.micProducer.resume();
      broadcastRoomsToAdmins();
    });

    socket.on('disconnect', async () => {
      const room = roomManager.get(currentRoomId);
      if (!room) return;
      const participant = room.getParticipant(socket.id);
      if (participant?.micProducer) {
        socket.to(currentRoomId).emit('producer-closed', { participantId: socket.id });
      }
      await room.removeParticipant(socket.id);
      broadcastRoomsToAdmins();
    });
  });

  // ---------- Namespace do admin ----------
  io.of('/admin').on('connection', (socket) => {
    socket.emit('rooms', roomManager.list());

    socket.on('kick', ({ roomId, participantId }) => {
      const room = roomManager.get(roomId);
      const targetSocket = io.of('/client').sockets.get(participantId);
      targetSocket?.disconnect(true);
    });

    socket.on('mute', async ({ roomId, participantId, muted }) => {
      const room = roomManager.get(roomId);
      const participant = room?.getParticipant(participantId);
      if (!participant?.micProducer) return;
      if (muted) await participant.micProducer.pause();
      else await participant.micProducer.resume();
      broadcastRoomsToAdmins();
    });
  });

  server.listen(config.httpPort, () => {
    console.log(`Intercom rodando em http://${config.webRtc.announcedIp}:${config.httpPort}`);
    console.log(`  Cliente: /client.html`);
    console.log(`  Admin:   /admin.html`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
