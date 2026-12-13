import { PDFDocument } from 'pdf-lib';

// Reparte uno o varios PDF (la misma conversación, en el orden elegido) en partes que la API de Claude acepte.
//
// Límites de la API (docs de PDF support, dic. 2026): 128 MB por petición y 600 páginas
// (100 si el contexto es menor de 1M). Cada página cuesta ~1.500–3.000 tokens de texto + hasta 1.568 de imagen,
// así que 600 páginas densas no caben en el contexto de 1M de Claude Sonnet aunque cumplan el límite de páginas.
// Por eso se usa un tope más prudente por parte: 100 páginas (≤ ~450K tokens) y 24 MB (≈ 32 MB en base64),
// que deja espacio para el manuscrito opcional y la respuesta.

export const PDF_PAGES_PER_PART = 100;
export const PDF_BYTES_PER_PART = 24 * 1024 * 1024;
/** Una sola página no se puede dividir: se acepta hasta este tamaño (por debajo de los 128 MB de la API) */
export const PDF_SINGLE_PAGE_MAX_BYTES = 90 * 1024 * 1024;

export interface PdfFileInput {
  name: string;
  bytes: Uint8Array;
}

/** Un trozo de un archivo dentro de una parte (páginas 1-based, inclusivas). */
export interface PdfSegment {
  name: string;
  /** Posición del archivo en el orden elegido (0 = parte 1) */
  fileIndex: number;
  fromPage: number;
  toPage: number;
  totalPages: number;
  bytes: Uint8Array;
}

export interface PdfPart {
  segments: PdfSegment[];
  pages: number;
  bytes: number;
}

export class PdfInputError extends Error {}

interface Loaded {
  name: string;
  original: Uint8Array;
  doc: PDFDocument;
  pages: number;
}

async function load(file: PdfFileInput, index: number): Promise<Loaded> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(file.bytes, { updateMetadata: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/encrypt/i.test(msg)) {
      throw new PdfInputError(`"${file.name}" está protegido con contraseña o cifrado; Claude solo acepta PDF sin contraseña.`);
    }
    console.warn(`[guía] PDF ilegible "${file.name}": ${msg}`);
    throw new PdfInputError(`"${file.name}" no es un PDF válido o está dañado.`);
  }
  const pages = doc.getPageCount();
  if (!pages) throw new PdfInputError(`"${file.name}" no tiene páginas.`);
  return { name: file.name || `parte-${index + 1}.pdf`, original: file.bytes, doc, pages };
}

/** Bytes de las páginas [from, to] de un archivo (el archivo original si se usa completo). */
async function segmentBytes(f: Loaded, from: number, to: number): Promise<Uint8Array> {
  if (from === 1 && to === f.pages) return f.original;
  const out = await PDFDocument.create();
  const copied = await out.copyPages(
    f.doc,
    Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i),
  );
  copied.forEach((p) => out.addPage(p));
  return out.save();
}

type PageRef = { file: number; page: number }; // page 1-based

async function buildPart(files: Loaded[], refs: PageRef[]): Promise<PdfPart> {
  const segments: PdfSegment[] = [];
  let i = 0;
  while (i < refs.length) {
    const file = refs[i].file;
    let j = i;
    while (j + 1 < refs.length && refs[j + 1].file === file && refs[j + 1].page === refs[j].page + 1) j++;
    const f = files[file];
    segments.push({
      name: f.name,
      fileIndex: file,
      fromPage: refs[i].page,
      toPage: refs[j].page,
      totalPages: f.pages,
      bytes: await segmentBytes(f, refs[i].page, refs[j].page),
    });
    i = j + 1;
  }
  return { segments, pages: refs.length, bytes: segments.reduce((n, s) => n + s.bytes.byteLength, 0) };
}

/**
 * Parte los PDF, en el orden dado, en partes de hasta maxPages páginas y maxBytes.
 * Las páginas nunca se reordenan: la parte 1 empieza en la página 1 del primer archivo.
 */
export async function planPdfParts(
  input: PdfFileInput[],
  opts: { maxPages?: number; maxBytes?: number; singlePageMaxBytes?: number } = {},
): Promise<PdfPart[]> {
  if (!input.length) throw new PdfInputError('No se subió ningún PDF.');
  const maxPages = opts.maxPages ?? PDF_PAGES_PER_PART;
  const maxBytes = opts.maxBytes ?? PDF_BYTES_PER_PART;
  const singleMax = opts.singlePageMaxBytes ?? PDF_SINGLE_PAGE_MAX_BYTES;

  const files: Loaded[] = [];
  for (const [i, f] of input.entries()) files.push(await load(f, i));
  const refs: PageRef[] = files.flatMap((f, file) => Array.from({ length: f.pages }, (_, p) => ({ file, page: p + 1 })));

  const parts: PdfPart[] = [];
  const place = async (chunk: PageRef[]): Promise<void> => {
    const part = await buildPart(files, chunk);
    if (part.bytes <= maxBytes) {
      parts.push(part);
      return;
    }
    if (chunk.length === 1) {
      const { name, fromPage } = part.segments[0];
      if (part.bytes > singleMax) {
        throw new PdfInputError(
          `La página ${fromPage} de "${name}" pesa ${(part.bytes / 1024 / 1024).toFixed(0)} MB y no se puede dividir más. Reduce la calidad de las imágenes del PDF.`,
        );
      }
      parts.push(part);
      return;
    }
    // Demasiado pesada: se divide a la mitad (mismo orden)
    const mid = Math.ceil(chunk.length / 2);
    await place(chunk.slice(0, mid));
    await place(chunk.slice(mid));
  };

  for (let i = 0; i < refs.length; i += maxPages) await place(refs.slice(i, i + maxPages));
  return parts;
}
