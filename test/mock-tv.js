'use strict';
// TV LG webOS simulada (SSAP) para desenvolver e testar o servidor sem uma TV real.
// Uso: node test/mock-tv.js   (veja AGENTS.md)
//  - WebSocket/HTTP em MOCK_IP:3000 (a porta e fixa porque o servidor sempre conecta na 3000).
//  - Contadores e estado em http://MOCK_IP:MOCK_STATS_PORT/ (continua no ar com a TV "desligada").
//  - UDP 9: um pacote Wake-on-LAN com o MAC 00:11:22:33:44:55 "liga" a TV de novo.
// Se a porta 3000 de 127.0.0.1 estiver ocupada, use outro endereco de loopback: MOCK_IP=127.0.0.2
const http = require('http');
const dgram = require('dgram');
const WebSocketServer = require('websocket').server; // dependencia do lgtv2

const IP = process.env.MOCK_IP || '127.0.0.1';
const STATS_PORT = Number(process.env.MOCK_STATS_PORT) || 3099;
const MAC = '001122334455';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const tv = { on: true, volume: 15, mute: false, app: 'netflix', channel: 0, input: 'HDMI_1' };
const stats = { requests: {}, pointer: {}, registers: 0, wol: 0, turnOffs: 0, errors: 0 };
const conns = new Set();
const subs = new Map(); // conn -> [{ id, uri }]
const apps = [['netflix', 'Netflix'], ['youtube.leanback.v4', 'YouTube'], ['amazon', 'Prime Video'], ['com.webos.app.hdmi1', 'HDMI 1']];

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/resources/')) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
  res.writeHead(404); res.end();
});
const ws = new WebSocketServer({ httpServer: server, autoAcceptConnections: false });

const send = (c, o) => { try { c.sendUTF(JSON.stringify(o)); } catch {} };
const audioPayload = () => ({ returnValue: true, subscribed: true, volume: tv.volume, mute: tv.mute });
function push() { // atualiza as assinaturas (volume, app em exibicao, canal)
  for (const [c, list] of subs) for (const s of list) {
    let p = null;
    if (s.uri.endsWith('audio/getStatus')) p = audioPayload();
    else if (s.uri.endsWith('getForegroundAppInfo')) p = { returnValue: true, subscribed: true, appId: tv.app };
    else if (s.uri.endsWith('getCurrentChannel')) p = tv.app === 'com.webos.app.livetv' ? { returnValue: true, subscribed: true, channelNumber: String(tv.channel), channelName: 'Canal ' + tv.channel } : { returnValue: true, subscribed: true };
    if (p) send(c, { type: 'response', id: s.id, payload: p });
  }
}
function handle(c, m) {
  const u = m.uri || '';
  const body = m.payload || {};
  if (u) stats.requests[u] = (stats.requests[u] || 0) + 1;
  const ok = (payload) => send(c, { type: 'response', id: m.id, payload: { returnValue: true, ...payload } });
  const change = () => { ok({}); push(); };
  if (m.type === 'register') { stats.registers += 1; return send(c, { type: 'registered', id: m.id, payload: { 'client-key': 'MOCKKEY' } }); }
  if (m.type === 'subscribe') { if (!subs.has(c)) subs.set(c, []); subs.get(c).push({ id: m.id, uri: u }); return push(); }
  if (u.endsWith('audio/getStatus')) return ok(audioPayload());
  if (u.endsWith('audio/volumeUp')) { tv.volume = Math.min(100, tv.volume + 1); return change(); }
  if (u.endsWith('audio/volumeDown')) { tv.volume = Math.max(0, tv.volume - 1); return change(); }
  if (u.endsWith('audio/setVolume')) { tv.volume = body.volume; return change(); }
  if (u.endsWith('audio/setMute')) { tv.mute = !!body.mute; return change(); }
  if (u.endsWith('tv/channelUp')) { tv.channel += 1; return change(); }
  if (u.endsWith('tv/channelDown')) { tv.channel = Math.max(0, tv.channel - 1); return change(); }
  if (u.endsWith('getExternalInputList')) return ok({ devices: [{ id: 'HDMI_1', label: 'HDMI 1' }, { id: 'HDMI_2', label: 'HDMI 2' }] });
  if (u.endsWith('tv/switchInput')) { tv.input = body.inputId; return ok({}); }
  if (u.endsWith('listLaunchPoints')) return ok({ launchPoints: apps.map(([id, title]) => ({ id, title, largeIcon: `http://${IP}:3000/resources/i.png` })) });
  if (u.endsWith('system.launcher/launch')) { tv.app = body.id || tv.app; return change(); }
  if (u.endsWith('getPointerInputSocket')) return ok({ socketPath: `ws://${IP}:3000/pointer` });
  if (u.includes('com.webos.service.ime/')) return ok({});
  if (u.endsWith('system/turnOff')) { stats.turnOffs += 1; ok({}); return setTimeout(powerOff, 100); }
  stats.errors += 1;
  send(c, { type: 'error', id: m.id, error: '404 no such service or method', payload: {} });
}
function powerOff() { // como a TV real: para de responder na porta 3000
  tv.on = false;
  for (const c of [...conns]) { try { c.drop(); } catch {} }
  server.close();
  if (server.closeAllConnections) server.closeAllConnections();
}
function powerOn() { tv.on = true; if (!server.listening) server.listen(3000, IP); }

ws.on('request', (req) => {
  if (!tv.on) return req.reject(503);
  const c = req.accept(null, req.origin);
  if (req.resource === '/pointer') { // botoes do controle (setas, OK, Home...)
    c.on('message', (msg) => { const t = (msg.utf8Data || '').match(/name:(\w+)/); if (t) stats.pointer[t[1]] = (stats.pointer[t[1]] || 0) + 1; });
    return;
  }
  conns.add(c);
  c.on('message', (msg) => { if (msg.type !== 'utf8') return; try { handle(c, JSON.parse(msg.utf8Data)); } catch { stats.errors += 1; } });
  c.on('close', () => { conns.delete(c); subs.delete(c); });
});

const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
udp.on('message', (buf) => {
  if (buf.length === 102 && buf.subarray(0, 6).every((b) => b === 255) && buf.subarray(6, 12).toString('hex') === MAC) { stats.wol += 1; powerOn(); }
});
udp.on('error', (e) => console.log('Wake-on-LAN indisponivel:', e.message));
udp.bind(9, '0.0.0.0');

server.listen(3000, IP, () => console.log(`TV simulada em ${IP}:3000`));
http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ...stats, conns: conns.size, tv })); })
  .listen(STATS_PORT, IP, () => console.log(`Estado e contadores: http://${IP}:${STATS_PORT}/`));
