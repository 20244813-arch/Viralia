import { readFileSync } from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import {
  PermanentAnalysisError,
  TemporaryAnalysisError,
  type CallUsage,
  type VideoAnalyzer,
  type VideoInput,
} from './analyzer.js';

// Modo live: Claude Haiku con la herramienta web fetch abre el link del video y devuelve el JSON de prompts/01_video.md.
// IMPLEMENTADO PERO NO EJECUTADO: se prueba en la fase 10 (AI_MODE=live).

export const VIDEO_MODEL = 'claude-haiku-5-5';

/** Precio por millón de tokens de Claude Haiku 5.5 (hasta 100K tokens de prompt; por encima, el tramo largo). */
const PRICE = {
  base: { input: 0.1, output: 0.5 },
  long: { input: 0.5, output: 2.5 },
  longThreshold: 100_000,
  cacheReadFactor: 0.1,
  cacheWriteFactor: 1.25,
};

/** Costo en USD de una respuesta. Web fetch no tiene cargo aparte: solo cuentan los tokens. */
export function costUsd(u: Omit<CallUsage, 'costUsd'>): number {
  const promptTokens = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  const p = promptTokens > PRICE.longThreshold ? PRICE.long : PRICE.base;
  const usd =
    (u.inputTokens * p.input +
      u.cacheReadTokens * p.input * PRICE.cacheReadFactor +
      u.cacheWriteTokens * p.input * PRICE.cacheWriteFactor +
      u.outputTokens * p.output) /
    1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

const PROMPT_FILE = path.resolve(process.cwd(), 'prompts/01_video.md');

const fmtNum = (n: number | null) => (n == null ? 'sin dato' : n.toLocaleString('en-US'));

/** Rellena prompts/01_video.md con los datos del video. */
export function renderVideoPrompt(v: VideoInput, template = readFileSync(PROMPT_FILE, 'utf8')): string {
  const values: Record<string, string> = {
    platform: v.platform === 'TIKTOK' ? 'TikTok' : 'Instagram',
    video_url: v.url,
    views: fmtNum(v.views),
    likes: fmtNum(v.likes),
    saves: fmtNum(v.saves),
    account: `@${v.account}`,
    caption: v.caption ?? '(sin descripción en Airtable)',
  };
  return template.replace(/\{(\w+)\}/g, (m, key: string) => values[key] ?? m);
}

/** Errores del SDK → temporal (reintentar más tarde) o permanente. También lo usa la biblioteca de patrones. */
export function classify(err: unknown): Error {
  if (
    err instanceof Anthropic.RateLimitError ||
    err instanceof Anthropic.InternalServerError ||
    err instanceof Anthropic.APIConnectionError ||
    (err instanceof Anthropic.APIError && (err.status === 529 || err.status === 408 || err.status === 409))
  ) {
    return new TemporaryAnalysisError(`Claude no disponible por ahora: ${err.message}`);
  }
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new PermanentAnalysisError(`Credenciales de Claude inválidas (revisa ANTHROPIC_API_KEY): ${err.message}`);
  }
  if (err instanceof Anthropic.APIError) {
    return new PermanentAnalysisError(`Claude rechazó la solicitud (${err.status}): ${err.message}`);
  }
  return err instanceof Error ? err : new Error(String(err));
}

export function createLiveAnalyzer(opts: { apiKey: string; model?: string }): VideoAnalyzer {
  const model = opts.model ?? VIDEO_MODEL;
  // El SDK ya reintenta 2 veces los errores temporales; la cola reintenta después con espera creciente
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 2, timeout: 5 * 60 * 1000 });
  const tools: Anthropic.Messages.ToolUnion[] = [
    {
      type: 'web_fetch_20260318',
      name: 'web_fetch',
      max_uses: 3,
      allowed_domains: ['tiktok.com', 'instagram.com'],
      max_content_tokens: 30_000,
    },
  ];

  return {
    method: 'claude_web_fetch',
    model,
    mock: false,
    async call(input) {
      const messages: Anthropic.MessageParam[] = [{ role: 'user', content: renderVideoPrompt(input) }];
      const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      let container: string | undefined;
      let response: Anthropic.Message;

      try {
        // Web fetch corre en los servidores de Anthropic; si su ciclo se alarga, la respuesta llega
        // con stop_reason "pause_turn" y se reenvía tal cual para que continúe (máximo 5 veces).
        for (let resumes = 0; ; resumes++) {
          response = await client.messages.create({
            model,
            max_tokens: 16_000,
            output_config: { effort: 'medium' },
            tools,
            messages,
            ...(container ? { container } : {}),
          });
          usage.inputTokens += response.usage.input_tokens;
          usage.outputTokens += response.usage.output_tokens;
          usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
          usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;
          if (response.container?.id) container = response.container.id;

          if (response.stop_reason !== 'pause_turn') break;
          if (resumes >= 5) {
            throw new TemporaryAnalysisError('El análisis quedó en pausa tras 5 reanudaciones.', {
              text: '',
              model: response.model,
              usage: { ...usage, costUsd: costUsd(usage) },
            });
          }
          messages.push({ role: 'assistant', content: response.content });
        }
      } catch (err) {
        throw err instanceof TemporaryAnalysisError ? err : classify(err);
      }

      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      const result = { text, model: response.model, usage: { ...usage, costUsd: costUsd(usage) } };
      if (response.stop_reason === 'refusal') {
        throw new PermanentAnalysisError(
          `Claude se negó a analizar el video${response.stop_details?.category ? ` (${response.stop_details.category})` : ''}.`,
          result, // ya se cobró: se registra en el panel de costos
        );
      }
      return result;
    },
  };
}
