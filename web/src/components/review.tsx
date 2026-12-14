import { alertReasons, needsAlert, scoreTone, type HookReview, type ReviewStatus } from '../../../shared/review';

// Puntaje, indicadores y observaciones de la revisión de Gemini (fase 7).

const TONE_CLASS = {
  verde: 'bg-emerald-600 text-white',
  amarillo: 'bg-amber-400 text-stone-900',
  rojo: 'bg-red-600 text-white',
} as const;

/** Puntaje de Gemini con su color (8–10 verde, 6–7 amarillo, menos de 6 rojo), o por qué no hay. */
export function ScoreBadge({ review, status }: { review: HookReview | null; status: ReviewStatus | null }) {
  if (review) {
    return (
      <span
        className={`rounded px-1.5 py-0.5 text-xs font-bold ${TONE_CLASS[scoreTone(review.score)]}`}
        title="Puntaje de Gemini (1–10)"
        data-tone={scoreTone(review.score)}
      >
        Gemini {review.score}/10
      </span>
    );
  }
  const text = status === 'pendiente' ? 'Revisión pendiente' : status === 'sin_revision' ? 'Sin revisión de Gemini' : 'Sin revisar';
  return <span className="rounded bg-stone-200 px-1.5 py-0.5 text-xs text-stone-700">{text}</span>;
}

function Indicator({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`text-xs font-medium ${ok ? 'text-emerald-800' : 'text-red-800'}`}>
      {ok ? '✓' : '✗'} {label}
    </span>
  );
}

/** Indicadores, alerta y observaciones de Gemini para un hook. */
export function ReviewPanel({ r }: { r: HookReview }) {
  const alert = needsAlert(r);
  return (
    <div className={`space-y-1.5 rounded-md border p-2 ${alert ? 'border-red-300 bg-red-50' : 'border-emerald-200 bg-emerald-50/50'}`}>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <Indicator ok={r.proofValid} label="Proof válido" />
        <Indicator ok={r.faithful} label="Fiel al pasaje" />
        <Indicator ok={r.followsGuide} label="Respeta la guía" />
      </div>
      {alert && <p className="text-xs font-semibold text-red-800">⚠ Revisar antes de usar: {alertReasons(r).join(', ')}.</p>}
      {r.notes && (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium text-stone-700">Observaciones de Gemini</summary>
          <p className="mt-1 whitespace-pre-wrap text-stone-700">{r.notes}</p>
        </details>
      )}
    </div>
  );
}
