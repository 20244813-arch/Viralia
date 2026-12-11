// Tipos de Airtable compartidos entre servidor y web: verificación, sincronización y lista de videos.

export type CheckSeverity = 'error' | 'aviso';

export interface MappingProblem {
  severity: CheckSeverity;
  /** Dónde está el problema, p. ej. 'Fuente externa · tabla "Virales externos"' */
  where: string;
  message: string;
}

/** Una comprobación de "Verificar Airtable", con su resultado. */
export interface CheckItem {
  status: 'ok' | CheckSeverity;
  /** Grupo: "Configuración", "Permisos", 'Fuente externa · tabla "Virales externos"'… */
  where: string;
  /** Qué se comprobó, p. ej. 'Campo "Views" (views)' */
  label: string;
  /** Resultado en detalle */
  message: string;
  /** Qué corregir (solo si no está OK) */
  fix?: string;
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
  /** Todas las comprobaciones, también las que salieron bien */
  checks: CheckItem[];
  /** Solo las comprobaciones con error o aviso */
  problems: MappingProblem[];
  tables: { fuente: 'propia' | 'externa' | 'hooks'; name: string | null; found: boolean }[];
  capabilities: AirtableCapabilities;
}

// ---------- Sincronización ----------

export type SourceKind = 'PROPIA' | 'EXTERNA';
export type Platform = 'TIKTOK' | 'INSTAGRAM';

export interface SyncRecordNote {
  recordId: string;
  reason: string;
}

export interface SyncSourceReport {
  kind: SourceKind;
  table: string;
  view: string | null;
  /** Páginas pedidas a Airtable (100 registros por página) */
  pages: number;
  /** Registros leídos de Airtable */
  read: number;
  /** Registros válidos (con los datos mínimos) */
  valid: number;
  /** Registros descartados y el motivo */
  skipped: SyncRecordNote[];
  /** Registros guardados con algún dato vacío o inválido (quedó en null) */
  warnings: SyncRecordNote[];
  /** Filas de esta fuente que quedaron en la base (videos con esta fuente) */
  storedVideos: number;
}

export interface SyncReport {
  startedAt: string;
  finishedAt: string;
  sources: SyncSourceReport[];
  /** Videos que aparecen en ambas fuentes y quedaron como uno solo */
  mergedAcrossSources: number;
  /** Filas repetidas dentro de una misma fuente (mismo video dos veces) */
  duplicatesWithinSource: number;
  created: number;
  updated: number;
  unchanged: number;
  /** Total de videos en la base después de sincronizar */
  totalVideos: number;
  /** Avisos del esquema (campos opcionales faltantes, tipos) */
  schemaWarnings: string[];
  /** Videos sin análisis encolados para analizar al terminar la sincronización */
  analysisEnqueued?: number;
}

// ---------- Lista de videos (pantalla Virales) ----------

export interface VideoListItem {
  id: string;
  url: string;
  platform: Platform;
  account: string;
  views: number | null;
  likes: number | null;
  saves: number | null;
  comments: number | null;
  shares: number | null;
  usesAltMetric: boolean;
  publishedAt: string | null;
  caption: string | null;
  sources: SourceKind[];
  analysisStatus: AnalysisStatus | null;
  /** Hook detectado (primeros 120 caracteres), si el análisis lo tiene */
  hookPreview: string | null;
  /** Motivo de INCOMPLETO o mensaje de ERROR */
  analysisNote: string | null;
}

export type AnalysisStatus = 'PENDIENTE' | 'PROCESANDO' | 'LISTO' | 'INCOMPLETO' | 'ERROR';
export type AnalysisFilter = 'todos' | 'SIN_ANALIZAR' | AnalysisStatus;

export interface VideoListResponse {
  items: VideoListItem[];
  total: number;
  page: number;
  pageSize: number;
  /** Totales sin filtros, para los contadores de la pantalla */
  counts: { all: number; propia: number; externa: number; ambas: number };
  /** Videos por estado de análisis (SIN_ANALIZAR = sin fila de análisis) */
  analysisCounts: Record<'SIN_ANALIZAR' | AnalysisStatus, number>;
  aiMode: 'mock' | 'live';
  lastSync: SyncReport | null;
}

export interface VideoDetail extends VideoListItem {
  analysis: {
    status: AnalysisStatus;
    method: string;
    model: string | null;
    attempts: number;
    incompleteReason: string | null;
    error: string | null;
    analyzedAt: string | null;
    airtableWrittenAt: string | null;
    /** JSON validado de prompts/01_video.md */
    data: Record<string, unknown> | null;
  } | null;
  knownHookText: string | null;
}
