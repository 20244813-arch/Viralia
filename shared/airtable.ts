// Resultado de "Verificar Airtable", compartido entre servidor y web.

export type CheckSeverity = 'error' | 'aviso';

export interface MappingProblem {
  severity: CheckSeverity;
  /** Dónde está el problema, p. ej. 'Fuente externa · tabla "Virales externos"' */
  where: string;
  message: string;
}

export interface AirtableCapabilities {
  /** El filtro por etiqueta se muestra solo si alguna fuente tiene el campo mapeado y existe */
  etiqueta: boolean;
  descripcion: boolean;
  /** Se escribe el análisis de video en Airtable solo si hay campos de escritura configurados */
  escrituraAnalisisPropia: boolean;
  escrituraAnalisisExterna: boolean;
}

export interface AirtableCheckReport {
  checkedAt: string;
  /** false si faltan AIRTABLE_TOKEN o AIRTABLE_BASE_ID */
  configured: boolean;
  /** true si no hay ningún problema de severidad "error" */
  ok: boolean;
  /** Error general (token inválido, sin conexión, archivo de mapeo inválido) */
  fatal?: string;
  problems: MappingProblem[];
  tables: { fuente: 'propia' | 'externa' | 'hooks'; name: string | null; found: boolean }[];
  capabilities: AirtableCapabilities;
}
