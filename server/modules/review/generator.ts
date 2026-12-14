import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ApiError, FinishReason, GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import {
  PermanentAnalysisError,
  TemporaryAnalysisError,
  ZERO_USAGE,
  type AnalyzerResponse,
  type CallUsage,
} from '../analysis/analyzer.js';
import { ReviewOutputSchema } from './schema.js';

// Revisor independiente: Gemini Flash revisa el resultado de Claude (prompts/05_supervisor.md).
// "mock_fixtures" (modo simulado, fixtures/supervisor) y "gemini" (modo live, fase 10: implementado, NO ejecutado).

/** Gemini Flash estable vigente (diciembre de 2026). */
export const REVIEW_MODEL = 'gemini-3.8-flash';

export interface ReviewGenerator {
  method: string;
  model: string;
  mock: boolean;
  /** attempt: 0 en el primer intento (el mock rota los fixtures con él) */
  call(prompt: string, attempt: number): Promise<AnalyzerResponse>;
}

// ---------- Modo simulado ----------

export const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures/supervisor');

export function loadReviewFixtures(dir = FIXTURES_DIR): string[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (!files.length) throw new Error(`No hay fixtures en ${dir}`);
  return files.map((f) => readFileSync(path.join(dir, f), 'utf8'));
}

export function createMockReviewGenerator(opts: { fixtures?: string[]; delayMs?: number } = {}): ReviewGenerator {
  let fixtures = opts.fixtures;
  const delayMs = opts.delayMs ?? 800;
  return {
    method: 'mock_fixtures',
    model: REVIEW_MODEL,
    mock: true,
    async call(_prompt, attempt) {
      fixtures ??= loadReviewFixtures();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return { text: fixtures[attempt % fixtures.length], model: REVIEW_MODEL, usage: ZERO_USAGE };
    },
  };
}

// ---------- Modo live (fase 10): implementado, NO ejecutado ----------

/**
 * Precio de Gemini 3.8 Flash por millón de tokens (los de razonamiento se cobran como salida).
 * Sube el 1 de enero de 2027: hasta el 31/12/2026 $0.75 / $3.75; desde entonces $1.50 / $7.50.
 */
export function geminiCostUsd(u: Omit<CallUsage, 'costUsd'>, at = new Date()): number {
  const p = at < new Date('2027-01-01T00:00:00Z') ? { input: 0.75, output: 3.75, cache: 0.075 } : { input: 1.5, output: 7.5, cache: 0.15 };
  const usd = (u.inputTokens * p.input + u.cacheReadTokens * p.cache + u.outputTokens * p.output) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

const RESPONSE_SCHEMA = z.toJSONSchema(ReviewOutputSchema);

export function createLiveReviewGenerator(opts: { apiKey: string; model?: string }): ReviewGenerator {
  const model = opts.model ?? REVIEW_MODEL;
  const ai = new GoogleGenAI({ apiKey: opts.apiKey, httpOptions: { timeout: 5 * 60 * 1000 } });
  return {
    method: 'gemini',
    model,
    mock: false,
    async call(prompt) {
      let res;
      try {
        // Salida JSON estructurada: Gemini responde con el formato exacto de prompts/05_supervisor.md
        res = await ai.models.generateContent({
          model,
          contents: prompt,
          config: { responseMimeType: 'application/json', responseJsonSchema: RESPONSE_SCHEMA },
        });
      } catch (err) {
        const status = err instanceof ApiError ? err.status : undefined;
        const msg = err instanceof Error ? err.message : String(err);
        if (status === 429 || (status != null && status >= 500) || status == null) throw new TemporaryAnalysisError(`Gemini: ${msg}`);
        throw new PermanentAnalysisError(`Gemini rechazó la solicitud (${status}): ${msg}`);
      }
      const u = res.usageMetadata;
      const cached = u?.cachedContentTokenCount ?? 0;
      const usage = {
        inputTokens: (u?.promptTokenCount ?? 0) - cached,
        // Los tokens de razonamiento se cobran como salida
        outputTokens: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0),
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      };
      const response: AnalyzerResponse = { text: res.text ?? '', model, usage: { ...usage, costUsd: geminiCostUsd(usage) } };
      const finish = res.candidates?.[0]?.finishReason;
      if (res.promptFeedback?.blockReason || finish === FinishReason.SAFETY) {
        throw new PermanentAnalysisError('Gemini bloqueó la revisión por sus filtros de seguridad.', response);
      }
      if (!response.text.trim()) throw new TemporaryAnalysisError('Gemini devolvió una respuesta vacía.', response);
      return response;
    },
  };
}
