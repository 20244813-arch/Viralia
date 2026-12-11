import { useEffect, useRef, useState } from 'react';
import type { AnalysisStatus, VideoDetail } from '../../../shared/airtable';
import { getVideoDetail, retryAnalysis } from '../api';

export const STATUS_LABEL: Record<AnalysisStatus | 'SIN_ANALIZAR', string> = {
  SIN_ANALIZAR: 'Sin analizar',
  PENDIENTE: 'Pendiente',
  PROCESANDO: 'Procesando',
  LISTO: 'Listo',
  INCOMPLETO: 'Incompleto',
  ERROR: 'Error',
};

export const STATUS_STYLE: Record<AnalysisStatus | 'SIN_ANALIZAR', string> = {
  SIN_ANALIZAR: 'bg-stone-100 text-stone-600',
  PENDIENTE: 'bg-sky-50 text-sky-800',
  PROCESANDO: 'bg-indigo-100 text-indigo-800',
  LISTO: 'bg-emerald-100 text-emerald-800',
  INCOMPLETO: 'bg-amber-100 text-amber-900',
  ERROR: 'bg-red-100 text-red-800',
};

export function StatusBadge({ status }: { status: AnalysisStatus | null }) {
  const key = status ?? 'SIN_ANALIZAR';
  return (
    <span className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_STYLE[key]}`}>
      {STATUS_LABEL[key]}
    </span>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-stone-500">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap text-sm text-stone-800">{children ?? <span className="text-stone-400">—</span>}</dd>
    </div>
  );
}

const asText = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** Panel lateral con todos los campos del análisis de un video. */
export default function AnalysisDetail({ videoId, onClose, onChanged }: { videoId: string; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<VideoDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Si se abre otro video mientras carga, la respuesta del anterior se descarta
  const current = useRef(videoId);
  current.current = videoId;
  const load = () =>
    getVideoDetail(videoId)
      .then((d) => {
        if (current.current !== videoId) return;
        setDetail(d);
        setError(null);
      })
      .catch((e) => current.current === videoId && setError(e instanceof Error ? e.message : 'No se pudo cargar'));

  useEffect(() => {
    void load();
  }, [videoId]);

  // Mientras está en cola o procesando, se actualiza solo
  const status = detail?.analysis?.status;
  useEffect(() => {
    if (status !== 'PENDIENTE' && status !== 'PROCESANDO') return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [status]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const retry = async () => {
    setBusy(true);
    try {
      await retryAnalysis([videoId]);
      await load();
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  const a = detail?.analysis;
  const d = a?.data ?? null;
  const captura = (d?.captura_libro ?? null) as { aparece?: boolean; texto_visible?: string | null; frase_destacada?: string | null } | null;
  const textos = Array.isArray(d?.texto_completo_pantalla) ? (d!.texto_completo_pantalla as string[]) : [];
  const tropes = Array.isArray(d?.tropes) ? (d!.tropes as string[]) : [];

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={onClose}>
      <aside
        className="h-full w-full max-w-2xl overflow-y-auto bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Detalle del análisis"
      >
        <div className="flex items-start gap-3">
          <div>
            <h2 className="text-lg font-bold">{detail ? `@${detail.account}` : 'Cargando…'}</h2>
            {detail && (
              <a href={detail.url} target="_blank" rel="noreferrer" className="break-all text-sm text-sky-700 underline">
                {detail.url}
              </a>
            )}
          </div>
          <button onClick={onClose} className="ml-auto rounded border border-stone-300 px-2 py-1 text-sm hover:bg-stone-50">
            Cerrar
          </button>
        </div>
        {error && <p className="mt-4 text-sm text-red-700">{error}</p>}

        {detail && (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
              <StatusBadge status={a?.status ?? null} />
              {a && (
                <span className="text-stone-500">
                  {a.method === 'mock_fixtures' ? 'Simulado (fixtures)' : a.method} · {a.model ?? 'sin modelo'} · {a.attempts}{' '}
                  intento(s)
                  {a.analyzedAt && ` · ${new Date(a.analyzedAt).toLocaleString('es-PE')}`}
                </span>
              )}
              {(a?.status === 'INCOMPLETO' || a?.status === 'ERROR') && (
                <button
                  onClick={() => void retry()}
                  disabled={busy}
                  className="rounded-md bg-stone-900 px-3 py-1 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-50"
                >
                  {busy ? 'Encolando…' : 'Reintentar'}
                </button>
              )}
            </div>

            {a?.incompleteReason && (
              <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <strong>Incompleto:</strong> {a.incompleteReason}. No se usará en la biblioteca de patrones.
              </p>
            )}
            {a?.error && (
              <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
                <strong>{a.status === 'ERROR' ? 'Error' : 'Nota'}:</strong> {a.error}
              </p>
            )}
            {!a && <p className="mt-4 text-sm text-stone-500">Este video aún no tiene análisis. Usa "Analizar pendientes".</p>}

            {d && (
              <dl className="mt-5 grid gap-4">
                <Field label="Hook en pantalla (primeros 3 s)">{asText(d.hook_texto_pantalla)}</Field>
                <Field label="Hook en audio">{asText(d.hook_audio)}</Field>
                <Field label="Todo el texto en pantalla">
                  {textos.length ? (
                    <ol className="list-decimal space-y-2 pl-5">
                      {textos.map((t, i) => (
                        <li key={i}>{t}</li>
                      ))}
                    </ol>
                  ) : null}
                </Field>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="Tipo de hook">{asText(d.tipo_hook)}</Field>
                  <Field label="Emoción">{asText(d.emocion_disparada)}</Field>
                  <Field label="Idioma">{asText(d.idioma)}</Field>
                </div>
                <Field label="Tropes">
                  {tropes.length ? (
                    <div className="flex flex-wrap gap-1">
                      {tropes.map((t) => (
                        <span key={t} className="rounded-full bg-rose-50 px-2 py-0.5 text-xs text-rose-800">
                          {t}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </Field>
                <Field label="Por qué funciona">{asText(d.por_que_funciona)}</Field>
                <Field label="Formato visual">{asText(d.formato_visual)}</Field>
                <Field label="Libro identificado">{asText(d.libro_identificado)}</Field>
                <Field label="Captura del libro">
                  {captura ? (captura.aparece ? 'Sí aparece' : 'No aparece') : null}
                </Field>
                {captura?.aparece && (
                  <>
                    <Field label="Texto visible en la captura">{asText(captura.texto_visible)}</Field>
                    <Field label="Frase destacada">{asText(captura.frase_destacada)}</Field>
                  </>
                )}
                <Field label="Descripción que leyó el modelo">{asText(d.descripcion)}</Field>
              </dl>
            )}

            {detail.knownHookText && (
              <div className="mt-6 border-t border-stone-200 pt-4">
                <Field label="Hook registrado en Airtable (Hook text)">{detail.knownHookText}</Field>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
