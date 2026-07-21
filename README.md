# Intercom WebRTC (mediasoup) — 2 salas em 1 placa estéreo

Sistema de intercom bidirecional, baixa latência, para rede local, usando
**uma única placa de som estéreo**: o canal esquerdo é a Sala 1, o canal
direito é a Sala 2 — tanto na entrada (mic físico) quanto na saída
(alto-falante).

- **Servidor** captura o dispositivo estéreo com um único processo `ffmpeg`,
  separa em dois streams mono (L/R) e publica cada canal como o "microfone"
  fixo de uma sala.
- **Cliente** (`/client.html`) escolhe a sala, entra pelo navegador, fala e
  ouve em tempo real via WebRTC (mediasoup, SFU).
- A fala de cada cliente também é enviada de volta para o **alto-falante
  físico** da sala (via ffmpeg), então quem está na sala fisicamente ouve
  quem entrou pelo navegador — intercom completo, não só um "ouvinte".
- **Admin** (`/admin.html`) mostra quem está em cada sala, quem está falando,
  e permite mutar/remover participantes.

## Arquitetura

```
                          ┌─ canal L (Sala 1) --RTP/Opus--> Producer "mic Sala 1"
Placa estéreo --ffmpeg---┤
  (1 processo)            └─ canal R (Sala 2) --RTP/Opus--> Producer "mic Sala 2"

Navegador do cliente <====== WebRTC (Producer/Consumer) ======> mediasoup Router (1 por sala)

Producer "mic do cliente" --> PlainTransport --> ffmpeg (pan pro canal certo) --> Placa estéreo (saída)
```

Cada sala tem seu próprio `Router` mediasoup (isolamento total entre salas),
mas os dois compartilham o mesmo hardware físico, um canal cada. A captura
roda em **um único** processo `ffmpeg` (não dá pra dois processos abrirem o
mesmo dispositivo de captura ao mesmo tempo); ele usa o filtro `pan` para
separar esquerdo/direito em dois streams RTP mono, um por sala.

Na saída, cada participante que fala gera seu próprio processo `ffmpeg`, que
faz o downmix pra mono e reposiciona o áudio só no canal da sala dele
(silêncio no outro canal) antes de escrever no dispositivo. Vários
processos escrevendo no mesmo dispositivo estéreo — inclusive de salas
diferentes ao mesmo tempo — dependem do **dmix** do ALSA pra não conflitar
(ver seção abaixo). Como o dmix soma amostra a amostra, e cada processo só
tem energia no seu próprio canal, uma sala nunca vaza pro canal da outra.

## Pré-requisitos no servidor (Linux)

```bash
sudo apt update
sudo apt install -y build-essential python3 pkg-config ffmpeg alsa-utils
```

- `build-essential` + `python3`: necessários para o mediasoup compilar seu
  worker nativo em C++ durante o `npm install`.
- `ffmpeg`: faz a ponte entre ALSA e RTP.
- `alsa-utils`: dá os comandos `arecord -l` / `aplay -l` para identificar os
  dispositivos.

### 1. Identifique o dispositivo da placa de som

```bash
arecord -l   # lista entradas (captura)
aplay -l     # lista saídas (reprodução)
```

Você vai ver algo como `card 1: USBAudio [USB Audio], device 0`. O
identificador ALSA correspondente é `hw:1,0`. Confirme que é estéreo (2
canais). Se entrada e saída forem a mesma interface física (comum em placas
USB de intercom), é o mesmo `hw:X,0` pras duas.

Confira qual lado físico é L e qual é R (conectores/manual da interface).
Ajuste `channel: 0` (esquerdo) / `channel: 1` (direito) por sala em
`server/config.js` se estiver invertido — é só trocar o número, sem precisar
mexer em fiação.

### 2. Habilite mixagem por software (dmix) no ALSA

Como as duas salas agora dividem o mesmo dispositivo físico (cada uma num
canal), e cada cliente que fala gera um processo `ffmpeg` escrevendo nesse
dispositivo, é **obrigatório** usar o plugin **dmix** — sem ele, o segundo
processo simultâneo falha com "device busy". Crie/edite `/etc/asound.conf`
(ou `~/.asoundrc`):

```
pcm.intercom_out {
  type dmix
  ipc_key 1024
  slave { pcm "hw:1,0"; rate 48000; channels 2 }
}
```

E use `audioInterface.playbackDevice: 'intercom_out'` em `server/config.js`
(em vez de `hw:1,0` diretamente). A captura (`audioInterface.captureDevice`)
pode continuar apontando direto pro `hw:1,0`, já que só um processo lê a
entrada.

## Instalação do projeto

```bash
npm install
npm run build      # empacota o mediasoup-client para o navegador
```

### Configuração obrigatória antes de rodar

Edite `server/config.js`:

- `webRtc.announcedIp`: o IP do servidor na sua rede local (o que os
  celulares/computadores vão acessar). Ex.: `192.168.0.10`.
- `audioInterface.captureDevice`: dispositivo ALSA da placa estéreo (entrada).
- `audioInterface.playbackDevice`: dispositivo ALSA de saída (idealmente o
  device `dmix`, ex. `intercom_out`, criado no passo 2 acima).
- `rooms.sala1.channel` / `rooms.sala2.channel`: qual canal (0=esquerdo,
  1=direito) é a Sala 1 e qual é a Sala 2.

Se quiser abrir menos/mais portas UDP no firewall, ajuste
`webRtc.rtcMinPort` / `rtcMaxPort` (padrão: 40000–40100, suficiente para
poucos clientes por sala).

### Rodando

```bash
npm start
```

- Cliente: `http://SEU_IP:3000/client.html`
- Admin:   `http://SEU_IP:3000/admin.html`

Abra as portas UDP `40000-40100` e `6000-6999` (usadas internamente entre o
mediasoup e o ffmpeg, mas todas em `127.0.0.1` — não precisam ser abertas no
firewall externo, só as portas WebRTC citadas acima e a porta TCP `3000`).

## Testando a placa isoladamente (antes de subir o servidor)

Confirme que a entrada é estéreo e que cada sala está no canal certo:

```bash
ffplay -f alsa -ac 2 -i hw:1,0
```

Fale/gere som só do lado da Sala 1 e veja no medidor do ffplay se a energia
aparece só no canal esquerdo (e o mesmo pro lado da Sala 2 no direito). Se
estiver invertido, troque os `channel: 0/1` em `server/config.js` — não
precisa mexer em fiação.

Teste a saída com o device de dmix já configurado:

```bash
speaker-test -D intercom_out -c 2 -t wav
```

Você deve ouvir o teste alternando entre os dois lados físicos ligados à
Sala 1 e à Sala 2.

## Ajustes finos de latência

- `application lowdelay` + frames de 20ms no Opus (já configurado em
  `audio-bridge.js`) é o ponto ideal para intercom.
- Evite Wi-Fi para o servidor; prefira cabo. Para os clientes (navegador),
  Wi-Fi é ok em LAN — a latência do WebRTC em si costuma ficar entre 40–100ms
  em rede local.
- Se quiser diminuir ainda mais o jitter buffer do navegador, isso é
  controlado pelo próprio Chrome/Firefox e não é ajustável via JS de forma
  confiável — a latência real gargalo normalmente está no ALSA/ffmpeg, não
  no WebRTC.

## Limitações conhecidas / próximos passos

- Pensado para até ~5 clientes simultâneos por sala (cada um gera um
  processo `ffmpeg` de playback). Para volumes maiores, trocar a mixagem por
  `ffmpeg -filter_complex amix` dinâmico ou por um mixer de áudio dedicado.
- Sem TURN server (não precisa, é só LAN). Se um dia isso for usado pela
  internet, será necessário adicionar STUN/TURN em
  `mediasoup-config.js` + `webRtcTransportOptions`.
- Sem autenticação nas páginas — adicione um proxy reverso com auth básica
  (nginx) na frente de `/admin.html` se o servidor for acessível por mais
  gente do que deveria.
