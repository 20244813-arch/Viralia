import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { StyleGuideData } from '../../../shared/styleGuide.js';
import {
  PermanentAnalysisError,
  TemporaryAnalysisError,
  ZERO_USAGE,
  type AnalyzerResponse,
} from '../analysis/analyzer.js';
import { classify } from '../analysis/liveAnalyzer.js';
import { sonnetCostUsd } from '../patterns/generator.js';
import { mergeGuidesInCode } from './schema.js';

// Interfaz común para generar la guía de estilo:
// "mock_fixtures" (modo simulado, fixtures/guia) y "claude" (Claude Sonnet con PDF como documentos, modo live, fase 10).

export const STYLE_GUIDE_MODEL = 'claude-sonnet-5-5';

export interface StyleGuideRequest {
  /** guia: extraer de una parte · combinar: unir guías parciales */
  kind: 'guia' | 'combinar';
  prompt: string;
  /** PDF de esta parte, en orden (van antes del texto, como recomienda la API) */
  documents: { name: string; bytes: Uint8Array }[];
  /** Solo en "combinar" */
  partials?: StyleGuideData[];
}

export interface StyleGuideGenerator {
  method: string;
  model: string;
  mock: boolean;
  call(req: StyleGuideRequest, attempt: number): Promise<AnalyzerResponse>;
}

// ---------- Modo simulado ----------

export const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures/guia');

export function loadGuideFixtures(dir = FIXTURES_DIR): string[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (!files.length) throw new Error(`No hay fixtures en ${dir}`);
  return files.map((f) => readFileSync(path.join(dir, f), 'utf8'));
}

export function createMockStyleGuideGenerator(opts: { fixtures?: string[]; delayMs?: number } = {}): StyleGuideGenerator {
  let fixtures = opts.fixtures;
  const delayMs = opts.delayMs ?? 1200;
  return {
    method: 'mock_fixtures',
    model: STYLE_GUIDE_MODEL,
    mock: true,
    async call(req, attempt) {
      fixtures ??= loadGuideFixtures();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      // Combinar: la misma unión que hace el código (sin modelo)
      const text = req.kind === 'combinar' ? JSON.stringify(mergeGuidesInCode(req.partials ?? [])) : fixtures[attempt % fixtures.length];
      return { text, model: STYLE_GUIDE_MODEL, usage: ZERO_USAGE };
    },
  };
}

// ---------- Modo live (fase 10): implementado, NO ejecutado ----------

export function createLiveStyleGuideGenerator(opts: { apiKey: string; model?: string }): StyleGuideGenerator {
  const model = opts.model ?? STYLE_GUIDE_MODEL;
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 2, timeout: 15 * 60 * 1000 });
  return {
    method: 'claude',
    model,
    mock: false,
    async call(req) {
      // Los PDF van como documento (no solo su texto) para que Claude lea también las capturas de pantalla
      const content: Anthropic.Beta.BetaContentBlockParam[] = [
        ...req.documents.map(
          (d): Anthropic.Beta.BetaRequestDocumentBlock => ({
            type: 'document',
            title: d.name,
            source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from(d.bytes).toString('base64') },
          }),
        ),
        { type: 'text', text: req.prompt },
      ];
      let message: Anthropic.Beta.BetaMessage;
      try {
        // Streaming: entrada grande (PDF) y respuesta larga. fallbacks "default": si Sonnet 5.5 se niega por política,
        // el servidor reintenta con el modelo de respaldo.
        message = await client.beta.messages
          .stream({
            model,
            max_tokens: 32_000,
            output_config: { effort: 'high' },
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            messages: [{ role: 'user', content }],
          })
          .finalMessage();
      } catch (err) {
        throw classify(err);
      }
      const u = message.usage;
      const usage = {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      };
      const text = message.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      // Aunque la respuesta no sirva, ya se cobró: va en el error para registrarla en el panel de costos
      const response: AnalyzerResponse = { text, model: message.model, usage: { ...usage, costUsd: sonnetCostUsd(usage) } };
      if (message.stop_reason === 'refusal') {
        throw new PermanentAnalysisError('Claude se negó a procesar la conversación.', response);
      }
      if (message.stop_reason === 'max_tokens') console.warn('[guía] la respuesta llegó al máximo de tokens');
      if (!text.trim()) throw new TemporaryAnalysisError('Claude devolvió una respuesta vacía.', response);
      return response;
    },
  };
}
