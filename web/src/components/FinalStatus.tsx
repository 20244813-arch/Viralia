import type { AirtableSendState } from '../../../shared/improve';

// Etiqueta FINAL y estado del envío a "Hooks virales" (enviado / pendiente / error).

const STYLE = {
  enviado: ['Enviado a Airtable', 'bg-emerald-100 text-emerald-800'],
  pendiente: ['Pendiente de enviar', 'bg-amber-100 text-amber-900'],
  error: ['Error al enviar', 'bg-red-100 text-red-800'],
} as const;

export function FinalTag() {
  return <span className="rounded bg-rose-600 px-1.5 py-0.5 text-xs font-bold tracking-wide text-white">FINAL</span>;
}

export function AirtableStatus({
  state,
  onRetry,
  busy = false,
}: {
  state: AirtableSendState | null;
  onRetry?: () => void;
  busy?: boolean;
}) {
  if (!state) return null;
  const [text, cls] = STYLE[state.status];
  return (
    <div className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded px-1.5 py-0.5 font-semibold ${cls}`} title={state.recordId ? `Registro ${state.recordId}` : undefined}>
          {text}
        </span>
        {state.status === 'enviado' && state.sentAt && (
          <span className="text-stone-500">{new Date(state.sentAt).toLocaleString('es')}</span>
        )}
        {state.status !== 'enviado' && onRetry && (
          <button
            onClick={onRetry}
            disabled={busy}
            className="rounded border border-stone-300 px-2 py-0.5 text-stone-700 hover:bg-stone-100 disabled:opacity-50"
          >
            {busy ? 'Enviando…' : 'Reintentar envío'}
          </button>
        )}
      </div>
      {state.error && <p className={state.status === 'error' ? 'text-red-800' : 'text-amber-900'}>{state.error}</p>}
      {state.skipped.length > 0 && (
        <p className="text-stone-500">
          No se escribió {state.skipped.map((s) => `"${s}"`).join(', ')}: el campo no existe en la tabla (ver "Verificar Airtable").
        </p>
      )}
    </div>
  );
}
