// Revisión de Gemini (fase 7): tipos y reglas de presentación compartidas entre el servidor y la web.

export interface HookReview {
  /** 1–10 */
  score: number;
  proofValid: boolean;
  faithful: boolean;
  followsGuide: boolean;
  notes: string;
  /** Opción que Gemini considera mejor: 0 = hook principal, N = variación N (null si no dio una válida) */
  bestOption: number | null;
}

export type ReviewStatus = 'pendiente' | 'ok' | 'sin_revision';

export interface IgnoredReview {
  hook_id: string;
  pasaje_rank: number | null;
  motivo: string;
}

/** Resumen guardado en el análisis */
export interface AnalysisReview {
  status: ReviewStatus;
  comentario_general: string | null;
  /** Por qué no hay revisión (falta GEMINI_API_KEY, Gemini falló…) */
  error: string | null;
  /** Revisiones que no correspondían a un hook real, con puntaje fuera de 1–10, etc. */
  ignoradas: IgnoredReview[];
  /** Avisos que no descartan la revisión (p. ej., una mejor_variacion inexistente) */
  avisos: string[];
  revisados: number;
  total: number;
  model: string | null;
  mock: boolean;
}

export type ScoreTone = 'verde' | 'amarillo' | 'rojo';

/** 8–10 verde, 6–7 amarillo, menos de 6 rojo */
export const scoreTone = (score: number): ScoreTone => (score >= 8 ? 'verde' : score >= 6 ? 'amarillo' : 'rojo');

/** Alerta: puntaje menor a 6 o algún indicador en ✗ */
export const needsAlert = (r: HookReview) => r.score < 6 || !r.proofValid || !r.faithful || !r.followsGuide;

/** Los motivos de la alerta, para mostrarlos */
export function alertReasons(r: HookReview): string[] {
  const out: string[] = [];
  if (r.score < 6) out.push(`puntaje ${r.score}`);
  if (!r.proofValid) out.push('proof no válido');
  if (!r.faithful) out.push('no es fiel al pasaje');
  if (!r.followsGuide) out.push('no respeta la guía');
  return out;
}

export type SortBy = 'rank' | 'puntaje';

/**
 * Ordena las tarjetas: por rank de Claude (por defecto) o por puntaje de Gemini (mayor primero;
 * a igual puntaje, por rank; los que no tienen revisión van al final).
 */
export function sortPassages<T extends { rank: number; hooks: { review: HookReview | null }[] }>(passages: T[], by: SortBy): T[] {
  const best = (p: T) => Math.max(-1, ...p.hooks.map((h) => h.review?.score ?? -1));
  return [...passages].sort((a, b) => (by === 'puntaje' ? best(b) - best(a) : 0) || a.rank - b.rank);
}
