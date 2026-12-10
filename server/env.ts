import { z } from 'zod';

// Todas las variables se leen y validan aquí. Nunca se imprimen sus valores.
const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().min(1, 'falta DATABASE_URL'),
    APP_PASSWORD: z.string().min(8, 'APP_PASSWORD debe tener al menos 8 caracteres'),
    AI_MODE: z.enum(['mock', 'live']).default('mock'),

    // Airtable: se exigen al usarlas (fase 2), no al arrancar
    AIRTABLE_TOKEN: z.string().optional(),
    AIRTABLE_BASE_ID: z.string().optional(),
    AIRTABLE_VIEW: z.string().optional(),
    /** Tabla de la fuente A (la que contiene AIRTABLE_VIEW). Si falta, se usa propia.tabla del mapeo */
    AIRTABLE_OWN_TABLE: z.string().optional(),
    AIRTABLE_EXTERNAL_TABLE: z.string().optional(),
    AIRTABLE_HOOKS_TABLE: z.string().optional(),

    // Solo obligatorias en modo live
    ANTHROPIC_API_KEY: z.string().optional(),
    GEMINI_API_KEY: z.string().optional(),

    // Paralelismo de la cola
    QUEUE_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(3),
  })
  .superRefine((env, ctx) => {
    if (env.AI_MODE === 'live') {
      for (const key of ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', path: [key], message: `falta ${key} (obligatoria con AI_MODE=live)` });
        }
      }
    }
  });

export type Env = z.infer<typeof EnvSchema>;

function loadEnv(): Env {
  // AIRTABLE_API_KEY se acepta como otro nombre de AIRTABLE_TOKEN
  const parsed = EnvSchema.safeParse({
    ...process.env,
    AIRTABLE_TOKEN: process.env.AIRTABLE_TOKEN || process.env.AIRTABLE_API_KEY || undefined,
  });
  if (!parsed.success) {
    // Solo se listan los nombres de las variables con problemas, nunca sus valores
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    console.error(`Configuración inválida:\n${problems}\nRevisa tu .env (local) o las variables en Railway.`);
    process.exit(1);
  }
  return parsed.data;
}

export const env = loadEnv();
export const isMock = env.AI_MODE === 'mock';
