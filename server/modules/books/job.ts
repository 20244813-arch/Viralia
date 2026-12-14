import type { Prisma } from '@prisma/client';
import type { z } from 'zod';
import type { AnalysisProgress, BookAnalysisParams, BookStructure, StepKey, StepState } from '../../../shared/books.js';
import type { PatternLibraryData } from '../../../shared/patterns.js';
import { prisma, withDbRetry } from '../../db.js';
import { PermanentJobError } from '../../queue/queue.js';
import { callAndRecord, PermanentAnalysisError, type AnalyzerResponse } from '../analysis/analyzer.js';
import type { PatternGenerator } from '../patterns/generator.js';
import { runPatternJob } from '../patterns/job.js';
import { getActiveStyleGuide } from '../styleGuide/service.js';
import type { BookCall, BookGenerator } from './generator.js';
import {
  AUTO_MAX_PASSAGES,
  chunkManuscript,
  chunkText,
  libraryTropes,
  pickCandidates,
  renderHooksPrompt,
  renderPassagesPrompt,
} from './prompt.js';
import { CandidatesSchema, HooksSchema, InvalidModelJson, parseModelJson, type Candidate } from './schema.js';
import { createMatcher } from './textMatch.js';
import { validateHooksResult, type VideoLookup } from './validate.js';
import type { ReviewGenerator } from '../review/generator.js';
import { reviewHooks, type ReviewPassageInput } from '../review/review.js';
import type { ProofItem } from '../../../shared/books.js';

// Trabajo "book_analysis": un análisis de libro completo.
//   biblioteca (solo si se pidió una nueva) → pasada 1 (Haiku, por bloques) → pasada 2 (Sonnet) → validación
//   → supervisión (Gemini; si falla, el análisis queda listo igual, "sin revisión de Gemini")
// Si se reintenta (error temporal o reinicio), retoma: los bloques de la pasada 1 ya hechos no se repiten,
// y si la validación ya terminó, solo se repite la supervisión.

export const BOOK_ANALYSIS_JOB = 'book_analysis';
const MAX_JSON_RETRIES = 2;

interface StoredProgress extends AnalysisProgress {
  /** Bloques de la pasada 1 ya procesados (por rango) */
  chunksDone: string[];
  bloquesFallidos: string[];
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function initialProgress(newLibrary: boolean): StoredProgress {
  return {
    steps: {
      extraccion: 'listo',
      biblioteca: newLibrary ? 'pendiente' : 'omitido',
      pasada1: 'pendiente',
      pasada2: 'pendiente',
      validacion: 'pendiente',
      supervision: 'pendiente',
    },
    bloques: { hechos: 0, total: 0 },
    candidatos: 0,
    chunksDone: [],
    bloquesFallidos: [],
  };
}

async function claim(analysisId: string): Promise<boolean> {
  const { count } = await withDbRetry(() =>
    prisma.bookAnalysis.updateMany({
      where: { id: analysisId, status: 'PENDIENTE' },
      data: { status: 'PROCESANDO', attempts: { increment: 1 } },
    }),
  );
  return count > 0;
}

export interface BookJobDeps {
  generator: BookGenerator;
  patternGenerator: PatternGenerator;
  /** null: no hay revisor (modo live sin GEMINI_API_KEY) */
  reviewGenerator: ReviewGenerator | null;
  lookup?: VideoLookup;
}

export async function runBookAnalysisJob(
  payload: { analysisId: string },
  job: { attempts: number; maxAttempts: number },
  deps: BookJobDeps,
) {
  const { analysisId } = payload;
  if (!(await claim(analysisId))) return { skipped: 'el análisis ya no está pendiente' };

  const save = (data: Prisma.BookAnalysisUpdateInput) => withDbRetry(() => prisma.bookAnalysis.update({ where: { id: analysisId }, data }));

  let progress: StoredProgress | null = null;
  const setStep = async (step: StepKey, state: StepState, extra: Partial<StoredProgress> = {}) => {
    progress = { ...progress!, ...extra, steps: { ...progress!.steps, [step]: state } };
    await save({ phase: step, progress: progress as unknown as Prisma.InputJsonValue });
  };

  try {
    const analysis = await withDbRetry(() =>
      prisma.bookAnalysis.findUniqueOrThrow({ where: { id: analysisId }, include: { book: true, library: true } }),
    );
    const params = analysis.params as unknown as BookAnalysisParams;
    progress = (analysis.progress as unknown as StoredProgress | null) ?? initialProgress(!!params.newLibraryFilters);
    const g = deps.generator;

    const recordCall = (purpose: 'pasada1' | 'hooks') => (res: AnalyzerResponse, ok: boolean) =>
      withDbRetry(() =>
        prisma.apiCall.create({
          data: {
            provider: 'anthropic',
            model: res.model,
            purpose,
            mock: g.mock,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            cacheReadTokens: res.usage.cacheReadTokens,
            cacheWriteTokens: res.usage.cacheWriteTokens,
            costUsd: res.usage.costUsd,
            ok,
            bookAnalysisId: analysisId,
          },
        }),
      ).then(() => undefined);

    /** Llama y valida el JSON; una respuesta inválida se reintenta hasta MAX_JSON_RETRIES veces. */
    async function callValid<T>(req: BookCall, schema: z.ZodType<T>, promptName: string, purpose: 'pasada1' | 'hooks'): Promise<T> {
      let last = '';
      for (let attempt = 0; attempt <= MAX_JSON_RETRIES; attempt++) {
        const res = await callAndRecord(() => g.call(req, attempt), recordCall(purpose));
        try {
          const parsed = parseModelJson(res.text, schema, promptName);
          await recordCall(purpose)(res, true);
          return parsed;
        } catch (err) {
          if (!(err instanceof InvalidModelJson)) throw err;
          await recordCall(purpose)(res, false);
          last = err.message;
        }
      }
      throw new InvalidModelJson(`Respuesta inválida en ${MAX_JSON_RETRIES + 1} intentos. Último error: ${last}`);
    }

    // ---- Biblioteca (solo si se pidió una nueva para este análisis) ----
    let library = analysis.library;
    if (!library) throw new PermanentAnalysisError('La biblioteca de patrones elegida ya no existe.');
    if (library.status !== 'LISTO') {
      if (library.analysisId !== analysisId) {
        throw new PermanentAnalysisError(`La biblioteca v${library.version} no está lista (estado: ${library.status}).`);
      }
      await setStep('biblioteca', 'en_curso');
      if (library.status === 'PROCESANDO') {
        // Quedó a medias por un reinicio: vuelve a pendiente para generarla aquí
        await withDbRetry(() => prisma.patternLibrary.update({ where: { id: library!.id }, data: { status: 'PENDIENTE' } }));
      }
      if (library.status !== 'ERROR') await runPatternJob({ libraryId: library.id }, job, deps.patternGenerator);
      library = await withDbRetry(() => prisma.patternLibrary.findUniqueOrThrow({ where: { id: library!.id } }));
      if (library.status !== 'LISTO') throw new PermanentAnalysisError(`No se pudo generar la biblioteca: ${library.error ?? 'error'}`);
    }
    if (progress.steps.biblioteca === 'en_curso' || progress.steps.biblioteca === 'pendiente') await setStep('biblioteca', 'listo');
    const libraryData = library.data as PatternLibraryData | null;

    // ---- Pasada 1 → pasada 2 → validación (se saltan si la validación ya había terminado) ----
    if (progress.steps.validacion !== 'listo') {
      // ---- Pasada 1: candidatos por bloques de capítulos ----
      const book = analysis.book;
      const structure = book.structure as unknown as BookStructure;
      const chunks = chunkManuscript(book.manuscriptText, structure);
      const tropes = libraryTropes(libraryData);
      await setStep('pasada1', 'en_curso', { bloques: { hechos: progress.chunksDone.length, total: chunks.length } });
      for (const chunk of chunks) {
        if (progress.chunksDone.includes(chunk.range)) continue;
        const body = chunkText(book.manuscriptText, structure, chunk);
        let candidates: Candidate[] = [];
        let failed = false;
        try {
          const res = await callValid(
            { kind: 'pasada1', prompt: renderPassagesPrompt(body, chunk.range, tropes), chunkBody: body, range: chunk.range },
            CandidatesSchema,
            'prompts/03_pasajes.md',
            'pasada1',
          );
          candidates = res.candidatos;
        } catch (err) {
          // Un bloque con JSON inválido no detiene el análisis: se anota y se sigue con los demás
          if (!(err instanceof InvalidModelJson)) throw err;
          failed = true;
          console.warn(`[libro] bloque ${chunk.range}: ${err.message}`);
        }
        if (candidates.length) {
          await withDbRetry(() =>
            prisma.candidate.createMany({
              data: candidates.map((c) => ({ analysisId, chapterRange: chunk.range, data: c as unknown as Prisma.InputJsonValue })),
            }),
          );
        }
        const done = [...progress.chunksDone, chunk.range];
        await setStep('pasada1', 'en_curso', {
          chunksDone: done,
          bloquesFallidos: failed ? [...progress.bloquesFallidos, chunk.range] : progress.bloquesFallidos,
          bloques: { hechos: done.length, total: chunks.length },
          candidatos: progress.candidatos + candidates.length,
        });
      }
      if (progress.bloquesFallidos.length === chunks.length) {
        throw new PermanentAnalysisError('La pasada 1 devolvió respuestas inválidas en todos los bloques.');
      }
      await setStep('pasada1', 'listo');

      // ---- Pasada 2: elegir pasajes y escribir hook + cuerpo ----
      const rows = await withDbRetry(() => prisma.candidate.findMany({ where: { analysisId }, orderBy: { createdAt: 'asc' } }));
      const allCandidates = rows.map((r) => r.data as unknown as Candidate);
      const picked = pickCandidates(allCandidates);
      if (!picked.length) throw new PermanentAnalysisError('La pasada 1 no encontró pasajes candidatos en el manuscrito.');
      await setStep('pasada2', 'en_curso', { candidatos: allCandidates.length });
      const guide = await getActiveStyleGuide();
      await save({ styleGuideId: guide?.id ?? null });
      const prompt = renderHooksPrompt({
        candidates: picked,
        library: libraryData,
        styleGuide: guide?.promptText ?? null,
        nPasajes: params.nPasajes,
        nVariaciones: params.nVariaciones,
        idioma: params.idioma,
        spoilers: params.spoilers,
      });
      const result = await callValid({ kind: 'pasada2', prompt }, HooksSchema, 'prompts/04_hooks.md', 'hooks');
      await setStep('pasada2', 'listo');

      // ---- Validación ----
      await setStep('validacion', 'en_curso');
      const matcher = createMatcher(book.manuscriptText, structure);
      const { passages, checks } = await validateHooksResult(result, matcher, {
        spoilers: params.spoilers,
        maxPassages: params.nPasajes ?? AUTO_MAX_PASSAGES,
        candidates: allCandidates,
        lookup: deps.lookup,
      });
      await withDbRetry(() =>
        prisma.$transaction(async (tx) => {
          await tx.passage.deleteMany({ where: { analysisId } });
          for (const p of passages) {
            const r = p.raw;
            await tx.passage.create({
              data: {
                analysisId,
                rank: r.rank,
                title: r.titulo,
                chapter: r.capitulo,
                pages: r.paginas || null,
                fullText: r.pasaje_completo,
                screenQuote: r.frase_para_pantalla,
                body: r.cuerpo,
                sceneSummary: r.resumen_escena,
                tropes: r.tropes,
                risk: r.riesgo || 'ninguno',
                finalSpoiler: p.es_spoiler_final,
                fullTextVerified: p.checks.pasaje.ok,
                screenQuoteVerified: p.checks.frase.ok,
                bodyVerified: p.checks.cuerpo.every((l) => l.ok),
                checks: p.checks as unknown as Prisma.InputJsonValue,
                hooks: {
                  create: p.hooks.map((h) => ({
                    hookKey: h.hook_id,
                    text: h.hook,
                    angle: h.angulo,
                    hookType: h.tipo_hook,
                    why: h.why_this_hook,
                    proof: h.proof as unknown as Prisma.InputJsonValue,
                    proofVerified: h.proofOk,
                    suggestedFormat: h.formato_sugerido,
                    variations: { create: h.variaciones.map((text, position) => ({ position, text })) },
                  })),
                },
              },
            });
          }
          progress = { ...progress!, steps: { ...progress!.steps, validacion: 'listo' } };
          await tx.bookAnalysis.update({
            where: { id: analysisId },
            data: {
              phase: 'validacion',
              progress: progress as unknown as Prisma.InputJsonValue,
              checks: checks as unknown as Prisma.InputJsonValue,
            },
          });
        }),
      );
    }

    // ---- Supervisión: Gemini revisa el resultado (nunca bloquea el análisis) ----
    await setStep('supervision', 'en_curso');
    const passages = await loadReviewInput(analysisId);
    const guideNow = await getActiveStyleGuide();
    const reviewer = deps.reviewGenerator;
    const outcome = await reviewHooks({ passages, library: libraryData, styleGuide: guideNow?.promptText ?? null }, reviewer, {
      onCall: (res, ok) =>
        withDbRetry(() =>
          prisma.apiCall.create({
            data: {
              provider: 'gemini',
              model: res.model,
              purpose: 'supervisor',
              mock: reviewer?.mock ?? false,
              inputTokens: res.usage.inputTokens,
              outputTokens: res.usage.outputTokens,
              cacheReadTokens: res.usage.cacheReadTokens,
              cacheWriteTokens: res.usage.cacheWriteTokens,
              costUsd: res.usage.costUsd,
              ok,
              bookAnalysisId: analysisId,
            },
          }),
        ).then(() => undefined),
    });
    const hookIds = passages.flatMap((p) => p.hooks.map((h) => h.id));
    progress = { ...progress, steps: { ...progress.steps, supervision: outcome.summary.status === 'ok' ? 'listo' : 'error' } };
    await withDbRetry(() =>
      prisma.$transaction([
        prisma.review.deleteMany({ where: { hookId: { in: hookIds }, versionId: null } }),
        prisma.review.createMany({
          data: [...outcome.reviews].map(([hookId, r]) => ({
            hookId,
            score: r.score,
            proofValid: r.proofValid,
            faithful: r.faithful,
            followsGuide: r.followsGuide,
            notes: r.notes,
            bestVariation: r.bestVariation,
            bestOption: r.bestOption,
          })),
        }),
        prisma.bookAnalysis.update({
          where: { id: analysisId },
          data: {
            status: 'LISTO',
            phase: 'supervision',
            progress: progress as unknown as Prisma.InputJsonValue,
            review: outcome.summary as unknown as Prisma.InputJsonValue,
            error: null,
            finishedAt: new Date(),
          },
        }),
      ]),
    );
    return { status: 'LISTO', revision: outcome.summary.status, revisados: outcome.summary.revisados };
  } catch (err) {
    const permanent = err instanceof PermanentAnalysisError || err instanceof PermanentJobError || err instanceof InvalidModelJson;
    const step = (Object.entries(progress?.steps ?? {}) as [StepKey, StepState][]).find(([, s]) => s === 'en_curso')?.[0];
    if (!permanent && job.attempts < job.maxAttempts) {
      await save({ status: 'PENDIENTE', error: `Reintento programado (intento ${job.attempts}/${job.maxAttempts}): ${errMsg(err)}` });
      throw err;
    }
    if (progress && step) progress = { ...progress, steps: { ...progress.steps, [step]: 'error' } };
    await save({
      status: 'ERROR',
      error: errMsg(err),
      finishedAt: new Date(),
      ...(progress ? { progress: progress as unknown as Prisma.InputJsonValue } : {}),
    });
    throw new PermanentJobError(errMsg(err));
  }
}

/** Lo que revisa Gemini, leído de la base (así también funciona al retomar un análisis ya validado). */
async function loadReviewInput(analysisId: string): Promise<ReviewPassageInput[]> {
  const rows = await withDbRetry(() =>
    prisma.passage.findMany({
      where: { analysisId },
      orderBy: { rank: 'asc' },
      include: { hooks: { orderBy: { hookKey: 'asc' }, include: { variations: { orderBy: { position: 'asc' } } } } },
    }),
  );
  return rows.map((p) => ({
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
    hooks: p.hooks.map((h) => ({
      id: h.id,
      hook_id: h.hookKey,
      angulo: h.angle,
      tipo_hook: h.hookType,
      hook: h.text,
      variaciones: h.variations.map((v) => v.text),
      proof: h.proof as unknown as ProofItem[],
      formato_sugerido: h.suggestedFormat,
    })),
  }));
}

/** Al arrancar: los análisis que quedaron "procesando" por un reinicio vuelven a pendiente (retoman donde iban). */
export async function recoverInterruptedBookAnalyses(): Promise<number> {
  const { count } = await withDbRetry(() =>
    prisma.bookAnalysis.updateMany({ where: { status: 'PROCESANDO' }, data: { status: 'PENDIENTE' } }),
  );
  if (count) console.log(`[libro] ${count} análisis interrumpidos vuelven a pendiente`);
  return count;
}
