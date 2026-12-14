import type { HookReview } from './review.js';

// Chat de mejora, historial de versiones y FINAL → Airtable (fase 8). Tipos compartidos entre el servidor y la web.

export type VersionOrigin = 'GENERADO' | 'CHAT' | 'MANUAL';

export interface HookVersionView {
  id: string;
  origin: VersionOrigin;
  /** GENERADO: 0 = hook principal, N = variación N; null en las del chat */
  position: number | null;
  /** "Hook", "Variación 2", "Chat 3"… */
  label: string;
  hook: string;
  /** Cuerpo propio de la versión (null = el del pasaje) */
  ownBody: string | null;
  /** El cuerpo que va con esta versión (el propio o el del pasaje) */
  body: string;
  /** "que_cambio" del chat */
  note: string | null;
  isFinal: boolean;
  /** Revisión de Gemini de esta versión: la pedida con el botón o, en el hook y sus variaciones, la de la fase 7 */
  review: HookReview | null;
  /** true si la revisión es la de la fase 7 (sobre el hook con sus variaciones), no una propia */
  reviewInherited: boolean;
  createdAt: string;
}

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Versión sobre la que se trabajaba (mensajes del usuario) */
  basedOnId: string | null;
  /** Versiones propuestas en esta respuesta (mensajes del asistente) */
  versionIds: string[];
  createdAt: string;
}

export type AirtableSendStatus = 'enviado' | 'pendiente' | 'error';

export interface AirtableSendState {
  status: AirtableSendStatus;
  recordId: string | null;
  error: string | null;
  sentAt: string | null;
  /** Campos mapeados que no se escribieron porque no existen en la tabla */
  skipped: string[];
}

export interface FinalSummary {
  versionId: string;
  label: string;
  hook: string;
  body: string;
  airtable: AirtableSendState | null;
}

export interface HookWorkspace {
  hookId: string;
  analysisId: string;
  passage: { rank: number; titulo: string; capitulo: string; paginas: string | null; cuerpo: string; pasaje_completo: string };
  book: string;
  versions: HookVersionView[];
  messages: ChatMessageView[];
  final: FinalSummary | null;
  /** El último mensaje del usuario no tiene respuesta (falló): se puede reintentar */
  pendingRetry: boolean;
  aiMode: 'mock' | 'live';
}

export interface ChatRequest {
  /** Vacío = reintentar el último mensaje sin respuesta */
  message?: string;
  /** Versión sobre la que se trabaja */
  versionId: string;
}

export interface MarkFinalRequest {
  /** Confirmación para reemplazar otra versión FINAL del mismo pasaje */
  replace?: boolean;
}
