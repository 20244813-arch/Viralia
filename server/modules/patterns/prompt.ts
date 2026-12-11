import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReferenceVideo } from './selection.js';

// Rellena prompts/02_patrones.md con {json_videos}: los datos del video y su análisis, sin campos largos que no aportan.

const PROMPT_FILE = path.resolve(process.cwd(), 'prompts/02_patrones.md');

export const platformLabel = (p: ReferenceVideo['platform']) => (p === 'TIKTOK' ? 'TikTok' : 'Instagram');

export function videoForPrompt(v: ReferenceVideo) {
  const a = v.analysis;
  return {
    video_id: v.id,
    cuenta: `@${v.account}`,
    fuente: v.source,
    plataforma: platformLabel(v.platform),
    views: v.views,
    likes: v.likes,
    guardados: v.saves,
    // Instagram sin views: la métrica de referencia son likes + comentarios
    ...(v.usesAltMetric ? { comentarios: v.comments, metrica: 'likes + comentarios (sin views)' } : {}),
    url: v.url,
    fecha: v.publishedAt?.toISOString().slice(0, 10) ?? null,
    ...(v.labels.length ? { etiqueta: v.labels.join(', ') } : {}),
    hook_texto_pantalla: a.hook_texto_pantalla,
    hook_audio: a.hook_audio,
    formato_visual: a.formato_visual,
    tipo_hook: a.tipo_hook,
    tropes: a.tropes,
    emocion: a.emocion_disparada,
    por_que_funciona: a.por_que_funciona,
    idioma: a.idioma,
  };
}

export function renderPatternsPrompt(videos: ReferenceVideo[], template = readFileSync(PROMPT_FILE, 'utf8')): string {
  const json = JSON.stringify(videos.map(videoForPrompt), null, 1);
  // Con una función: si el reemplazo fuera texto, "$&", "$'" o "$$" dentro de un hook se interpretarían como patrones
  return template.replace('{json_videos}', () => json);
}

/** Estimación gruesa (≈3.5 caracteres por token) para avisar del costo antes de generar. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 3.5);
