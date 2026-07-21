const config = require('./config');

module.exports = {
  workerSettings: {
    rtcMinPort: config.webRtc.rtcMinPort,
    rtcMaxPort: config.webRtc.rtcMaxPort,
    logLevel: 'warn',
    logTags: ['info', 'ice', 'dtls', 'rtp', 'srtp', 'rtcp'],
  },

  // Só Opus, mono, 48kHz - é o que dá a menor latência e é o que os
  // navegadores e o ffmpeg falam nativamente.
  routerMediaCodecs: [
    {
      kind: 'audio',
      mimeType: 'audio/opus',
      preferredPayloadType: config.opusPayloadType,
      clockRate: 48000,
      channels: 2,
      parameters: {
        useinbandfec: 1,
        // baixa latência: frames de 20ms, sem DTX (senão corta início da fala)
        usedtx: 0,
      },
    },
  ],

  webRtcTransportOptions: {
    listenIps: [
      { ip: config.webRtc.listenIp, announcedIp: config.webRtc.announcedIp },
    ],
    enableUdp: true,
    enableTcp: true,
    preferUdp: true,
    initialAvailableOutgoingBitrate: 128000,
  },
};
