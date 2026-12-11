import { useState } from 'react';
import type { Evidence, LibraryDetail, Pattern, ReferenceFiltersInput } from '../../../shared/patterns';

const fmt = (n: number | null) => (n == null ? 'sin dato' : n.toLocaleString('es'));

function filtersText(f: ReferenceFiltersInput): string {
  const parts = [
    f.fuentes === 'ambas' ? 'propia y externa' : `solo ${f.fuentes}`,
    f.plataforma !== 'todas' && (f.plataforma === 'TIKTOK' ? 'TikTok' : 'Instagram'),
    f.cuentas.length && `cuentas: ${f.cuentas.join(', ')}`,
    f.etiquetas.length && `etiquetas: ${f.etiquetas.join(', ')}`,
    f.tiposHook.length && `hook: ${f.tiposHook.join(', ')}`,
    f.tropes.length && `tropes: ${f.tropes.join(', ')}`,
    (f.minViews != null || f.maxViews != null) && `views ${f.minViews ?? 0}–${f.maxViews ?? '∞'}`,
    (f.desde || f.hasta) && `fecha ${f.desde ?? '…'} a ${f.hasta ?? '…'}`,
    `máx. ${f.maxVideos} videos`,
  ];
  return parts.filter(Boolean).join(' · ');
}

function EvidenceRow({ e }: { e: Evidence }) {
  const [open, setOpen] = useState(false);
  const long = e.hook.length > 140;
  return (
    <li className="rounded-md border border-stone-100 bg-stone-50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <a href={e.url} target="_blank" rel="noreferrer" className="font-medium text-rose-700 hover:underline">
          {e.cuenta}
        </a>
        <span
          className={`rounded px-1.5 py-0.5 text-xs font-medium ${e.fuente === 'propia' ? 'bg-emerald-100 text-emerald-800' : 'bg-violet-100 text-violet-800'}`}
        >
          {e.fuente === 'propia' ? 'Propia' : 'Externa'}
        </span>
        <span className="text-xs text-stone-500">{e.plataforma}</span>
        <span className="text-xs text-stone-500">{fmt(e.views)} views</span>
      </div>
      <p className="mt-1 whitespace-pre-wrap text-sm text-stone-700">
        {open || !long ? e.hook : `${e.hook.slice(0, 140)}…`}
        {long && (
          <button onClick={() => setOpen(!open)} className="ml-1 text-xs text-stone-500 hover:underline">
            {open ? 'ver menos' : 'ver todo'}
          </button>
        )}
      </p>
    </li>
  );
}

function PatternCard({ p }: { p: Pattern }) {
  return (
    <article className="rounded-xl border border-stone-200 bg-white p-5">
      <header className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-stone-900 px-1.5 py-0.5 text-xs font-bold text-white">{p.id}</span>
        <h3 className="font-semibold">{p.nombre}</h3>
        <span
          className={`rounded px-1.5 py-0.5 text-xs font-medium ${p.fuerza === 'alta' ? 'bg-rose-100 text-rose-800' : 'bg-stone-100 text-stone-700'}`}
        >
          Fuerza {p.fuerza}
        </span>
        <span className="text-xs text-stone-500">
          {p.tipo_hook} · {p.emocion}
        </span>
      </header>
      <p className="mt-2 text-sm text-stone-700">{p.descripcion}</p>
      <dl className="mt-3 grid gap-3 text-sm md:grid-cols-2">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-stone-500">Por qué funciona</dt>
          <dd className="mt-0.5 text-stone-800">{p.por_que_funciona}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-stone-500">Plantilla de hook</dt>
          <dd className="mt-0.5 whitespace-pre-wrap rounded bg-stone-50 px-2 py-1 font-mono text-xs text-stone-800">{p.plantilla_hook}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-stone-500">Formato visual</dt>
          <dd className="mt-0.5 text-stone-800">{p.formato_visual || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wide text-stone-500">Tropes</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {p.tropes_asociados.length
              ? p.tropes_asociados.map((t) => (
                  <span key={t} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700">
                    {t}
                  </span>
                ))
              : '—'}
          </dd>
        </div>
      </dl>
      <div className="mt-4">
        <div className="text-xs font-semibold uppercase tracking-wide text-stone-500">
          Evidencia ({p.evidencia.length} {p.evidencia.length === 1 ? 'video' : 'videos'})
        </div>
        <ul className="mt-1.5 space-y-1.5">
          {p.evidencia.map((e) => (
            <EvidenceRow key={e.video_id} e={e} />
          ))}
        </ul>
      </div>
    </article>
  );
}

export default function PatternLibraryView({ lib }: { lib: LibraryDetail }) {
  const c = lib.checks;
  return (
    <section className="space-y-4">
      <div className="rounded-xl border border-stone-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold">Versión {lib.version}</h2>
          {lib.mock && (
            <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
              Simulada: el texto sale de fixtures/patrones; la evidencia son videos reales de la selección
            </span>
          )}
        </div>
        <p className="mt-1 text-sm text-stone-500">
          {lib.videos} videos · {filtersText(lib.filters)}
          {lib.model && ` · ${lib.model}`}
        </p>

        {lib.status === 'PENDIENTE' || lib.status === 'PROCESANDO' ? (
          <p className="mt-3 text-sm text-indigo-700">Generando la biblioteca…</p>
        ) : lib.status === 'ERROR' ? (
          <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{lib.error}</p>
        ) : null}

        {c && (
          <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <li className="rounded-md bg-emerald-50 px-3 py-2 text-emerald-900">
              <strong>{c.evidencias}</strong> evidencias verificadas ({c.videosCitados} videos distintos)
            </li>
            <li className={`rounded-md px-3 py-2 ${c.datosCorregidos.length ? 'bg-amber-50 text-amber-900' : 'bg-stone-50 text-stone-600'}`}>
              <strong>{c.datosCorregidos.length}</strong> con datos corregidos por la base
            </li>
            <li className={`rounded-md px-3 py-2 ${c.evidenciaDescartada.length ? 'bg-amber-50 text-amber-900' : 'bg-stone-50 text-stone-600'}`}>
              <strong>{c.evidenciaDescartada.length}</strong> evidencias descartadas (videos no enviados)
            </li>
            <li className={`rounded-md px-3 py-2 ${c.patronesDescartados.length || c.fuerzaAjustada.length ? 'bg-amber-50 text-amber-900' : 'bg-stone-50 text-stone-600'}`}>
              <strong>{c.patronesDescartados.length}</strong> patrones descartados · <strong>{c.fuerzaAjustada.length}</strong> bajados a fuerza media
            </li>
          </ul>
        )}
        {c && (c.datosCorregidos.length > 0 || c.evidenciaDescartada.length > 0 || c.patronesDescartados.length > 0) && (
          <details className="mt-2 text-sm text-stone-600">
            <summary className="cursor-pointer">Detalle de la validación</summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {c.datosCorregidos.map((d) => (
                <li key={`${d.patron}-${d.video_id}`}>
                  {d.patron}: se corrigió {d.campos.join(', ')} con los datos reales del video
                </li>
              ))}
              {c.evidenciaDescartada.map((d, i) => (
                <li key={`d${i}`}>
                  {d.patron}: se descartó "{d.video}" ({d.motivo})
                </li>
              ))}
              {c.patronesDescartados.map((d) => (
                <li key={d.id}>
                  {d.id} "{d.nombre}" descartado: {d.motivo}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {lib.data && (
        <>
          {lib.data.patrones.map((p) => (
            <PatternCard key={p.id} p={p} />
          ))}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-stone-200 bg-white p-5">
              <h3 className="font-semibold">Observaciones generales</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-stone-700">
                {lib.data.observaciones_generales.map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-stone-200 bg-white p-5">
              <h3 className="font-semibold">Qué evitar</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-stone-700">
                {lib.data.que_evitar.map((o, i) => (
                  <li key={i}>{o}</li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
