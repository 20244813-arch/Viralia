import type { StyleGuideData } from '../../../shared/styleGuide.js';
import { callAndRecord, TemporaryAnalysisError, type AnalyzerResponse } from '../analysis/analyzer.js';
import type { StyleGuideGenerator, StyleGuideRequest } from './generator.js';
import { renderGuidePrompt, renderMergePrompt, type ConversationPart, type ManuscriptContext } from './prompt.js';
import { InvalidStyleGuideJson, mergeGuidesInCode, parseStyleGuide } from './schema.js';

// Genera UNA guía de estilo a partir de una o varias partes de la misma conversación:
// 1) cada parte → guía parcial (JSON validado con Zod; si es inválido se reintenta hasta 2 veces)
// 2) si hay varias partes → se combinan en una sola (con Claude; si falla, la unión en código)
// Errores temporales (límite de uso, red): se reintentan aquí con espera, porque la conversación
// solo vive en memoria y no se puede dejar en la cola.

export interface BuildGuideOutcome {
  status: 'LISTO' | 'ERROR';
  data: StyleGuideData | null;
  error: string | null;
  model: string;
  calls: number;
  parts: number;
  /** unica: una sola parte · modelo: combinada por Claude · codigo: unión en código (respaldo) */
  mergedBy: 'unica' | 'modelo' | 'codigo' | null;
}

type OnCall = (res: AnalyzerResponse, ok: boolean) => Promise<void> | void;

export interface BuildGuideOptions {
  manuscript?: ManuscriptContext | null;
  maxJsonRetries?: number;
  /** Esperas antes de reintentar un error temporal (ms). Por defecto 3 reintentos: 10 s, 30 s, 90 s */
  temporaryDelaysMs?: number[];
  onCall?: OnCall;
  /** Para avisar del avance en la UI */
  onProgress?: (msg: string) => void;
  guideTemplate?: string;
  mergeTemplate?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function buildStyleGuide(
  parts: ConversationPart[],
  generator: StyleGuideGenerator,
  opts: BuildGuideOptions = {},
): Promise<BuildGuideOutcome> {
  if (!parts.length) throw new Error('No hay conversación que procesar.');
  const maxJsonRetries = opts.maxJsonRetries ?? 2;
  const delays = opts.temporaryDelaysMs ?? [10_000, 30_000, 90_000];
  let calls = 0;
  let model = generator.model;

  const callOnce = async (req: StyleGuideRequest, attempt: number) => {
    for (let t = 0; ; t++) {
      try {
        calls++;
        const res = await callAndRecord(() => generator.call(req, attempt), opts.onCall);
        model = res.model;
        return res;
      } catch (err) {
        if (!(err instanceof TemporaryAnalysisError) || t >= delays.length) throw err;
        opts.onProgress?.(`Claude no disponible por ahora; reintento en ${Math.round(delays[t] / 1000)} s`);
        await sleep(delays[t]);
      }
    }
  };

  /** Llama y valida; JSON inválido se reintenta. Devuelve la guía o el último error. */
  const callValid = async (req: StyleGuideRequest): Promise<StyleGuideData | { invalid: string }> => {
    let lastError = '';
    for (let attempt = 0; attempt <= maxJsonRetries; attempt++) {
      const res = await callOnce(req, attempt);
      try {
        const data = parseStyleGuide(res.text);
        await opts.onCall?.(res, true);
        return data;
      } catch (err) {
        if (!(err instanceof InvalidStyleGuideJson)) throw err;
        await opts.onCall?.(res, false);
        lastError = err.message;
      }
    }
    return { invalid: `Respuesta inválida en ${maxJsonRetries + 1} intentos. Último error: ${lastError}` };
  };

  const n = parts.length;
  const partials: StyleGuideData[] = [];
  for (const [i, part] of parts.entries()) {
    opts.onProgress?.(n > 1 ? `Procesando parte ${i + 1} de ${n}` : 'Procesando la conversación');
    const result = await callValid({
      kind: 'guia',
      prompt: renderGuidePrompt(part, { partIndex: i, totalParts: n, manuscript: opts.manuscript, template: opts.guideTemplate }),
      documents: part.kind === 'pdf' ? part.pdf.segments.map((s) => ({ name: s.name, bytes: s.bytes })) : [],
    });
    if ('invalid' in result) {
      return {
        status: 'ERROR',
        data: null,
        error: n > 1 ? `Parte ${i + 1} de ${n}: ${result.invalid}` : result.invalid,
        model,
        calls,
        parts: n,
        mergedBy: null,
      };
    }
    partials.push(result);
  }

  if (n === 1) return { status: 'LISTO', data: partials[0], error: null, model, calls, parts: 1, mergedBy: 'unica' };

  opts.onProgress?.(`Combinando las ${n} partes en una sola guía`);
  try {
    const merged = await callValid({ kind: 'combinar', prompt: renderMergePrompt(partials, opts.mergeTemplate), documents: [], partials });
    if (!('invalid' in merged)) return { status: 'LISTO', data: merged, error: null, model, calls, parts: n, mergedBy: 'modelo' };
    console.warn(`[guía] la combinación con el modelo falló (${merged.invalid}); se usa la unión en código`);
  } catch (err) {
    console.warn(`[guía] la combinación con el modelo falló (${err instanceof Error ? err.message : err}); se usa la unión en código`);
  }
  return { status: 'LISTO', data: mergeGuidesInCode(partials), error: null, model, calls, parts: n, mergedBy: 'codigo' };
}
