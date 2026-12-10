import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

// Carga y valida config/airtable-fields.json.
// Un campo en null = no existe o no se usa; Viralia funciona sin él.

const FieldName = z.string().trim().min(1).nullable();

const ReadFields = z.object({
  id: z.string().min(1),
  link: z.string().min(1),
  cuenta: z.string().min(1),
  plataforma: FieldName,
  views: FieldName,
  likes: FieldName,
  guardados: FieldName,
  comentarios: FieldName,
  shares: FieldName.default(null),
  fecha: FieldName,
  descripcion: FieldName,
  etiqueta: FieldName,
  hookConocido: FieldName,
});

const AnalysisWriteFields = z.object({
  hookDetectado: FieldName,
  textoPantalla: FieldName,
  tipoHook: FieldName,
  tropes: FieldName,
  porQueFunciona: FieldName,
  estadoAnalisis: FieldName,
});

const Platform = z.enum(['TIKTOK', 'INSTAGRAM']);

const SourceConfig = z.object({
  plataformaPorDefecto: Platform,
  valoresPlataforma: z.record(z.string(), Platform).default({}),
  lectura: ReadFields,
  escrituraAnalisis: AnalysisWriteFields,
});

const HookWriteFields = z.object({
  hookFinal: z.string().min(1),
  libro: FieldName,
  capitulo: FieldName,
  paginas: FieldName,
  pasaje: FieldName,
  frasePantalla: FieldName,
  why: FieldName,
  proofLink: FieldName,
  proofCuentaViews: FieldName,
  fuente: FieldName,
  formatoSugerido: FieldName,
  puntajeGemini: FieldName,
});

export const AirtableMappingSchema = z.object({
  propia: SourceConfig.extend({ tabla: z.string().min(1) }),
  externa: SourceConfig,
  hooks: z.object({
    escritura: HookWriteFields,
    valoresFuente: z.object({ PROPIA: z.string().min(1), EXTERNA: z.string().min(1) }),
  }),
});

export type AirtableMapping = z.infer<typeof AirtableMappingSchema>;
export type SourceMapping = z.infer<typeof SourceConfig>;
export type ReadFieldKey = keyof z.infer<typeof ReadFields>;
export type AnalysisWriteKey = keyof z.infer<typeof AnalysisWriteFields>;
export type HookWriteKey = keyof z.infer<typeof HookWriteFields>;

export const MAPPING_FILE = path.resolve(process.cwd(), 'config/airtable-fields.json');

/** Lee el archivo en cada llamada, para que un cambio se note al pulsar "Verificar Airtable". */
export function loadMapping(file = MAPPING_FILE): AirtableMapping {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`No se pudo leer ${path.basename(file)}: ${err instanceof Error ? err.message : err}`);
  }
  const parsed = AirtableMappingSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`config/airtable-fields.json no es válido: ${problems}`);
  }
  return parsed.data;
}

/** true si el dato está mapeado (no null). Sirve para ocultar filtros como "etiqueta". */
export const isMapped = (name: string | null | undefined): name is string => typeof name === 'string' && name.length > 0;
