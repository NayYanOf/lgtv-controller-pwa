'use strict';
// Servidor do controle remoto web para TVs LG webOS.
// Serve a PWA (public/) e traduz chamadas HTTP em comandos SSAP para a TV.
const http = require('http');
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const { execFile } = require('child_process');
const lgtv2 = require('lgtv2');
const { parseCommand } = require('./voice');

const PORT = Number(process.env.PORT) || 8787;
const CONFIG_PATH = path.join(__dirname, 'config.json'); // ip, mac, clientKey (fica fora do git)
const PUBLIC_DIR = path.join(__dirname, 'public');

// ------------------------------------------------------------------ config
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return {}; }
}
function saveConfig(patch) {
  const cfg = Object.assign(loadConfig(), patch);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  return cfg;
}
let config = loadConfig();
if (process.env.TV_IP) config.ip = process.env.TV_IP;

// PIN de acesso: env PIN, ou o salvo em config.json, ou um novo de 6 digitos gerado na primeira execucao.
if (!process.env.PIN && !config.pin) config = saveConfig({ pin: String(require('crypto').randomInt(0, 1e6)).padStart(6, '0') });
const getPin = () => String(process.env.PIN || config.pin);
const fails = new Map(); // ip -> { n, until }
function pinOk(req) {
  const ip = req.socket.remoteAddress;
  const f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return 'locked';
  const a = Buffer.from(String(req.headers['x-pin'] || ''));
  const b = Buffer.from(getPin());
  if (a.length === b.length && require('crypto').timingSafeEqual(a, b)) { fails.delete(ip); return 'ok'; }
  f.n += 1;
  if (f.n >= 5) { f.n = 0; f.until = Date.now() + 60000; }
  fails.set(ip, f);
  return 'bad';
}

// ------------------------------------------------------------- TV connection
let tv = null;
let state = { connected: false, pairing: false, error: null };

let pointerSock = null;
function disconnect() {
  pointerSock = null;
  if (tv) { try { tv.disconnect(); } catch {} tv = null; }
  state = { connected: false, pairing: false, error: null };
}

function connect() {
  disconnect();
  if (!config.ip) { state.error = 'Configure o IP da TV.'; return; }
  tv = lgtv2({
    url: `ws://${config.ip}:3000`,
    timeout: 5000,
    reconnect: 3000,
    clientKey: config.clientKey,
    saveKey: (key, cb) => { config = saveConfig({ clientKey: key }); cb && cb(); },
  });
  tv.on('prompt', () => { state.pairing = true; state.error = null; });
  tv.on('connect', () => {
    state.connected = true; state.pairing = false; state.error = null;
    if (!config.mac && config.ip) detectMac(config.ip).then((mac) => { config = saveConfig({ mac }); }).catch(() => {});
  });
  tv.on('close', () => { state.connected = false; });
  tv.on('error', (e) => { state.connected = false; state.error = String(e && e.message || e); });
}

function request(uri, payload) {
  return new Promise((resolve, reject) => {
    if (!tv || !state.connected) return reject(new Error('TV desconectada (ligada? aceitou o pareamento?).'));
    tv.request(uri, payload, (err, res) => (err ? reject(err) : resolve(res)));
  });
}

function pressButton(name) {
  return new Promise((resolve, reject) => {
    if (!tv || !state.connected) return reject(new Error('TV desconectada.'));
    const send = (sock) => { sock.send('button', { name }); resolve(); };
    if (pointerSock) return send(pointerSock);
    tv.getSocket('ssap://com.webos.service.networkinput/getPointerInputSocket', (err, sock) => {
      if (err) return reject(err);
      pointerSock = sock;
      sock.on && sock.on('close', () => { pointerSock = null; });
      send(sock);
    });
  });
}

// --------------------------------------------------------------- Wake-on-LAN
function wakeOnLan(mac) {
  return new Promise((resolve, reject) => {
    const hex = String(mac || '').replace(/[^0-9a-f]/gi, '');
    if (hex.length !== 12) return reject(new Error('MAC invalido. Use detectar MAC ou informe manualmente.'));
    const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(Buffer.from(hex, 'hex'))]);
    // Envia por cada placa de rede (o PC pode ter adaptadores virtuais), para o broadcast da sub-rede e o global.
    const toInt = (ip) => ip.split('.').reduce((a, o) => ((a << 8) | Number(o)) >>> 0, 0);
    const toIp = (n) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
    const nets = Object.values(require('os').networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal);
    let pending = 0; let sent = 0; let lastErr = null;
    const finish = () => { if (--pending === 0) (sent ? resolve() : reject(lastErr || new Error('Nenhuma rede disponivel.'))); };
    nets.forEach((n) => {
      const bcast = toIp((toInt(n.address) | ~toInt(n.netmask)) >>> 0);
      const sock = dgram.createSocket('udp4');
      pending += 1;
      sock.once('error', (e) => { lastErr = e; try { sock.close(); } catch {} finish(); });
      sock.bind(0, n.address, () => {
        sock.setBroadcast(true);
        const targets = [[bcast, 9], [bcast, 7], ['255.255.255.255', 9]];
        let left = targets.length;
        targets.forEach(([host, port]) => sock.send(packet, port, host, (err) => {
          if (err) lastErr = err; else sent += 1;
          if (--left === 0) { sock.close(); finish(); }
        }));
      });
    });
    if (!nets.length) reject(new Error('Nenhuma rede disponivel.'));
  });
}

// Descobre o MAC da TV pela tabela ARP do Windows/Linux (a TV precisa ter respondido na rede).
function detectMac(ip) {
  return new Promise((resolve, reject) => {
    const net = require('net');
    const s = net.connect({ host: ip, port: 3000, timeout: 2000 }); // gera trafego para popular o ARP
    const done = () => {
      s.destroy();
      execFile('arp', ['-a', ip], (err, out) => {
        const m = String(out || '').match(/([0-9a-f]{2}[:-]){5}[0-9a-f]{2}/i);
        m ? resolve(m[0].replace(/-/g, ':').toLowerCase()) : reject(new Error('MAC nao encontrado. A TV esta ligada e na mesma rede?'));
      });
    };
    s.on('connect', done); s.on('timeout', done); s.on('error', done);
  });
}

// ------------------------------------------------------------ descoberta (SSDP)
const LG_ST = 'urn:lge-com:service:webos-second-screen:1';
function httpGetText(url, ms) {
  return new Promise((resolve) => {
    const r = http.get(url, { timeout: ms }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; if (d.length > 1e5) r.destroy(); });
      res.on('end', () => resolve(d));
      res.on('error', () => resolve(''));
    });
    r.on('timeout', () => { r.destroy(); resolve(''); });
    r.on('error', () => resolve(''));
  });
}
function discoverTvs(ms = 3000) {
  const found = new Map(); // ip -> { ip, uuid, location }
  const lines = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 2', 'ST: ' + LG_ST, '', ''];
  const msg = Buffer.from(lines.join('\r\n'));
  const addrs = Object.values(require('os').networkInterfaces()).flat()
    .filter((n) => n.family === 'IPv4' && !n.internal).map((n) => n.address);
  const socks = addrs.map((addr) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => { try { sock.close(); } catch {} });
    sock.on('message', (data, rinfo) => {
      const t = data.toString();
      if (!t.includes(LG_ST)) return;
      const loc = (t.match(/^location:\s*(.+)$/im) || [])[1];
      const uuid = ((t.match(/^usn:\s*uuid:([^:\r\n]+)/im) || [])[1] || '').trim();
      found.set(rinfo.address, { ip: rinfo.address, uuid, location: loc && loc.trim() });
    });
    sock.bind(0, addr, () => {
      try { sock.setMulticastInterface(addr); sock.send(msg, 1900, '239.255.255.250'); } catch {}
    });
    return sock;
  });
  return new Promise((resolve) => setTimeout(async () => {
    socks.forEach((x) => { try { x.close(); } catch {} });
    const list = await Promise.all([...found.values()].map(async (t) => {
      let name = 'LG webOS TV';
      if (t.location && /^http:\/\//.test(t.location)) {
        const xml = await httpGetText(t.location, 1500);
        const m = xml.match(/<friendlyName>([^<]+)<\/friendlyName>/);
        if (m) name = m[1].trim();
      }
      return { ip: t.ip, uuid: t.uuid, name };
    }));
    resolve(list);
  }, ms));
}

// --------------------------------------------------------------------- rotas
const routes = {
  'GET /api/status': async () => ({ ...state, ip: config.ip || null, mac: config.mac || null, paired: !!config.clientKey, name: config.name || null }),
  'POST /api/config': async (b) => {
    const ip = String(b.ip || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('IP invalido.');
    const next = { ...config, ip };
    if (b.mac) next.mac = String(b.mac).trim();
    if (b.name) next.name = String(b.name).slice(0, 60);
    const uuid = b.uuid ? String(b.uuid).slice(0, 80) : undefined;
    // mesma TV (mesmo uuid) com IP novo mantem o pareamento; outra TV exige novo pareamento
    const sameTv = ip === config.ip || (uuid && uuid === config.uuid);
    if (!sameTv) { delete next.clientKey; delete next.mac; }
    if (uuid) next.uuid = uuid;
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2));
    config = next;
    connect();
    return { ok: true };
  },
  'POST /api/detect-mac': async () => {
    if (!config.ip) throw new Error('Configure o IP primeiro.');
    const mac = await detectMac(config.ip);
    config = saveConfig({ mac });
    return { mac };
  },
  'GET /api/discover': async () => ({ tvs: await discoverTvs() }),
  'POST /api/voice': async (b) => {
    const cmd = parseCommand(String(b.text || '').slice(0, 200));
    if (!cmd) throw new Error('Nao entendi. Ex.: "volume 20", "mudo", "entrada HDMI 1", "ligar".');
    switch (cmd.type) {
      case 'power':
        if (cmd.on) { await wakeOnLan(config.mac); return { message: 'Ligando a TV...' }; }
        await request('ssap://system/turnOff'); return { message: 'Desligando a TV...' };
      case 'mute': {
        const cur = await request('ssap://audio/getStatus');
        await request('ssap://audio/setMute', { mute: !cur.mute });
        return { message: cur.mute ? 'Som ativado' : 'Mudo' };
      }
      case 'volumeSet': await request('ssap://audio/setVolume', { volume: cmd.value }); return { message: 'Volume ' + cmd.value };
      case 'volumeStep':
        for (let i = 0; i < cmd.steps; i += 1) await request(cmd.dir > 0 ? 'ssap://audio/volumeUp' : 'ssap://audio/volumeDown');
        return { message: (cmd.dir > 0 ? 'Volume +' : 'Volume -') + cmd.steps };
      case 'channel': await request(cmd.dir > 0 ? 'ssap://tv/channelUp' : 'ssap://tv/channelDown'); return { message: 'Canal ' + (cmd.dir > 0 ? '+' : '-') };
      case 'key': await pressButton(cmd.name); return { message: cmd.name };
      case 'input': {
        const r = await request('ssap://tv/getExternalInputList');
        const devs = r.devices || [];
        const re = new RegExp('hdmi\\s*' + cmd.n + '(?!\\d)', 'i');
        const d = devs.find((x) => re.test(x.label || '') || re.test(x.id || '')) || devs.find((x) => String(x.id || '').endsWith(String(cmd.n)));
        if (!d) throw new Error('Entrada ' + cmd.n + ' nao encontrada.');
        await request('ssap://tv/switchInput', { inputId: d.id });
        return { message: 'Entrada ' + (d.label || d.id) };
      }
      default: throw new Error('Comando nao suportado.');
    }
  },
  'POST /api/power/toggle': async () => {
    if (state.connected) { await request('ssap://system/turnOff'); return { action: 'off' }; }
    await wakeOnLan(config.mac); return { action: 'on' };
  },
  'POST /api/reconnect': async () => { connect(); return { ok: true }; },
  'POST /api/key': async (b) => {
    const allowed = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'BACK', 'HOME', 'EXIT', 'MENU', 'INFO', 'RED', 'GREEN', 'YELLOW', 'BLUE'];
    if (!allowed.includes(b.name)) throw new Error('Botao invalido.');
    await pressButton(b.name); return { ok: true };
  },
  'POST /api/volume': async (b) => {
    if (b.delta > 0) await request('ssap://audio/volumeUp');
    else if (b.delta < 0) await request('ssap://audio/volumeDown');
    else if (Number.isInteger(b.set) && b.set >= 0 && b.set <= 100) await request('ssap://audio/setVolume', { volume: b.set });
    else throw new Error('Volume invalido.');
    return { ok: true };
  },
  'POST /api/mute': async () => {
    const cur = await request('ssap://audio/getStatus');
    await request('ssap://audio/setMute', { mute: !cur.mute });
    return { mute: !cur.mute };
  },
  'POST /api/channel': async (b) => { await request(b.dir === 'down' ? 'ssap://tv/channelDown' : 'ssap://tv/channelUp'); return { ok: true }; },
  'GET /api/inputs': async () => {
    const r = await request('ssap://tv/getExternalInputList');
    return { inputs: (r.devices || []).map((d) => ({ id: d.id, label: d.label })) };
  },
  'POST /api/input': async (b) => { await request('ssap://tv/switchInput', { inputId: String(b.id) }); return { ok: true }; },
  'GET /api/apps': async () => {
    const r = await request('ssap://com.webos.applicationManager/listLaunchPoints');
    return { apps: (r.launchPoints || []).map((a) => ({ id: a.id, title: a.title })) };
  },
  'POST /api/launch': async (b) => { await request('ssap://system.launcher/launch', { id: String(b.id) }); return { ok: true }; },
  'POST /api/power/off': async () => { await request('ssap://system/turnOff'); return { ok: true }; },
  'POST /api/power/on': async () => { await wakeOnLan(config.mac); return { ok: true }; },
};

// ------------------------------------------------------------------- servidor
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const handler = routes[`${req.method} ${url.pathname}`];
  if (handler) {
    const auth = pinOk(req);
    if (auth !== 'ok') {
      res.writeHead(auth === 'locked' ? 429 : 401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: auth === 'locked' ? 'Muitas tentativas. Aguarde 1 minuto.' : 'PIN invalido.', auth: auth === 'bad' }));
    }
    try {
      const out = await handler(await readBody(req));
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: e.message || String(e) }));
    }
    return;
  }
  // arquivos estaticos
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '0.0.0.0', () => {
  const nets = Object.values(require('os').networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal);
  console.log(`PIN de acesso: ${getPin()}`);
  console.log('Controle remoto rodando. Abra no celular (mesma rede Wi-Fi):');
  nets.forEach((n) => console.log(`  http://${n.address}:${PORT}`));
});

connect();
