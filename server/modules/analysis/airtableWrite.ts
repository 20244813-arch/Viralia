import type { AirtableClient } from '../airtable/client.js';
import { isMapped, type SourceMapping } from '../airtable/mapping.js';
import type { VideoAnalysisData } from './schema.js';

// Escribe el análisis en la fila de Airtable del video, SOLO si la fuente tiene campos
// de escrituraAnalisis mapeados en config/airtable-fields.json. Hoy están todos en null: no se escribe.

export function hasAnalysisWriteFields(source: SourceMapping): boolean {
  return Object.values(source.escrituraAnalisis).some(isMapped);
}

/** Campos a escribir según el mapeo; omite los que no están mapeados. */
export function buildAnalysisFields(
  source: SourceMapping,
  status: 'LISTO' | 'INCOMPLETO',
  data: VideoAnalysisData,
): Record<string, string> {
  const w = source.escrituraAnalisis;
  const out: Record<string, string> = {};
  const put = (field: string | null, value: string | null | undefined) => {
    if (isMapped(field) && value != null && value !== '') out[field] = value;
  };
  put(w.hookDetectado, data.hook_texto_pantalla);
  put(w.textoPantalla, data.texto_completo_pantalla.join('\n\n'));
  put(w.tipoHook, data.tipo_hook);
  put(w.tropes, data.tropes.join(', '));
  put(w.porQueFunciona, data.por_que_funciona);
  put(w.estadoAnalisis, status === 'LISTO' ? 'Listo' : 'Incompleto');
  return out;
}

export interface AnalysisTarget {
  table: string;
  recordId: string;
  source: SourceMapping;
}

/** Devuelve cuántas filas se escribieron (0 si ninguna fuente tiene campos configurados). */
export async function writeAnalysisToAirtable(
  client: AirtableClient,
  targets: AnalysisTarget[],
  status: 'LISTO' | 'INCOMPLETO',
  data: VideoAnalysisData,
): Promise<number> {
  let written = 0;
  for (const t of targets) {
    if (!hasAnalysisWriteFields(t.source)) continue;
    const fields = buildAnalysisFields(t.source, status, data);
    if (!Object.keys(fields).length) continue;
    await client.updateRecord(t.table, t.recordId, fields);
    written++;
  }
  return written;
}
