// Ajuste este arquivo para o seu servidor real.
module.exports = {
  httpPort: process.env.PORT || 3000,

  // IP da placa de rede do servidor na LAN (o que os clientes vão discar).
  // Deixe '0.0.0.0' no listenIp e coloque o IP real em announcedIp.
  webRtc: {
    listenIp: '0.0.0.0',
    announcedIp: process.env.ANNOUNCED_IP || '192.168.0.10', // <-- TROCAR pelo IP LAN do servidor
    rtcMinPort: 40000,
    rtcMaxPort: 40100,
  },

  // Payload type usado nos streams RTP gerados pelo ffmpeg para bater com o
  // codec registrado no router mediasoup. Só mude se souber o que está fazendo.
  opusPayloadType: 100,

  // Placa é UMA só, estéreo. Um lado (canal) da placa é a Sala 1, o outro é
  // a Sala 2 — tanto na entrada (mic físico) quanto na saída (alto-falante).
  // Descubra o dispositivo com `arecord -l` / `aplay -l` (ex.: card 0 ->
  // "hw:0,0"). RECOMENDADO usar "plughw:" em vez de "hw:" — o plugin "hw:"
  // exige acesso cru ao hardware e costuma falhar em placas USB com erro
  // "cannot set sample format"; "plughw:" deixa o ALSA converter
  // taxa/formato/canais automaticamente.
  audioInterface: {
    captureDevice: 'plughw:0,0', // entrada estéreo única (L=Sala1, R=Sala2)
    // Saída: se as duas salas tocam no MESMO par de alto-falantes (um
    // conectado no L, outro no R do mesmo dispositivo), use o mesmo device
    // aqui. Depois de configurar o dmix (ver README), troque para o nome do
    // device dmix, ex.: 'intercom_out'.
    playbackDevice: 'plughw:0,0',
  },

  // Duas salas fixas, cada uma amarrada a um canal (0 = esquerdo, 1 = direito)
  // do dispositivo estéreo único configurado acima.
  rooms: {
    sala1: {
      id: 'sala1',
      name: 'Sala 1',
      channel: 0,          // canal esquerdo da placa
      capturePort: 5004,   // porta UDP local usada pelo ffmpeg -> mediasoup (capture)
    },
    sala2: {
      id: 'sala2',
      name: 'Sala 2',
      channel: 1,          // canal direito da placa
      capturePort: 5006,
    },
  },

  // Faixa de portas UDP locais usada para os fluxos de "playback" (cada
  // cliente que fala recebe uma porta dedicada onde um ffmpeg escuta e toca
  // no canal certo da placa via dmix do ALSA).
  playbackPortRange: { min: 6000, max: 6999 },
};
