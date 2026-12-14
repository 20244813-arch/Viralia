import { z } from 'zod';

// JSON de prompts/03_pasajes.md (pasada 1) y prompts/04_hooks.md (pasada 2), validados con Zod.
// La pasada 2 se acepta "tolerante" en lo que la validación tiene que MARCAR (0 o 2 hooks, cuerpo vacío,
// variaciones fuera de 3–5): así el pasaje se muestra en rojo en vez de perder toda la respuesta.

const text = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => (v == null ? '' : String(v).trim()));
const bool = z
  .union([z.boolean(), z.string()])
  .nullish()
  .transform((v) => v === true || (typeof v === 'string' && /^(true|s[ií]|yes)$/i.test(v.trim())));
const strings = z
  .array(z.union([z.string(), z.number()]))
  .nullish()
  .transform((v) => (v ?? []).map((x) => String(x).trim()).filter(Boolean));

// ---------- Pasada 1 ----------

const RawCandidate = z.object({
  capitulo: text,
  pagina_inicio: text,
  pagina_fin: text,
  pasaje_completo: z.string().trim().min(1),
  frase_clave: text,
  resumen_escena: text,
  tropes: strings,
  es_spoiler_final: bool,
  potencial_preliminar: z.coerce.number().min(0).max(10).catch(5),
});
export type Candidate = z.infer<typeof RawCandidate>;

export const CandidatesSchema = z.object({ candidatos: z.array(RawCandidate).default([]) });

// ---------- Pasada 2 ----------

const RawProof = z.object({
  patron: text,
  cuenta: text,
  fuente: text,
  plataforma: text,
  views: z.coerce.number().int().nullish().catch(null),
  url: text,
  hook_original: text,
  conexion: text,
  video_id: text.optional(),
});
export type RawProof = z.infer<typeof RawProof>;

const RawHook = z.object({
  hook_id: text,
  angulo: text,
  tipo_hook: text,
  hook: text,
  variaciones: strings,
  why_this_hook: text,
  proof: z.array(RawProof).nullish().transform((v) => v ?? []),
  formato_sugerido: text,
});
export type RawHook = z.infer<typeof RawHook>;

const RawPassage = z.object({
  rank: z.coerce.number().int().min(1),
  titulo: text,
  capitulo: text,
  paginas: text,
  pasaje_completo: z.string().trim().min(1),
  frase_para_pantalla: text,
  cuerpo: text,
  resumen_escena: text,
  tropes: strings,
  es_spoiler_final: bool,
  riesgo: text,
  hooks: z.array(RawHook).nullish().transform((v) => v ?? []),
});
export type RawPassage = z.infer<typeof RawPassage>;

export const HooksSchema = z.object({ pasajes: z.array(RawPassage).min(1) });
export type RawHooksResult = z.infer<typeof HooksSchema>;

export class InvalidModelJson extends Error {}

/** Saca el JSON de la respuesta (tolera ```json … ``` o texto alrededor) y lo valida. */
export function parseModelJson<T>(raw: string, schema: z.ZodType<T>, promptName: string): T {
  let body = raw.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) throw new InvalidModelJson('La respuesta no contiene un objeto JSON.');
  let json: unknown;
  try {
    json = JSON.parse(body.slice(start, end + 1));
  } catch (err) {
    throw new InvalidModelJson(`JSON mal formado: ${err instanceof Error ? err.message : err}`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`)
      .join('; ');
    throw new InvalidModelJson(`El JSON no cumple el formato de ${promptName}: ${problems}`);
  }
  return parsed.data;
}
