'use strict';
// ---------------------------------------------------------------- utilidades
const $ = (s, r = document) => r.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';

function ic(name, cls) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
  const u = document.createElementNS(NS, 'use');
  u.setAttribute('href', '#i-' + name);
  s.appendChild(u);
  return s;
}
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  kids.flat().forEach((c) => { if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(c)); });
  return e;
}
function btn(label, { icon, cls = 'btn', onclick, type = 'button', aria } = {}) {
  return h('button', { class: cls, type, onclick, 'aria-label': aria }, icon ? ic(icon) : null, label);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}

// vibracao + glow ao tocar. Android/Chrome: navigator.vibrate (so depois do primeiro toque na pagina,
// por isso ouvimos tambem touchstart e click). iPhone: <input switch> gera toque haptico no iOS 18+.
let lastBuzz = 0;
let hapticLabel = null;
const hapticOn = () => localStorage.getItem('haptic') !== 'off';
function buzz(p) {
  if (!hapticOn()) return;
  const now = Date.now();
  if (now - lastBuzz < 40) return;
  lastBuzz = now;
  try {
    if (navigator.vibrate) { navigator.vibrate(p); return; }
    if (!hapticLabel) {
      hapticLabel = h('label', { style: 'position:fixed;left:-99px;top:0;opacity:0;pointer-events:none' }, h('input', { type: 'checkbox', switch: true }));
      document.body.appendChild(hapticLabel);
    }
    hapticLabel.click();
  } catch {}
}
['pointerdown', 'touchstart', 'click'].forEach((ev) => document.addEventListener(ev, (e) => {
  const b = e.target.closest && e.target.closest('button');
  if (!b || b.disabled) return;
  buzz(25);
  if (ev === 'pointerdown') { b.classList.add('pulse'); setTimeout(() => b.classList.remove('pulse'), 280); }
}, { capture: true, passive: true }));

// ---------------------------------------------------------------- dialogos
// dialog(): janelinha sobre tudo. Sem input: resolve true/false. Com input: resolve o texto ou null.
function dialog({ title, text, input, value = '', ok = 'OK', cancel = 'Cancelar', danger = false }) {
  return new Promise((resolve) => {
    let field = null;
    const done = (v) => { overlay.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(input ? null : false); };
    if (input) field = h('input', { type: input.type || 'text', inputmode: input.inputmode, placeholder: input.placeholder || '', value, autocomplete: 'off', maxlength: input.maxlength || 80 });
    const form = h('form', { class: 'sheet small', onsubmit: (e) => { e.preventDefault(); done(input ? field.value : true); } },
      h('h3', { text: title }),
      text ? h('p', { class: 'muted', text }) : null,
      field ? h('div', { class: 'field', style: 'margin-bottom:14px' }, field) : null,
      h('div', { class: 'btnrow' },
        cancel === null ? null : btn(cancel, { onclick: () => done(input ? null : false) }),
        btn(ok, { type: 'submit', cls: 'btn primary' + (danger ? ' danger' : '') })));
    const overlay = h('div', { class: 'overlay dlg', role: 'dialog', 'aria-modal': 'true', onclick: (e) => { if (e.target === overlay) done(input ? null : false); } }, form);
    $('#dlayer').appendChild(overlay);
    document.addEventListener('keydown', onKey);
    if (field) setTimeout(() => { field.focus(); field.select(); }, 60);
  });
}

// ---------------------------------------------------------------- sheet (modal principal)
let sheet = null;
function closeSheet() { if (sheet) { sheet.overlay.remove(); sheet = null; onStatus = null; } }
function openSheet(title) {
  closeSheet();
  const titleEl = h('h3', { text: title });
  const back = h('button', { class: 'ghost', type: 'button', 'aria-label': 'Voltar' }, ic('back'));
  back.style.visibility = 'hidden';
  const x = h('button', { class: 'ghost', type: 'button', 'aria-label': 'Fechar', onclick: closeSheet }, ic('x'));
  const tabs = h('div', { class: 'stabs hidden', role: 'tablist' });
  const body = h('div', { class: 'sbody' });
  const box = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('div', { class: 'shead' }, back, titleEl, x), tabs, body);
  const overlay = h('div', { class: 'overlay', onclick: (e) => { if (e.target === overlay) closeSheet(); } }, box);
  $('#layer').appendChild(overlay);
  sheet = {
    overlay, body, tabs,
    setTitle: (t) => { titleEl.textContent = t; },
    setBack: (fn) => { back.style.visibility = fn ? 'visible' : 'hidden'; back.onclick = fn || null; },
  };
  return sheet;
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet && !$('#dlayer').children.length) closeSheet(); });

// ---------------------------------------------------------------- API
let pinPromise = null;
let pinSnooze = 0; // depois de cancelar, nao pergunta de novo por 20s (ou ate tocar no topo)
function getPin() {
  if (Date.now() < pinSnooze) return Promise.resolve(null);
  if (!pinPromise) {
    pinPromise = dialog({ title: 'PIN de acesso', text: 'Digite o seu PIN de acesso (quem administra o servidor cadastra e entrega).', input: { type: 'password', inputmode: 'numeric', placeholder: 'PIN', maxlength: 20 }, ok: 'Entrar', cancel: 'Cancelar' })
      .then((p) => {
        const v = p && p.trim();
        if (v) localStorage.setItem('pin', v); else pinSnooze = Date.now() + 20000;
        return v || null;
      })
      .finally(() => { pinPromise = null; });
  }
  return pinPromise;
}
async function api(path, body, retry = true) {
  // sem PIN salvo: pergunta antes de chamar o servidor (assim nao conta como tentativa errada)
  if (!localStorage.getItem('pin') && !(await getPin())) throw new Error('PIN necessario.');
  const headers = { 'x-pin': localStorage.getItem('pin') || '' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(path, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({ error: 'Resposta invalida do servidor (' + r.status + ').' }));
  if (r.status === 401 && retry) {
    localStorage.removeItem('pin');
    if (await getPin()) return api(path, body, false);
    throw new Error('PIN necessario.');
  }
  if (!r.ok) throw new Error(j.error || 'Erro');
  return j;
}
async function act(path, body) {
  try { return await api(path, body || {}); }
  catch (e) { buzz([30, 40, 30]); toast(e.message); return null; }
}

// ---------------------------------------------------------------- botoes do controle
document.querySelectorAll('button[data-api]').forEach((b) => {
  const fire = () => act(b.dataset.api, b.dataset.body ? JSON.parse(b.dataset.body) : {}).then((r) => {
    if (/^\/api\/(volume|mute)/.test(b.dataset.api) && !quickT) quickT = setTimeout(() => { quickT = null; refresh(); }, 250);
    return r;
  });
  if (b.hasAttribute('data-repeat')) {
    let timer;
    const stop = () => { clearInterval(timer); timer = null; };
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); fire(); timer = setInterval(() => { buzz(10); fire(); }, 220); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, stop));
  } else b.addEventListener('click', fire);
});

// ---------------------------------------------------------------- OK: toque curto = OK, segurar = pausar/reproduzir
(() => {
  const okb = $('#okBtn'); const icon = $('#okIcon use');
  const HOLD_MS = 550;
  let timer = null; let fired = false; let startedAt = 0; let next = 'PAUSE'; let revert = null;
  const reset = () => { clearTimeout(timer); timer = null; okb.classList.remove('holding'); };
  okb.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    fired = false; startedAt = Date.now();
    clearTimeout(revert); okb.classList.remove('morph');
    okb.classList.add('holding');
    timer = setTimeout(async () => {
      fired = true; reset();
      const key = next; next = key === 'PAUSE' ? 'PLAY' : 'PAUSE';
      icon.setAttribute('href', '#i-' + (key === 'PAUSE' ? 'pause' : 'play'));
      okb.classList.add('morph'); buzz([20, 40, 20]);
      const r = await act('/api/key', { name: key });
      if (r) toast(key === 'PAUSE' ? 'Pausar' : 'Reproduzir');
      revert = setTimeout(() => okb.classList.remove('morph'), 1400);
    }, HOLD_MS);
  });
  okb.addEventListener('pointerup', () => {
    const wasShort = !fired && timer !== null;
    reset();
    if (wasShort) act('/api/key', { name: 'ENTER' });
  });
  ['pointerleave', 'pointercancel'].forEach((ev) => okb.addEventListener(ev, reset));
  okb.addEventListener('contextmenu', (e) => e.preventDefault());
  okb.addEventListener('click', (e) => { if (e.detail === 0) act('/api/key', { name: 'ENTER' }); }); // teclado/leitor de tela
})();

// ---------------------------------------------------------------- estado
let lastNotice = null;
let lastStatus = null;
let quickT = null;
let askedName = null;
let configOpened = false;
let fastUntil = 0;
let onStatus = null;
let scFor = null;
let shortcuts = [];
let editingApps = false;

async function refresh() {
  let s;
  try { s = await api('/api/status'); }
  catch (e) {
    const pinIssue = /^PIN/.test(e.message);
    $('#cname').textContent = pinIssue ? 'PIN necessário' : 'Servidor offline';
    $('#cstatus').textContent = pinIssue ? 'Toque aqui para inserir o PIN' : 'Verifique o PC';
    $('#liveIcon').setAttribute('class', 'ic live'); return;
  }
  lastStatus = s;
  const L = s.connected && s.live ? s.live : null;
  $('#volVal').textContent = L && typeof L.volume === 'number' ? L.volume : '\u2013';
  $('#chVal').textContent = L && L.channel ? L.channel.number : '0';
  const muted = !!(L && L.muted);
  $('#muteUse').setAttribute('href', muted ? '#i-muted' : '#i-speaker');
  $('#btnMute').classList.toggle('muted', muted);
  $('#btnMute').setAttribute('aria-label', muted ? 'Ativar o som' : 'Mudo');
  const tr = s.transition;
  $('#cname').textContent = s.name || s.ip || 'Nenhuma TV';
  $('#cstatus').textContent = tr === 'off' ? 'Desligando...' : tr === 'on' ? 'Ligando...'
    : s.connected ? 'Conectado' : s.pairing ? 'Aceite o pareamento na TV' : !s.ip ? 'Toque em Config para adicionar' : (s.error ? 'Desconectado' : 'Conectando...');
  $('#liveIcon').setAttribute('class', 'ic live' + (s.connected ? ' on' : s.pairing ? ' pair' : ''));

  const pw = $('#pwr');
  pw.disabled = !!tr;
  pw.className = 'btn round ' + (tr ? 'busy ' : '') + (s.connected && !tr ? 'is-on' : 'is-off');
  pw.setAttribute('aria-label', s.connected ? 'Desligar a TV' : 'Ligar a TV');

  if (s.notice && s.notice.ts !== lastNotice) {
    if (lastNotice !== null) {
      if (s.notice.action === 'reconnect') offerReconnect(s.notice.text); else toast(s.notice.text);
    }
    lastNotice = s.notice.ts;
  } else if (!s.notice && lastNotice === null) lastNotice = 0;

  if (s.connected && s.needsName && askedName !== s.id) {
    askedName = s.id;
    const name = await dialog({ title: 'TV conectada!', text: 'Dê um nome para esta TV.', input: { placeholder: 'Ex.: TV da sala', maxlength: 60 }, value: s.name || 'TV LG', ok: 'Salvar', cancel: 'Agora não' });
    await act('/api/tvs/rename', { id: s.id, name: (name && name.trim()) || s.name || 'TV LG' });
  }
  if (!s.id && !configOpened && !sheet) { configOpened = true; openConfig(); }
  if (s.id !== scFor) { scFor = s.id; if (s.id) loadShortcuts(); else { shortcuts = []; renderShortcuts(); } }
  if (onStatus) onStatus();
}
$('#connBtn').addEventListener('click', () => {
  if (!localStorage.getItem('pin')) { pinSnooze = 0; refresh(); return; }
  openNow();
});
$('#connBtn').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#connBtn').click(); } });
setInterval(() => { if (!pinPromise) refresh(); }, 2000);
setInterval(() => { if (Date.now() < fastUntil && !pinPromise) refresh(); }, 700);
$('#pwr').addEventListener('click', (e) => {
  e.currentTarget.disabled = true;
  fastUntil = Date.now() + 70000; setTimeout(refresh, 400);
});

async function offerReconnect(text) {
  const yes = await dialog({ title: 'Conexão pendente', text: text + ' Toque em Reconectar para tentar de novo.', ok: 'Reconectar', cancel: 'Fechar' });
  if (yes) { const r = await act('/api/reconnect'); if (r) toast('Reconectando...'); }
}

// ---------------------------------------------------------------- Config (modal com abas)
function openConfig(startTab = 'conn') {
  const sh = openSheet('Configurações');
  const st = { tab: startTab, view: 'list', editing: null, sig: '' };
  const tabsDef = [['conn', 'Conexões'], ['app', 'Ajustes']];

  function render() {
    sh.body.innerHTML = '';
    const inForm = st.view === 'form';
    sh.tabs.classList.toggle('hidden', inForm);
    sh.setBack(inForm ? () => { st.view = 'list'; st.sig = ''; render(); } : null);
    sh.setTitle(inForm ? (st.editing ? 'Editar conexão' : 'Adicionar conexão') : 'Configurações');
    sh.tabs.innerHTML = '';
    tabsDef.forEach(([k, label]) => sh.tabs.appendChild(h('button', { class: 'stab' + (st.tab === k ? ' on' : ''), type: 'button', role: 'tab', onclick: () => { st.tab = k; st.sig = ''; render(); } }, label)));
    if (inForm) renderForm();
    else if (st.tab === 'conn') renderList();
    else renderApp();
  }

  // ----- lista de conexoes
  async function renderList() {
    let r; try { r = await api('/api/tvs'); } catch (e) { sh.body.appendChild(h('p', { class: 'muted', text: e.message })); return; }
    if (st.view !== 'list' || st.tab !== 'conn' || sheet !== sh) return;
    st.sig = JSON.stringify(r.tvs);
    sh.body.innerHTML = '';
    if (!r.tvs.length) {
      sh.body.appendChild(h('div', { class: 'empty' },
        ic('tv', 'big'),
        h('p', { class: 'muted', text: 'Nenhuma conexão salva. Procure TVs LG na sua rede ou adicione pelo IP.' }),
        btn('Procurar na rede', { icon: 'radar', cls: 'btn bigbtn primary', onclick: () => { st.view = 'form'; st.editing = null; st.autoscan = true; render(); } }),
        btn('Adicionar manualmente', { icon: 'plus', cls: 'btn bigbtn', onclick: () => { st.view = 'form'; st.editing = null; st.autoscan = false; render(); } })));
      return;
    }
    sh.body.appendChild(h('p', { class: 'muted tvhint', text: 'Para trocar de TV, abra as conexões e toque em Reconectar na TV que deseja usar.' }));
    r.tvs.forEach((t) => {
      const status = t.connected ? 'Conectada' : t.active ? (t.paired ? 'Ativa · desconectada' : 'Ativa · aguardando pareamento') : 'Salva';
      sh.body.appendChild(h('div', { class: 'tvrow' + (t.active ? ' active' : '') },
        h('div', { class: 'tvhead' }, ic('tv', t.connected ? 'live on' : ''), h('div', {}, h('strong', { text: t.name }), h('span', { class: 'muted', text: t.ip + ' · ' + status }))),
        h('div', { class: 'tvacts' },
          btn('Editar', { icon: 'edit', onclick: () => { st.view = 'form'; st.editing = t; render(); } }),
          btn('Reconectar', { icon: 'refresh', onclick: async () => { const ok = await act('/api/tvs/connect', { id: t.id }); if (ok) { toast('Conectando...'); fastUntil = Date.now() + 15000; st.sig = ''; setTimeout(renderList, 600); } } }),
          btn('Remover', { icon: 'trash', cls: 'btn danger', onclick: async () => {
            const yes = await dialog({ title: 'Remover conexão?', text: '"' + t.name + '" será removida e o pareamento apagado.', ok: 'Remover', cancel: 'Cancelar', danger: true });
            if (yes && await act('/api/tvs/remove', { id: t.id })) { toast('Conexão removida'); st.sig = ''; renderList(); }
          } }))));
    });
    sh.body.appendChild(btn('Adicionar conexão', { icon: 'plus', cls: 'btn bigbtn primary', onclick: () => { st.view = 'form'; st.editing = null; st.autoscan = false; render(); } }));
  }

  // ----- formulario (adicionar / editar)
  function renderForm() {
    const ed = st.editing;
    const name = h('input', { placeholder: 'Ex.: TV da sala', value: ed ? ed.name : '', autocomplete: 'off', maxlength: 60 });
    const ip = h('input', { placeholder: '192.168.x.x', value: ed ? ed.ip : '', inputmode: 'decimal', autocomplete: 'off', maxlength: 15 });
    const found = h('div', { class: 'picklist' });
    async function scan() {
      found.innerHTML = ''; found.appendChild(h('p', { class: 'muted', text: 'Buscando TVs na rede...' }));
      let r = null; try { r = await api('/api/discover', {}); } catch (e) { toast(e.message); }
      if (!found.isConnected) return;
      found.innerHTML = '';
      const tvs = (r && r.tvs) || [];
      if (!tvs.length) found.appendChild(h('p', { class: 'muted', text: 'Nenhuma TV encontrada. A TV está ligada e na mesma rede? Informe o IP abaixo.' }));
      tvs.forEach((t) => found.appendChild(h('button', { class: 'btn found', type: 'button', onclick: async () => {
        const ok = await act('/api/config', { ip: t.ip, uuid: t.uuid, name: t.name });
        if (ok) { toast('Aceite o pedido na TV com o controle'); fastUntil = Date.now() + 15000; st.view = 'list'; st.sig = ''; render(); }
      } }, ic('tv'), h('span', {}, t.name, h('small', { text: t.ip })))));
    }
    if (!ed) {
      sh.body.appendChild(btn('Buscar TVs na rede', { icon: 'radar', cls: 'btn bigbtn', onclick: scan }));
      sh.body.appendChild(found);
      sh.body.appendChild(h('div', { class: 'sep', text: 'ou informe manualmente' }));
    }
    sh.body.appendChild(h('div', { class: 'field' }, h('label', { text: 'Nome (opcional)' }), name));
    sh.body.appendChild(h('div', { class: 'field' }, h('label', { text: 'IP da TV' }), ip));
    sh.body.appendChild(btn(ed ? 'Salvar' : 'Salvar e conectar', { cls: 'btn bigbtn primary', onclick: async () => {
      const ipv = ip.value.trim();
      const ok = ed ? await act('/api/tvs/edit', { id: ed.id, name: name.value, ip: ipv })
        : await act('/api/config', { ip: ipv, name: name.value.trim() || undefined });
      if (ok) {
        toast(ed ? 'Conexão atualizada' : 'Aceite o pedido na TV com o controle');
        fastUntil = Date.now() + 15000; st.view = 'list'; st.sig = ''; render();
      }
    } }));
    if (!ed && st.autoscan) { st.autoscan = false; scan(); }
  }

  // ----- ajustes do app
  function renderApp() {
    const sw = h('span', { class: 'sw' + (hapticOn() ? ' on' : '') });
    sh.body.appendChild(h('button', { class: 'btn bigbtn switch', type: 'button', style: 'justify-content:space-between', onclick: () => {
      localStorage.setItem('haptic', hapticOn() ? 'off' : 'on'); sw.classList.toggle('on', hapticOn()); if (hapticOn()) buzz(40);
    } }, h('span', { text: 'Vibração ao tocar' }), sw));
    sh.body.appendChild(btn('Esquecer PIN neste aparelho', { cls: 'btn bigbtn', onclick: async () => {
      const yes = await dialog({ title: 'Esquecer PIN?', text: 'O app vai pedir o PIN de novo na próxima ação.', ok: 'Esquecer', cancel: 'Cancelar' });
      if (yes) { localStorage.removeItem('pin'); pinSnooze = 0; closeSheet(); refresh(); }
    } }));
    sh.body.appendChild(h('p', { class: 'muted', text: 'O servidor roda no seu PC e só funciona na mesma rede Wi-Fi. O acesso é protegido por PIN.' }));
  }

  // atualiza a lista quando o status muda (sem recriar a tela se nada mudou)
  onStatus = async () => {
    if (sheet !== sh || st.view !== 'list' || st.tab !== 'conn') return;
    try { const r = await api('/api/tvs'); if (JSON.stringify(r.tvs) !== st.sig && sheet === sh && st.view === 'list') renderList(); } catch {}
  };
  render();
}
$('#btnConfig').addEventListener('click', () => openConfig());

// ---------------------------------------------------------------- Busca (digitar na TV) e Comando
function openType() {
  const sh = openSheet('Buscar / digitar na TV');
  const input = h('input', { placeholder: 'Texto para o campo aberto na TV', autocomplete: 'off', maxlength: 200 });
  const form = h('form', { class: 'sbody', style: 'padding:0', onsubmit: async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    if (await act('/api/text', { text: input.value })) { toast('Texto enviado'); input.value = ''; input.focus(); }
  } }, h('div', { class: 'field' }, input), btn('Enviar', { type: 'submit', cls: 'btn bigbtn primary', icon: 'search' }),
    h('div', { class: 'btnrow' },
      btn('Apagar', { icon: 'backspace', onclick: () => act('/api/text', { action: 'delete', count: 1 }) }),
      btn('Enter', { icon: 'enter', onclick: () => act('/api/text', { action: 'enter' }) })),
    h('p', { class: 'muted', text: 'Abra um campo de texto na TV (ex.: busca da LG) antes de enviar. Apps como YouTube e Netflix usam teclado próprio e não aceitam texto daqui.' }));
  sh.body.appendChild(form);
  setTimeout(() => input.focus(), 80);
}
function openCommand() {
  const sh = openSheet('Comando');
  const input = h('input', { placeholder: 'Ex.: volume 20, mudo, HDMI 1', autocomplete: 'off', maxlength: 200 });
  const form = h('form', { class: 'sbody', style: 'padding:0', onsubmit: async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    const r = await act('/api/voice', { text: input.value.trim() });
    if (r) { toast(r.message); input.value = ''; }
  } }, h('div', { class: 'field' }, input), btn('Enviar', { type: 'submit', cls: 'btn bigbtn primary', icon: 'terminal' }),
    h('p', { class: 'muted', text: 'Digite ou dite pelo microfone do teclado. Exemplos: "volume 20", "aumentar volume 5", "mudo", "entrada HDMI 2", "próximo canal", "voltar", "ligar", "desligar".' }));
  sh.body.appendChild(form);
  setTimeout(() => input.focus(), 80);
}
$('#btnType').addEventListener('click', openType);
$('#btnCmd').addEventListener('click', openCommand);

// ---------------------------------------------------------------- Entrada
$('#btnInput').addEventListener('click', async () => {
  const sh = openSheet('Entrada');
  const list = h('div', { class: 'picklist' }, h('p', { class: 'muted', text: 'Carregando...' }));
  sh.body.appendChild(list);
  let r = null; let msg = '';
  try { r = await api('/api/inputs'); } catch (e) { msg = e.message; }
  if (sheet !== sh) return;
  list.innerHTML = '';
  if (!r) { list.appendChild(h('p', { class: 'muted', text: 'Não foi possível listar as entradas. ' + (msg || '') })); return; }
  r.inputs.forEach((i) => list.appendChild(btn(i.label || i.id, { onclick: async () => {
    if (await act('/api/input', { id: i.id })) { toast('Entrada: ' + (i.label || i.id)); closeSheet(); }
  } })));
});

// ---------------------------------------------------------------- icones dos apps (com PIN, em blob)
const iconCache = new Map();
function appIcon(id) {
  if (!iconCache.has(id)) {
    iconCache.set(id, (async () => {
      try {
        const r = await fetch('/api/icon?id=' + encodeURIComponent(id), { headers: { 'x-pin': localStorage.getItem('pin') || '' } });
        if (!r.ok) return null;
        return URL.createObjectURL(await r.blob());
      } catch { return null; }
    })().then((u) => { if (!u) iconCache.delete(id); return u; }));
  }
  return iconCache.get(id);
}
function iconInto(node, id, title, size) {
  appIcon(id).then((u) => {
    if (!u || !node.isConnected) return;
    const img = h('img', { src: u, alt: title, draggable: 'false' });
    img.addEventListener('error', () => { iconCache.delete(id); });
    node.replaceChildren(img);
  });
}

// ---------------------------------------------------------------- O que esta na TV (clicar no nome da TV)
function openNow() {
  const sh = openSheet('Na TV agora');
  let sig = '';
  const draw = () => {
    const s = lastStatus;
    const next = JSON.stringify([s && s.connected, s && s.live, s && s.name, s && s.ip, s && s.transition]);
    if (next === sig) return;
    sig = next;
    sh.body.innerHTML = '';
    const swap = () => h('div', { class: 'swap' },
      btn('Trocar de TV', { icon: 'tv', cls: 'btn bigbtn', onclick: () => openConfig('conn') }),
      h('p', { class: 'muted', text: 'Para trocar de TV, abra as conexões e toque em Reconectar na TV que deseja usar.' }));
    if (!s || !s.connected || !s.live) {
      sh.body.appendChild(h('div', { class: 'empty' }, ic('tv', 'big'), h('p', { class: 'muted', text: s && s.transition ? 'A TV está mudando de estado...' : 'A TV não está conectada.' }), swap()));
      return;
    }
    const L = s.live;
    const iconBox = h('div', { class: 'nowicon' }, ic('tv'));
    if (L.appId) iconInto(iconBox, L.appId, L.appTitle || '');
    sh.body.appendChild(h('div', { class: 'now' },
      h('div', { class: 'nowapp' }, iconBox, h('div', {}, h('strong', { text: L.appTitle || 'Sem aplicativo' }), h('span', { class: 'muted', text: 'Em exibição agora' }))),
      L.channel ? h('div', { class: 'nowrow' }, h('div', { class: 'lab' }, h('span', { text: 'Canal' }), h('span', { class: 'val', text: L.channel.number + (L.channel.name ? ' \u00b7 ' + L.channel.name : '') }))) : null,
      h('p', { class: 'muted', text: (s.name || 'TV') + ' \u00b7 ' + (s.ip || '') }),
      swap()));
  };
  onStatus = draw;
  draw();
}

// ---------------------------------------------------------------- Atalhos de apps
function renderShortcuts() {
  const grid = $('#appsGrid'); grid.innerHTML = '';
  grid.classList.toggle('editing', editingApps);
  $('#appsEmpty').classList.toggle('hidden', shortcuts.length > 0);
  $('#appsEdit').textContent = editingApps ? 'Concluir' : 'Editar';
  $('#appsEdit').classList.toggle('hidden', !shortcuts.length);
  shortcuts.forEach((a) => {
    const sb = h('button', { class: 'btn', type: 'button', title: a.title, 'aria-label': a.title, onclick: async () => {
      if (editingApps) {
        const r = await act('/api/shortcuts/remove', { id: a.id });
        if (r) { shortcuts = r.shortcuts; if (!shortcuts.length) editingApps = false; renderShortcuts(); }
      } else if (await act('/api/launch', { id: a.id })) toast('Abrindo ' + a.title);
    } }, a.title);
    grid.appendChild(sb);
    iconInto(sb, a.id, a.title);
  });
}
async function loadShortcuts() {
  try { const r = await api('/api/shortcuts'); shortcuts = r.shortcuts; renderShortcuts(); } catch {}
}
$('#appsEdit').addEventListener('click', () => { editingApps = !editingApps; renderShortcuts(); });
$('#appsAdd').addEventListener('click', async () => {
  const sh = openSheet('Apps da TV');
  const list = h('div', { class: 'picklist' }, h('p', { class: 'muted', text: 'Carregando...' }));
  const reuse = h('div', { class: 'picklist' });
  sh.body.appendChild(reuse);
  sh.body.appendChild(list);
  api('/api/shortcuts/others').then((o) => {
    if (sheet !== sh || !o.tvs.length) return;
    reuse.appendChild(h('p', { class: 'muted', text: 'Reaproveitar atalhos de outra TV:' }));
    o.tvs.forEach((t) => {
      reuse.appendChild(h('button', { class: 'btn', type: 'button', onclick: async () => {
        const ok = await act('/api/shortcuts/copy', { from: t.id });
        if (ok) { shortcuts = ok.shortcuts; renderShortcuts(); toast('Atalhos copiados de ' + t.name); closeSheet(); }
      } }, h('span', { text: t.name + ' (' + t.shortcuts.length + ')' })));
    });
  }).catch(() => {});
  let r = null; let msg = '';
  try { r = await api('/api/apps'); } catch (e) { msg = e.message; }
  if (sheet !== sh) return;
  list.innerHTML = '';
  if (!r) { list.appendChild(h('p', { class: 'muted', text: 'Não foi possível listar os apps. ' + (msg || 'A TV está conectada?') })); return; }
  r.apps.slice().sort((x, y) => x.title.localeCompare(y.title)).forEach((a) => {
    const have = () => shortcuts.some((x) => x.id === a.id);
    const mark = h('span', {}, have() ? ic('check') : null);
    const b = h('button', { class: 'btn', type: 'button', disabled: have(), onclick: async () => {
      const ok = await act('/api/shortcuts/add', { id: a.id, title: a.title });
      if (ok) { shortcuts = ok.shortcuts; b.disabled = true; mark.replaceChildren(ic('check')); renderShortcuts(); }
    } }, h('span', { text: a.title }), mark);
    list.appendChild(b);
  });
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
refresh();
