import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ProofItem } from '../../../shared/books.js';
import type { PatternLibraryData } from '../../../shared/patterns.js';
import type { AnalysisReview, HookReview, IgnoredReview } from '../../../shared/review.js';
import { callAndRecord, type AnalyzerResponse } from '../analysis/analyzer.js';
import { fill } from '../books/prompt.js';
import { InvalidModelJson, parseModelJson } from '../books/schema.js';
import { normalizeText } from '../books/textMatch.js';
import type { ReviewGenerator } from './generator.js';
import { ReviewResponseSchema, type RawReviewResponse } from './schema.js';

// reviewHooks(): Gemini revisa el resultado de la fase 6 con la biblioteca usada y la guía en uso.
// No recibe el razonamiento de Claude (ni su "why_this_hook"): juzga solo lo que se va a publicar.
// Nunca bloquea el análisis: si falla, devuelve status "sin_revision" con el motivo.

const PROMPT_FILE = path.resolve(process.cwd(), 'prompts/05_supervisor.md');
const MAX_JSON_RETRIES = 2;

export interface ReviewHookInput {
  /** id del hook en la base */
  id: string;
  hook_id: string;
  angulo: string;
  tipo_hook: string;
  hook: string;
  variaciones: string[];
  proof: ProofItem[];
  formato_sugerido: string;
}

export interface ReviewPassageInput {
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
  hooks: ReviewHookInput[];
}

export interface ReviewInput {
  passages: ReviewPassageInput[];
  library: PatternLibraryData | null;
  styleGuide: string | null;
}

/** Lo que ve Gemini: el resultado, sin el razonamiento de Claude ni los ids internos. */
export function resultForReview(passages: ReviewPassageInput[]) {
  return {
    pasajes: passages.map((p) => ({
      rank: p.rank,
      titulo: p.titulo,
      capitulo: p.capitulo,
      paginas: p.paginas,
      pasaje_completo: p.pasaje_completo,
      frase_para_pantalla: p.frase_para_pantalla,
      cuerpo: p.cuerpo,
      resumen_escena: p.resumen_escena,
      tropes: p.tropes,
      riesgo: p.riesgo,
      es_spoiler_final: p.es_spoiler_final,
      hooks: p.hooks.map((h) => ({
        hook_id: h.hook_id,
        angulo: h.angulo,
        tipo_hook: h.tipo_hook,
        hook: h.hook,
        variaciones: h.variaciones,
        formato_sugerido: h.formato_sugerido,
        proof: h.proof.map((x) => ({
          patron: x.patron,
          cuenta: x.cuenta,
          fuente: x.fuente,
          plataforma: x.plataforma,
          views: x.views,
          url: x.url,
          hook_original: x.hook_original,
          conexion: x.conexion,
          existe_en_la_base: x.valid,
        })),
      })),
    })),
  };
}

export function renderReviewPrompt(input: ReviewInput, template = readFileSync(PROMPT_FILE, 'utf8')): string {
  return fill(template, {
    json_biblioteca: input.library ? JSON.stringify(input.library, null, 1) : '(sin biblioteca)',
    guia_estilo: input.styleGuide ?? '(No hay guía de estilo en uso.)',
    json_hooks: JSON.stringify(resultForReview(input.passages), null, 1),
  });
}

/** "v2" → 2, "hook" → 0, o el texto exacto de una opción; null si no existe. */
export function resolveBestOption(raw: string, hook: Pick<ReviewHookInput, 'hook' | 'variaciones'>): number | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^(hook|principal|hook principal|v0)$/.test(s)) return hook.hook.trim() ? 0 : null;
  const n = s.match(/^(?:v|variaci[oó]n\s*)(\d+)$/);
  if (n) {
    const i = Number(n[1]);
    return i >= 1 && i <= hook.variaciones.length ? i : null;
  }
  const options = [hook.hook, ...hook.variaciones].map((o) => normalizeText(o));
  const at = options.indexOf(normalizeText(raw));
  return at === -1 ? null : at;
}

export interface MatchedReviews {
  /** Por id del hook en la base */
  reviews: Map<string, HookReview & { bestVariation: string | null }>;
  ignoradas: IgnoredReview[];
  avisos: string[];
}

/** Empareja cada revisión con un hook real del análisis; lo que no corresponde se ignora y se registra. */
export function matchReviews(parsed: RawReviewResponse, passages: ReviewPassageInput[], opts: { quiet?: boolean } = {}): MatchedReviews {
  const reviews: MatchedReviews['reviews'] = new Map();
  const ignoradas: IgnoredReview[] = [];
  const avisos: string[] = [];
  for (const r of parsed.revisiones) {
    const ignore = (motivo: string) => ignoradas.push({ hook_id: r.hook_id, pasaje_rank: r.pasaje_rank ?? null, motivo });
    const passage = passages.find((p) => p.rank === r.pasaje_rank);
    if (!passage) {
      ignore(`no hay un pasaje con rank ${r.pasaje_rank ?? '(vacío)'}`);
      continue;
    }
    const hook = passage.hooks.find((h) => h.hook_id.toLowerCase() === r.hook_id.toLowerCase());
    if (!hook) {
      ignore(`el pasaje ${passage.rank} no tiene un hook "${r.hook_id || '(vacío)'}"`);
      continue;
    }
    if (reviews.has(hook.id)) {
      ignore('revisión repetida del mismo hook (se usa la primera)');
      continue;
    }
    if (r.puntaje == null || !Number.isInteger(r.puntaje) || r.puntaje < 1 || r.puntaje > 10) {
      ignore(`puntaje fuera de 1–10 (${r.puntaje ?? 'vacío'})`);
      continue;
    }
    const bestOption = resolveBestOption(r.mejor_variacion, hook);
    if (r.mejor_variacion && bestOption == null) {
      avisos.push(`Pasaje ${passage.rank} ${hook.hook_id}: la mejor variación "${r.mejor_variacion}" no existe; se ignora.`);
    }
    reviews.set(hook.id, {
      score: r.puntaje,
      proofValid: r.proof_valido,
      faithful: r.fiel_al_pasaje,
      followsGuide: r.respeta_guia,
      notes: r.observaciones,
      bestOption,
      bestVariation: r.mejor_variacion || null,
    });
  }
  if (!opts.quiet) for (const i of ignoradas) console.warn(`[gemini] revisión ignorada (${i.hook_id} / rank ${i.pasaje_rank}): ${i.motivo}`);
  return { reviews, ignoradas, avisos };
}

export interface ReviewOutcome {
  summary: AnalysisReview;
  reviews: MatchedReviews['reviews'];
}

/** Revisión que no se hizo: los resultados se muestran igual, con "Sin revisión de Gemini". */
export function noReview(error: string, total: number, g?: Pick<ReviewGenerator, 'model' | 'mock'> | null): ReviewOutcome {
  return {
    reviews: new Map(),
    summary: {
      status: 'sin_revision',
      comentario_general: null,
      error,
      ignoradas: [],
      avisos: [],
      revisados: 0,
      total,
      model: g?.model ?? null,
      mock: g?.mock ?? false,
    },
  };
}

export async function reviewHooks(
  input: ReviewInput,
  generator: ReviewGenerator | null,
  /** quiet: no registrar en el log las revisiones ignoradas (al revisar una sola versión, las demás sobran) */
  opts: { onCall?: (res: AnalyzerResponse, ok: boolean) => Promise<void> | void; quiet?: boolean } = {},
): Promise<ReviewOutcome> {
  const total = input.passages.reduce((n, p) => n + p.hooks.length, 0);
  if (!generator) return noReview('Falta GEMINI_API_KEY: no se pudo pedir la revisión.', total);
  if (!total) return noReview('No hay hooks que revisar.', total, generator);
  try {
    const prompt = renderReviewPrompt(input);
    let parsed: RawReviewResponse | null = null;
    let last = '';
    for (let attempt = 0; attempt <= MAX_JSON_RETRIES && !parsed; attempt++) {
      const res = await callAndRecord(() => generator.call(prompt, attempt), opts.onCall);
      try {
        parsed = parseModelJson(res.text, ReviewResponseSchema, 'prompts/05_supervisor.md');
        await opts.onCall?.(res, true);
      } catch (err) {
        if (!(err instanceof InvalidModelJson)) throw err;
        await opts.onCall?.(res, false);
        last = err.message;
      }
    }
    if (!parsed) return noReview(`Gemini respondió con un JSON inválido en ${MAX_JSON_RETRIES + 1} intentos. ${last}`, total, generator);
    const { reviews, ignoradas, avisos } = matchReviews(parsed, input.passages, { quiet: opts.quiet });
    return {
      reviews,
      summary: {
        status: 'ok',
        comentario_general: parsed.comentario_general || null,
        error: null,
        ignoradas,
        avisos,
        revisados: reviews.size,
        total,
        model: generator.model,
        mock: generator.mock,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[gemini] revisión fallida: ${msg}`);
    return noReview(`Gemini falló: ${msg}`, total, generator);
  }
}
