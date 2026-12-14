import { useEffect, useRef, useState } from 'react';
import type { HookVersionView, HookWorkspace as Workspace } from '../../../shared/improve';
import { getHookWorkspace, markVersionFinal, retryHookAirtable, reviewHookVersion, sendHookChat } from '../api';
import { CopyButton, useCopy } from './copy';
import { AirtableStatus, FinalTag } from './FinalStatus';
import { ReviewPanel, ScoreBadge } from './review';

// Chat de mejora de un hook (izquierda) y su historial de versiones (panel lateral derecho):
// marcar FINAL (→ "Hooks virales" en Airtable) y pedir revisión a Gemini de una versión.

const QUICK = [
  'Más corto',
  'Prueba otro starter',
  'Cambia solo el cuerpo: más directo al remate',
  'Que no adelante el remate',
  'Más fiel al pasaje',
];

export default function HookWorkspace({
  hookId,
  initialOption,
  onClose,
  onChanged,
}: {
  hookId: string;
  /** 0 = hook, N = variación N (la opción donde se pulsó "Mejorar") */
  initialOption: number;
  onClose: () => void;
  /** Algo cambió (FINAL, envío): la página de resultados se recarga */
  onChanged: () => void;
}) {
  const [ws, setWs] = useState<Workspace | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const { copied, copy } = useCopy();

  useEffect(() => {
    let alive = true;
    getHookWorkspace(hookId)
      .then((w) => {
        if (!alive) return;
        setWs(w);
        const start = w.versions.find((v) => v.origin === 'GENERADO' && v.position === initialOption) ?? w.versions[0];
        setCurrent(start?.id ?? null);
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [hookId, initialOption]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [ws?.messages.length, busy]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  /** Corre una acción que devuelve el workspace actualizado. */
  const run = async (key: string, fn: () => Promise<Workspace>, changed = false) => {
    setBusy(key);
    setError(null);
    try {
      const w = await fn();
      setWs(w);
      if (changed) onChanged();
      return w;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // El mensaje del usuario queda guardado aunque falle la respuesta: se recarga el historial
      if (key === 'chat') getHookWorkspace(hookId).then(setWs).catch(() => {});
      return null;
    } finally {
      setBusy(null);
    }
  };

  const send = async (message?: string) => {
    if (!current) return;
    const w = await run('chat', () => sendHookChat(hookId, { message, versionId: current }));
    if (w && message) setText('');
    // La primera versión nueva queda como la versión de trabajo
    const lastAnswer = w?.messages.at(-1);
    if (lastAnswer?.role === 'assistant' && lastAnswer.versionIds[0]) setCurrent(lastAnswer.versionIds[0]);
  };

  const markFinal = (v: HookVersionView) => {
    if (!ws) return;
    const replace = Boolean(ws.final && ws.final.versionId !== v.id);
    if (replace && !window.confirm(`Este pasaje ya tiene una versión FINAL (${ws.final!.label}).\n\n¿Reemplazarla por "${v.label}"? Se actualizará el mismo registro de Airtable.`)) {
      return;
    }
    void run(`final-${v.id}`, () => markVersionFinal(v.id, { replace }), true);
  };

  const byId = new Map(ws?.versions.map((v) => [v.id, v]) ?? []);
  const cur = current ? byId.get(current) : undefined;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={() => !busy && onClose()}>
      <aside
        className="flex h-full w-full max-w-6xl flex-col bg-stone-50 shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Mejorar hook"
      >
        <header className="flex items-start gap-3 border-b border-stone-200 bg-white px-5 py-3">
          <div>
            <h2 className="text-lg font-bold">Mejorar hook {ws && `· #${ws.passage.rank} ${ws.passage.titulo}`}</h2>
            {ws && (
              <p className="text-sm text-stone-500">
                {ws.book} · capítulo {ws.passage.capitulo}
                {ws.passage.paginas && ` · págs. ${ws.passage.paginas}`}
                {ws.aiMode === 'mock' && ' · chat simulado'}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            disabled={Boolean(busy)}
            className="ml-auto rounded border border-stone-300 px-2 py-1 text-sm hover:bg-stone-50 disabled:opacity-50"
          >
            Cerrar
          </button>
        </header>

        {!ws ? (
          <p className="p-6 text-sm text-stone-500">{error ?? 'Cargando…'}</p>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_420px]">
            {/* ---- Chat ---- */}
            <section className="flex min-h-0 flex-col">
              <div className="flex-1 space-y-3 overflow-y-auto p-5">
                {ws.final && (
                  <div className="rounded-md border border-rose-200 bg-white p-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <FinalTag />
                      <span className="font-medium">{ws.final.label}</span>
                      <span className="ml-auto">
                        <CopyButton id="final" text={`${ws.final.hook}\n\n${ws.final.body}`.trim()} copy={copy} copied={copied}>
                          Copiar hook + cuerpo
                        </CopyButton>
                      </span>
                    </div>
                    <div className="mt-1.5">
                      <AirtableStatus
                        state={ws.final.airtable}
                        busy={busy === 'retry'}
                        onRetry={() => void run('retry', () => retryHookAirtable(hookId), true)}
                      />
                    </div>
                  </div>
                )}
                {ws.messages.length === 0 && (
                  <p className="rounded-md bg-white p-3 text-sm text-stone-600">
                    Elige a la derecha la versión sobre la que quieres trabajar y pide cambios en el hook, en el cuerpo o en
                    ambos. Cada respuesta propone versiones nuevas, que se guardan en el historial.
                  </p>
                )}
                {ws.messages.map((m) =>
                  m.role === 'user' ? (
                    <div key={m.id} className="ml-auto max-w-[85%] rounded-lg bg-stone-900 px-3 py-2 text-sm text-white">
                      {m.basedOnId && byId.get(m.basedOnId) && (
                        <div className="mb-0.5 text-xs text-stone-300">Sobre: {byId.get(m.basedOnId)!.label}</div>
                      )}
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    </div>
                  ) : (
                    <div key={m.id} className="max-w-[95%] space-y-2 rounded-lg border border-stone-200 bg-white p-3 text-sm">
                      <p className="whitespace-pre-wrap text-stone-800">{m.content}</p>
                      {m.versionIds.map((id) => {
                        const v = byId.get(id);
                        return v ? (
                          <ProposedVersion key={id} v={v} active={current === id} onUse={() => setCurrent(id)} />
                        ) : null;
                      })}
                    </div>
                  ),
                )}
                {busy === 'chat' && <p className="text-sm text-indigo-700">Pensando versiones…</p>}
                <div ref={bottom} />
              </div>

              <div className="border-t border-stone-200 bg-white p-4">
                {error && (
                  <div className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
                    {error}
                    {ws.pendingRetry && (
                      <button
                        onClick={() => void send()}
                        disabled={Boolean(busy)}
                        className="ml-2 rounded border border-red-300 bg-white px-2 py-0.5 text-xs hover:bg-red-100"
                      >
                        Reintentar
                      </button>
                    )}
                  </div>
                )}
                {!error && ws.pendingRetry && !busy && (
                  <div className="mb-2 text-sm text-amber-900">
                    Tu último mensaje no tiene respuesta.{' '}
                    <button onClick={() => void send()} className="underline">
                      Reintentar
                    </button>
                  </div>
                )}
                <div className="mb-2 text-xs text-stone-500">
                  Trabajando sobre: <strong className="text-stone-800">{cur?.label ?? '—'}</strong>
                  {cur && <span className="ml-1 italic">“{cur.hook.slice(0, 90)}{cur.hook.length > 90 ? '…' : ''}”</span>}
                </div>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {QUICK.map((q) => (
                    <button
                      key={q}
                      onClick={() => setText((t) => (t ? `${t} ${q.toLowerCase()}` : q))}
                      className="rounded-full border border-stone-300 px-2 py-0.5 text-xs text-stone-700 hover:bg-stone-100"
                    >
                      {q}
                    </button>
                  ))}
                </div>
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (text.trim()) void send(text.trim());
                  }}
                >
                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        if (text.trim() && !busy) void send(text.trim());
                      }
                    }}
                    rows={2}
                    maxLength={4000}
                    placeholder="¿Qué quieres cambiar? (hook, cuerpo o ambos)"
                    className="flex-1 resize-none rounded-md border border-stone-300 px-3 py-2 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={!text.trim() || Boolean(busy) || !current}
                    className="rounded-md bg-rose-600 px-4 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    Enviar
                  </button>
                </form>
              </div>
            </section>

            {/* ---- Historial de versiones ---- */}
            <section className="min-h-0 overflow-y-auto border-l border-stone-200 bg-white p-4">
              <h3 className="text-sm font-semibold uppercase tracking-wide text-stone-500">Versiones ({ws.versions.length})</h3>
              <ul className="mt-2 space-y-3">
                {ws.versions.map((v) => (
                  <li
                    key={v.id}
                    className={`rounded-md border p-3 text-sm ${
                      v.isFinal ? 'border-rose-400 bg-rose-50/60' : current === v.id ? 'border-indigo-300 bg-indigo-50/40' : 'border-stone-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{v.label}</span>
                      {v.isFinal && <FinalTag />}
                      {v.ownBody != null && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-xs text-sky-800">cuerpo propio</span>}
                      <span className="ml-auto">
                        <ScoreBadge review={v.review} status={null} />
                      </span>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap">{v.hook}</p>
                    {v.note && <p className="mt-1 text-xs text-stone-500">{v.note}</p>}
                    <details className="mt-1.5 text-xs">
                      <summary className="cursor-pointer text-stone-600">Cuerpo{v.ownBody == null && ' (el del pasaje)'}</summary>
                      <p className="mt-1 whitespace-pre-wrap rounded bg-stone-50 p-2 text-stone-800">{v.body || '—'}</p>
                    </details>
                    {v.review && (
                      <div className="mt-2">
                        {v.reviewInherited && <p className="mb-1 text-xs text-stone-500">Revisión del análisis (hook con sus variaciones).</p>}
                        <ReviewPanel r={v.review} />
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button
                        onClick={() => setCurrent(v.id)}
                        disabled={current === v.id}
                        className="rounded border border-stone-300 px-2 py-0.5 text-xs hover:bg-stone-100 disabled:opacity-50"
                      >
                        {current === v.id ? 'Versión de trabajo' : 'Trabajar sobre esta'}
                      </button>
                      <button
                        onClick={() => void run(`review-${v.id}`, () => reviewHookVersion(v.id), v.isFinal)}
                        disabled={Boolean(busy)}
                        className="rounded border border-violet-300 px-2 py-0.5 text-xs text-violet-800 hover:bg-violet-50 disabled:opacity-50"
                      >
                        {busy === `review-${v.id}` ? 'Revisando…' : 'Pedir revisión a Gemini'}
                      </button>
                      {!v.isFinal && (
                        <button
                          onClick={() => markFinal(v)}
                          disabled={Boolean(busy)}
                          className="rounded bg-rose-600 px-2 py-0.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                        >
                          {busy === `final-${v.id}` ? 'Marcando…' : 'Marcar como FINAL'}
                        </button>
                      )}
                      <CopyButton id={`c-${v.id}`} text={`${v.hook}\n\n${v.body}`.trim()} copy={copy} copied={copied}>
                        Copiar hook + cuerpo
                      </CopyButton>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </aside>
    </div>
  );
}

function ProposedVersion({ v, active, onUse }: { v: HookVersionView; active: boolean; onUse: () => void }) {
  return (
    <div className={`rounded-md border p-2 ${active ? 'border-indigo-300 bg-indigo-50/40' : 'border-stone-200 bg-stone-50'}`}>
      <div className="flex items-center gap-2 text-xs text-stone-500">
        <span className="font-semibold text-stone-700">{v.label}</span>
        {v.isFinal && <FinalTag />}
        {v.ownBody != null && <span className="text-sky-800">cuerpo cambiado</span>}
        <button onClick={onUse} disabled={active} className="ml-auto rounded border border-stone-300 bg-white px-2 py-0.5 hover:bg-stone-100 disabled:opacity-50">
          {active ? 'Versión de trabajo' : 'Trabajar sobre esta'}
        </button>
      </div>
      <p className="mt-1 whitespace-pre-wrap">{v.hook}</p>
      {v.ownBody != null && <p className="mt-1 whitespace-pre-wrap rounded bg-white p-2 text-xs text-stone-700">{v.ownBody}</p>}
      {v.note && <p className="mt-1 text-xs text-stone-500">{v.note}</p>}
    </div>
  );
}
