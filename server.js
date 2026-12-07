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
const HOST = process.env.HOST || (process.env.TRUST_PROXY === '1' ? '127.0.0.1' : '0.0.0.0');
const validIp = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every((o) => Number(o) <= 255);

// ------------------------------------------------------------------ config
// config.json: { pin, active, tvs: [{ id, ip, mac, clientKey, name, uuid, named }] }
function readStore() {
  let st;
  // Arquivo ausente = primeira execucao. Arquivo existente mas ilegivel NAO pode virar "vazio" (perderia TVs e atalhos):
  // tenta a copia .bak e, se tambem falhar, aborta sem sobrescrever nada.
  const load = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
  try { st = load(CONFIG_PATH); } catch (e) {
    if (e.code === 'ENOENT' && !fs.existsSync(CONFIG_PATH + '.bak')) st = {};
    else {
      try { st = load(CONFIG_PATH + '.bak'); console.warn('config.json ilegivel; usando a copia config.json.bak'); }
      catch { console.error('Nao consegui ler ' + CONFIG_PATH + ' nem a copia .bak. Corrija ou apague o arquivo de proposito. Nada foi alterado.'); process.exit(1); }
    }
  }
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
function persist() { // grava em arquivo temporario e troca (nunca deixa o config pela metade); guarda a versao anterior em .bak
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  try { fs.copyFileSync(CONFIG_PATH, CONFIG_PATH + '.bak'); } catch {}
  fs.renameSync(tmp, CONFIG_PATH);
}
function patchTv(id, patch) {
  const t = store.tvs.find((x) => x.id === id);
  if (t) { Object.assign(t, patch); persist(); }
  return t;
}
if (process.env.TV_IP && !store.tvs.some((t) => t.ip === process.env.TV_IP)) {
  store.tvs.push({ id: process.env.TV_IP, ip: process.env.TV_IP, name: 'TV LG', named: true });
  store.active = process.env.TV_IP;
}

// Acesso: um PIN por pessoa. O config.json guarda so hashes (scrypt com sal), nunca o PIN.
//  - store.users: [{ id, name, pinHash, createdAt, lastSeen }]; store.maxUsers limita o cadastro (padrao 5).
//  - Usuarios sao criados/revogados no painel local (admin.js, so em 127.0.0.1), nao pelo app.
//  - Primeira execucao: cria o usuario "Principal" com um PIN de 8 digitos, mostrado UMA vez no terminal.
//  - Config antigo (pin em texto ou pinHash unico): vira o usuario "Principal" (PIN antigo continua valendo).
//  - node server.js --new-pin: gera outro PIN para o "Principal" (mostrado uma vez) e invalida o anterior.
//  - env PIN: vale so em memoria, como um acesso extra; nada e gravado.
const crypto = require('crypto');
const PIN_DIGITS = 8;
const hashPin = (pin, salt = crypto.randomBytes(16)) => 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(String(pin), salt, 32).toString('hex');
function checkHash(pin, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const a = crypto.scryptSync(String(pin), Buffer.from(salt, 'hex'), 32);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const newPin = () => String(crypto.randomInt(0, 10 ** PIN_DIGITS)).padStart(PIN_DIGITS, '0');
const newUser = (name, pin) => ({ id: crypto.randomBytes(6).toString('hex'), name, pinHash: hashPin(pin), createdAt: Date.now(), lastSeen: null });
let freshPin = null;
{
  let dirty = false;
  if (!Array.isArray(store.users)) { store.users = []; dirty = true; }
  const legacy = store.pin ? hashPin(store.pin) : store.pinHash;
  if (legacy) { store.users.unshift({ id: crypto.randomBytes(6).toString('hex'), name: 'Principal', pinHash: legacy, createdAt: Date.now(), lastSeen: null }); delete store.pin; delete store.pinHash; dirty = true; }
  if (!(store.maxUsers >= 1)) { store.maxUsers = 5; dirty = true; }
  // atalhos de apps eram por TV (compartilhados); agora sao por pessoa e por TV. Os antigos ficam com o primeiro usuario.
  for (const tv of store.tvs) {
    if (tv.shortcuts && store.users[0]) { store.users[0].shortcuts = store.users[0].shortcuts || {}; store.users[0].shortcuts[tv.id] = tv.shortcuts; delete tv.shortcuts; dirty = true; }
  }
  if (process.argv.includes('--new-pin')) {
    freshPin = newPin();
    if (store.users.length) store.users[0].pinHash = hashPin(freshPin); else store.users.push(newUser('Principal', freshPin));
    persist();
    console.log('Novo PIN do usuario "' + store.users[0].name + '" (so aparece agora, anote): ' + freshPin);
    process.exit(0);
  }
  if (!store.users.length && !process.env.PIN) { freshPin = newPin(); store.users.push(newUser('Principal', freshPin)); dirty = true; }
  if (dirty) persist();
}
const envPinHash = process.env.PIN ? hashPin(process.env.PIN) : null;
const envUser = { id: 'env', name: '(variavel PIN)', shortcuts: {}, active: undefined };
const procKey = crypto.randomBytes(32);
const fastKey = (pin) => crypto.createHmac('sha256', procKey).update(String(pin)).digest('hex'); // PIN ja validado: evita refazer o scrypt a cada clique
const pinCache = new Map(); // fastKey -> id do usuario
const slowFails = []; // instantes das verificacoes erradas (limite global do custo do scrypt)
const SLOW_MAX = 40; // erros por minuto, no servidor todo; acima disso so PINs ja validados passam
function findUser(given) {
  const k = fastKey(given);
  const id = pinCache.get(k);
  if (id) { const u = id === 'env' ? envUser : store.users.find((x) => x.id === id); if (u) return u; pinCache.delete(k); }
  const now = Date.now();
  while (slowFails.length && slowFails[0] < now - 60000) slowFails.shift();
  if (slowFails.length >= SLOW_MAX) return 'busy';
  if (envPinHash && checkHash(given, envPinHash)) { pinCache.set(k, 'env'); return envUser; }
  for (const u of store.users) if (checkHash(given, u.pinHash)) { pinCache.set(k, u.id); return u; }
  slowFails.push(now);
  return null;
}
// IP do cliente. Atras do Cloudflare Tunnel todo acesso chega de 127.0.0.1; so entao (e com TRUST_PROXY=1) vale o CF-Connecting-IP.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const isLoop = (a) => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
function clientIp(req) {
  const ra = req.socket.remoteAddress;
  if (TRUST_PROXY && isLoop(ra)) { const h = String(req.headers['cf-connecting-ip'] || ''); if (/^[0-9a-fA-F:.]{3,45}$/.test(h)) return h; }
  return ra;
}
const fails = new Map(); // ip -> { n, until }
function pinOk(req) {
  const ip = clientIp(req);
  const f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return 'locked';
  const given = String(req.headers['x-pin'] || '');
  if (!given) return 'bad'; // sem PIN: nao conta como tentativa (o app ainda vai pedir)
  const u = given.length <= 64 ? findUser(given) : null;
  if (u === 'busy') return 'locked';
  if (u) {
    fails.delete(ip);
    req.user = u;
    if (u.id !== 'env' && (!u.lastSeen || Date.now() - u.lastSeen > 600000)) { u.lastSeen = Date.now(); persist(); }
    return 'ok';
  }
  f.n += 1;
  if (f.n >= 5) { f.n = 0; f.until = Date.now() + 60000; }
  fails.set(ip, f);
  return 'bad';
}
// ganchos para o painel local (admin.js)
const adminCtx = { store, persist, hashPin, newPin, newUser, clearPinCache: () => pinCache.clear(), clearLocks: () => { fails.clear(); slowFails.length = 0; } };

// ------------------------------------------------------------- TV connection
// Uma conexao (Link) por TV. Cada pessoa tem a sua TV ativa (user.active): trocar de TV de uma pessoa nao mexe nas outras.
// A TV fisica e compartilhada (ligar/desligar de um aparece para quem usa a mesma TV); atalhos e aviso sao por pessoa.
const links = new Map(); // id da TV -> Link
const tvRec = (id) => store.tvs.find((x) => x.id === id);
const allUsers = () => [...store.users, envUser];
const activeIdOf = (u) => { const id = u.active || store.active; return tvRec(id) ? id : (store.tvs[0] ? store.tvs[0].id : null); };
function newLink(id) {
  return { id, tv: null, state: { connected: false, pairing: false, error: null }, pointerSock: null, nowOn: { volume: null, muted: null, appId: null, channel: null }, appIcons: new Map(), transition: null, notice: null, misses: 0 };
}
function getLink(id) { if (!links.has(id)) { links.set(id, newLink(id)); connect(links.get(id)); } return links.get(id); }
function dropLink(id) { const L = links.get(id); if (!L) return; disconnect(L); links.delete(id); }
function gcLinks() { const used = new Set(allUsers().map(activeIdOf)); for (const id of [...links.keys()]) if (!used.has(id)) dropLink(id); }
// contexto de uma chamada: pessoa, TV ativa dela e a conexao dessa TV
function ctxOf(user) {
  const id = activeIdOf(user);
  return { user, tvId: id, t: id ? tvRec(id) : null, get L() { return id ? getLink(id) : null; } };
}
// escolhe a TV de uma pessoa; force = abre uma conexao nova (botao Reconectar)
function switchTo(user, id, force) {
  user.active = id; persist(); gcLinks();
  const L = links.get(id);
  if (L) { if (force || !L.state.connected) connect(L); } else getLink(id);
}

function disconnect(L) {
  L.pointerSock = null;
  if (L.tv) { try { L.tv.disconnect(); } catch {} L.tv = null; }
  L.state = { connected: false, pairing: false, error: null };
  L.nowOn = { volume: null, muted: null, appId: null, channel: null };
}

function connect(L) {
  disconnect(L);
  const id = L.id;
  const t = tvRec(id);
  if (!t || !t.ip) { L.state.error = 'Configure o IP da TV.'; return; }
  const me = lgtv2({
    url: 'ws://' + t.ip + ':3000',
    timeout: 5000,
    reconnect: 3000,
    clientKey: t.clientKey,
    saveKey: (key, cb) => { patchTv(id, { clientKey: key }); cb && cb(); },
  });
  L.tv = me;
  const live = () => L.tv === me; // ignora eventos de uma conexao antiga
  me.on('prompt', () => { if (!live()) return; L.state.pairing = true; L.state.error = null; });
  me.on('connect', () => {
    if (!live()) return;
    L.state.connected = true; L.state.pairing = false; L.state.error = null;
    if (L.transition && L.transition.kind === 'on') L.transition = null;
    subscribeLive(L, me, live);
    loadApps(L);
    const rec = tvRec(id);
    if (rec && !rec.mac) detectMac(rec.ip).then((mac) => patchTv(id, { mac })).catch(() => {});
  });
  me.on('close', () => { if (live()) L.state.connected = false; });
  me.on('error', (e) => { if (live()) { L.state.connected = false; L.state.error = String((e && e.message) || e); } });
}

function request(L, uri, payload) {
  return new Promise((resolve, reject) => {
    if (!L || !L.tv || !L.state.connected) return reject(new Error('TV desconectada (ligada? aceitou o pareamento?).'));
    L.tv.request(uri, payload, (err, res) => (err ? reject(err) : resolve(res)));
  });
}

function pressButton(L, name) {
  return new Promise((resolve, reject) => {
    if (!L || !L.tv || !L.state.connected) return reject(new Error('TV desconectada.'));
    const send = (sock) => { sock.send('button', { name }); resolve(); };
    if (L.pointerSock) return send(L.pointerSock);
    L.tv.getSocket('ssap://com.webos.service.networkinput/getPointerInputSocket', (err, sock) => {
      if (err) return reject(err);
      L.pointerSock = sock;
      sock.on && sock.on('close', () => { L.pointerSock = null; });
      send(sock);
    });
  });
}

// ------------------------------------------------- o que a TV esta exibindo (assinaturas SSAP)
async function loadApps(L) {
  try {
    const r = await request(L, 'ssap://com.webos.applicationManager/listLaunchPoints');
    L.appIcons = new Map((r.launchPoints || []).map((a) => [a.id, { title: a.title, icon: a.largeIcon || a.mediumLargeIcon || a.icon || '' }]));
  } catch {}
}

const SYSTEM_APPS = {
  'com.webos.app.livetv': 'TV ao vivo', 'com.webos.app.home': 'Início', 'com.webos.app.tvguide': 'Guia de TV',
  'com.webos.app.settings': 'Configurações', 'com.webos.app.inputmgr': 'Entradas', 'com.webos.app.discovery': 'Descobrir',
  'com.webos.app.screensaver': 'Protetor de tela',
};
function appTitle(L, id) {
  if (!id) return null;
  const a = L.appIcons.get(id);
  if (a && a.title) return a.title;
  const hd = /^com\.webos\.app\.hdmi(\d)$/.exec(id);
  if (hd) return 'HDMI ' + hd[1];
  return SYSTEM_APPS[id] || id;
}

function subscribeLive(L, me, isCurrent) {
  me.subscribe('ssap://audio/getStatus', (err, r) => {
    if (!isCurrent() || err || !r) return;
    if (typeof r.volume === 'number') L.nowOn.volume = r.volume;
    if (typeof r.mute === 'boolean') L.nowOn.muted = r.mute;
    else if (typeof r.muted === 'boolean') L.nowOn.muted = r.muted;
  });
  me.subscribe('ssap://com.webos.applicationManager/getForegroundAppInfo', (err, r) => {
    if (!isCurrent() || err || !r) return;
    L.nowOn.appId = r.appId || null;
  });
  me.subscribe('ssap://tv/getCurrentChannel', (err, r) => {
    if (!isCurrent()) return;
    L.nowOn.channel = !err && r && r.channelNumber ? { number: r.channelNumber, name: r.channelName || '' } : null;
  });
}

function liveStatus(L) {
  if (!L || !L.state.connected) return null;
  const onTv = L.nowOn.appId === 'com.webos.app.livetv';
  return {
    volume: L.nowOn.volume, muted: L.nowOn.muted, appId: L.nowOn.appId, appTitle: appTitle(L, L.nowOn.appId),
    channel: onTv ? L.nowOn.channel : null,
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
// L.transition: null | { kind: 'on' | 'off' } enquanto o servidor confirma que a TV mudou de estado (vale para quem usa essa TV).
// L.notice: aviso unico para a pessoa que fez a acao.
const say = (L, user, text, action) => { L.notice = { text, ts: Date.now(), action: action || null, by: user ? user.id : null }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function probe(ip, ms = 800) { // a TV responde na porta 3000 enquanto esta ligada
  return new Promise((resolve) => {
    const sock = require('net').connect({ host: ip, port: 3000, timeout: ms });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => resolve(false));
  });
}

async function powerOff(c) {
  const L = c.L;
  if (!L) throw new Error('Nenhuma TV selecionada.');
  if (L.transition) throw new Error('Aguarde a TV terminar de mudar de estado.');
  const t = c.t;
  const me = { kind: 'off' };
  L.transition = me; // marca antes de qualquer await: chamadas simultaneas caem no aviso acima
  try { await request(L, 'ssap://system/turnOff'); } catch (e) { if (L.transition === me) L.transition = null; throw e; }
  (async () => { // 1s depois do clique, confere se a TV parou de responder
    for (let i = 0; i < 9 && L.transition === me; i += 1) {
      await wait(1000);
      if (L.transition !== me) return;
      if (!(await probe(t.ip))) { L.state.connected = false; L.transition = null; return; }
    }
    if (L.transition === me) { L.transition = null; say(L, c.user, 'A TV nao desligou. Tente de novo.'); }
  })();
}

async function powerOn(c) {
  const L = c.L;
  if (!L) throw new Error('Nenhuma TV selecionada.');
  if (L.transition) throw new Error('Aguarde a TV terminar de mudar de estado.');
  const t = c.t;
  const me = { kind: 'on' };
  L.transition = me;
  try { await wakeOnLan(t.mac); } catch (e) { if (L.transition === me) L.transition = null; throw e; }
  (async () => { // espera a TV responder e forca uma conexao nova (ate ~40s)
    let lastForce = 0;
    for (let i = 1; i <= 20 && L.transition === me; i += 1) {
      await wait(2000);
      if (L.transition !== me) return;
      if (L.state.connected) { L.transition = null; return; }
      const up = await probe(t.ip, 1200);
      if (L.transition !== me) return;
      if (L.state.connected) { L.transition = null; return; }
      if (up) { if (Date.now() - lastForce > 6000) { lastForce = Date.now(); connect(L); } }
      else if (i % 4 === 0) wakeOnLan(t.mac).catch(() => {});
    }
    if (L.transition !== me) return;
    L.transition = null;
    if (await probe(t.ip, 1500)) say(L, c.user, 'A TV ligou, mas o app nao conseguiu conectar.', 'reconnect');
    else say(L, c.user, 'A TV nao ligou. Wake-on-LAN ativo na TV?');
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
let discoverRun = null;
function discoverTvs() { // buscas simultaneas dividem uma so varredura
  if (!discoverRun) discoverRun = discoverTvsOnce().finally(() => { discoverRun = null; });
  return discoverRun;
}
function discoverTvsOnce(ms = 3000) {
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
  'GET /api/status': async (b, q, c) => {
    const t = c.t || {};
    const L = c.L;
    const st = L ? L.state : { connected: false, pairing: false, error: null };
    const n = L && L.notice && (!L.notice.by || L.notice.by === c.user.id) ? { text: L.notice.text, ts: L.notice.ts, action: L.notice.action } : null;
    return { ...st, ip: t.ip || null, mac: t.mac || null, paired: !!t.clientKey, name: t.name || null, id: t.id || null, needsName: !!t.id && t.named === false, transition: L && L.transition ? L.transition.kind : null, notice: n, live: liveStatus(L) };
  },
  'GET /api/tvs': async (b, q, c) => ({
    tvs: store.tvs.map((t) => ({ id: t.id, name: t.name, ip: t.ip, paired: !!t.clientKey, active: t.id === c.tvId, connected: !!(links.get(t.id) && links.get(t.id).state.connected) })),
  }),
  'POST /api/config': async (b, q, c) => {
    const ip = String(b.ip || '').trim();
    if (!validIp(ip)) throw new Error('IP invalido.');
    const uuid = b.uuid ? String(b.uuid).slice(0, 80) : undefined;
    // mesma TV (mesmo uuid ou IP) reaproveita o registro e o pareamento
    let t = store.tvs.find((x) => (uuid && x.uuid === uuid) || x.ip === ip);
    if (t) { t.ip = ip; if (uuid) t.uuid = uuid; }
    else { t = { id: uuid || ip, ip, uuid, name: 'TV LG', named: false }; store.tvs.push(t); }
    if (b.mac) t.mac = String(b.mac).trim();
    if (b.name && t.named === false) t.name = String(b.name).slice(0, 60);
    switchTo(c.user, t.id, true);
    return { ok: true };
  },
  'POST /api/tvs/rename': async (b, q, c) => {
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) throw new Error('Nome vazio.');
    if (!patchTv(String(b.id), { name, named: true })) throw new Error('TV nao encontrada.');
    return { ok: true };
  },
  'POST /api/tvs/edit': async (b, q, c) => {
    const t = store.tvs.find((x) => x.id === String(b.id));
    if (!t) throw new Error('TV nao encontrada.');
    if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 60); if (n) { t.name = n; t.named = true; } }
    let ipChanged = false;
    if (b.ip !== undefined) {
      const ip = String(b.ip).trim();
      if (!validIp(ip)) throw new Error('IP invalido.');
      ipChanged = ip !== t.ip; t.ip = ip;
    }
    if (b.mac !== undefined) t.mac = String(b.mac).trim() || undefined;
    persist();
    if (ipChanged && links.has(t.id)) connect(links.get(t.id));
    return { ok: true };
  },
  'POST /api/tvs/connect': async (b, q, c) => {
    if (!store.tvs.some((x) => x.id === String(b.id))) throw new Error('TV nao encontrada.');
    switchTo(c.user, String(b.id), true); return { ok: true };
  },
  'POST /api/tvs/remove': async (b, q, c) => {
    const id = String(b.id);
    const i = store.tvs.findIndex((x) => x.id === id);
    if (i < 0) throw new Error('TV nao encontrada.');
    store.tvs.splice(i, 1);
    if (store.active === id) store.active = undefined;
    for (const u of allUsers()) { if (u.active === id) u.active = undefined; if (u.shortcuts) delete u.shortcuts[id]; }
    dropLink(id); persist(); gcLinks();
    const next = activeIdOf(c.user); if (next) getLink(next);
    return { ok: true };
  },
  'POST /api/detect-mac': async (b, q, c) => {
    const t = c.t || {};
    if (!t.ip) throw new Error('Configure o IP primeiro.');
    const mac = await detectMac(t.ip);
    patchTv(t.id, { mac });
    return { mac };
  },
  'POST /api/discover': async (b, q, c) => ({ tvs: await discoverTvs() }),
  // Digitar na TV: funciona quando o teclado/campo de texto esta aberto na tela da TV.
  'POST /api/text': async (b, q, c) => {
    const base = 'ssap://com.webos.service.ime/';
    try {
      if (b.action === 'delete') await request(c.L, base + 'deleteCharacters', { count: Math.min(Math.max(Number(b.count) || 1, 1), 50) });
      else if (b.action === 'enter') await request(c.L, base + 'sendEnterKey');
      else {
        const text = String(b.text || '').slice(0, 200);
        if (!text) throw new Error('Digite um texto.');
        await request(c.L, base + 'insertText', { text, replace: 0 });
      }
    } catch (e) {
      throw new Error(/no.*(input|keyboard)|not.*(active|ready)|denied|-1/i.test(String(e.message || e)) ? 'Abra um campo de texto na TV (ex.: busca) e tente de novo.' : (e.message || String(e)));
    }
    return { ok: true };
  },
  'POST /api/voice': async (b, q, c) => {
    const cmd = parseCommand(String(b.text || '').slice(0, 200));
    if (!cmd) throw new Error('Nao entendi. Ex.: "volume 20", "mudo", "entrada HDMI 1", "ligar".');
    switch (cmd.type) {
      case 'power':
        if (cmd.on) { await powerOn(c); return { message: 'Ligando a TV...' }; }
        await powerOff(c); return { message: 'Desligando a TV...' };
      case 'mute': {
        const cs = await request(c.L, 'ssap://audio/getStatus');
        await request(c.L, 'ssap://audio/setMute', { mute: !cs.mute });
        return { message: cs.mute ? 'Som ativado' : 'Mudo' };
      }
      case 'volumeSet': await request(c.L, 'ssap://audio/setVolume', { volume: cmd.value }); return { message: 'Volume ' + cmd.value };
      case 'volumeStep':
        for (let i = 0; i < cmd.steps; i += 1) await request(c.L, cmd.dir > 0 ? 'ssap://audio/volumeUp' : 'ssap://audio/volumeDown');
        return { message: (cmd.dir > 0 ? 'Volume +' : 'Volume -') + cmd.steps };
      case 'channel': await request(c.L, cmd.dir > 0 ? 'ssap://tv/channelUp' : 'ssap://tv/channelDown'); return { message: 'Canal ' + (cmd.dir > 0 ? '+' : '-') };
      case 'key': await pressButton(c.L, cmd.name); return { message: cmd.name };
      case 'input': {
        const r = await request(c.L, 'ssap://tv/getExternalInputList');
        const devs = r.devices || [];
        const re = new RegExp('hdmi\\s*' + cmd.n + '(?!\\d)', 'i');
        const d = devs.find((x) => re.test(x.label || '') || re.test(x.id || '')) || devs.find((x) => String(x.id || '').endsWith(String(cmd.n)));
        if (!d) throw new Error('Entrada ' + cmd.n + ' nao encontrada.');
        await request(c.L, 'ssap://tv/switchInput', { inputId: d.id });
        return { message: 'Entrada ' + (d.label || d.id) };
      }
      default: throw new Error('Comando nao suportado.');
    }
  },
  'POST /api/power/toggle': async (b, q, c) => {
    if (c.L && c.L.state.connected) { await powerOff(c); return { action: 'off' }; }
    await powerOn(c); return { action: 'on' };
  },
  'POST /api/reconnect': async (b, q, c) => { if (c.L) connect(c.L); return { ok: true }; },
  'POST /api/key': async (b, q, c) => {
    const allowed = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER', 'BACK', 'HOME', 'EXIT', 'MENU', 'INFO', 'PLAY', 'PAUSE', 'RED', 'GREEN', 'YELLOW', 'BLUE'];
    if (!allowed.includes(b.name)) throw new Error('Botao invalido.');
    await pressButton(c.L, b.name); return { ok: true };
  },
  'POST /api/volume': async (b, q, c) => {
    if (b.delta > 0) await request(c.L, 'ssap://audio/volumeUp');
    else if (b.delta < 0) await request(c.L, 'ssap://audio/volumeDown');
    else if (Number.isInteger(b.set) && b.set >= 0 && b.set <= 100) await request(c.L, 'ssap://audio/setVolume', { volume: b.set });
    else throw new Error('Volume invalido.');
    return { ok: true };
  },
  'POST /api/mute': async (b, q, c) => {
    const cs = await request(c.L, 'ssap://audio/getStatus');
    await request(c.L, 'ssap://audio/setMute', { mute: !cs.mute });
    return { mute: !cs.mute };
  },
  'POST /api/channel': async (b, q, c) => { await request(c.L, b.dir === 'down' ? 'ssap://tv/channelDown' : 'ssap://tv/channelUp'); return { ok: true }; },
  'GET /api/inputs': async (b, q, c) => {
    const r = await request(c.L, 'ssap://tv/getExternalInputList');
    return { inputs: (r.devices || []).map((d) => ({ id: d.id, label: d.label })) };
  },
  'POST /api/input': async (b, q, c) => { await request(c.L, 'ssap://tv/switchInput', { inputId: String(b.id) }); return { ok: true }; },
  'GET /api/icon': async (b, q, c) => {
    const id = String(q.get('id') || '');
    if (!c.L) throw new Error('Nenhuma TV selecionada.');
    if (!c.L.appIcons.size) await loadApps(c.L);
    const a = c.L.appIcons.get(id);
    if (!a || !a.icon) throw new Error('Sem icone.');
    const u = new URL(a.icon);
    if (u.hostname !== c.t.ip) throw new Error('Icone invalido.');
    return { __raw: await httpGetBuffer(a.icon) };
  },
  'GET /api/apps': async (b, q, c) => {
    const r = await request(c.L, 'ssap://com.webos.applicationManager/listLaunchPoints');
    c.L.appIcons = new Map((r.launchPoints || []).map((a) => [a.id, { title: a.title, icon: a.largeIcon || a.mediumLargeIcon || a.icon || '' }]));
    return { apps: (r.launchPoints || []).map((a) => ({ id: a.id, title: a.title })) };
  },
  // Atalhos de apps: por pessoa e por TV (user.shortcuts[idDaTV]), guardados no config.json
  'GET /api/shortcuts': async (b, q, c) => ({ shortcuts: (c.user.shortcuts && c.user.shortcuts[c.tvId]) || [] }),
  'POST /api/shortcuts/add': async (b, q, c) => {
    if (!c.tvId) throw new Error('Nenhuma TV selecionada.');
    const id = String(b.id || '').slice(0, 100);
    const title = String(b.title || id).trim().slice(0, 60);
    if (!id) throw new Error('App invalido.');
    c.user.shortcuts = c.user.shortcuts || {};
    const list = (c.user.shortcuts[c.tvId] = c.user.shortcuts[c.tvId] || []);
    if (!list.some((x) => x.id === id)) list.push({ id, title });
    if (list.length > 40) { list.pop(); throw new Error('Limite de 40 atalhos.'); }
    persist();
    return { shortcuts: list };
  },
  // Atalhos salvos pela mesma pessoa em outras TVs (para reaproveitar)
  'GET /api/shortcuts/others': async (b, q, c) => {
    const mine = c.user.shortcuts || {};
    return { tvs: store.tvs.filter((t) => t.id !== c.tvId && (mine[t.id] || []).length).map((t) => ({ id: t.id, name: t.name, shortcuts: mine[t.id] })) };
  },
  'POST /api/shortcuts/copy': async (b, q, c) => {
    if (!c.tvId) throw new Error('Nenhuma TV selecionada.');
    const from = String(b.from || '');
    if (from === c.tvId || !tvRec(from)) throw new Error('TV de origem invalida.');
    const src = (c.user.shortcuts && c.user.shortcuts[from]) || [];
    c.user.shortcuts = c.user.shortcuts || {};
    const list = (c.user.shortcuts[c.tvId] = c.user.shortcuts[c.tvId] || []);
    for (const s of src) if (!list.some((x) => x.id === s.id) && list.length < 40) list.push({ id: s.id, title: s.title });
    persist();
    return { shortcuts: list };
  },
  'POST /api/shortcuts/remove': async (b, q, c) => {
    c.user.shortcuts = c.user.shortcuts || {};
    c.user.shortcuts[c.tvId] = (c.user.shortcuts[c.tvId] || []).filter((x) => x.id !== String(b.id));
    persist();
    return { shortcuts: c.user.shortcuts[c.tvId] };
  },
  'POST /api/launch': async (b, q, c) => { await request(c.L, 'ssap://system.launcher/launch', { id: String(b.id) }); return { ok: true }; },
  'POST /api/power/off': async (b, q, c) => { await powerOff(c); return { ok: true }; },
  'POST /api/power/on': async (b, q, c) => { await powerOn(c); return { ok: true }; },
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
      const out = await handler(await readBody(req), url.searchParams, ctxOf(req.user));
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
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, HOST, () => {
  if (freshPin) console.log(`PIN do usuario "Principal" (so aparece agora, anote): ${freshPin}`);
  else console.log('Acesso por PIN: cada pessoa tem o seu (cadastre no painel local). Novo PIN do Principal: node server.js --new-pin');
  console.log('Controle remoto rodando.' + (TRUST_PROXY ? ' Atras de proxy confiavel (TRUST_PROXY=1).' : ''));
  if (HOST === '0.0.0.0') {
    console.log('Abra no celular (mesma rede Wi-Fi):');
    Object.values(require('os').networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal).forEach((n) => console.log(`  http://${n.address}:${PORT}`));
  } else console.log(`Escutando so em ${HOST}:${PORT} (use o tunel/proxy para acessar de fora).`);
  require('./admin').start(adminCtx);
});

// Vigia: se a TV responde na rede mas a conexao ficou presa (socket velho depois de ligar/desligar),
// abre uma conexao nova. Cobre tambem a TV ligada pelo controle fisico. Uma checagem por TV com conexao aberta.
const watching = new Set();
setInterval(() => {
  for (const L of links.values()) {
    const t = tvRec(L.id);
    if (watching.has(L.id) || !t || !t.ip || !L.tv || L.state.pairing || (L.transition && L.transition.kind === 'off')) continue;
    watching.add(L.id);
    (async () => {
      try {
        const up = await probe(t.ip, 1500);
        if (L.state.connected) { // marcada como conectada, mas a TV sumiu (ex.: desligada pelo controle fisico)
          L.misses = up ? 0 : L.misses + 1;
          if (L.misses >= 2) { L.state.connected = false; L.misses = 0; }
        } else if (up && !L.state.pairing) connect(L);
      } finally { watching.delete(L.id); }
    })();
  }
}, 8000);

// abre a conexao da TV ativa de cada pessoa
for (const u of allUsers()) { const id = activeIdOf(u); if (id) getLink(id); }
