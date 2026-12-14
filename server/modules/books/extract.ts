import WordExtractor from 'word-extractor';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import type { BookChapter, BookFormat, BookPage, BookStructure } from '../../../shared/books.js';

// Extrae el texto del manuscrito (PDF, DOCX o DOC de Word antiguo) conservando capítulos y páginas.
// El archivo se procesa en memoria y no se guarda: solo queda el texto y su estructura.

/** Word no tiene páginas: se estima una cada 300 palabras (página típica de novela en papel). */
export const WORDS_PER_PAGE = 300;

/** Un encabezado seguido de menos texto que esto antes del siguiente es una entrada del índice, no un capítulo. */
const MIN_CHAPTER_CHARS = 400;

export class ManuscriptError extends Error {}

export interface ExtractedManuscript {
  text: string;
  structure: BookStructure;
  format: BookFormat;
}

export function detectFormat(fileName: string, bytes: Uint8Array): BookFormat {
  const head = Buffer.from(bytes.subarray(0, 8));
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  // DOCX es un ZIP; DOC (Word 97–2003) es un archivo compuesto OLE
  if (head[0] === 0x50 && head[1] === 0x4b) return 'docx';
  if (head.equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'doc';
  const ext = fileName.toLowerCase().split('.').pop();
  throw new ManuscriptError(
    ext === 'pdf' || ext === 'docx' || ext === 'doc'
      ? `"${fileName}" no es un ${ext.toUpperCase()} válido o está dañado.`
      : `"${fileName}": el manuscrito tiene que ser PDF, DOCX o DOC.`,
  );
}

/** Saltos de línea uniformes, sin caracteres de control de Word y sin más de una línea en blanco seguida. */
export function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f­﻿]/g, '')
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const HEADING = /^(?:(?:chapter|cap[ií]tulo)\s+([0-9]{1,3}|[a-z]+(?:[- ][a-z]+)?)|([0-9]{1,3})|(prologue|epilogue|pr[oó]logo|ep[ií]logo))\s*$/i;

/** Capítulos: líneas que son solo un encabezado ("Chapter 3", "3", "Prologue"…), descartando las del índice. */
export function detectChapters(text: string): BookChapter[] {
  const found: { title: string; start: number; bodyStart: number }[] = [];
  let pos = 0;
  for (const line of text.split('\n')) {
    const m = line.trim().match(HEADING);
    if (m && line.trim().length <= 40) {
      const title = (m[1] ?? m[2] ?? m[3]).trim();
      found.push({ title: title[0].toUpperCase() + title.slice(1), start: pos, bodyStart: pos + line.length + 1 });
    }
    pos += line.length + 1;
  }
  const real = found.filter((h, i) => {
    const next = found[i + 1]?.start ?? text.length;
    return text.slice(h.bodyStart, next).trim().length >= MIN_CHAPTER_CHARS;
  });
  return real.map((h, i) => ({ title: h.title, start: h.start, end: real[i + 1]?.start ?? text.length }));
}

/** Páginas estimadas: una cada WORDS_PER_PAGE palabras, empezando en el inicio de una palabra. */
export function estimatePages(text: string): BookPage[] {
  const pages: BookPage[] = [{ n: 1, start: 0 }];
  const word = /\S+/g;
  let count = 0;
  for (let m = word.exec(text); m; m = word.exec(text)) {
    if (count > 0 && count % WORDS_PER_PAGE === 0) pages.push({ n: pages.length + 1, start: m.index });
    count++;
  }
  return pages;
}

const countWords = (text: string) => text.match(/\S+/g)?.length ?? 0;

function structureOf(text: string, pages: BookPage[], pagesEstimated: boolean): BookStructure {
  return { chapters: detectChapters(text), pages, pagesEstimated, words: countWords(text) };
}

async function extractPdf(bytes: Uint8Array): Promise<{ text: string; pages: BookPage[] }> {
  let pageTexts: string[];
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    pageTexts = (await extractText(pdf, { mergePages: false })).text;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ManuscriptError(/password/i.test(msg) ? 'El PDF tiene contraseña; quítasela y vuelve a subirlo.' : 'No se pudo leer el PDF.');
  }
  // Se limpia página por página para conocer dónde empieza cada una en el texto final
  const pages: BookPage[] = [];
  let text = '';
  pageTexts.forEach((raw, i) => {
    const clean = cleanText(raw);
    if (!clean) return;
    if (text) text += '\n\n';
    pages.push({ n: i + 1, start: text.length });
    text += clean;
  });
  return { text, pages };
}

export async function extractManuscript(fileName: string, bytes: Uint8Array): Promise<ExtractedManuscript> {
  const format = detectFormat(fileName, bytes);
  let text: string;
  let pages: BookPage[] | null = null;
  try {
    if (format === 'pdf') {
      ({ text, pages } = await extractPdf(bytes));
    } else if (format === 'docx') {
      text = cleanText((await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value);
    } else {
      text = cleanText((await new WordExtractor().extract(Buffer.from(bytes))).getBody());
    }
  } catch (err) {
    if (err instanceof ManuscriptError) throw err;
    throw new ManuscriptError(`No se pudo leer "${fileName}": el archivo está dañado o no es un ${format.toUpperCase()}.`);
  }
  if (countWords(text) < 1000) {
    throw new ManuscriptError(
      format === 'pdf'
        ? 'El PDF casi no tiene texto (¿es un escaneo sin OCR?). Súbelo en DOCX o en un PDF con texto seleccionable.'
        : 'El archivo casi no tiene texto.',
    );
  }
  const structure = structureOf(text, pages ?? estimatePages(text), pages == null);
  return { text, structure, format };
}

/** Capítulo y página de una posición del texto. */
export function locate(structure: BookStructure, pos: number): { chapter: string | null; page: number | null } {
  const chapter = structure.chapters.find((c) => pos >= c.start && pos < c.end)?.title ?? null;
  let page: number | null = null;
  for (const p of structure.pages) {
    if (p.start > pos) break;
    page = p.n;
  }
  return { chapter, page };
}
