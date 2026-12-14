import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ProofItem } from '../../../shared/books.js';
import type { ChatMessageView, HookVersionView, HookWorkspace } from '../../../shared/improve.js';
import type { PatternLibraryData } from '../../../shared/patterns.js';
import type { HookReview } from '../../../shared/review.js';
import { prisma, withDbRetry } from '../../db.js';
import { env, isMock } from '../../env.js';
import { callAndRecord, type AnalyzerResponse } from '../analysis/analyzer.js';
import { fill } from '../books/prompt.js';
import { InvalidModelJson, parseModelJson } from '../books/schema.js';
import { getReviewGenerator } from '../books/service.js';
import { normalizeText } from '../books/textMatch.js';
import type { ReviewGenerator } from '../review/generator.js';
import { reviewHooks } from '../review/review.js';
import { getActiveStyleGuide } from '../styleGuide/service.js';
import { defaultAirtableDeps, sendFinalToAirtable, type AirtableDeps } from './airtableSend.js';
import { finalSummary, sortVersions, versionLabels } from './final.js';
import { createLiveChatGenerator, createMockChatGenerator, type ChatGenerator, type ChatTurn } from './generator.js';
import { ChatResponseSchema, type ChatResponse } from './schema.js';

// Chat de mejora de un hook, historial de versiones, versión FINAL (→ Airtable) y revisión de Gemini de una versión.

const PROMPT_FILE = path.resolve(process.cwd(), 'prompts/07_mejora.md');
const MAX_JSON_RETRIES = 2;

/** Error con mensaje para mostrar al usuario y su código HTTP. */
export class ImproveRequestError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

let chatGenerator: ChatGenerator | null = null;

/** mock: fixtures/mejora · live: Claude Sonnet 5.5 con prompt caching (fase 10). */
export function getChatGenerator(): ChatGenerator {
  chatGenerator ??= isMock ? createMockChatGenerator() : createLiveChatGenerator({ apiKey: env.ANTHROPIC_API_KEY! });
  return chatGenerator;
}

// ---------- Carga ----------

const HOOK_INCLUDE = {
  variations: { orderBy: { position: 'asc' } },
  versions: { include: { reviews: { orderBy: { createdAt: 'desc' }, take: 1 } } },
  messages: { orderBy: { createdAt: 'asc' }, include: { versions: { select: { id: true } } } },
  reviews: { where: { versionId: null }, orderBy: { createdAt: 'desc' }, take: 1 },
  passage: { include: { analysis: { include: { book: { select: { title: true } }, library: { select: { data: true } } } } } },
} as const;

async function loadHook(hookId: string) {
  const h = await withDbRetry(() => prisma.hook.findUnique({ where: { id: hookId }, include: HOOK_INCLUDE }));
  if (!h) throw new ImproveRequestError(404, 'No existe ese hook.');
  return h;
}
type LoadedHook = Awaited<ReturnType<typeof loadHook>>;

/** El hook y sus variaciones se guardan como versiones (GENERADO) la primera vez que se abre el chat. */
async function ensureBaseVersions(hookId: string): Promise<void> {
  const hook = await withDbRetry(() =>
    prisma.hook.findUniqueOrThrow({ where: { id: hookId }, include: { variations: { orderBy: { position: 'asc' } } } }),
  );
  const options = [hook.text, ...hook.variations.map((v) => v.text)];
  await withDbRetry(() =>
    prisma.hookVersion.createMany({
      data: options
        .map((text, position) => ({ hookId, origin: 'GENERADO' as const, position, text }))
        .filter((o) => o.text.trim()),
      skipDuplicates: true,
    }),
  );
}

type ReviewRow = { score: number; proofValid: boolean; faithful: boolean; followsGuide: boolean; notes: string; bestOption: number | null };
const toReview = (r: ReviewRow): HookReview => ({
  score: r.score,
  proofValid: r.proofValid,
  faithful: r.faithful,
  followsGuide: r.followsGuide,
  notes: r.notes,
  bestOption: r.bestOption,
});

function toWorkspace(h: LoadedHook): HookWorkspace {
  const p = h.passage;
  const labels = versionLabels(h.versions);
  const hookReview = h.reviews[0] ? toReview(h.reviews[0]) : null;
  const versions = sortVersions(h.versions).map((v): HookVersionView => {
    const own = v.reviews[0];
    const inherited = !own && v.origin === 'GENERADO' && hookReview;
    return {
      id: v.id,
      origin: v.origin,
      position: v.position,
      label: labels.get(v.id) ?? '',
      hook: v.text,
      ownBody: v.body,
      body: v.body ?? p.body,
      note: v.note,
      isFinal: v.isFinal,
      review: own ? toReview(own) : inherited ? hookReview : null,
      reviewInherited: Boolean(inherited),
      createdAt: v.createdAt.toISOString(),
    };
  });
  const messages = h.messages.map(
    (m): ChatMessageView => ({
      id: m.id,
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
      basedOnId: m.basedOnId,
      versionIds: m.versions.map((v) => v.id),
      createdAt: m.createdAt.toISOString(),
    }),
  );
  return {
    hookId: h.id,
    analysisId: p.analysisId,
    passage: { rank: p.rank, titulo: p.title, capitulo: p.chapter, paginas: p.pages, cuerpo: p.body, pasaje_completo: p.fullText },
    book: p.analysis.book.title,
    versions,
    messages,
    final: finalSummary(h.versions, h, p.body),
    pendingRetry: messages.at(-1)?.role === 'user',
    aiMode: env.AI_MODE,
  };
}

export async function getWorkspace(hookId: string): Promise<HookWorkspace> {
  await loadHook(hookId); // 404 si no existe
  await ensureBaseVersions(hookId);
  return toWorkspace(await loadHook(hookId));
}

// ---------- Prompt del chat ----------

/** Patrones de la biblioteca que tienen que ver con este hook: los citados en su proof y los de sus tropes. */
export function relevantPatterns(library: PatternLibraryData | null, proof: ProofItem[], tropes: string[], max = 4): string {
  const patterns = library?.patrones ?? [];
  if (!patterns.length) return '(sin biblioteca de patrones)';
  const cited = new Set(proof.map((p) => normalizeText(p.patron)).filter(Boolean));
  const myTropes = new Set(tropes.map((t) => normalizeText(t)));
  const score = (x: (typeof patterns)[number]) =>
    (cited.has(normalizeText(x.nombre)) ? 10 : 0) +
    x.tropes_asociados.filter((t) => myTropes.has(normalizeText(t))).length +
    (x.fuerza === 'alta' ? 0.5 : 0);
  return [...patterns]
    .sort((a, b) => score(b) - score(a))
    .slice(0, max)
    .map(
      (x) =>
        `- ${x.nombre} (${x.tipo_hook}, fuerza ${x.fuerza}): ${x.descripcion}\n  Plantilla: ${x.plantilla_hook}\n  Por qué funciona: ${x.por_que_funciona}`,
    )
    .join('\n');
}

function reviewText(r: HookReview | null): string {
  if (!r) return '(sin revisión de Gemini)';
  const yn = (b: boolean) => (b ? 'sí' : 'no');
  return (
    `Puntaje ${r.score}/10 · proof válido: ${yn(r.proofValid)} · fiel al pasaje: ${yn(r.faithful)} · respeta la guía: ${yn(r.followsGuide)}` +
    (r.bestOption != null ? ` · mejor opción: ${r.bestOption === 0 ? 'el hook' : `variación ${r.bestOption}`}` : '') +
    (r.notes ? `\nObservaciones: ${r.notes}` : '')
  );
}

export function renderChatSystem(h: LoadedHook, styleGuide: string | null, template = readFileSync(PROMPT_FILE, 'utf8')): string {
  const p = h.passage;
  const proof = h.proof as unknown as ProofItem[];
  return fill(template, {
    libro: p.analysis.book.title,
    capitulo: p.chapter || '—',
    paginas: p.pages ?? '—',
    pasaje_completo: p.fullText,
    cuerpo: p.body || '(vacío)',
    hook: h.text,
    variaciones: h.variations.map((v) => `v${v.position}: ${v.text}`).join('\n') || '(ninguna)',
    why: h.why || '—',
    proof: proof.length
      ? proof.map((x) => `- ${x.cuenta} (${x.fuente}, ${x.views ?? '?'} views): "${x.hook_original}" — ${x.conexion} ${x.url}`).join('\n')
      : '(sin proof)',
    revision: reviewText(h.reviews[0] ? toReview(h.reviews[0]) : null),
    patrones_relevantes: relevantPatterns((p.analysis.library?.data as PatternLibraryData | null) ?? null, proof, p.tropes),
    guia_estilo: styleGuide ?? '(No hay guía de estilo en uso.)',
  });
}

/** Mensaje del usuario tal como lo ve el modelo: la versión sobre la que trabaja y lo que pide. */
export function userTurn(version: { text: string; body: string | null } | null, passageBody: string, request: string): string {
  if (!version) return request;
  return `Versión sobre la que trabajo:\nHOOK: ${version.text}\nCUERPO:\n${version.body ?? passageBody}\n\nPetición: ${request}`;
}

/** Historial para el modelo: usuario y asistente alternados (dos mensajes de usuario seguidos se unen). */
function buildTurns(h: LoadedHook): ChatTurn[] {
  const byId = new Map(h.versions.map((v) => [v.id, v]));
  const turns: ChatTurn[] = [];
  for (const m of h.messages) {
    const content =
      m.role === 'assistant'
        ? (m.raw ?? m.content)
        : userTurn(m.basedOnId ? (byId.get(m.basedOnId) ?? null) : null, h.passage.body, m.content);
    const last = turns.at(-1);
    if (last && last.role === m.role) last.content += `\n\n${content}`;
    else turns.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content });
  }
  return turns;
}

// ---------- Chat ----------

const chatsInFlight = new Set<string>();

/**
 * Envía un mensaje al chat del hook (o, sin mensaje, reintenta el último sin respuesta).
 * El mensaje del usuario se guarda antes de llamar al modelo: si la respuesta falla, el historial no se pierde.
 */
export async function sendChat(
  hookId: string,
  req: { message?: unknown; versionId?: unknown },
  generator: ChatGenerator = getChatGenerator(),
): Promise<HookWorkspace> {
  const message = typeof req.message === 'string' ? req.message.trim() : '';
  const versionId = typeof req.versionId === 'string' ? req.versionId : '';
  if (message.length > 4000) throw new ImproveRequestError(400, 'El mensaje es demasiado largo (máximo 4000 caracteres).');
  if (chatsInFlight.has(hookId)) throw new ImproveRequestError(409, 'Ya hay una respuesta en curso para este hook; espera a que termine.');
  chatsInFlight.add(hookId);
  try {
    await getWorkspace(hookId);
    let h = await loadHook(hookId);
    const version = h.versions.find((v) => v.id === versionId);
    if (!version) throw new ImproveRequestError(400, 'Elige la versión sobre la que quieres trabajar.');

    if (message) {
      await withDbRetry(() => prisma.chatMessage.create({ data: { hookId, role: 'user', content: message, basedOnId: version.id } }));
      h = await loadHook(hookId);
    } else if (h.messages.at(-1)?.role !== 'user') {
      throw new ImproveRequestError(400, 'Escribe qué quieres cambiar del hook o del cuerpo.');
    }

    const guide = await getActiveStyleGuide();
    const system = renderChatSystem(h, guide?.promptText ?? null);
    const turns = buildTurns(h);
    const turno = h.messages.filter((m) => m.role === 'assistant').length;
    const options = [h.text, ...h.variations.map((v) => v.text)];
    const record = (res: AnalyzerResponse, ok: boolean) =>
      withDbRetry(() =>
        prisma.apiCall.create({
          data: {
            provider: 'anthropic',
            model: res.model,
            purpose: 'mejora',
            mock: generator.mock,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            cacheReadTokens: res.usage.cacheReadTokens,
            cacheWriteTokens: res.usage.cacheWriteTokens,
            costUsd: res.usage.costUsd,
            ok,
            bookAnalysisId: h.passage.analysisId,
          },
        }),
      ).then(() => undefined);

    let parsed: ChatResponse | null = null;
    let raw = '';
    let last = '';
    for (let attempt = 0; attempt <= MAX_JSON_RETRIES && !parsed; attempt++) {
      let res: AnalyzerResponse;
      try {
        res = await callAndRecord(() => generator.call({ system, messages: turns, mock: { pasaje: h.passage.fullText, opciones: options, base: version.text, turno } }, attempt), record);
      } catch (err) {
        throw new ImproveRequestError(502, `No se pudo obtener respuesta del chat: ${err instanceof Error ? err.message : err}. Tu mensaje quedó guardado: pulsa "Reintentar".`);
      }
      try {
        parsed = parseModelJson(res.text, ChatResponseSchema, 'prompts/07_mejora.md');
        raw = res.text;
        await record(res, true);
      } catch (err) {
        if (!(err instanceof InvalidModelJson)) throw err;
        await record(res, false);
        last = err.message;
      }
    }
    if (!parsed) {
      throw new ImproveRequestError(
        502,
        `El chat respondió con un JSON inválido en ${MAX_JSON_RETRIES + 1} intentos (${last}). Tu mensaje quedó guardado: pulsa "Reintentar".`,
      );
    }

    const answer = parsed;
    await withDbRetry(() =>
      prisma.$transaction(async (tx) => {
        const msg = await tx.chatMessage.create({ data: { hookId, role: 'assistant', content: answer.mensaje || '(sin mensaje)', raw } });
        for (const v of answer.versiones) {
          // Un cuerpo igual al de la versión base no es un cambio
          const baseBody = version.body ?? h.passage.body;
          const body = v.cuerpo && normalizeText(v.cuerpo) !== normalizeText(baseBody) ? v.cuerpo : version.body;
          await tx.hookVersion.create({
            data: { hookId, origin: 'CHAT', text: v.hook, body, note: v.que_cambio || null, messageId: msg.id },
          });
        }
      }),
    );
    return toWorkspace(await loadHook(hookId));
  } finally {
    chatsInFlight.delete(hookId);
  }
}

// ---------- FINAL ----------

async function versionOf(versionId: string) {
  const v = await withDbRetry(() => prisma.hookVersion.findUnique({ where: { id: versionId } }));
  if (!v) throw new ImproveRequestError(404, 'No existe esa versión.');
  return v;
}

/**
 * Marca una versión como FINAL (una sola por pasaje) y la envía a Airtable.
 * Si ya había otra FINAL hace falta replace=true (la confirmación de la pantalla).
 * Si Airtable falla, la versión queda FINAL igual y el envío queda pendiente o en error.
 */
export async function markFinal(versionId: string, req: { replace?: unknown } = {}, deps: AirtableDeps = defaultAirtableDeps()) {
  const v = await versionOf(versionId);
  const current = await withDbRetry(() => prisma.hookVersion.findFirst({ where: { hookId: v.hookId, isFinal: true } }));
  if (current && current.id !== v.id && req.replace !== true) {
    const labels = versionLabels(await withDbRetry(() => prisma.hookVersion.findMany({ where: { hookId: v.hookId } })));
    throw new ImproveRequestError(409, `Este pasaje ya tiene una versión FINAL (${labels.get(current.id)}). Confirma para reemplazarla.`);
  }
  if (current?.id !== v.id) {
    await withDbRetry(() =>
      prisma.$transaction([
        prisma.hookVersion.updateMany({ where: { hookId: v.hookId, isFinal: true }, data: { isFinal: false, finalAt: null } }),
        prisma.hookVersion.update({ where: { id: v.id }, data: { isFinal: true, finalAt: new Date() } }),
        prisma.hook.update({ where: { id: v.hookId }, data: { airtableStatus: 'pendiente', airtableError: null } }),
      ]),
    );
  }
  await sendFinalToAirtable(v.hookId, deps);
  return getWorkspace(v.hookId);
}

/** Botón "Reintentar envío". */
export async function retryAirtable(hookId: string, deps: AirtableDeps = defaultAirtableDeps()) {
  const final = await withDbRetry(() => prisma.hookVersion.findFirst({ where: { hookId, isFinal: true } }));
  if (!final) throw new ImproveRequestError(400, 'Este pasaje no tiene una versión FINAL.');
  await sendFinalToAirtable(hookId, deps);
  return getWorkspace(hookId);
}

// ---------- Revisión de Gemini de una versión ----------

/** "Pedir revisión a Gemini": reutiliza reviewHooks (fase 7) solo para esta versión, con su hook y su cuerpo. */
export async function reviewVersion(
  versionId: string,
  generator: ReviewGenerator | null = getReviewGenerator(),
  deps: AirtableDeps = defaultAirtableDeps(),
) {
  const v = await versionOf(versionId);
  const h = await loadHook(v.hookId);
  const p = h.passage;
  const guide = await getActiveStyleGuide();
  const outcome = await reviewHooks(
    {
      passages: [
        {
          rank: p.rank,
          titulo: p.title,
          capitulo: p.chapter,
          paginas: p.pages,
          pasaje_completo: p.fullText,
          frase_para_pantalla: p.screenQuote,
          cuerpo: v.body ?? p.body,
          resumen_escena: p.sceneSummary,
          tropes: p.tropes,
          riesgo: p.risk,
          es_spoiler_final: p.finalSpoiler,
          hooks: [
            {
              id: v.id,
              hook_id: h.hookKey,
              angulo: h.angle,
              tipo_hook: h.hookType,
              hook: v.text,
              variaciones: [],
              proof: h.proof as unknown as ProofItem[],
              formato_sugerido: h.suggestedFormat,
            },
          ],
        },
      ],
      library: (p.analysis.library?.data as PatternLibraryData | null) ?? null,
      styleGuide: guide?.promptText ?? null,
    },
    generator,
    {
      quiet: true,
      onCall: (res, ok) =>
        withDbRetry(() =>
          prisma.apiCall.create({
            data: {
              provider: 'gemini',
              model: res.model,
              purpose: 'supervisor',
              mock: generator?.mock ?? false,
              inputTokens: res.usage.inputTokens,
              outputTokens: res.usage.outputTokens,
              cacheReadTokens: res.usage.cacheReadTokens,
              cacheWriteTokens: res.usage.cacheWriteTokens,
              costUsd: res.usage.costUsd,
              ok,
              bookAnalysisId: p.analysisId,
            },
          }),
        ).then(() => undefined),
    },
  );
  const r = outcome.reviews.get(v.id);
  if (outcome.summary.status !== 'ok' || !r) {
    throw new ImproveRequestError(502, `Sin revisión de Gemini: ${outcome.summary.error ?? 'Gemini no devolvió una revisión para esta versión.'}`);
  }
  await withDbRetry(() =>
    prisma.review.create({
      data: {
        hookId: v.hookId,
        versionId: v.id,
        score: r.score,
        proofValid: r.proofValid,
        faithful: r.faithful,
        followsGuide: r.followsGuide,
        notes: r.notes,
        bestVariation: null,
        bestOption: null,
      },
    }),
  );
  // Si es la FINAL ya enviada, el puntaje nuevo se actualiza en Airtable
  if (v.isFinal) await sendFinalToAirtable(v.hookId, deps);
  return getWorkspace(v.hookId);
}
