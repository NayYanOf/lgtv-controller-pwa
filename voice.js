'use strict';
// Interpreta frases curtas em portugues (ditadas pelo teclado do celular) e devolve uma acao.
// Funcao pura: nao fala com a TV. O servidor executa a acao devolvida.

const WORDS = {
  zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  quinze: 15, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90, cem: 100,
};

const KEYS = [
  [/\b(pausar|pausa|pause)\b/, 'PAUSE'],
  [/\b(play|reproduzir|continuar|retomar)\b/, 'PLAY'],
  [/\b(home|inicio|tela inicial)\b/, 'HOME'],
  [/\b(voltar|volta|retornar)\b/, 'BACK'],
  [/\b(menu)\b/, 'MENU'],
  [/\b(sair|sai|fechar)\b/, 'EXIT'],
  [/\b(ok|confirmar|confirma|selecionar|enter)\b/, 'ENTER'],
  [/\b(cima|sobe)\b/, 'UP'],
  [/\b(baixo|desce)\b/, 'DOWN'],
  [/\b(esquerda)\b/, 'LEFT'],
  [/\b(direita)\b/, 'RIGHT'],
];

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findNumber(t) {
  const d = t.match(/\b\d{1,3}\b/);
  if (d) return Number(d[0]);
  for (const w of t.split(' ')) if (w in WORDS) return WORDS[w];
  return null;
}

// Retorna { type: 'power', on: bool } | { type: 'mute' } | { type: 'volumeSet', value }
// | { type: 'volumeStep', dir: 1|-1, steps } | { type: 'channel', dir } | { type: 'input', n }
// | { type: 'key', name } | null
function parseCommand(text) {
  const t = normalize(text);
  if (!t) return null;
  const n = findNumber(t);

  if (/\b(desligar|desliga|desligue)\b/.test(t)) return { type: 'power', on: false };
  if (/\b(ligar|liga|ligue)\b/.test(t)) return { type: 'power', on: true };

  if (/\b(mudo|silenciar|silencia|mutar|sem som|desmutar)\b/.test(t)) return { type: 'mute' };

  if (/\b(hdmi|entrada|input|fonte)\b/.test(t)) return n ? { type: 'input', n } : null;

  if (/\bcanal\b|\b(proximo|anterior)\b/.test(t)) {
    if (/\b(acima|mais|proximo|seguinte|sobe|subir)\b/.test(t)) return { type: 'channel', dir: 1 };
    if (/\b(abaixo|menos|anterior|desce|descer|volta)\b/.test(t)) return { type: 'channel', dir: -1 };
    return null;
  }

  const up = /\b(aumentar|aumenta|aumente|subir|sobe|suba|mais alto|mais)\b/.test(t);
  const down = /\b(diminuir|diminui|diminua|abaixar|abaixa|abaixe|baixar|baixa|baixe|reduzir|reduz|menos|mais baixo)\b/.test(t);
  if (/\bvolume\b|\bsom\b|\bmais (alto|baixo)\b/.test(t) || ((up || down) && n !== null)) {
    if (up || down) {
      const dir = up && !(down && /\bmais baixo\b/.test(t)) ? 1 : -1;
      return { type: 'volumeStep', dir, steps: Math.min(Math.max(n || 3, 1), 20) };
    }
    if (n !== null && n >= 0 && n <= 100) return { type: 'volumeSet', value: n };
    return null;
  }

  for (const [re, name] of KEYS) if (re.test(t)) return { type: 'key', name };
  return null;
}

module.exports = { parseCommand, normalize };
