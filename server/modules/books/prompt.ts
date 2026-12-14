import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { BookStructure } from '../../../shared/books.js';
import type { PatternLibraryData } from '../../../shared/patterns.js';
import type { Candidate } from './schema.js';
import { normalizeText } from './textMatch.js';

// Rellena prompts/03_pasajes.md (pasada 1, por bloques de capítulos) y prompts/04_hooks.md (pasada 2).

const PASSAGES_PROMPT = path.resolve(process.cwd(), 'prompts/03_pasajes.md');
const HOOKS_PROMPT = path.resolve(process.cwd(), 'prompts/04_hooks.md');

/** Palabras por bloque de la pasada 1 (≈16K tokens: Haiku lee con atención y se mantiene en el tramo barato). */
export const WORDS_PER_CHUNK = 12_000;
/** Candidatos que se envían a la pasada 2 (los de más potencial). */
export const MAX_CANDIDATES = 60;
export const AUTO_MIN_PASSAGES = 5;
export const AUTO_MAX_PASSAGES = 15;

/** Reemplaza todas las {variables} en una sola pasada: el texto insertado (un hook con "$&" o "{texto}") queda intacto. */
export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{([a-z_]+)\}/g, (all, key: string) => (Object.hasOwn(vars, key) ? vars[key] : all));
}

export interface Chunk {
  /** "1–5", "7 (parte 2/3)" */
  range: string;
  start: number;
  end: number;
}

const countWords = (s: string) => s.match(/\S+/g)?.length ?? 0;

/** Divide un capítulo demasiado largo en partes: corta en el primer salto de línea tras el límite (o entre palabras). */
function splitChapter(text: string, title: string, start: number, end: number): Chunk[] {
  const cuts: number[] = [start];
  let words = 0;
  const word = /\S+/g;
  word.lastIndex = start;
  for (let m = word.exec(text); m && m.index < end; m = word.exec(text)) {
    if (++words <= WORDS_PER_CHUNK) continue;
    const newline = text.indexOf('\n', m.index);
    const cut = newline !== -1 && newline < Math.min(end, m.index + 2000) ? newline + 1 : m.index;
    if (end - cut < 50) break;
    cuts.push(cut);
    word.lastIndex = cut;
    words = 0;
  }
  cuts.push(end);
  const parts = cuts.slice(0, -1).map((s, i) => ({ start: s, end: cuts[i + 1] })).filter((p) => p.end > p.start);
  return parts.map((p, i) => ({ ...p, range: parts.length > 1 ? `${title} (parte ${i + 1}/${parts.length})` : title }));
}

/** Bloques de capítulos enteros de hasta WORDS_PER_CHUNK palabras (lo anterior al primer capítulo, índice y portada, no entra). */
export function chunkManuscript(text: string, structure: BookStructure): Chunk[] {
  const chapters = structure.chapters.length
    ? structure.chapters
    : [{ title: 'Texto completo', start: 0, end: text.length }];
  const chunks: Chunk[] = [];
  let group: typeof chapters = [];
  let words = 0;
  const flush = () => {
    if (!group.length) return;
    const first = group[0].title;
    const last = group[group.length - 1].title;
    chunks.push({ range: first === last ? first : `${first}–${last}`, start: group[0].start, end: group[group.length - 1].end });
    group = [];
    words = 0;
  };
  for (const c of chapters) {
    const w = countWords(text.slice(c.start, c.end));
    if (w > WORDS_PER_CHUNK) {
      flush();
      chunks.push(...splitChapter(text, c.title, c.start, c.end));
      continue;
    }
    if (words + w > WORDS_PER_CHUNK) flush();
    group.push(c);
    words += w;
  }
  flush();
  return chunks;
}

/** El texto del bloque con una marca "[p. N]" donde empieza cada página. */
export function chunkText(text: string, structure: BookStructure, chunk: Chunk): string {
  let out = '';
  let pos = chunk.start;
  const first = [...structure.pages].reverse().find((p) => p.start <= chunk.start);
  if (first) out += `[p. ${first.n}] `;
  for (const p of structure.pages) {
    if (p.start <= chunk.start || p.start >= chunk.end) continue;
    out += `${text.slice(pos, p.start)}[p. ${p.n}] `;
    pos = p.start;
  }
  return out + text.slice(pos, chunk.end);
}

/** Tropes de la biblioteca (los más citados primero) para orientar la pasada 1. */
export function libraryTropes(lib: PatternLibraryData | null): string {
  const counts = new Map<string, number>();
  for (const p of lib?.patrones ?? []) for (const t of p.tropes_asociados) counts.set(t, (counts.get(t) ?? 0) + 1);
  const tropes = [...counts].sort((a, b) => b[1] - a[1]).map(([t]) => t).slice(0, 30);
  return tropes.length ? tropes.join(', ') : 'los tropes de romance más populares en BookTok';
}

export function renderPassagesPrompt(
  chunkBody: string,
  range: string,
  tropes: string,
  template = readFileSync(PASSAGES_PROMPT, 'utf8'),
): string {
  return fill(template, { tropes_biblioteca: tropes, rango: range, texto: chunkBody });
}

export interface NumberedCandidate extends Candidate {
  id: string;
}

/** Los mejores candidatos, sin repetidos (mismo pasaje encontrado en dos bloques), con id C1, C2… */
export function pickCandidates(candidates: Candidate[], max = MAX_CANDIDATES): NumberedCandidate[] {
  const seen = new Set<string>();
  const unique = candidates.filter((c) => {
    const key = normalizeText(c.pasaje_completo).slice(0, 200);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique
    .map((c, i) => ({ c, i }))
    .sort((a, b) => b.c.potencial_preliminar - a.c.potencial_preliminar || a.i - b.i)
    .slice(0, max)
    .map(({ c }, i) => ({ id: `C${i + 1}`, ...c }));
}

export interface HooksPromptInput {
  candidates: NumberedCandidate[];
  library: PatternLibraryData | null;
  styleGuide: string | null;
  nPasajes: number | null;
  nVariaciones: number;
  idioma: string;
  spoilers: boolean;
}

export function renderHooksPrompt(input: HooksPromptInput, template = readFileSync(HOOKS_PROMPT, 'utf8')): string {
  const candidates = input.candidates.map((c) => ({
    id: c.id,
    capitulo: c.capitulo,
    paginas: c.pagina_inicio === c.pagina_fin || !c.pagina_fin ? c.pagina_inicio : `${c.pagina_inicio}–${c.pagina_fin}`,
    pasaje_completo: c.pasaje_completo,
    frase_clave: c.frase_clave,
    resumen_escena: c.resumen_escena,
    tropes: c.tropes,
    es_spoiler_final: c.es_spoiler_final,
    potencial_preliminar: c.potencial_preliminar,
  }));
  return fill(template, {
    json_biblioteca: input.library ? JSON.stringify(input.library, null, 1) : '(sin biblioteca)',
    guia_estilo: input.styleGuide ?? '(No hay guía de estilo en uso: escribe en el tono habitual de BookTok.)',
    json_candidatos: JSON.stringify(candidates, null, 1),
    n_pasajes:
      input.nPasajes == null
        ? `entre ${AUTO_MIN_PASSAGES} y ${AUTO_MAX_PASSAGES}; decide tú cuántos valen de verdad la pena (no rellenes con pasajes flojos)`
        : `${input.nPasajes} (o menos si no hay suficientes candidatos buenos)`,
    n_variaciones: String(input.nVariaciones),
    idioma: input.idioma,
    spoilers_permitidos: input.spoilers ? 'sí' : 'no',
  });
}

/** Estimación gruesa (≈3.5 caracteres por token). */
export const estimateTokens = (s: string) => Math.ceil(s.length / 3.5);
