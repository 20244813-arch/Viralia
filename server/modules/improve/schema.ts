import { z } from 'zod';

// JSON de prompts/07_mejora.md: {"mensaje", "versiones": [{"hook", "cuerpo" | null, "que_cambio"}]}

const text = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => (v == null ? '' : String(v).trim()));

/** Tolerante en lo accesorio; estricto en lo que se guarda (cada versión necesita un hook). */
export const ChatResponseSchema = z.object({
  mensaje: text,
  versiones: z
    .array(
      z.object({
        hook: z.string().trim().min(1, 'falta el hook'),
        cuerpo: z
          .string()
          .nullish()
          .transform((v) => (v && v.trim() && !/^null$/i.test(v.trim()) ? v.trim() : null)),
        que_cambio: text,
      }),
    )
    .min(1, 'no trae ninguna versión'),
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

/** Esquema estricto para la salida estructurada del modo live. */
export const ChatOutputSchema = z.object({
  mensaje: z.string(),
  versiones: z.array(z.object({ hook: z.string(), cuerpo: z.string().nullable(), que_cambio: z.string() })),
});
