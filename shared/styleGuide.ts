// Tipos de la guía de estilo compartidos por el servidor y la web.

export interface StyleStructure {
  nombre: string;
  plantilla: string;
  ejemplo: string;
}

export interface StyleCorrection {
  antes: string;
  por_que_no: string;
  despues: string;
}

/** Formato de prompts/06_guia_estilo.md */
export interface StyleGuideData {
  tono: string;
  reglas: string[];
  estructuras: StyleStructure[];
  largo: string;
  usar: string[];
  evitar: string[];
  ejemplos_aprobados: string[];
  ejemplos_corregidos: StyleCorrection[];
}

export type StyleGuideStatus = 'PENDIENTE' | 'PROCESANDO' | 'LISTO' | 'ERROR';
/** Cómo llegó la conversación */
export type StyleSourceKind = 'texto' | 'json' | 'html' | 'pdf';

export interface StyleGuideSummary {
  id: string;
  status: StyleGuideStatus;
  sourceKind: StyleSourceKind;
  sourceTitle: string | null;
  sourceFiles: string[];
  book: { id: string; title: string } | null;
  /** true = es la guía en uso */
  isActive: boolean;
  method: string | null;
  model: string | null;
  mock: boolean;
  parts: number;
  pages: number | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface StyleGuideDetail extends StyleGuideSummary {
  data: StyleGuideData | null;
}

/**
 * Hay UNA sola guía (la conversación de ChatGPT se sube una vez).
 * current: la guía en uso · latest: la última subida, si está generándose o falló (la actual sigue en uso).
 */
export interface StyleGuideState {
  current: StyleGuideDetail | null;
  latest: StyleGuideSummary | null;
}

export interface StyleGuideOptions {
  aiMode: 'mock' | 'live';
  books: { id: string; title: string; author: string | null }[];
  limits: {
    /** Máximo de páginas por parte enviada a Claude */
    pagesPerPart: number;
    /** Máximo de MB por parte */
    mbPerPart: number;
    /** Máximo total de MB de PDF por subida */
    maxUploadMb: number;
  };
}

/** Pedido de generación. Exportaciones: la web extrae la conversación elegida y envía solo su texto. */
export interface CreateStyleGuideRequest {
  kind: 'texto' | 'json' | 'html' | 'pdf';
  /** texto, json, html: la conversación como texto */
  text?: string;
  /** Título de la conversación elegida o uno escrito a mano */
  title?: string;
  /** Archivo de donde salió (json/html) */
  fileName?: string;
  /** pdf: en el orden elegido (parte 1, parte 2…), en base64 */
  files?: { name: string; data: string }[];
  bookId?: string | null;
}
