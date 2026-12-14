import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { AnalysisDetail, AnalysisStatus, AnalysisSummary, StepKey, StepState } from '../../../shared/books';
import { getAnalysis, listAnalyses } from '../api';
import PassageCard, { type CardActions } from '../components/PassageCard';
import HookWorkspace from '../components/HookWorkspace';
import { needsAlert, sortPassages, type AnalysisReview, type SortBy } from '../../../shared/review';

// "Resultados": los análisis de libro guardados y el detalle de cada uno (progreso por fase y tarjetas por pasaje).

const STATUS: Record<AnalysisStatus, [string, string]> = {
  PENDIENTE: ['En cola', 'bg-sky-50 text-sky-800'],
  PROCESANDO: ['Analizando', 'bg-indigo-100 text-indigo-800'],
  LISTO: ['Listo', 'bg-emerald-100 text-emerald-800'],
  ERROR: ['Error', 'bg-red-100 text-red-800'],
};

const STEPS: [StepKey, string][] = [
  ['extraccion', 'Extracción'],
  ['biblioteca', 'Biblioteca'],
  ['pasada1', 'Pasada 1 · pasajes'],
  ['pasada2', 'Pasada 2 · hooks'],
  ['validacion', 'Validación'],
  ['supervision', 'Revisión Gemini'],
];

const STEP_STYLE: Record<StepState, string> = {
  pendiente: 'bg-stone-100 text-stone-500',
  en_curso: 'bg-indigo-500 text-white animate-pulse',
  listo: 'bg-emerald-500 text-white',
  error: 'bg-red-500 text-white',
  omitido: 'bg-stone-50 text-stone-300 line-through',
};

const running = (s: AnalysisStatus) => s === 'PENDIENTE' || s === 'PROCESANDO';
const pair = ([a, b]: [number, number]) => `${a}/${b}`;

function Progress({ a }: { a: AnalysisSummary }) {
  const steps = STEPS.filter(([k]) => a.progress.steps[k] !== 'omitido');
  return (
    <ol className="flex flex-wrap gap-1.5">
      {steps.map(([k, name]) => (
        <li key={k} className={`rounded px-2.5 py-1 text-xs font-medium ${STEP_STYLE[a.progress.steps[k]]}`}>
          {name}
          {k === 'pasada1' && a.progress.bloques.total > 0 && ` (${a.progress.bloques.hechos}/${a.progress.bloques.total} bloques)`}
        </li>
      ))}
    </ol>
  );
}

function ParamsLine({ a }: { a: AnalysisSummary }) {
  const p = a.params;
  return (
    <p className="text-sm text-stone-600">
      Biblioteca {a.library ? `v${a.library.version}` : '—'}
      {p.newLibraryFilters && ' (nueva para este análisis)'} · {p.nPasajes ?? 'auto (5–15)'} pasajes · {p.nVariaciones} variaciones ·{' '}
      {p.idioma} · spoilers {p.spoilers ? 'permitidos' : 'no'} · {a.styleGuide ? 'con guía de estilo' : 'sin guía de estilo'}
      {a.mock && ' · simulado'}
    </p>
  );
}

function Detail({ id }: { id: string }) {
  const [a, setA] = useState<AnalysisDetail | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [sortBy, setSortBy] = useState<SortBy>('rank');
  const [onlyFinals, setOnlyFinals] = useState(false);
  const [workspace, setWorkspace] = useState<{ hookId: string; option: number } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const current = useRef(id);
  current.current = id;

  useEffect(() => {
    if (!reloadKey) setA(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      getAnalysis(id)
        .then((d) => {
          if (current.current !== id) return;
          setA(d);
          if (running(d.status)) timer = setTimeout(load, 1500);
        })
        .catch((e) => current.current === id && setMsg(e.message));
    void load();
    return () => clearTimeout(timer);
  }, [id, reloadKey]);

  if (msg) return <p className="text-red-700">{msg}</p>;
  if (!a) return <p className="text-stone-500">Cargando…</p>;
  const c = a.checks;
  const hasProblem = (p: (typeof a.passages)[number]) => !p.ok || p.hooks.some((h) => h.review && needsAlert(h.review));
  const isFinal = (p: (typeof a.passages)[number]) => p.hooks.some((h) => h.final);
  const shown = sortPassages(
    a.passages.filter((p) => (!onlyProblems || hasProblem(p)) && (!onlyFinals || isFinal(p))),
    sortBy,
  );
  const finals = a.passages.filter(isFinal).length;
  const actions: CardActions = {
    onImprove: (hookId, option) => setWorkspace({ hookId, option }),
    onChanged: () => setReloadKey((k) => k + 1),
  };
  const reviewStatus = a.review?.status ?? (running(a.status) ? 'pendiente' : null);

  return (
    <section className="space-y-5">
      <div>
        <Link to="/libros" className="text-sm text-rose-700 hover:underline">
          ← Todos los análisis
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">{a.book.title}</h1>
          <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS[a.status][1]}`}>{STATUS[a.status][0]}</span>
          <span className="text-sm text-stone-500">{new Date(a.createdAt).toLocaleString('es')}</span>
        </div>
        <ParamsLine a={a} />
      </div>

      <div className="rounded-xl border border-stone-200 bg-white p-4">
        <Progress a={a} />
        {running(a.status) && <p className="mt-2 text-sm text-indigo-700">Analizando… se actualiza solo.</p>}
        {a.error && <p className={`mt-2 text-sm ${a.status === 'ERROR' ? 'text-red-700' : 'text-amber-800'}`}>{a.error}</p>}
        {c && (
          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 border-t border-stone-100 pt-3 text-sm">
            <span>
              <strong>{c.pasajesOk}</strong> de {c.pasajes} pasajes con todo en OK
            </span>
            <span>Pasaje completo: {pair(c.citas.pasaje)}</span>
            <span>Frase para pantalla: {pair(c.citas.frase)}</span>
            <span>Diálogos del cuerpo: {pair(c.citas.cuerpo)}</span>
            <span>Videos del proof: {pair(c.proof)}</span>
            {c.estructuraConProblemas > 0 && <span className="text-red-700">{c.estructuraConProblemas} con problemas de estructura</span>}
            {c.sobrantes > 0 && (
              <span className="text-stone-500">{c.sobrantes} pasajes de más descartados (se quedan los de mejor rank)</span>
            )}
            {c.spoilersDescartados.length > 0 && (
              <span className="text-amber-800" title={c.spoilersDescartados.map((s) => `#${s.rank} ${s.titulo}`).join('\n')}>
                {c.spoilersDescartados.length} descartados por spoiler del final
              </span>
            )}
          </div>
        )}
      </div>

      {a.review && <ReviewSummary r={a.review} passages={a.passages} />}

      {a.passages.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            Ordenar por
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              className="rounded-md border border-stone-300 px-2 py-1"
            >
              <option value="rank">Rank de Claude</option>
              <option value="puntaje" disabled={a.review?.status !== 'ok'}>
                Puntaje de Gemini
              </option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
            Mostrar solo los pasajes con algo en rojo o en alerta
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={onlyFinals} onChange={(e) => setOnlyFinals(e.target.checked)} />
            Solo finales ({finals})
          </label>
        </div>
      )}
      <div className="space-y-5">
        {shown.map((p) => (
          <PassageCard key={p.id} p={p} reviewStatus={reviewStatus} actions={a.status === 'LISTO' ? actions : undefined} />
        ))}
        {shown.length === 0 && a.passages.length > 0 && (
          <p className="text-sm text-stone-500">Ningún pasaje cumple los filtros{onlyFinals && ' (aún no hay versiones FINAL)'}.</p>
        )}
      </div>
      {workspace && (
        <HookWorkspace
          hookId={workspace.hookId}
          initialOption={workspace.option}
          onClose={() => {
            setWorkspace(null);
            setReloadKey((k) => k + 1);
          }}
          onChanged={() => setReloadKey((k) => k + 1)}
        />
      )}
    </section>
  );
}

/** Comentario general de Gemini, o el aviso "Sin revisión de Gemini". */
function ReviewSummary({ r, passages }: { r: AnalysisReview; passages: AnalysisDetail['passages'] }) {
  if (r.status === 'pendiente') return null;
  if (r.status === 'sin_revision') {
    return (
      <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
        <strong>Sin revisión de Gemini.</strong> Los resultados se muestran igual, sin puntajes.
        {r.error && <p className="mt-1 text-amber-800">{r.error}</p>}
      </div>
    );
  }
  const reviews = passages.flatMap((p) => p.hooks.flatMap((h) => (h.review ? [h.review] : [])));
  const avg = reviews.length ? reviews.reduce((s, x) => s + x.score, 0) / reviews.length : null;
  const alerts = reviews.filter(needsAlert).length;
  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <span className="font-semibold text-violet-900">Revisión de Gemini{r.mock && ' (simulada)'}</span>
        <span>
          {r.revisados} de {r.total} hooks revisados
        </span>
        {avg !== null && <span>Puntaje promedio: {avg.toFixed(1)}</span>}
        <span className={alerts ? 'text-red-700' : 'text-emerald-800'}>{alerts} en alerta</span>
      </div>
      {r.comentario_general && <p className="mt-2 whitespace-pre-wrap text-stone-800">{r.comentario_general}</p>}
      {(r.ignoradas.length > 0 || r.avisos.length > 0) && (
        <details className="mt-2 text-xs text-stone-600">
          <summary className="cursor-pointer">
            {r.ignoradas.length} revisiones ignoradas · {r.avisos.length} avisos
          </summary>
          <ul className="mt-1 list-disc pl-5">
            {r.ignoradas.map((x, i) => (
              <li key={`i${i}`}>
                {x.hook_id || '(sin hook_id)'}
                {x.pasaje_rank != null && ` · pasaje ${x.pasaje_rank}`}: {x.motivo}
              </li>
            ))}
            {r.avisos.map((x, i) => (
              <li key={`a${i}`}>{x}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function List() {
  const [rows, setRows] = useState<AnalysisSummary[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const load = () =>
      listAnalyses()
        .then((r) => {
          if (!alive) return;
          setRows(r);
          if (r.some((x) => running(x.status))) timer = setTimeout(load, 2000);
        })
        .catch((e) => alive && setMsg(e.message));
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Resultados</h1>
        <Link to="/nuevo" className="ml-auto rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700">
          Nuevo análisis
        </Link>
      </div>
      {msg && <p className="text-red-700">{msg}</p>}
      {rows && rows.length === 0 && <p className="text-stone-500">Todavía no hay análisis. Crea uno en "Nuevo análisis".</p>}
      {rows && rows.length > 0 && (
        <table className="w-full rounded-xl bg-white text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-stone-500">
            <tr>
              <th className="px-3 py-2">Libro</th>
              <th>Creado</th>
              <th>Estado</th>
              <th>Progreso</th>
              <th className="text-right">Pasajes OK</th>
              <th className="px-3 text-right" />
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} className="border-t border-stone-100 align-top">
                <td className="px-3 py-2 font-medium">{a.book.title}</td>
                <td className="py-2 text-stone-600">{new Date(a.createdAt).toLocaleString('es')}</td>
                <td className="py-2">
                  <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS[a.status][1]}`}>{STATUS[a.status][0]}</span>
                  {a.mock && <span className="ml-1 text-xs text-stone-500">simulado</span>}
                </td>
                <td className="py-2">
                  <Progress a={a} />
                </td>
                <td className="py-2 text-right">{a.checks ? `${a.checks.pasajesOk}/${a.checks.pasajes}` : '—'}</td>
                <td className="px-3 py-2 text-right">
                  <Link to={`/libros/${a.id}`} className="text-rose-700 hover:underline">
                    Ver
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export default function Resultados() {
  const { id } = useParams();
  return id ? <Detail id={id} /> : <List />;
}
