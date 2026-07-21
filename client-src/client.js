import { Device } from 'mediasoup-client';

const socket = io('/client');
const $ = (sel) => document.querySelector(sel);

let device, sendTransport, recvTransport, roomId, micProducer, localStream;
let muted = false;
const audioEls = new Map(); // producerId -> <audio>

function log(msg) {
  const el = $('#log');
  el.textContent = `${msg}\n` + el.textContent;
}

function socketRequest(event, data = {}) {
  return new Promise((resolve, reject) => {
    socket.emit(event, data, (res) => {
      if (res?.error) reject(new Error(res.error));
      else resolve(res);
    });
  });
}

async function loadRooms() {
  socket.emit('get-rooms', (rooms) => {
    const container = $('#rooms');
    container.innerHTML = '';
    rooms.forEach((r) => {
      const btn = document.createElement('button');
      btn.className = 'room-btn';
      btn.textContent = `${r.name} (${r.count} conectado${r.count === 1 ? '' : 's'})`;
      btn.onclick = () => joinRoom(r.id);
      container.appendChild(btn);
    });
  });
}

async function playRemoteProducer(producerId) {
  if (audioEls.has(producerId)) return;
  const { rtpCapabilities } = device;
  const { id, kind, rtpParameters } = await socketRequest('consume', { producerId, rtpCapabilities });

  const consumer = await recvTransport.consume({ id, producerId, kind, rtpParameters });
  const stream = new MediaStream([consumer.track]);
  const audio = document.createElement('audio');
  audio.autoplay = true;
  audio.srcObject = stream;
  document.body.appendChild(audio);
  audioEls.set(producerId, audio);
}

function stopRemoteProducer(producerId) {
  const audio = audioEls.get(producerId);
  if (audio) {
    audio.remove();
    audioEls.delete(producerId);
  }
}

async function joinRoom(id) {
  roomId = id;
  $('#rooms-screen').classList.add('hidden');
  $('#call-screen').classList.remove('hidden');
  $('#room-title').textContent = 'Conectando...';

  const name = $('#name-input').value.trim() || 'Anônimo';
  const { rtpCapabilities, roomMicProducerId, otherProducers } = await socketRequest('join', { roomId, name });

  device = new Device();
  await device.load({ routerRtpCapabilities: rtpCapabilities });

  // transporte de envio (nosso microfone)
  const sendInfo = await socketRequest('create-transport', { direction: 'send' });
  sendTransport = device.createSendTransport(sendInfo);
  sendTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
    socketRequest('connect-transport', { transportId: sendInfo.id, dtlsParameters, direction: 'send' })
      .then(() => callback()).catch(errback);
  });
  sendTransport.on('produce', ({ kind, rtpParameters }, callback, errback) => {
    socketRequest('produce', { kind, rtpParameters }).then(({ id }) => callback({ id })).catch(errback);
  });

  // transporte de recepção (áudio da sala + outros participantes)
  const recvInfo = await socketRequest('create-transport', { direction: 'recv' });
  recvTransport = device.createRecvTransport(recvInfo);
  recvTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
    socketRequest('connect-transport', { transportId: recvInfo.id, dtlsParameters, direction: 'recv' })
      .then(() => callback()).catch(errback);
  });

  // microfone do navegador
  localStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const track = localStream.getAudioTracks()[0];
  micProducer = await sendTransport.produce({ track });

  // ouve a sala (mic físico) e quem já estava conversando
  await playRemoteProducer(roomMicProducerId);
  for (const p of otherProducers) await playRemoteProducer(p.producerId);

  socket.on('new-producer', ({ producerId }) => playRemoteProducer(producerId));
  socket.on('producer-closed', () => {}); // o áudio específico some quando o consumer cai

  $('#room-title').textContent = `Sala: ${roomId === 'sala1' ? 'Sala 1' : 'Sala 2'}`;
  log('Conectado.');
}

$('#mute-btn').onclick = () => {
  muted = !muted;
  localStream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  socket.emit('set-mute', { muted });
  $('#mute-btn').textContent = muted ? '🔇 Falar' : '🎙️ Mudo';
  $('#mute-btn').classList.toggle('muted', muted);
};

$('#leave-btn').onclick = () => window.location.reload();

loadRooms();
