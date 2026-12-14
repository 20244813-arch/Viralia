import { useState } from 'react';
import { CopyButton, useCopy } from './copy';
import { ReviewPanel, ScoreBadge } from './review';
import { AirtableStatus, FinalTag } from './FinalStatus';
import { retryHookAirtable } from '../api';
import type { BodyLineCheck, ClosestFragment, HookResult, PassageResult, QuoteCheck } from '../../../shared/books';
import type { ReviewStatus } from '../../../shared/review';

// Tarjeta de un pasaje: hook con variaciones, cuerpo, citas del libro y proof, con sus validaciones (OK / en rojo).

const fmt = (n: number) => n.toLocaleString('es');

export function Check({ ok, okText = 'OK', badText }: { ok: boolean; okText?: string; badText: string }) {
  return ok ? (
    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-xs font-semibold text-emerald-800">{okText}</span>
  ) : (
    <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-800">{badText}</span>
  );
}

function Closest({ c }: { c: ClosestFragment | null }) {
  if (!c) return <p className="mt-1 text-xs text-red-800">No se encontró nada parecido en el manuscrito.</p>;
  return (
    <details className="mt-1 text-xs">
      <summary className="cursor-pointer text-red-800">
        Lo más parecido del manuscrito ({Math.round(c.similarity * 100)}% de coincidencia
        {c.chapter && `, capítulo ${c.chapter}`}
        {c.page && `, pág. ${c.page}`})
      </summary>
      <p className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded bg-red-50 p-2 text-stone-800">{c.text}</p>
    </details>
  );
}

function QuoteStatus({ check }: { check: QuoteCheck }) {
  if (check.ok) {
    return (
      <span className="text-xs text-emerald-800">
        ✓ Textual en el manuscrito{check.chapter && ` (capítulo ${check.chapter}`}
        {check.chapter && check.page ? `, pág. ${check.page})` : check.chapter ? ')' : ''}
      </span>
    );
  }
  return (
    <div className="text-xs text-red-800">
      ✗ No coincide con el manuscrito{check.note && `: ${check.note}`}
      <Closest c={check.closest} />
    </div>
  );
}

function BodyLines({ lines }: { lines: BodyLineCheck[] }) {
  if (!lines.length) return <p className="text-xs text-stone-500">El cuerpo no tiene diálogos entre comillas para validar.</p>;
  return (
    <ul className="space-y-1 text-xs">
      {lines.map((l, i) => (
        <li key={i} className={l.ok ? 'text-emerald-800' : 'text-red-800'}>
          {l.ok ? '✓' : '✗'} “{l.text}”{l.plain && <span className="text-stone-500"> (sin algospeak: “{l.plain}”)</span>}
          {!l.ok && <Closest c={l.closest} />}
        </li>
      ))}
    </ul>
  );
}

export interface CardActions {
  /** Abre el chat de mejora del hook sobre la opción elegida (0 = hook, N = variación N) */
  onImprove: (hookId: string, option: number) => void;
  /** Después de reintentar el envío a Airtable */
  onChanged: () => void;
}

/** La versión FINAL del pasaje: hook + cuerpo, copiar, y estado del envío a Airtable. */
function FinalBlock({ h, onChanged }: { h: HookResult; onChanged: () => void }) {
  const { copied, copy } = useCopy();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const f = h.final!;
  const retry = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await retryHookAirtable(h.id);
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-md border-2 border-rose-300 bg-rose-50/50 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <FinalTag />
        <span className="text-xs text-stone-600">{f.label}</span>
        <span className="ml-auto">
          <CopyButton id="final" text={`${f.hook}\n\n${f.body}`.trim()} copy={copy} copied={copied}>
            Copiar hook + cuerpo
          </CopyButton>
        </span>
      </div>
      <p className="whitespace-pre-wrap text-sm font-medium">{f.hook}</p>
      <details className="text-xs">
        <summary className="cursor-pointer text-stone-600">Cuerpo de la versión final</summary>
        <p className="mt-1 whitespace-pre-wrap rounded bg-white p-2 text-stone-800">{f.body || '—'}</p>
      </details>
      <AirtableStatus state={f.airtable} busy={busy} onRetry={() => void retry()} />
      {msg && <p className="text-xs text-red-800">{msg}</p>}
    </div>
  );
}

function HookBlock({
  h,
  cuerpo,
  idx,
  reviewStatus,
  actions,
}: {
  h: HookResult;
  cuerpo: string;
  idx: number;
  reviewStatus: ReviewStatus | null;
  actions?: CardActions;
}) {
  const { copied, copy } = useCopy();
  // Índice 0 = hook principal, N = variación N (igual que bestOption de Gemini)
  const options = [h.hook, ...h.variaciones].map((t, i) => ({ t, i })).filter((o) => o.t.trim());
  const best = h.review?.bestOption ?? null;
  const [chosen, setChosen] = useState(0);
  const pick = options.find((o) => o.i === chosen)?.t ?? options[0]?.t ?? '';
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-stone-900 px-1.5 py-0.5 text-xs font-semibold text-white">{h.hookKey}</span>
        {h.angulo && <span className="text-sm font-medium">{h.angulo}</span>}
        {h.tipo_hook && <span className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700">{h.tipo_hook}</span>}
        <span className="ml-auto">
          <ScoreBadge review={h.review} status={reviewStatus} />
        </span>
      </div>
      {h.final && actions && <FinalBlock h={h} onChanged={actions.onChanged} />}
      {h.review && <ReviewPanel r={h.review} />}
      <ul className="space-y-1.5">
        {options.map(({ t, i }) => (
          <li key={i} className={`flex items-start gap-2 rounded-md border p-2 ${i === chosen ? 'border-rose-300 bg-rose-50/60' : 'border-stone-200'}`}>
            <input type="radio" className="mt-1" name={`hook-${h.id}-${idx}`} checked={i === chosen} onChange={() => setChosen(i)} title="Elegir para copiar con el cuerpo" />
            <div className="flex-1">
              <div className="flex items-center gap-2 text-xs text-stone-500">
                {i === 0 ? 'Hook' : `Variación ${i}`}
                {i === best && <span className="rounded bg-violet-100 px-1.5 py-0.5 font-semibold text-violet-800">Mejor según Gemini</span>}
              </div>
              <p className="whitespace-pre-wrap text-sm">{t}</p>
            </div>
            <div className="flex shrink-0 flex-col gap-1">
              <CopyButton id={`v${i}`} text={t} copy={copy} copied={copied} />
              {actions && (
                <button
                  onClick={() => actions.onImprove(h.id, i)}
                  className="rounded border border-indigo-300 px-2 py-0.5 text-xs text-indigo-800 hover:bg-indigo-50"
                  title="Abrir el chat de mejora sobre esta opción"
                >
                  Mejorar
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <CopyButton id="hc" text={`${pick}\n\n${cuerpo}`.trim()} copy={copy} copied={copied}>
          Copiar hook + cuerpo
        </CopyButton>
        <span className="text-xs text-stone-500">Copia la opción marcada seguida del cuerpo, lista para el video.</span>
      </div>
      {h.why && (
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">Por qué funciona</div>
          <p className="text-sm text-stone-700">{h.why}</p>
        </div>
      )}
      {h.formato_sugerido && (
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">Formato sugerido</div>
          <p className="text-sm text-stone-700">{h.formato_sugerido}</p>
        </div>
      )}
      <div>
        <div className="flex items-center gap-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">Proof</div>
          <Check ok={h.proofOk} okText="Videos verificados" badText={h.proof.length ? 'Evidencia inválida' : 'Sin proof'} />
        </div>
        <ul className="mt-1 space-y-2">
          {h.proof.map((p, i) => (
            <li key={i} className={`rounded-md border p-2 text-sm ${p.valid ? 'border-stone-200' : 'border-red-300 bg-red-50'}`}>
              <div className="flex flex-wrap items-center gap-2">
                {p.patron && <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-xs text-indigo-800">{p.patron}</span>}
                <a href={p.url} target="_blank" rel="noreferrer noopener" className="font-medium text-rose-700 hover:underline">
                  {p.cuenta || p.url}
                </a>
                <span className={`rounded px-1.5 py-0.5 text-xs ${/propia/i.test(p.fuente) ? 'bg-emerald-50 text-emerald-800' : 'bg-sky-50 text-sky-800'}`}>
                  {/propia/i.test(p.fuente) ? 'Propia' : 'Externa'}
                </span>
                {p.plataforma && <span className="text-xs text-stone-500">{p.plataforma}</span>}
                {p.views != null && <span className="text-xs text-stone-500">{fmt(p.views)} views</span>}
                {!p.valid && <span className="text-xs font-semibold text-red-800">Evidencia inválida: el video no está en la base</span>}
              </div>
              {p.hook_original && <p className="mt-1 text-xs text-stone-700">Hook original: “{p.hook_original}”</p>}
              {p.conexion && <p className="mt-0.5 text-xs text-stone-500">{p.conexion}</p>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export default function PassageCard({
  p,
  reviewStatus = null,
  actions,
}: {
  p: PassageResult;
  reviewStatus?: ReviewStatus | null;
  actions?: CardActions;
}) {
  const { copied, copy } = useCopy();
  const bodyOk = p.checks.cuerpo.every((l) => l.ok);
  return (
    <article className={`rounded-xl border bg-white p-5 ${p.ok ? 'border-stone-200' : 'border-red-300'}`}>
      <header className="flex flex-wrap items-center gap-2">
        <span className="text-lg font-bold text-stone-400">#{p.rank}</span>
        <h3 className="text-lg font-semibold">{p.titulo}</h3>
        <Check ok={p.ok} okText="Validado" badText="Revisar" />
        {p.hooks.some((h) => h.final) && <FinalTag />}
        <span className="ml-auto text-sm text-stone-500">
          Capítulo {p.capitulo}
          {p.paginas && ` · págs. ${p.paginas}`}
        </span>
      </header>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {p.riesgo && p.riesgo !== 'ninguno' && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">Riesgo: {p.riesgo}</span>}
        {p.es_spoiler_final && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">Spoiler del final</span>}
        {p.tropes.map((t) => (
          <span key={t} className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700">
            {t}
          </span>
        ))}
      </div>
      {p.resumen_escena && <p className="mt-2 text-sm text-stone-600">{p.resumen_escena}</p>}

      {p.checks.estructura.length > 0 && (
        <ul className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">
          {p.checks.estructura.map((e) => (
            <li key={e}>✗ {e}</li>
          ))}
        </ul>
      )}

      <div className="mt-4 grid gap-5 lg:grid-cols-2">
        <div>
          {p.hooks.length ? (
            p.hooks.map((h, i) => <HookBlock key={h.id} h={h} cuerpo={p.cuerpo} idx={i} reviewStatus={reviewStatus} actions={actions} />)
          ) : (
            <p className="text-sm text-red-800">Este pasaje no tiene hook.</p>
          )}
        </div>
        <div className="space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">Cuerpo</div>
              <Check ok={bodyOk} okText="Diálogos textuales" badText="Diálogos que no coinciden" />
              <span className="ml-auto">
                <CopyButton id="cuerpo" text={p.cuerpo} copy={copy} copied={copied} />
              </span>
            </div>
            <p className="mt-1 whitespace-pre-wrap rounded-md bg-stone-50 p-3 text-sm">{p.cuerpo || '—'}</p>
            <div className="mt-1.5">
              <BodyLines lines={p.checks.cuerpo} />
            </div>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">Frase para pantalla</div>
              <Check ok={p.checks.frase.ok} badText="No coincide" />
            </div>
            <blockquote className="mt-1 whitespace-pre-wrap border-l-4 border-rose-200 pl-3 text-sm italic">{p.frase_para_pantalla || '—'}</blockquote>
            <QuoteStatus check={p.checks.frase} />
          </div>
          <details>
            <summary className="flex cursor-pointer items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-stone-500">Pasaje completo</span>
              <Check ok={p.checks.pasaje.ok} badText="No coincide" />
            </summary>
            <p className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-stone-50 p-3 text-sm">{p.pasaje_completo}</p>
          </details>
          <QuoteStatus check={p.checks.pasaje} />
        </div>
      </div>
    </article>
  );
}
