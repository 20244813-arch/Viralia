import { z } from 'zod';
import type { Prisma, StyleGuide } from '@prisma/client';
import type {
  CreateStyleGuideRequest,
  StyleGuideData,
  StyleGuideDetail,
  StyleGuideOptions,
  StyleGuideState,
  StyleGuideSummary,
  StyleSourceKind,
} from '../../../shared/styleGuide.js';
import { prisma, withDbRetry } from '../../db.js';
import { env, isMock } from '../../env.js';
import type { AnalyzerResponse } from '../analysis/analyzer.js';
import { buildStyleGuide, type BuildGuideOptions } from './build.js';
import {
  createLiveStyleGuideGenerator,
  createMockStyleGuideGenerator,
  type StyleGuideGenerator,
} from './generator.js';
import { PDF_BYTES_PER_PART, PDF_PAGES_PER_PART, PdfInputError, planPdfParts } from './pdf.js';
import { splitText, type ConversationPart, type ManuscriptContext } from './prompt.js';

// Guía de estilo: la conversación de ChatGPT se sube UNA vez y Claude extrae la guía (desde texto, exportación
// de ChatGPT o PDF). Hay una sola guía: subir otra conversación la reemplaza cuando termina bien.
//
// La conversación original NO se guarda: se procesa en memoria y se descarta al terminar (ni en la base,
// ni en disco, ni en la cola de trabajos). Por eso esta generación no usa la cola: si el servidor se reinicia
// a mitad, esa subida queda en ERROR (la guía anterior sigue en uso) y hay que volver a subir la conversación.

export const MAX_UPLOAD_MB = 100;
const MIN_TEXT_CHARS = 50;

/** Error con mensaje para mostrar al usuario (respuesta 400). */
export class StyleGuideRequestError extends Error {}

let generator: StyleGuideGenerator | null = null;
/** mock: fixtures/guia · live: Claude Sonnet (fase 10). */
export function getStyleGuideGenerator(): StyleGuideGenerator {
  generator ??= isMock ? createMockStyleGuideGenerator() : createLiveStyleGuideGenerator({ apiKey: env.ANTHROPIC_API_KEY! });
  return generator;
}

/** Avance de las generaciones en curso (solo en memoria). */
const progress = new Map<string, string>();

// ---------- Consultas ----------

type Row = StyleGuide & { book: { id: string; title: string } | null };
const INCLUDE = { book: { select: { id: true, title: true } } } as const;

function toSummary(g: Row): StyleGuideSummary {
  return {
    id: g.id,
    status: g.status,
    sourceKind: g.sourceKind as StyleSourceKind,
    sourceTitle: g.sourceTitle,
    sourceFiles: g.sourceFiles,
    book: g.book,
    isActive: g.isActive,
    method: g.method,
    model: g.model,
    mock: g.method === 'mock_fixtures',
    parts: g.parts,
    pages: g.pages,
    error: g.error ?? (g.status === 'PROCESANDO' ? (progress.get(g.id) ?? null) : null),
    createdAt: g.createdAt.toISOString(),
    finishedAt: g.finishedAt?.toISOString() ?? null,
  };
}

const toDetail = (g: Row): StyleGuideDetail => ({ ...toSummary(g), data: g.data as StyleGuideData | null });

/** La guía en uso y, si hay, la última subida que se está generando o que falló. */
export async function getStyleGuideState(): Promise<StyleGuideState> {
  const [current, latest] = await withDbRetry(() =>
    Promise.all([
      prisma.styleGuide.findFirst({ where: { isActive: true }, include: INCLUDE }),
      prisma.styleGuide.findFirst({ where: { isActive: false }, include: INCLUDE, orderBy: { createdAt: 'desc' } }),
    ]),
  );
  return { current: current ? toDetail(current) : null, latest: latest ? toSummary(latest) : null };
}

export async function getStyleGuide(id: string): Promise<StyleGuideDetail | null> {
  const g = await withDbRetry(() => prisma.styleGuide.findUnique({ where: { id }, include: INCLUDE }));
  return g ? toDetail(g) : null;
}

/** El texto que se inyecta como {guia_estilo} en prompts/04_hooks.md, 05_supervisor.md y 07_mejora.md. */
export function styleGuideForPrompt(data: StyleGuideData): string {
  return JSON.stringify(data, null, 1);
}

export interface ActiveStyleGuide {
  id: string;
  data: StyleGuideData;
  /** Listo para {guia_estilo} */
  promptText: string;
}

/** La guía en uso (fases 6, 7 y 8 la usan como {guia_estilo}); null si todavía no se subió el chat. */
export async function getActiveStyleGuide(): Promise<ActiveStyleGuide | null> {
  const g = await withDbRetry(() => prisma.styleGuide.findFirst({ where: { isActive: true, status: 'LISTO' } }));
  if (!g?.data) return null;
  const data = g.data as unknown as StyleGuideData;
  return { id: g.id, data, promptText: styleGuideForPrompt(data) };
}

export async function styleGuideOptions(): Promise<StyleGuideOptions> {
  const books = await withDbRetry(() =>
    prisma.book.findMany({ select: { id: true, title: true, author: true }, orderBy: { createdAt: 'desc' }, take: 200 }),
  );
  return {
    aiMode: env.AI_MODE,
    books,
    limits: { pagesPerPart: PDF_PAGES_PER_PART, mbPerPart: PDF_BYTES_PER_PART / 1024 / 1024, maxUploadMb: MAX_UPLOAD_MB },
  };
}

/**
 * La guía recién generada pasa a ser LA guía: se borra la anterior, todo en una transacción.
 * Si la generación falla, no se llama y la guía anterior sigue en uso.
 */
async function replaceCurrent(id: string, result: Prisma.StyleGuideUpdateInput) {
  await withDbRetry(() =>
    prisma.$transaction([
      prisma.styleGuide.deleteMany({ where: { id: { not: id } } }),
      prisma.styleGuide.update({ where: { id }, data: { ...result, isActive: true } }),
    ]),
  );
}

// ---------- Generación ----------

const CreateRequest = z.object({
  kind: z.enum(['texto', 'json', 'html', 'pdf']),
  text: z.string().optional(),
  title: z.string().trim().max(300).optional(),
  fileName: z.string().trim().max(300).optional(),
  files: z
    .array(z.object({ name: z.string().trim().min(1).max(300), data: z.string().min(1) }))
    .max(50)
    .optional(),
  bookId: z.string().nullish(),
});

interface PreparedInput {
  parts: ConversationPart[];
  pages: number | null;
  sourceTitle: string | null;
  sourceFiles: string[];
}

async function prepareInput(req: z.infer<typeof CreateRequest>): Promise<PreparedInput> {
  if (req.kind === 'pdf') {
    const files = req.files ?? [];
    if (!files.length) throw new StyleGuideRequestError('Sube al menos un PDF.');
    const decoded = files.map((f) => ({ name: f.name, bytes: new Uint8Array(Buffer.from(f.data, 'base64')) }));
    const total = decoded.reduce((n, f) => n + f.bytes.byteLength, 0);
    if (total > MAX_UPLOAD_MB * 1024 * 1024) {
      throw new StyleGuideRequestError(`Los PDF suman ${(total / 1024 / 1024).toFixed(0)} MB; el máximo por subida es ${MAX_UPLOAD_MB} MB.`);
    }
    let pdfParts;
    try {
      pdfParts = await planPdfParts(decoded);
    } catch (err) {
      if (err instanceof PdfInputError) throw new StyleGuideRequestError(err.message);
      throw err;
    }
    return {
      parts: pdfParts.map((pdf) => ({ kind: 'pdf', pdf })),
      pages: pdfParts.reduce((n, p) => n + p.pages, 0),
      sourceTitle: req.title || null,
      sourceFiles: files.map((f) => f.name),
    };
  }
  const text = (req.text ?? '').trim();
  if (text.length < MIN_TEXT_CHARS) {
    throw new StyleGuideRequestError('La conversación está vacía o es demasiado corta.');
  }
  return {
    parts: splitText(text).map((t) => ({ kind: 'texto', text: t })),
    pages: null,
    sourceTitle: req.title || null,
    sourceFiles: req.kind === 'texto' ? [] : [req.fileName || (req.kind === 'json' ? 'conversations.json' : 'chat.html')],
  };
}

export interface GenerationHandle {
  guide: StyleGuideSummary;
  /** Termina cuando la guía queda LISTO o ERROR (las pruebas lo esperan; la web consulta el estado) */
  done: Promise<void>;
}

/**
 * Valida la entrada y registra la subida (PROCESANDO); la generación sigue en segundo plano.
 * La entrada (texto o PDF) solo vive en memoria hasta que termina.
 */
export async function createStyleGuide(
  raw: CreateStyleGuideRequest | unknown,
  opts: { generator?: StyleGuideGenerator; build?: Omit<BuildGuideOptions, 'manuscript' | 'onCall' | 'onProgress'> } = {},
): Promise<GenerationHandle> {
  const parsed = CreateRequest.safeParse(raw);
  if (!parsed.success) throw new StyleGuideRequestError(`Pedido inválido: ${parsed.error.issues[0]?.message ?? ''}`);
  const req = parsed.data;
  const g = opts.generator ?? getStyleGuideGenerator();

  let manuscript: ManuscriptContext | null = null;
  if (req.bookId) {
    const book = await withDbRetry(() =>
      prisma.book.findUnique({ where: { id: req.bookId! }, select: { title: true, manuscriptText: true } }),
    );
    if (!book) throw new StyleGuideRequestError('El manuscrito elegido ya no existe.');
    manuscript = { title: book.title, text: book.manuscriptText };
  }

  let input: PreparedInput | null = await prepareInput(req);
  const row = await withDbRetry(() =>
    prisma.$transaction(async (tx) => {
      // Una subida a la vez (el candado evita que dos pedidos simultáneos pasen los dos):
      // así la que termina última nunca pisa a una más nueva
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('style_guide_upload'))`;
      const running = await tx.styleGuide.count({ where: { status: { in: ['PENDIENTE', 'PROCESANDO'] } } });
      if (running) throw new StyleGuideRequestError('Ya se está estudiando una conversación; espera a que termine.');
      // Las subidas fallidas anteriores ya no sirven: solo se muestra la última
      await tx.styleGuide.deleteMany({ where: { isActive: false, status: 'ERROR' } });
      return tx.styleGuide.create({
        data: {
          status: 'PROCESANDO',
          sourceKind: req.kind,
          sourceTitle: input!.sourceTitle,
          sourceFiles: input!.sourceFiles,
          bookId: req.bookId ?? null,
          method: g.method,
          model: g.model,
          parts: input!.parts.length,
          pages: input!.pages,
        },
        include: INCLUDE,
      });
    }),
  );

  const recordCall = (res: AnalyzerResponse, ok: boolean) =>
    withDbRetry(() =>
      prisma.apiCall.create({
        data: {
          provider: 'anthropic',
          model: res.model,
          purpose: 'guia',
          mock: g.mock,
          inputTokens: res.usage.inputTokens,
          outputTokens: res.usage.outputTokens,
          cacheReadTokens: res.usage.cacheReadTokens,
          cacheWriteTokens: res.usage.cacheWriteTokens,
          costUsd: res.usage.costUsd,
          ok,
          styleGuideId: row.id,
        },
      }),
    ).then(() => undefined);

  const save = (data: Prisma.StyleGuideUpdateInput) => withDbRetry(() => prisma.styleGuide.update({ where: { id: row.id }, data }));

  const done = (async () => {
    try {
      const outcome = await buildStyleGuide(input!.parts, g, {
        ...opts.build,
        manuscript,
        onCall: recordCall,
        onProgress: (msg) => progress.set(row.id, msg),
      });
      const result = {
        status: outcome.status,
        model: outcome.model,
        data: (outcome.data ?? undefined) as Prisma.InputJsonValue | undefined,
        error: outcome.error,
        finishedAt: new Date(),
      };
      // Lista: pasa a ser LA guía y la anterior se borra, todo junto. Si falló, la anterior sigue en uso.
      if (outcome.status === 'LISTO') await replaceCurrent(row.id, result);
      else await save(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[guía] la generación falló: ${message}`);
      await save({ status: 'ERROR', error: message, finishedAt: new Date() }).catch(() => {});
    } finally {
      // La conversación y los PDF se descartan: no quedan referencias en memoria
      input = null;
      manuscript = null;
      progress.delete(row.id);
    }
  })();

  return { guide: toSummary(row), done };
}

/** Al arrancar: lo que quedó generándose se perdió con el reinicio (la conversación no se guarda). */
export async function recoverInterruptedStyleGuides(): Promise<number> {
  const { count } = await withDbRetry(() =>
    prisma.styleGuide.updateMany({
      where: { status: { in: ['PENDIENTE', 'PROCESANDO'] } },
      data: {
        status: 'ERROR',
        error: 'Se interrumpió por un reinicio del servidor. La conversación no se guarda, así que hay que volver a subirla.',
        finishedAt: new Date(),
      },
    }),
  );
  if (count) console.log(`[guía] ${count} generaciones interrumpidas quedan en error`);
  return count;
}
