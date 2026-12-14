import { z } from 'zod';

// JSON de prompts/05_supervisor.md.
//  - ReviewOutputSchema: el formato exacto que se le pide a Gemini (salida estructurada en modo live)
//  - ReviewResponseSchema: lo que se acepta al leer la respuesta (tolerante en los tipos; los valores
//    fuera de rango o que no corresponden a un hook real se descartan después, en review.ts)

export const ReviewOutputSchema = z.object({
  revisiones: z.array(
    z.object({
      hook_id: z.string(),
      pasaje_rank: z.number().int(),
      puntaje: z.number().int().min(1).max(10),
      proof_valido: z.boolean(),
      fiel_al_pasaje: z.boolean(),
      respeta_guia: z.boolean(),
      observaciones: z.string(),
      mejor_variacion: z.string(),
    }),
  ),
  comentario_general: z.string(),
});

const text = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => (v == null ? '' : String(v).trim()));
const bool = z.union([z.boolean(), z.string()]).transform((v) => v === true || (typeof v === 'string' && /^(true|s[ií]|yes)$/i.test(v.trim())));

const RawReview = z.object({
  hook_id: text,
  pasaje_rank: z.coerce.number().int().nullish().catch(null),
  puntaje: z.coerce.number().nullish().catch(null),
  proof_valido: bool,
  fiel_al_pasaje: bool,
  respeta_guia: bool,
  observaciones: text,
  mejor_variacion: text,
});
export type RawReview = z.infer<typeof RawReview>;

export const ReviewResponseSchema = z.object({
  revisiones: z.array(RawReview).default([]),
  comentario_general: text,
});
export type RawReviewResponse = z.infer<typeof ReviewResponseSchema>;
