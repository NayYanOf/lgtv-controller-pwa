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
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(__dirname, 'config.json'); // ip, mac, clientKey (fica fora do git)
const PUBLIC_DIR = path.join(__dirname, 'public');

// ------------------------------------------------------------------ config
// config.json: { pin, active, tvs: [{ id, ip, mac, clientKey, name, uuid, named }] }
function readStore() {
  let st;
  try { st = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { st = {}; }
  if (!Array.isArray(st.tvs)) { // migra o formato antigo (uma TV so)
    st.tvs = [];
    if (st.ip) {
      const id = st.uuid || st.ip;
      st.tvs.push({ id, ip: st.ip, mac: st.mac, clientKey: st.clientKey, name: st.name || 'TV LG', uuid: st.uuid, named: true });
      st.active = id;
    }
    for (const k of ['ip', 'mac', 'clientKey', 'name', 'uuid']) delete st[k];
  }
  return st;
}
let store = readStore();
function persist() { fs.writeFileSync(CONFIG_PATH, JSON.stringify(store, null, 2)); }
const cur = () => store.tvs.find((t) => t.id === store.active) || {};
function patchTv(id, patch) {
  const t = store.tvs.find((x) => x.id === id);
  if (t) { Object.assign(t, patch); persist(); }
  return t;
}
if (process.env.TV_IP && !store.tvs.some((t) => t.ip === process.env.TV_IP)) {
  store.tvs.push({ id: process.env.TV_IP, ip: process.env.TV_IP, name: 'TV LG', named: true });
  store.active = process.env.TV_IP;
}

// PIN de acesso: env PIN, ou o salvo em config.json, ou um novo de 6 digitos gerado na primeira execucao.
if (!process.env.PIN && !store.pin) { store.pin = String(require('crypto').randomInt(0, 1e6)).padStart(6, '0'); persist(); }
const getPin = () => String(process.env.PIN || store.pin);
const fails = new Map(); // ip -> { n, until }
function pinOk(req) {
  const ip = req.socket.remoteAddress;
  const f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return 'locked';
  const given = String(req.headers['x-pin'] || '');
  if (!given) return 'bad'; // sem PIN: nao conta como tentativa (o app ainda vai pedir)
  const a = Buffer.from(given);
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
  nowOn = { volume: null, muted: null, appId: null, channel: null };
}

function connect() {
  disconnect();
  const id = store.active;
  const t = cur();
  if (!t.ip) { state.error = 'Configure o IP da TV.'; return; }
  const me = lgtv2({
    url: 'ws://' + t.ip + ':3000',
    timeout: 5000,
    reconnect: 3000,
    clientKey: t.clientKey,
    saveKey: (key, cb) => { patchTv(id, { clientKey: key }); cb && cb(); },
  });
  tv = me;
  const live = () => tv === me; // ignora eventos de uma conexao antiga
  me.on('prompt', () => { if (!live()) return; state.pairing = true; state.error = null; });
  me.on('connect', () => {
    if (!live()) return;
    state.connected = true; state.pairing = false; state.error = null;
    if (transition && transition.kind === 'on') transition = null;
    subscribeLive(me, live);
    loadApps();
    const rec = store.tvs.find((x) => x.id === id);
    if (rec && !rec.mac) detectMac(rec.ip).then((mac) => patchTv(id, { mac })).catch(() => {});
  });
  me.on('close', () => { if (live()) state.connected = false; });
  me.on('error', (e) => { if (live()) { state.connected = false; state.error = String((e && e.message) || e); } });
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

// ------------------------------------------------- o que a TV esta exibindo (assinaturas SSAP)
let nowOn = { volume: null, muted: null, appId: null, channel: null };
let appIcons = new Map(); // id -> { title, icon }

async function loadApps() {
  try {
    const r = await request('ssap://com.webos.applicationManager/listLaunchPoints');
    appIcons = new Map((r.launchPoints || []).map((a) => [a.id, { title: a.title, icon: a.largeIcon || a.mediumLargeIcon || a.icon || '' }]));
  } catch {}
}

const SYSTEM_APPS = {
  'com.webos.app.livetv': 'TV ao vivo', 'com.webos.app.home': 'Início', 'com.webos.app.tvguide': 'Guia de TV',
  'com.webos.app.settings': 'Configurações', 'com.webos.app.inputmgr': 'Entradas', 'com.webos.app.discovery': 'Descobrir',
  'com.webos.app.screensaver': 'Protetor de tela',
};
function appTitle(id) {
  if (!id) return null;
  const a = appIcons.get(id);
  if (a && a.title) return a.title;
  const hd = /^com\.webos\.app\.hdmi(\d)$/.exec(id);
  if (hd) return 'HDMI ' + hd[1];
  return SYSTEM_APPS[id] || id;
}

function subscribeLive(me, isCurrent) {
  me.subscribe('ssap://audio/getStatus', (err, r) => {
    if (!isCurrent() || err || !r) return;
    if (typeof r.volume === 'number') nowOn.volume = r.volume;
    if (typeof r.mute === 'boolean') nowOn.muted = r.mute;
    else if (typeof r.muted === 'boolean') nowOn.muted = r.muted;
  });
  me.subscribe('ssap://com.webos.applicationManager/getForegroundAppInfo', (err, r) => {
    if (!isCurrent() || err || !r) return;
    nowOn.appId = r.appId || null;
  });
  me.subscribe('ssap://tv/getCurrentChannel', (err, r) => {
    if (!isCurrent()) return;
    nowOn.channel = !err && r && r.channelNumber ? { number: r.channelNumber, name: r.channelName || '' } : null;
  });
}

function liveStatus() {
  if (!state.connected) return null;
  const onTv = nowOn.appId === 'com.webos.app.livetv';
  return {
    volume: nowOn.volume, muted: nowOn.muted, appId: nowOn.appId, appTitle: appTitle(nowOn.appId),
    channel: onTv ? nowOn.channel : null,
  };
}

function httpGetBuffer(url, ms = 4000) {
  return new Promise((resolve, reject) => {
    const r = http.get(url, { timeout: ms }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('Icone indisponivel.')); }
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > 2e6) { r.destroy(); reject(new Error('Icone grande demais.')); } else chunks.push(c); });
      res.on('end', () => resolve({ type: res.headers['content-type'] || 'image/png', buf: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    r.on('timeout', () => { r.destroy(); reject(new Error('Icone indisponivel.')); });
    r.on('error', reject);
  });
}

// ------------------------------------------------------- ligar / desligar
// transition: null | { kind: 'on' | 'off' } enquanto o servidor confirma que a TV mudou de estado.
let transition = null;
let notice = null; // { text, ts }: aviso unico para o app mostrar
const say = (text, action) => { notice = { text, ts: Date.now(), action: action || null }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function probe(ip, ms = 800) { // a TV responde na porta 3000 enquanto esta ligada
  return new Promise((resolve) => {
    const sock = require('net').connect({ host: ip, port: 3000, timeout: ms });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => resolve(false));
  });
}

async function powerOff() {
  if (transition) throw new Error('Aguarde a TV terminar de mudar de estado.');
  const t = cur();
  await request('ssap://system/turnOff');
  const me = { kind: 'off' };
  transition = me;
  (async () => { // 1s depois do clique, confere se a TV parou de responder
    for (let i = 0; i < 9 && transition === me; i += 1) {
      await wait(1000);
      if (transition !== me) return;
      if (!(await probe(t.ip))) { state.connected = false; transition = null; return; }
    }
    if (transition === me) { transition = null; say('A TV nao desligou. Tente de novo.'); }
  })();
}

async function powerOn() {
  if (transition) throw new Error('Aguarde a TV terminar de mudar de estado.');
  const t = cur();
  await wakeOnLan(t.mac);
  const me = { kind: 'on' };
  transition = me;
  (async () => { // espera a TV responder e forca uma conexao nova (ate ~40s)
    let lastForce = 0;
    for (let i = 1; i <= 20 && transition === me; i += 1) {
      await wait(2000);
      if (transition !== me) return;
      if (state.connected) { transition = null; return; }
      const up = await probe(t.ip, 1200);
      if (transition !== me) return;
      if (state.connected) { transition = null; return; }
      if (up) { if (Date.now() - lastForce > 6000) { lastForce = Date.now(); connect(); } }
      else if (i % 4 === 0) wakeOnLan(t.mac).catch(() => {});
    }
    if (transition !== me) return;
    transition = null;
    if (await probe(t.ip, 1500)) say('A TV ligou, mas o app nao conseguiu conectar.', 'reconnect');
    else say('A TV nao ligou. Wake-on-LAN ativo na TV?');
  })();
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
  'GET /api/status': async () => {
    const t = cur();
    return { ...state, ip: t.ip || null, mac: t.mac || null, paired: !!t.clientKey, name: t.name || null, id: t.id || null, needsName: !!t.id && t.named === false, transition: transition ? transition.kind : null, notice, live: liveStatus() };
  },
  'GET /api/tvs': async () => ({
    tvs: store.tvs.map((t) => ({ id: t.id, name: t.name, ip: t.ip, paired: !!t.clientKey, active: t.id === store.active, connected: t.id === store.active && state.connected })),
  }),
  'POST /api/config': async (b) => {
    const ip = String(b.ip || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('IP invalido.');
    const uuid = b.uuid ? String(b.uuid).slice(0, 80) : undefined;
    // mesma TV (mesmo uuid ou IP) reaproveita o registro e o pareamento
    let t = store.tvs.find((x) => (uuid && x.uuid === uuid) || x.ip === ip);
    if (t) { t.ip = ip; if (uuid) t.uuid = uuid; }
    else { t = { id: uuid || ip, ip, uuid, name: 'TV LG', named: false }; store.tvs.push(t); }
    if (b.mac) t.mac = String(b.mac).trim();
    if (b.name && t.named === false) t.name = String(b.name).slice(0, 60);
    store.active = t.id;
    persist();
    connect();
    return { ok: true };
  },
  'POST /api/tvs/rename': async (b) => {
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) throw new Error('Nome vazio.');
    if (!patchTv(String(b.id), { name, named: true })) throw new Error('TV nao encontrada.');
    return { ok: true };
  },
  'POST /api/tvs/edit': async (b) => {
    const t = store.tvs.find((x) => x.id === String(b.id));
    if (!t) throw new Error('TV nao encontrada.');
    if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 60); if (n) { t.name = n; t.named = true; } }
    let ipChanged = false;
    if (b.ip !== undefined) {
      const ip = String(b.ip).trim();
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('IP invalido.');
      ipChanged = ip !== t.ip; t.ip = ip;
    }
    if (b.mac !== undefined) t.mac = String(b.mac).trim() || undefined;
    persist();
    if (ipChanged && t.id === store.active) connect();
    return { ok: true };
  },
  'POST /api/tvs/connect': async (b) => {
    if (!store.tvs.some((x) => x.id === String(b.id))) throw new Error('TV nao encontrada.');
    store.active = String(b.id); persist(); connect(); return { ok: true };
  },
  'POST /api/tvs/remove': async (b) => {
    const id = String(b.id);
    const i = store.tvs.findIndex((x) => x.id === id);
    if (i < 0) throw new Error('TV nao encontrada.');
    store.tvs.splice(i, 1);
    if (store.active === id) { store.active = store.tvs[0] ? store.tvs[0].id : undefined; persist(); connect(); }
    else persist();
    return { ok: true };
  },
  'POST /api/detect-mac': async () => {
    const t = cur();
    if (!t.ip) throw new Error('Configure o IP primeiro.');
    const mac = await detectMac(t.ip);
    patchTv(t.id, { mac });
    return { mac };
  },
  'POST /api/discover': async () => ({ tvs: await discoverTvs() }),
  // Digitar na TV: funciona quando o teclado/campo de texto esta aberto na tela da TV.
  'POST /api/text': async (b) => {
    const base = 'ssap://com.webos.service.ime/';
    try {
      if (b.action === 'delete') await request(base + 'deleteCharacters', { count: Math.min(Math.max(Number(b.count) || 1, 1), 50) });
      else if (b.action === 'enter') await request(base + 'sendEnterKey');
      else {
        const text = String(b.text || '').slice(0, 200);
        if (!text) throw new Error('Digite um texto.');
        await request(base + 'insertText', { text, replace: 0 });
      }
    } catch (e) {
      throw new Error(/no.*(input|keyboard)|not.*(active|ready)|denied|-1/i.test(String(e.message || e)) ? 'Abra um campo de texto na TV (ex.: busca) e tente de novo.' : (e.message || String(e)));
    }
    return { ok: true };
  },
  'POST /api/voice': async (b) => {
    const cmd = parseCommand(String(b.text || '').slice(0, 200));
    if (!cmd) throw new Error('Nao entendi. Ex.: "volume 20", "mudo", "entrada HDMI 1", "ligar".');
    switch (cmd.type) {
      case 'power':
        if (cmd.on) { await powerOn(); return { message: 'Ligando a TV...' }; }
        await powerOff(); return { message: 'Desligando a TV...' };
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
    if (state.connected) { await powerOff(); return { action: 'off' }; }
    await powerOn(); return { action: 'on' };
  },
  'POST /api/reconnect': async () => { connect(); return { ok: true }; },
  'POST /api/key': async (b) => {
    const allowed = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'BACK', 'HOME', 'EXIT', 'MENU', 'INFO', 'PLAY', 'PAUSE', 'RED', 'GREEN', 'YELLOW', 'BLUE'];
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
  'GET /api/icon': async (b, q) => {
    const id = String(q.get('id') || '');
    if (!appIcons.size) await loadApps();
    const a = appIcons.get(id);
    if (!a || !a.icon) throw new Error('Sem icone.');
    const u = new URL(a.icon);
    if (u.hostname !== cur().ip) throw new Error('Icone invalido.');
    return { __raw: await httpGetBuffer(a.icon) };
  },
  'GET /api/apps': async () => {
    const r = await request('ssap://com.webos.applicationManager/listLaunchPoints');
    appIcons = new Map((r.launchPoints || []).map((a) => [a.id, { title: a.title, icon: a.largeIcon || a.mediumLargeIcon || a.icon || '' }]));
    return { apps: (r.launchPoints || []).map((a) => ({ id: a.id, title: a.title })) };
  },
  // Atalhos de apps: escolhidos pelo usuario, guardados por TV no config.json
  'GET /api/shortcuts': async () => ({ shortcuts: cur().shortcuts || [] }),
  'POST /api/shortcuts/add': async (b) => {
    const t = cur();
    if (!t.id) throw new Error('Nenhuma TV selecionada.');
    const id = String(b.id || '').slice(0, 100);
    const title = String(b.title || id).trim().slice(0, 60);
    if (!id) throw new Error('App invalido.');
    t.shortcuts = t.shortcuts || [];
    if (!t.shortcuts.some((x) => x.id === id)) t.shortcuts.push({ id, title });
    if (t.shortcuts.length > 40) throw new Error('Limite de 40 atalhos.');
    persist();
    return { shortcuts: t.shortcuts };
  },
  'POST /api/shortcuts/remove': async (b) => {
    const t = cur();
    t.shortcuts = (t.shortcuts || []).filter((x) => x.id !== String(b.id));
    persist();
    return { shortcuts: t.shortcuts };
  },
  'POST /api/launch': async (b) => { await request('ssap://system.launcher/launch', { id: String(b.id) }); return { ok: true }; },
  'POST /api/power/off': async () => { await powerOff(); return { ok: true }; },
  'POST /api/power/on': async () => { await powerOn(); return { ok: true }; },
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
      const out = await handler(await readBody(req), url.searchParams);
      if (out && out.__raw) {
        res.writeHead(200, { 'Content-Type': out.__raw.type, 'Cache-Control': 'private, max-age=86400' });
        return res.end(out.__raw.buf);
      }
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

// Vigia: se a TV responde na rede mas a conexao ficou presa (socket velho depois de ligar/desligar),
// abre uma conexao nova. Cobre tambem a TV ligada pelo controle fisico.
let watching = false;
let misses = 0;
setInterval(async () => {
  const t = cur();
  if (watching || !t.ip || !tv || state.pairing || (transition && transition.kind === 'off')) return;
  watching = true;
  try {
    const up = await probe(t.ip, 1500);
    if (state.connected) { // marcada como conectada, mas a TV sumiu (ex.: desligada pelo controle fisico)
      misses = up ? 0 : misses + 1;
      if (misses >= 2) { state.connected = false; misses = 0; }
    } else if (up && !state.pairing) connect();
  } finally { watching = false; }
}, 8000);

connect();
