// Painel de administracao dos PINs. Roda no mesmo processo do servidor, mas em OUTRA porta, so em 127.0.0.1:
// nao e alcancavel pela rede nem pelo tunel (que aponta apenas para a porta do app). Abra http://127.0.0.1:8790 no computador.
// Protecoes contra paginas maliciosas abertas no proprio navegador do computador (CSRF / DNS rebinding):
//  - o Host precisa ser 127.0.0.1:<porta> ou localhost:<porta>;
//  - toda chamada da API exige um token aleatorio (gerado a cada inicializacao) que so a pagina do painel recebe;
//  - sem CORS, e Origin diferente e recusado.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.ADMIN_PORT === undefined ? 8790 : Number(process.env.ADMIN_PORT);

exports.start = function start(ctx) {
  if (!PORT) { console.log('Painel de PINs desligado (ADMIN_PORT=0).'); return; }
  const token = crypto.randomBytes(24).toString('hex');
  const page = fs.readFileSync(path.join(__dirname, 'admin', 'index.html'), 'utf8').replace('__TOKEN__', token);
  const icon = fs.readFileSync(path.join(__dirname, 'public', 'favicon.svg'), 'utf8');
  const hostOk = (h) => h === `127.0.0.1:${PORT}` || h === `localhost:${PORT}`;
  const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; frame-ancestors 'none'" }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
  const readBody = (req) => new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 1e4) { req.destroy(); reject(new Error('grande')); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { reject(new Error('JSON invalido.')); } });
  });
  const view = (u) => ({ id: u.id, name: u.name, createdAt: u.createdAt, lastSeen: u.lastSeen });
  const cleanName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const list = () => ({ users: ctx.store.users.map(view), maxUsers: ctx.store.maxUsers });
  const find = (id) => ctx.store.users.find((u) => u.id === String(id));

  const routes = {
    'GET /api/users': async () => list(),
    'POST /api/users': async (b) => {
      const name = cleanName(b.name);
      if (!name) throw new Error('Informe um nome.');
      if (ctx.store.users.length >= ctx.store.maxUsers) throw new Error(`Limite de ${ctx.store.maxUsers} usuarios atingido. Aumente o limite ou remova alguem.`);
      if (ctx.store.users.some((u) => u.name.toLowerCase() === name.toLowerCase())) throw new Error('Ja existe um usuario com esse nome.');
      const pin = ctx.newPin();
      const u = ctx.newUser(name, pin);
      ctx.store.users.push(u); ctx.persist();
      return { ...list(), created: view(u), pin };
    },
    'POST /api/users/reset': async (b) => {
      const u = find(b.id); if (!u) throw new Error('Usuario nao encontrado.');
      const pin = ctx.newPin();
      u.pinHash = ctx.hashPin(pin); ctx.persist(); ctx.clearPinCache();
      return { ...list(), created: view(u), pin };
    },
    'POST /api/users/rename': async (b) => {
      const u = find(b.id); if (!u) throw new Error('Usuario nao encontrado.');
      const name = cleanName(b.name); if (!name) throw new Error('Informe um nome.');
      if (ctx.store.users.some((x) => x !== u && x.name.toLowerCase() === name.toLowerCase())) throw new Error('Ja existe um usuario com esse nome.');
      u.name = name; ctx.persist();
      return list();
    },
    'POST /api/users/remove': async (b) => {
      const i = ctx.store.users.findIndex((u) => u.id === String(b.id)); if (i < 0) throw new Error('Usuario nao encontrado.');
      ctx.store.users.splice(i, 1); ctx.persist(); ctx.clearPinCache();
      return list();
    },
    'POST /api/settings': async (b) => {
      const n = Number(b.maxUsers);
      if (!Number.isInteger(n) || n < 1 || n > 50) throw new Error('O limite deve ficar entre 1 e 50.');
      ctx.store.maxUsers = n; ctx.persist();
      return list();
    },
    'POST /api/stop': async () => { setTimeout(() => process.exit(0), 300); return { ok: true }; }, // saida limpa (codigo 0): a tarefa nao reinicia
    'POST /api/unlock': async () => { ctx.clearLocks(); return { ok: true }; },
  };

  http.createServer(async (req, res) => {
    if (!hostOk(req.headers.host)) return send(res, 403, { error: 'Host nao permitido.' });
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, page, 'text/html');
    if (req.method === 'GET' && url.pathname === '/favicon.svg') return send(res, 200, icon, 'image/svg+xml');
    if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Nao encontrado.' });
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'Origem nao permitida.' });
    const given = Buffer.from(String(req.headers['x-admin-token'] || ''));
    const want = Buffer.from(token);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return send(res, 401, { error: 'Token invalido. Recarregue a pagina.' });
    const handler = routes[`${req.method} ${url.pathname}`];
    if (!handler) return send(res, 404, { error: 'Nao encontrado.' });
    try { send(res, 200, await handler(req.method === 'POST' ? await readBody(req) : {})); }
    catch (e) { send(res, 400, { error: e.message || String(e) }); }
  }).listen(PORT, '127.0.0.1', () => console.log(`Painel de PINs (so neste computador): http://127.0.0.1:${PORT}`))
    .on('error', (e) => console.log('Painel de PINs nao iniciou:', e.message));
};
