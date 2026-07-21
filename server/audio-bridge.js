const { spawn } = require('child_process');
const config = require('./config');

/**
 * Captura UMA VEZ o dispositivo estéreo da placa e separa em dois streams
 * RTP/Opus mono: canal esquerdo -> ports.left, canal direito -> ports.right.
 * Um único processo ffmpeg cuida das duas salas ao mesmo tempo.
 */
function startStereoCapture({ device, ports, payloadType }) {
  const args = [
    '-hide_banner', '-loglevel', 'warning',
    '-f', 'alsa', '-thread_queue_size', '1024', '-ac', '2', '-ar', '48000', '-i', device,
    '-filter_complex',
    '[0:a]pan=mono|c0=c0[left];[0:a]pan=mono|c0=c1[right]',

    // saída 1: canal esquerdo -> Sala 1
    '-map', '[left]', '-ar', '48000', '-ac', '1',
    '-c:a', 'libopus', '-b:a', '64k', '-application', 'lowdelay', '-frame_duration', '20',
    '-payload_type', String(payloadType), '-ssrc', '11111111',
    '-f', 'rtp', `rtp://127.0.0.1:${ports.left}?pkt_size=1200`,

    // saída 2: canal direito -> Sala 2
    '-map', '[right]', '-ar', '48000', '-ac', '1',
    '-c:a', 'libopus', '-b:a', '64k', '-application', 'lowdelay', '-frame_duration', '20',
    '-payload_type', String(payloadType), '-ssrc', '22222222',
    '-f', 'rtp', `rtp://127.0.0.1:${ports.right}?pkt_size=1200`,
  ];

  console.log(`[capture] iniciando: ffmpeg ${args.join(' ')}`);
  const proc = spawn('ffmpeg', args);
  proc.stderr.on('data', (d) => process.stdout.write(`[capture ${device}] ${d}`));
  proc.on('exit', (code) => console.warn(`[capture ${device}] ffmpeg saiu com codigo ${code}`));
  return proc;
}

/**
 * Escuta RTP/Opus vindo do mediasoup (PlainTransport consumer) numa porta
 * local, faz o downmix pra mono e reposiciona no canal certo (0=esquerdo,
 * 1=direito) do dispositivo estéreo compartilhado, tocando ao vivo.
 * Um processo por participante que está falando; a mixagem entre vários
 * falantes da mesma sala acontece no dmix do ALSA (soma amostra a amostra).
 */
function startPlayback({ device, port, payloadType, channel }) {
  const sdp = [
    'v=0',
    'o=- 0 0 IN IP4 127.0.0.1',
    's=intercom',
    'c=IN IP4 127.0.0.1',
    't=0 0',
    `m=audio ${port} RTP/AVP ${payloadType}`,
    `a=rtpmap:${payloadType} opus/48000/2`,
  ].join('\n');

  // downmix pra mono e depois posiciona só no canal da sala (silêncio no outro)
  const pan = channel === 0
    ? 'pan=mono|c0=0.5*c0+0.5*c1,pan=stereo|c0=c0|c1=0'
    : 'pan=mono|c0=0.5*c0+0.5*c1,pan=stereo|c0=0|c1=c0';

  const args = [
    '-hide_banner', '-loglevel', 'warning',
    '-protocol_whitelist', 'file,udp,rtp',
    '-f', 'sdp', '-i', 'pipe:0',
    '-af', pan,
    '-ac', '2', '-ar', '48000',
    '-f', 'alsa', device,
  ];

  const proc = spawn('ffmpeg', args);
  proc.stdin.write(sdp);
  proc.stdin.end();
  proc.stderr.on('data', (d) => process.stdout.write(`[playback ${device}:${port} ch${channel}] ${d}`));
  proc.on('exit', (code) => console.warn(`[playback ${device}:${port}] ffmpeg saiu com codigo ${code}`));
  return proc;
}

// Aloca portas locais de playback de forma sequencial dentro da faixa configurada.
let nextPort = config.playbackPortRange.min;
function allocatePlaybackPort() {
  const port = nextPort;
  nextPort += 2; // pula de 2 em 2 (reserva porta RTCP par/ímpar, mesmo sem usar)
  if (nextPort > config.playbackPortRange.max) nextPort = config.playbackPortRange.min;
  return port;
}

module.exports = { startStereoCapture, startPlayback, allocatePlaybackPort };
