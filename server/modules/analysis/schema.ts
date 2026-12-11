import { z } from 'zod';

// JSON de prompts/01_video.md, validado con Zod.
// Los campos de texto opcionales aceptan null; los arreglos vacíos se aceptan.
// Datos que el modelo repite del video (video_url, cuenta, views…) se ignoran: la fuente de verdad es Airtable.

export const TIPOS_HOOK = [
  'POV/situación',
  'frase spicy',
  'trope reveal',
  'pregunta provocadora',
  'red flag/green flag',
  'no puedo creer que el libro diga esto',
  'comparación',
  'recomendación directa',
  'otro',
] as const;

export const EMOCIONES = ['curiosidad', 'deseo', 'indignación', 'ternura', 'shock', 'identificación', 'humor'] as const;

const text = z.string().nullable();

export const VideoAnalysisSchema = z.object({
  hook_texto_pantalla: text,
  hook_audio: text.default(null),
  texto_completo_pantalla: z.array(z.string()).default([]),
  captura_libro: z
    .object({
      aparece: z.boolean(),
      texto_visible: text.default(null),
      frase_destacada: text.default(null),
    })
    .default({ aparece: false, texto_visible: null, frase_destacada: null }),
  libro_identificado: text.default(null),
  formato_visual: text.default(null),
  /** Una de TIPOS_HOOK; un valor distinto se guarda como "otro" */
  tipo_hook: z
    .string()
    .transform((v) => (TIPOS_HOOK as readonly string[]).find((t) => t.toLowerCase() === v.trim().toLowerCase()) ?? 'otro'),
  tropes: z.array(z.string()).default([]),
  /** Una de EMOCIONES; se guarda en minúsculas */
  emocion_disparada: z.string().min(1).transform((v) => v.trim().toLowerCase()),
  por_que_funciona: z.string().min(1),
  idioma: z.string().transform((v) => (['es', 'en'].includes(v.trim().toLowerCase()) ? v.trim().toLowerCase() : 'otro')),
  /** Descripción (caption) del video tal como la vio el modelo, para detectar si copió el hook de ahí */
  descripcion: text.optional(),
  /** El modelo avisa aquí si no pudo abrir o leer el video */
  error: text.optional(),
});

export type VideoAnalysisData = z.infer<typeof VideoAnalysisSchema>;

export class InvalidAnalysisJson extends Error {}

/** Saca el JSON de la respuesta (tolera ```json … ``` o texto alrededor) y lo valida. */
export function parseAnalysis(raw: string): VideoAnalysisData {
  let body = raw.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) throw new InvalidAnalysisJson('La respuesta no contiene un objeto JSON.');

  let json: unknown;
  try {
    json = JSON.parse(body.slice(start, end + 1));
  } catch (err) {
    throw new InvalidAnalysisJson(`JSON mal formado: ${err instanceof Error ? err.message : err}`);
  }
  const parsed = VideoAnalysisSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`)
      .join('; ');
    throw new InvalidAnalysisJson(`El JSON no cumple el formato de prompts/01_video.md: ${problems}`);
  }
  return parsed.data;
}

/** Compara textos ignorando mayúsculas, espacios y saltos de línea. */
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Un análisis es "incompleto" si no hay hook en pantalla, está vacío o es la descripción del video copiada.
 * Los incompletos se guardan, pero no se usan en la biblioteca de patrones.
 */
export function incompleteReason(data: VideoAnalysisData, videoCaption: string | null): string | null {
  const hook = data.hook_texto_pantalla;
  const modelError = data.error?.trim() ? ` (el análisis dice: ${data.error.trim()})` : '';
  if (hook == null) return `hook_texto_pantalla es null${modelError}`;
  if (!hook.trim()) return `hook_texto_pantalla está vacío${modelError}`;
  for (const [label, caption] of [
    ['la descripción del video', videoCaption],
    ['la descripción que leyó el modelo', data.descripcion ?? null],
  ] as const) {
    if (caption && squash(caption) === squash(hook)) return `hook_texto_pantalla es idéntico a ${label}`;
  }
  return null;
}
