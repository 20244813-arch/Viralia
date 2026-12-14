// Tipos del análisis de libro (manuscrito → pasajes → hooks) compartidos entre el servidor y la web.

import type { ReferenceFiltersInput } from './patterns.js';
import type { AnalysisReview, HookReview } from './review.js';
import type { FinalSummary } from './improve.js';

export type BookFormat = 'pdf' | 'docx' | 'doc';

export interface BookChapter {
  /** "1", "Prologue", "Epilogue"… */
  title: string;
  /** Posición en el texto guardado (manuscriptText) */
  start: number;
  end: number;
}

export interface BookPage {
  n: number;
  start: number;
}

export interface BookStructure {
  chapters: BookChapter[];
  pages: BookPage[];
  /** Word no tiene páginas: se estiman (WORDS_PER_PAGE palabras por página) */
  pagesEstimated: boolean;
  words: number;
}

export interface BookSummary {
  id: string;
  title: string;
  author: string | null;
  fileName: string | null;
  format: BookFormat;
  chapters: number;
  pages: number;
  pagesEstimated: boolean;
  words: number;
  createdAt: string;
}

export interface UploadBookRequest {
  fileName: string;
  /** El archivo en base64 (se procesa en memoria y se descarta) */
  dataBase64: string;
  title?: string;
  author?: string;
}

// ---------- Parámetros del análisis ----------

export interface BookAnalysisParams {
  /** null = usar una biblioteca existente (libraryId); con filtros = generar una versión nueva para este análisis */
  newLibraryFilters: ReferenceFiltersInput | null;
  libraryId: string | null;
  /** null = "auto": Claude decide entre 5 y 15 */
  nPasajes: number | null;
  nVariaciones: number;
  idioma: string;
  spoilers: boolean;
}

export interface CreateBookAnalysisRequest extends Partial<BookAnalysisParams> {
  bookId: string;
}

export type AnalysisStatus = 'PENDIENTE' | 'PROCESANDO' | 'LISTO' | 'ERROR';
export type StepState = 'pendiente' | 'en_curso' | 'listo' | 'error' | 'omitido';
export type StepKey = 'extraccion' | 'biblioteca' | 'pasada1' | 'pasada2' | 'validacion' | 'supervision';

export interface AnalysisProgress {
  steps: Record<StepKey, StepState>;
  /** Pasada 1: bloques de capítulos procesados */
  bloques: { hechos: number; total: number };
  candidatos: number;
}

// ---------- Resultado validado ----------

export interface ClosestFragment {
  text: string;
  /** 0–1 */
  similarity: number;
  chapter: string | null;
  page: number | null;
}

export interface QuoteCheck {
  ok: boolean;
  /** Explicación cuando no coincide (p. ej., "los párrafos existen pero no están seguidos") */
  note: string | null;
  closest: ClosestFragment | null;
  chapter: string | null;
  page: number | null;
}

export interface BodyLineCheck {
  /** La línea entre comillas tal como está en el cuerpo */
  text: string;
  /** La misma línea sin algospeak, si cambió */
  plain: string | null;
  ok: boolean;
  closest: ClosestFragment | null;
}

export interface ProofItem {
  patron: string;
  cuenta: string;
  fuente: string;
  plataforma: string;
  views: number | null;
  url: string;
  hook_original: string;
  conexion: string;
  /** Video encontrado en la base (null si no existe) */
  video_id: string | null;
  valid: boolean;
}

export interface HookResult {
  id: string;
  hookKey: string;
  angulo: string;
  tipo_hook: string;
  hook: string;
  variaciones: string[];
  why: string;
  proof: ProofItem[];
  proofOk: boolean;
  formato_sugerido: string;
  /** Revisión de Gemini (null = sin revisar) */
  review: HookReview | null;
  /** Versión FINAL del pasaje y su envío a Airtable (null = aún no hay) */
  final: FinalSummary | null;
}

export interface PassageChecks {
  pasaje: QuoteCheck;
  frase: QuoteCheck;
  cuerpo: BodyLineCheck[];
  /** Problemas de estructura: sin cuerpo, 0 o varios hooks, variaciones fuera de 3–5 */
  estructura: string[];
  proofInvalidos: number;
}

export interface PassageResult {
  id: string;
  rank: number;
  titulo: string;
  capitulo: string;
  paginas: string | null;
  pasaje_completo: string;
  frase_para_pantalla: string;
  cuerpo: string;
  resumen_escena: string;
  tropes: string[];
  riesgo: string;
  es_spoiler_final: boolean;
  hooks: HookResult[];
  checks: PassageChecks;
  /** Todas las validaciones en OK */
  ok: boolean;
}

export interface AnalysisChecks {
  pasajes: number;
  pasajesOk: number;
  citas: { pasaje: [number, number]; frase: [number, number]; cuerpo: [number, number] };
  proof: [number, number];
  estructuraConProblemas: number;
  /** Pasajes descartados por ser spoiler del final (spoilers desactivados) */
  spoilersDescartados: { rank: number; titulo: string }[];
  /** Pasajes que el modelo devolvió de más (por encima de los pedidos, o de 15 en "auto"): se quedan los de mejor rank */
  sobrantes: number;
}

export interface AnalysisSummary {
  id: string;
  book: { id: string; title: string };
  status: AnalysisStatus;
  phase: StepKey | null;
  progress: AnalysisProgress;
  params: BookAnalysisParams;
  library: { id: string; version: number } | null;
  styleGuide: boolean;
  mock: boolean;
  checks: AnalysisChecks | null;
  /** Revisión de Gemini (null en análisis anteriores a la fase 7) */
  review: AnalysisReview | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AnalysisDetail extends AnalysisSummary {
  passages: PassageResult[];
}

export interface NewAnalysisOptions {
  aiMode: 'mock' | 'live';
  books: BookSummary[];
  libraries: { id: string; version: number; videos: number; patrones: number | null; createdAt: string; mock: boolean }[];
  styleGuide: boolean;
  limits: { maxUploadMb: number; minPasajes: number; maxPasajes: number; minVariaciones: number; maxVariaciones: number };
}
