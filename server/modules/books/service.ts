import type { Book, Prisma } from '@prisma/client';
import { z } from 'zod';
import type {
  AnalysisChecks,
  AnalysisDetail,
  AnalysisProgress,
  AnalysisSummary,
  BookAnalysisParams,
  BookFormat,
  BookStructure,
  BookSummary,
  HookResult,
  NewAnalysisOptions,
  PassageChecks,
  PassageResult,
  ProofItem,
  StepKey,
} from '../../../shared/books.js';
import type { AnalysisReview, HookReview } from '../../../shared/review.js';
import { createLiveReviewGenerator, createMockReviewGenerator, type ReviewGenerator } from '../review/generator.js';
import { prisma, withDbRetry } from '../../db.js';
import { env, isMock } from '../../env.js';
import { kick, registerJob } from '../../queue/queue.js';
import { getPatternGenerator, createLibrary } from '../patterns/service.js';
import { MIN_VIDEOS, ReferenceFilters, selectReferenceVideos } from '../patterns/selection.js';
import { getActiveStyleGuide } from '../styleGuide/service.js';
import { extractManuscript, ManuscriptError } from './extract.js';
import { createLiveBookGenerator, createMockBookGenerator, type BookGenerator } from './generator.js';
import { BOOK_ANALYSIS_JOB, initialProgress, runBookAnalysisJob } from './job.js';
import { AUTO_MAX_PASSAGES } from './prompt.js';
import { MAX_VARIATIONS, MIN_VARIATIONS } from './validate.js';
import { finalSummary } from '../improve/final.js';

// Libros (manuscrito subido una vez, reutilizable) y análisis de libro (pasajes → hooks), con su cola.

export const MAX_MANUSCRIPT_MB = 60;

let generator: BookGenerator | null = null;

/** mock: fixtures/hooks · live: Claude Haiku (pasada 1) y Sonnet (pasada 2), fase 10. */
export function getBookGenerator(): BookGenerator {
  generator ??= isMock ? createMockBookGenerator() : createLiveBookGenerator({ apiKey: env.ANTHROPIC_API_KEY! });
  return generator;
}

let reviewGenerator: ReviewGenerator | null | undefined;

/** mock: fixtures/supervisor · live: Gemini Flash (fase 10). null = modo live sin GEMINI_API_KEY (sin revisión). */
export function getReviewGenerator(): ReviewGenerator | null {
  if (reviewGenerator === undefined) {
    reviewGenerator = isMock
      ? createMockReviewGenerator()
      : env.GEMINI_API_KEY
        ? createLiveReviewGenerator({ apiKey: env.GEMINI_API_KEY })
        : null;
  }
  return reviewGenerator;
}

registerJob(BOOK_ANALYSIS_JOB, (payload: { analysisId: string }, job) =>
  runBookAnalysisJob(payload, job, {
    generator: getBookGenerator(),
    patternGenerator: getPatternGenerator(),
    reviewGenerator: getReviewGenerator(),
  }),
);

/** Error con mensaje para mostrar al usuario (respuesta 400). */
export class BookRequestError extends Error {}

// ---------- Libros ----------

function toBookSummary(b: Pick<Book, 'id' | 'title' | 'author' | 'fileName' | 'sourceFormat' | 'structure' | 'createdAt'>): BookSummary {
  const s = b.structure as unknown as BookStructure;
  return {
    id: b.id,
    title: b.title,
    author: b.author,
    fileName: b.fileName,
    format: b.sourceFormat as BookFormat,
    chapters: s.chapters.length,
    pages: s.pages.length,
    pagesEstimated: s.pagesEstimated,
    words: s.words,
    createdAt: b.createdAt.toISOString(),
  };
}

const BOOK_SUMMARY = { id: true, title: true, author: true, fileName: true, sourceFormat: true, structure: true, createdAt: true } as const;

const UploadBook = z.object({
  fileName: z.string().trim().min(1).max(300),
  dataBase64: z.string().min(1, 'Falta el archivo.'),
  title: z.string().trim().max(300).optional(),
  author: z.string().trim().max(200).optional(),
});

/** "OceanofPDF.com_Mafia_King_-_L_Steele.doc" → "Mafia King - L Steele" (se puede corregir al subir). */
export function titleFromFileName(fileName: string): string {
  return (
    fileName
      .replace(/\.(pdf|docx?|txt)$/i, '')
      .replace(/^[a-z0-9-]+\.(com|net|org)[_ -]+/i, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'Manuscrito'
  );
}

/** Extrae el texto (en memoria) y lo guarda; el archivo se descarta. */
export async function uploadBook(raw: unknown): Promise<BookSummary> {
  const parsed = UploadBook.safeParse(raw);
  if (!parsed.success) throw new BookRequestError(parsed.error.issues[0]?.message ?? 'Datos inválidos.');
  const { fileName, dataBase64, title, author } = parsed.data;
  let bytes: Buffer | null = Buffer.from(dataBase64, 'base64');
  if (bytes.length > MAX_MANUSCRIPT_MB * 1024 * 1024) throw new BookRequestError(`El archivo pasa de ${MAX_MANUSCRIPT_MB} MB.`);
  let extracted;
  try {
    extracted = await extractManuscript(fileName, bytes);
  } catch (err) {
    if (err instanceof ManuscriptError) throw new BookRequestError(err.message);
    throw err;
  } finally {
    bytes = null; // el archivo no se guarda en ningún lado
  }
  const book = await withDbRetry(() =>
    prisma.book.create({
      data: {
        title: title || titleFromFileName(fileName),
        author: author || null,
        fileName,
        manuscriptText: extracted.text,
        structure: extracted.structure as unknown as Prisma.InputJsonValue,
        sourceFormat: extracted.format,
      },
      select: BOOK_SUMMARY,
    }),
  );
  return toBookSummary(book);
}

export async function listBooks(): Promise<BookSummary[]> {
  const rows = await withDbRetry(() => prisma.book.findMany({ select: BOOK_SUMMARY, orderBy: { createdAt: 'desc' }, take: 200 }));
  return rows.map(toBookSummary);
}

// ---------- Análisis ----------

const CreateAnalysis = z.object({
  bookId: z.string().min(1, 'Elige o sube un manuscrito.'),
  libraryId: z.string().min(1).nullish(),
  newLibraryFilters: ReferenceFilters.nullish(),
  nPasajes: z.coerce
    .number()
    .int('los pasajes deben ser un número entero')
    .min(1, 'al menos 1 pasaje')
    .max(AUTO_MAX_PASSAGES, `máximo ${AUTO_MAX_PASSAGES} pasajes`)
    .nullish(),
  nVariaciones: z.coerce
    .number()
    .int('las variaciones deben ser un número entero')
    .min(MIN_VARIATIONS, `las variaciones van de ${MIN_VARIATIONS} a ${MAX_VARIATIONS}`)
    .max(MAX_VARIATIONS, `las variaciones van de ${MIN_VARIATIONS} a ${MAX_VARIATIONS}`)
    .default(4),
  idioma: z.string().trim().min(1, 'falta el idioma').max(40).default('inglés'),
  spoilers: z.boolean().default(false),
});

async function latestReadyLibrary() {
  return withDbRetry(() =>
    prisma.patternLibrary.findFirst({ where: { analysisId: null, status: 'LISTO' }, orderBy: { version: 'desc' } }),
  );
}

export async function createAnalysis(raw: unknown): Promise<AnalysisSummary> {
  const parsed = CreateAnalysis.safeParse(raw);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new BookRequestError(`Parámetros inválidos: ${i?.message ?? ''}`);
  }
  const p = parsed.data;
  const book = await withDbRetry(() => prisma.book.findUnique({ where: { id: p.bookId }, select: { id: true } }));
  if (!book) throw new BookRequestError('Ese manuscrito no existe.');

  const newLibrary = p.newLibraryFilters ?? null;
  let libraryId: string | null = null;
  if (newLibrary) {
    const { videos } = await selectReferenceVideos(newLibrary);
    if (videos.length < MIN_VIDEOS) {
      throw new BookRequestError(`Con esos filtros hay ${videos.length} videos con análisis listo; se necesitan al menos ${MIN_VIDEOS}.`);
    }
  } else {
    const lib = p.libraryId
      ? await withDbRetry(() => prisma.patternLibrary.findUnique({ where: { id: p.libraryId! } }))
      : await latestReadyLibrary();
    if (!lib) {
      throw new BookRequestError(
        p.libraryId ? 'Esa biblioteca no existe.' : 'No hay ninguna biblioteca de patrones lista: genera una en Biblioteca o elige "Nueva".',
      );
    }
    if (lib.status !== 'LISTO') throw new BookRequestError(`La biblioteca v${lib.version} no está lista.`);
    libraryId = lib.id;
  }

  const params: BookAnalysisParams = {
    newLibraryFilters: newLibrary,
    libraryId,
    nPasajes: p.nPasajes ?? null,
    nVariaciones: p.nVariaciones,
    idioma: p.idioma,
    spoilers: p.spoilers,
  };
  const g = getBookGenerator();
  const analysis = await withDbRetry(() =>
    prisma.bookAnalysis.create({
      data: {
        bookId: book.id,
        params: params as unknown as Prisma.InputJsonValue,
        libraryId,
        method: g.method,
        phase: 'extraccion',
        progress: initialProgress(!!newLibrary) as unknown as Prisma.InputJsonValue,
      },
    }),
  );
  if (newLibrary) {
    // La versión nueva queda ligada al análisis y se genera dentro de su trabajo
    const lib = await createLibrary({ filters: newLibrary, analysisId: analysis.id, enqueue: false });
    await withDbRetry(() => prisma.bookAnalysis.update({ where: { id: analysis.id }, data: { libraryId: lib.id } }));
  }
  await withDbRetry(() =>
    prisma.job.create({ data: { type: BOOK_ANALYSIS_JOB, payload: { analysisId: analysis.id }, maxAttempts: 3 } }),
  );
  kick();
  return (await getAnalysisSummary(analysis.id))!;
}

const SUMMARY_INCLUDE = {
  book: { select: { id: true, title: true } },
  library: { select: { id: true, version: true } },
} as const;
type SummaryRow = Prisma.BookAnalysisGetPayload<{ include: typeof SUMMARY_INCLUDE }>;

/** Los análisis anteriores a la fase 7 no tienen el paso "supervision": se muestra como omitido. */
function withAllSteps(p: AnalysisProgress | null): AnalysisProgress {
  if (!p) return initialProgress(false);
  return { ...p, steps: { ...p.steps, supervision: p.steps.supervision ?? 'omitido' } };
}

function toSummary(a: SummaryRow): AnalysisSummary {
  return {
    id: a.id,
    book: a.book,
    status: a.status,
    phase: (a.phase as StepKey | null) ?? null,
    progress: withAllSteps(a.progress as unknown as AnalysisProgress | null),
    params: a.params as unknown as BookAnalysisParams,
    library: a.library,
    styleGuide: !!a.styleGuideId,
    mock: a.method === 'mock_fixtures',
    checks: a.checks as unknown as AnalysisChecks | null,
    review: (a.review as unknown as AnalysisReview | null) ?? null,
    error: a.error,
    createdAt: a.createdAt.toISOString(),
    finishedAt: a.finishedAt?.toISOString() ?? null,
  };
}

function toHookReview(
  r: { score: number; proofValid: boolean; faithful: boolean; followsGuide: boolean; notes: string; bestOption: number | null } | undefined,
  nVariations: number,
): HookReview | null {
  if (!r) return null;
  const best = r.bestOption;
  return {
    score: r.score,
    proofValid: r.proofValid,
    faithful: r.faithful,
    followsGuide: r.followsGuide,
    notes: r.notes,
    bestOption: best !== null && best >= 0 && best <= nVariations ? best : null,
  };
}

async function getAnalysisSummary(id: string) {
  const a = await withDbRetry(() => prisma.bookAnalysis.findUnique({ where: { id }, include: SUMMARY_INCLUDE }));
  return a ? toSummary(a) : null;
}

export async function listAnalyses(): Promise<AnalysisSummary[]> {
  const rows = await withDbRetry(() =>
    prisma.bookAnalysis.findMany({ include: SUMMARY_INCLUDE, orderBy: { createdAt: 'desc' }, take: 100 }),
  );
  return rows.map(toSummary);
}

export async function getAnalysis(id: string): Promise<AnalysisDetail | null> {
  const a = await withDbRetry(() =>
    prisma.bookAnalysis.findUnique({
      where: { id },
      include: {
        ...SUMMARY_INCLUDE,
        passages: {
          orderBy: { rank: 'asc' },
          include: {
            hooks: {
              orderBy: { hookKey: 'asc' },
              include: {
                variations: { orderBy: { position: 'asc' } },
                // La revisión de Gemini de este análisis (las de versiones guardadas llegan en la fase 8)
                reviews: { where: { versionId: null }, orderBy: { createdAt: 'desc' }, take: 1 },
                // Para la versión FINAL (fase 8) y su etiqueta ("Chat 3")
                versions: { select: { id: true, origin: true, position: true, text: true, body: true, isFinal: true, createdAt: true } },
              },
            },
          },
        },
      },
    }),
  );
  if (!a) return null;
  const passages = a.passages.map((p): PassageResult => {
    const hooks = p.hooks.map(
      (h): HookResult => ({
        id: h.id,
        hookKey: h.hookKey,
        angulo: h.angle,
        tipo_hook: h.hookType,
        hook: h.text,
        variaciones: h.variations.map((v) => v.text),
        why: h.why,
        proof: h.proof as unknown as ProofItem[],
        proofOk: h.proofVerified,
        formato_sugerido: h.suggestedFormat,
        review: toHookReview(h.reviews[0], h.variations.length),
        final: finalSummary(h.versions, h, p.body),
      }),
    );
    const checks = p.checks as unknown as PassageChecks;
    return {
      id: p.id,
      rank: p.rank,
      titulo: p.title,
      capitulo: p.chapter,
      paginas: p.pages,
      pasaje_completo: p.fullText,
      frase_para_pantalla: p.screenQuote,
      cuerpo: p.body,
      resumen_escena: p.sceneSummary,
      tropes: p.tropes,
      riesgo: p.risk,
      es_spoiler_final: p.finalSpoiler,
      hooks,
      checks,
      ok:
        p.fullTextVerified &&
        p.screenQuoteVerified &&
        p.bodyVerified &&
        !checks.estructura.length &&
        hooks.every((h) => h.proofOk),
    };
  });
  return { ...toSummary(a), passages };
}

export async function newAnalysisOptions(): Promise<NewAnalysisOptions> {
  const [books, libraries, guide] = await Promise.all([
    listBooks(),
    withDbRetry(() =>
      prisma.patternLibrary.findMany({
        where: { analysisId: null, status: 'LISTO' },
        orderBy: { version: 'desc' },
        take: 50,
        select: { id: true, version: true, videoIds: true, data: true, createdAt: true, method: true },
      }),
    ),
    getActiveStyleGuide(),
  ]);
  return {
    aiMode: env.AI_MODE,
    books,
    libraries: libraries.map((l) => ({
      id: l.id,
      version: l.version,
      videos: l.videoIds.length,
      patrones: (l.data as { patrones?: unknown[] } | null)?.patrones?.length ?? null,
      createdAt: l.createdAt.toISOString(),
      mock: l.method === 'mock_fixtures',
    })),
    styleGuide: !!guide,
    limits: {
      maxUploadMb: MAX_MANUSCRIPT_MB,
      minPasajes: 1,
      maxPasajes: AUTO_MAX_PASSAGES,
      minVariaciones: MIN_VARIATIONS,
      maxVariaciones: MAX_VARIATIONS,
    },
  };
}

export { recoverInterruptedBookAnalyses } from './job.js';
