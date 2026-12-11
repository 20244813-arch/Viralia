// Tipos de la biblioteca de patrones compartidos entre el servidor y la web.

export type LibraryStatus = 'PENDIENTE' | 'PROCESANDO' | 'LISTO' | 'ERROR';

export interface ReferenceFiltersInput {
  fuentes: 'propia' | 'externa' | 'ambas';
  cuentas: string[];
  etiquetas: string[];
  plataforma: 'todas' | 'TIKTOK' | 'INSTAGRAM';
  minViews?: number;
  maxViews?: number;
  desde?: string;
  hasta?: string;
  tropes: string[];
  tiposHook: string[];
  maxVideos: number;
}

export interface FilterOption {
  value: string;
  n: number;
}

export interface PatternFilterOptions {
  cuentas: FilterOption[];
  etiquetas: FilterOption[];
  tiposHook: FilterOption[];
  tropes: FilterOption[];
  /** Videos con análisis listo (los únicos que entran en la biblioteca) */
  listos: number;
  minVideos: number;
  maxVideosLimit: number;
  aiMode: 'mock' | 'live';
}

export interface SelectionPreview {
  /** Videos que se enviarán (respetando el tope) */
  videos: number;
  /** Videos que cumplen los filtros */
  matched: number;
  propios: number;
  externos: number;
  estimatedInputTokens: number;
  /** Solo en modo live; en simulado es 0 */
  estimatedCostUsd: number;
  enough: boolean;
  minVideos: number;
}

export interface Evidence {
  video_id: string;
  cuenta: string;
  fuente: 'propia' | 'externa';
  plataforma: 'TikTok' | 'Instagram';
  views: number | null;
  url: string;
  hook: string;
}

export interface Pattern {
  id: string;
  nombre: string;
  descripcion: string;
  tipo_hook: string;
  formato_visual: string;
  tropes_asociados: string[];
  emocion: string;
  por_que_funciona: string;
  evidencia: Evidence[];
  fuerza: 'alta' | 'media';
  plantilla_hook: string;
}

export interface PatternLibraryData {
  patrones: Pattern[];
  observaciones_generales: string[];
  que_evitar: string[];
}

export interface LibraryChecks {
  videosEnviados: number;
  patrones: number;
  evidencias: number;
  evidenciaDescartada: { patron: string; video: string; motivo: string }[];
  datosCorregidos: { patron: string; video_id: string; campos: string[] }[];
  fuerzaAjustada: string[];
  patronesDescartados: { id: string; nombre: string; motivo: string }[];
  videosCitados: number;
}

export interface LibrarySummary {
  id: string;
  version: number;
  analysisId: string | null;
  status: LibraryStatus;
  method: string;
  model: string | null;
  mock: boolean;
  videos: number;
  patrones: number | null;
  filters: ReferenceFiltersInput;
  error: string | null;
  attempts: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface LibraryDetail extends LibrarySummary {
  data: PatternLibraryData | null;
  checks: LibraryChecks | null;
}
