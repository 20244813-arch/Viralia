import { z } from 'zod';

// JSON de prompts/02_patrones.md, validado con Zod.
// La evidencia se acepta "suelta" aquí y luego se contrasta con la base (validate.ts):
// lo que diga el modelo sobre cuentas, views o URLs nunca se guarda sin verificar.

const loose = z.union([z.string(), z.number()]).nullish();

const RawEvidence = z.object({
  video_id: loose,
  cuenta: loose,
  fuente: loose,
  plataforma: loose,
  views: loose,
  url: loose,
  hook: loose,
});

const RawPattern = z.object({
  id: z.coerce.string().trim().min(1),
  nombre: z.string().trim().min(1),
  descripcion: z.string().trim().min(1),
  tipo_hook: z.string().trim().min(1),
  formato_visual: z.string().nullish().transform((v) => v ?? ''),
  tropes_asociados: z.array(z.string()).default([]),
  emocion: z.string().nullish().transform((v) => v ?? ''),
  por_que_funciona: z.string().trim().min(1),
  evidencia: z.array(RawEvidence).default([]),
  fuerza: z.string().transform((v) => (v.trim().toLowerCase() === 'alta' ? 'alta' : 'media')),
  plantilla_hook: z.string().trim().min(1),
});

export const RawLibrarySchema = z.object({
  patrones: z.array(RawPattern).min(1),
  observaciones_generales: z.array(z.string()).default([]),
  que_evitar: z.array(z.string()).default([]),
});
export type RawLibrary = z.infer<typeof RawLibrarySchema>;

// Formato ya verificado contra la base (lo que se guarda y ve la web)
export type { Evidence, Pattern, PatternLibraryData } from '../../../shared/patterns.js';

export class InvalidPatternsJson extends Error {}

/** Saca el JSON de la respuesta (tolera ```json … ``` o texto alrededor) y lo valida con Zod. */
export function parsePatterns(raw: string): RawLibrary {
  let body = raw.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) throw new InvalidPatternsJson('La respuesta no contiene un objeto JSON.');
  let json: unknown;
  try {
    json = JSON.parse(body.slice(start, end + 1));
  } catch (err) {
    throw new InvalidPatternsJson(`JSON mal formado: ${err instanceof Error ? err.message : err}`);
  }
  const parsed = RawLibrarySchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`)
      .join('; ');
    throw new InvalidPatternsJson(`El JSON no cumple el formato de prompts/02_patrones.md: ${problems}`);
  }
  return parsed.data;
}
