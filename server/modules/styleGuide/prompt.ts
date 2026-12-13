import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { StyleGuideData } from '../../../shared/styleGuide.js';
import type { PdfPart } from './pdf.js';

// Rellena prompts/06_guia_estilo.md ({conversacion}, {manuscrito_opcional}) y prompts/06b_guia_combinar.md.

const GUIDE_PROMPT = path.resolve(process.cwd(), 'prompts/06_guia_estilo.md');
const MERGE_PROMPT = path.resolve(process.cwd(), 'prompts/06b_guia_combinar.md');

/** Texto pegado o exportado: por encima de esto se divide en partes (~430K tokens, deja sitio al manuscrito). */
export const TEXT_CHARS_PER_PART = 1_500_000;
/** Manuscrito de contexto: se recorta a esto (~230K tokens) para no llenar el contexto en cada parte. */
export const MANUSCRIPT_MAX_CHARS = 800_000;

/** Una parte de la conversación: texto, o páginas de PDF que van como documentos. */
export type ConversationPart = { kind: 'texto'; text: string } | { kind: 'pdf'; pdf: PdfPart };

export interface ManuscriptContext {
  title: string;
  text: string;
}

/** Divide un texto muy largo en partes consecutivas, cortando en saltos de línea (nunca a mitad de un mensaje si se puede). */
export function splitText(text: string, maxChars = TEXT_CHARS_PER_PART): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('\n\n', maxChars);
    if (cut < maxChars * 0.5) cut = rest.lastIndexOf('\n', maxChars);
    if (cut < maxChars * 0.5) cut = maxChars;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

// Reemplazo con función y en una sola pasada: "$&", "$'" o "$$" dentro del texto no se interpretan,
// y un "{algo}" que venga dentro de la conversación no se vuelve a rellenar
const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(values, k) ? values[k] : m));

function pdfLabel(pdf: PdfPart, partIndex: number, totalParts: number): string {
  const files = pdf.segments
    .map((s) => (s.fromPage === 1 && s.toPage === s.totalPages ? `"${s.name}"` : `"${s.name}" (páginas ${s.fromPage}–${s.toPage} de ${s.totalPages})`))
    .join(', ');
  return (
    `La conversación está en los PDF adjuntos, en orden: ${files}. ` +
    'Son transcripciones con capturas de pantalla: lee también el texto de las capturas (hooks, comentarios, reacciones).' +
    (totalParts > 1 ? ` Esta es la parte ${partIndex + 1} de ${totalParts} de la misma conversación; extrae la guía solo de esta parte.` : '')
  );
}

export function manuscriptBlock(m: ManuscriptContext | null): string {
  if (!m) return '';
  const recortado = m.text.length > MANUSCRIPT_MAX_CHARS;
  const text = recortado ? m.text.slice(0, MANUSCRIPT_MAX_CHARS) : m.text;
  return (
    `\nManuscrito del libro del que habla la conversación ("${m.title}"), solo como contexto para entender a qué escenas y personajes se refiere. ` +
    `No saques reglas del manuscrito: las reglas salen solo de la conversación.${recortado ? ' (Manuscrito recortado por largo.)' : ''}\n` +
    `<manuscrito>${text}</manuscrito>\n`
  );
}

export function renderGuidePrompt(
  part: ConversationPart,
  opts: { partIndex?: number; totalParts?: number; manuscript?: ManuscriptContext | null; template?: string } = {},
): string {
  const template = opts.template ?? readFileSync(GUIDE_PROMPT, 'utf8');
  const i = opts.partIndex ?? 0;
  const n = opts.totalParts ?? 1;
  const conversacion =
    part.kind === 'pdf'
      ? pdfLabel(part.pdf, i, n)
      : n > 1
        ? `[Parte ${i + 1} de ${n} de la misma conversación; extrae la guía solo de esta parte]\n${part.text}`
        : part.text;
  return fill(template, { conversacion, manuscrito_opcional: manuscriptBlock(opts.manuscript ?? null) });
}

export function renderMergePrompt(partials: StyleGuideData[], template = readFileSync(MERGE_PROMPT, 'utf8')): string {
  const json = JSON.stringify(
    partials.map((g, i) => ({ parte: i + 1, guia: g })),
    null,
    1,
  );
  return fill(template, { n_partes: String(partials.length), json_guias: json });
}

/** Estimación gruesa (≈3.5 caracteres por token; PDF ≈ 4.500 por página con su imagen). */
export const estimateTokens = (chars: number, pdfPages = 0) => Math.ceil(chars / 3.5) + pdfPages * 4500;
