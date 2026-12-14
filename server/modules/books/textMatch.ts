import type { BodyLineCheck, BookStructure, ClosestFragment, QuoteCheck } from '../../../shared/books.js';
import { locate } from './extract.js';

// Comprueba que las citas existan TEXTUALMENTE en el manuscrito.
// Búsqueda normalizada: no cuentan las diferencias de comillas (rectas o tipográficas), guiones (- – —),
// puntos suspensivos (… o ...), espacios, saltos de línea ni mayúsculas. Una palabra cambiada sí cuenta.
// Las líneas del cuerpo además se comparan deshaciendo el algospeak (pr3.gnant → pregnant, k!ss → kiss).

const SINGLE_QUOTES = /[‘’‚‛′`´]/;
const DOUBLE_QUOTES = /[“”„‟″«»]/;
const DASHES = /[‐-―−]/;

/** Marcas de página que se agregan al texto enviado al modelo ("[p. 12]"); si las copia, no cuentan. */
const PAGE_MARK = /\[p\.\s*\d+\]/g;

export interface Normalized {
  text: string;
  /** Posición en el texto original de cada carácter normalizado */
  map: number[];
}

/** Normaliza conservando, para cada carácter, su posición en el original. */
export function normalize(raw: string): Normalized {
  const out: string[] = [];
  const map: number[] = [];
  const last = () => out[out.length - 1];
  const push = (c: string, i: number) => {
    out.push(c);
    map.push(i);
  };
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (/\s/.test(c)) {
      // Espacios y saltos de línea: uno solo, y ninguno junto a un guion
      if (out.length && last() !== ' ' && last() !== '-') push(' ', i);
    } else if (c === '-' || DASHES.test(c)) {
      if (last() === ' ') {
        out.pop();
        map.pop();
      }
      push('-', i);
    } else if (c === '…') {
      for (let k = 0; k < 3; k++) push('.', i);
    } else if (SINGLE_QUOTES.test(c)) push("'", i);
    else if (DOUBLE_QUOTES.test(c)) push('"', i);
    else push(c.toLowerCase(), i);
  }
  if (last() === ' ') {
    out.pop();
    map.pop();
  }
  return { text: out.join(''), map };
}

export const normalizeText = (s: string) => normalize(s.replace(PAGE_MARK, ' ')).text;

// ---------- Algospeak ----------

/** Qué letra puede representar cada símbolo dentro de una palabra censurada. */
const ALGO: Record<string, string> = {
  '4': 'a4',
  '@': 'a@',
  '3': 'e3',
  '€': 'e€',
  '!': 'il!',
  '1': 'il1',
  '0': 'o0',
  '5': 's5',
  $: 's$',
  '7': 't7',
  v: 'uv',
};
const isWordChar = (c: string | undefined) => !!c && (/[a-z0-9]/.test(c) || c in ALGO);
const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Expresión regular que acepta la versión sin censura: "ST4.B.S" → s t [a4] (?:…)? b (?:…)? s.
 * Un punto, guion, asterisco o guion bajo dentro de una palabra puede ocupar hasta 2 letras ("k-ll" → kill).
 */
export function algospeakPattern(normalizedLine: string): RegExp {
  let src = '';
  const s = normalizedLine;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const inside = isWordChar(s[i - 1]) && isWordChar(s[i + 1]);
    // Pegado a una letra o a un separador de censura: "f.v.k", "d€@d", "k!ss"
    const inWord = /[a-z0-9.\-*_]/.test(s[i - 1] ?? '') || /[a-z0-9.\-*_]/.test(s[i + 1] ?? '');
    if ('.-*_'.includes(c) && inside) src += '(?:[-.]|[a-z]{0,2})';
    else if (c in ALGO && (/[a-z]/.test(c) || inWord)) src += `[${escape(ALGO[c])}]`;
    else src += escape(c);
  }
  return new RegExp(src);
}

/** Quita el algospeak para mostrarlo ("pr3.gnant" → "pregnant"); solo es orientativo, la búsqueda usa el patrón. */
export function plainAlgospeak(line: string): string {
  return line
    .replace(/(?<=[a-z])4|4(?=[a-z])|@(?=[a-z])/gi, 'a')
    .replace(/(?<=[a-z])3|3(?=[a-z])|€/gi, 'e')
    .replace(/(?<=[a-z])!(?=[a-z])/gi, 'i')
    .replace(/(?<=[a-z])0|0(?=[a-z])/gi, 'o')
    .replace(/(?<=[a-z])\$|\$(?=[a-z])/gi, 's')
    .replace(/([a-z])[.*_]+(?=[a-z])/gi, '$1');
}

/** Las líneas de diálogo entre comillas dobles (rectas o tipográficas). */
export function dialogueLines(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/["“”„]([^"“”„\n]+)["“”„]/g)) {
    const inner = m[1].trim();
    if (inner) out.push(inner);
  }
  return out;
}

/** Sin puntuación ni espacios al principio o al final: una línea del cuerpo puede cortar donde el libro pone coma. */
const trimEdges = (s: string) => s.replace(/^[\s,.;:!?\-'"]+|[\s,.;:!?\-'"]+$/g, '');

// ---------- Búsqueda en un manuscrito ----------

const tokenize = (norm: string) => [...norm.matchAll(/[a-z0-9']+/g)].map((m) => ({ w: m[0], at: m.index! }));

function dice(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const counts = new Map<string, number>();
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
  let common = 0;
  for (const w of b) {
    const n = counts.get(w) ?? 0;
    if (n > 0) {
      common++;
      counts.set(w, n - 1);
    }
  }
  return (2 * common) / (a.length + b.length);
}

const MAX_FRAGMENT_CHARS = 4000;
const MIN_SIMILARITY = 0.3;

export interface Matcher {
  /** Posición en el original donde está la cita, o -1 */
  indexOf(quote: string): number;
  checkQuote(quote: string): QuoteCheck;
  checkBody(body: string): BodyLineCheck[];
  closest(quote: string): ClosestFragment | null;
}

/** Prepara el manuscrito una vez (texto normalizado e índice de trigramas) para validar muchas citas. */
export function createMatcher(original: string, structure: BookStructure): Matcher {
  const norm = normalize(original);
  let tokens: { w: string; at: number }[] | null = null;
  let trigrams: Map<string, number[]> | null = null;

  const toOriginal = (normStart: number, normEnd: number) => ({
    start: norm.map[normStart],
    end: (norm.map[Math.max(normStart, normEnd - 1)] ?? original.length - 1) + 1,
  });

  function index() {
    if (!tokens) {
      tokens = tokenize(norm.text);
      trigrams = new Map();
      for (let i = 0; i + 2 < tokens.length; i++) {
        const key = `${tokens[i].w} ${tokens[i + 1].w} ${tokens[i + 2].w}`;
        const list = trigrams.get(key);
        if (list) list.push(i);
        else trigrams.set(key, [i]);
      }
    }
    return { tokens, trigrams: trigrams! };
  }

  function closest(quote: string): ClosestFragment | null {
    const q = tokenize(normalizeText(quote)).map((t) => t.w);
    if (!q.length) return null;
    const { tokens, trigrams } = index();
    // Cada trigrama de la cita "vota" por dónde empezaría en el manuscrito
    const votes = new Map<number, number>();
    for (let i = 0; i + 2 < q.length; i++) {
      for (const p of trigrams.get(`${q[i]} ${q[i + 1]} ${q[i + 2]}`) ?? []) {
        const start = p - i;
        votes.set(start, (votes.get(start) ?? 0) + 1);
      }
    }
    if (!votes.size && q.length < 3) {
      tokens.forEach((t, i) => t.w === q[0] && votes.set(i, 1));
    }
    let best: { start: number; sim: number } | null = null;
    for (const [start] of [...votes].sort((a, b) => b[1] - a[1]).slice(0, 5)) {
      const from = Math.max(0, start);
      const window = tokens.slice(from, from + q.length).map((t) => t.w);
      const sim = dice(q, window);
      if (!best || sim > best.sim) best = { start: from, sim };
    }
    if (!best || best.sim < MIN_SIMILARITY) return null;
    const first = tokens[best.start];
    const last = tokens[Math.min(tokens.length - 1, best.start + q.length - 1)];
    const { start, end } = toOriginal(first.at, last.at + last.w.length);
    const where = locate(structure, start);
    const text = original.slice(start, Math.min(end, start + MAX_FRAGMENT_CHARS));
    return { text, similarity: Math.round(best.sim * 100) / 100, chapter: where.chapter, page: where.page };
  }

  function indexOf(quote: string): number {
    const q = normalizeText(quote);
    if (!q) return -1;
    const at = norm.text.indexOf(q);
    return at === -1 ? -1 : norm.map[at];
  }

  function checkQuote(quote: string): QuoteCheck {
    const at = indexOf(quote);
    if (at !== -1) return { ok: true, note: null, closest: null, ...locate(structure, at) };
    const paragraphs = quote.split('\n').filter((p) => trimEdges(normalizeText(p)).length > 0);
    let note: string | null = null;
    if (!normalizeText(quote)) note = 'La cita está vacía.';
    else if (paragraphs.length > 1) {
      const missing = paragraphs.filter((p) => indexOf(p) === -1);
      note = missing.length
        ? `${paragraphs.length - missing.length} de ${paragraphs.length} párrafos coinciden. No coincide: «${missing[0].trim().slice(0, 140)}»`
        : `Los ${paragraphs.length} párrafos existen en el manuscrito, pero no están seguidos: el pasaje une partes separadas.`;
    }
    return { ok: false, note, closest: closest(quote), chapter: null, page: null };
  }

  function checkBody(body: string): BodyLineCheck[] {
    return dialogueLines(body).map((line) => {
      const q = trimEdges(normalizeText(line));
      const plain = plainAlgospeak(line);
      const changed = plain !== line ? plain : null;
      if (!q) return { text: line, plain: changed, ok: true, closest: null };
      let ok = norm.text.includes(q);
      // Si no está tal cual, se busca aceptando la versión sin censura (pr3.gnant → pregnant)
      if (!ok) ok = algospeakPattern(q).test(norm.text);
      return { text: line, plain: changed, ok, closest: ok ? null : closest(changed ?? line) };
    });
  }

  return { indexOf, checkQuote, checkBody, closest };
}
