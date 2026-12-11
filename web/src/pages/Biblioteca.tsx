import { useEffect, useRef, useState } from 'react';
import type {
  FilterOption,
  LibraryDetail,
  LibraryStatus,
  LibrarySummary,
  PatternFilterOptions,
  ReferenceFiltersInput,
  SelectionPreview,
} from '../../../shared/patterns';
import {
  createPatternLibrary,
  getPatternLibrary,
  getPatternOptions,
  listPatternLibraries,
  patternPromptUrl,
  previewPatterns,
  regeneratePatternLibrary,
} from '../api';
import PatternLibraryView from '../components/PatternLibraryView';

export const LIB_STATUS: Record<LibraryStatus, [string, string]> = {
  PENDIENTE: ['Pendiente', 'bg-sky-50 text-sky-800'],
  PROCESANDO: ['Generando', 'bg-indigo-100 text-indigo-800'],
  LISTO: ['Lista', 'bg-emerald-100 text-emerald-800'],
  ERROR: ['Error', 'bg-red-100 text-red-800'],
};

const INITIAL: ReferenceFiltersInput = {
  fuentes: 'ambas',
  cuentas: [],
  etiquetas: [],
  plataforma: 'todas',
  tropes: [],
  tiposHook: [],
  maxVideos: 150,
};

const fmt = (n: number) => n.toLocaleString('es');
const label = 'mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500';
const input = 'rounded-md border border-stone-300 px-2 py-1.5 text-sm';

/** Selector de varios valores: un desplegable para agregar y chips para quitar. */
function MultiPick({
  title,
  options,
  value,
  onChange,
  empty,
}: {
  title: string;
  options: FilterOption[];
  value: string[];
  onChange: (v: string[]) => void;
  empty: string;
}) {
  const left = options.filter((o) => !value.includes(o.value));
  return (
    <div className="min-w-56 flex-1">
      <div className={label}>{title}</div>
      {options.length ? (
        <select
          value=""
          onChange={(e) => e.target.value && onChange([...value, e.target.value])}
          className={`${input} w-full`}
        >
          <option value="">{value.length ? 'Agregar otro…' : 'Todos'}</option>
          {left.map((o) => (
            <option key={o.value} value={o.value}>
              {o.value} ({o.n})
            </option>
          ))}
        </select>
      ) : (
        <p className="text-sm text-stone-400">{empty}</p>
      )}
      {value.length > 0 && (
        <ul className="mt-1.5 flex flex-wrap gap-1">
          {value.map((v) => (
            <li key={v}>
              <button
                onClick={() => onChange(value.filter((x) => x !== v))}
                className="rounded-full bg-stone-900 px-2 py-0.5 text-xs text-white hover:bg-stone-700"
                title="Quitar"
              >
                {v} ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Biblioteca() {
  const [options, setOptions] = useState<PatternFilterOptions | null>(null);
  const [filters, setFilters] = useState<ReferenceFiltersInput>(INITIAL);
  const [preview, setPreview] = useState<SelectionPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [versions, setVersions] = useState<LibrarySummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<LibraryDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const [maxDraft, setMaxDraft] = useState(String(INITIAL.maxVideos));
  const maxLimit = options?.maxVideosLimit ?? 400;

  const set = (patch: Partial<ReferenceFiltersInput>) => setFilters((f) => ({ ...f, ...patch }));

  const loadVersions = () => listPatternLibraries().then(setVersions).catch((e) => setMsg(e.message));

  useEffect(() => {
    getPatternOptions().then(setOptions).catch((e) => setMsg(e.message));
    void loadVersions();
  }, []);

  // Vista previa de la selección (con una pequeña espera mientras se escribe).
  // Una respuesta que llega después de cambiar los filtros se ignora, para no mostrar datos de filtros viejos.
  useEffect(() => {
    let stale = false;
    setPreview(null); // "Calculando…" y botón desactivado hasta tener la cuenta de estos filtros
    setPreviewError(null);
    const t = setTimeout(() => {
      previewPatterns(filters)
        .then((p) => {
          if (stale) return;
          setPreview(p);
          setPreviewError(null);
        })
        .catch((e) => !stale && setPreviewError(e.message));
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [filters]);

  // Mientras haya versiones generándose, se actualiza sola
  const running = versions.some((v) => v.status === 'PENDIENTE' || v.status === 'PROCESANDO');
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void loadVersions(), 2000);
    return () => clearInterval(t);
  }, [running]);

  // Detalle de la versión elegida (se recarga cuando cambia su estado)
  const selectedStatus = versions.find((v) => v.id === selected)?.status;
  useEffect(() => {
    if (!selected) return setDetail(null);
    let stale = false;
    getPatternLibrary(selected)
      .then((d) => !stale && setDetail(d))
      .catch((e) => !stale && setMsg(e.message));
    return () => {
      stale = true;
    };
  }, [selected, selectedStatus]);

  const open = (id: string) => {
    setSelected(id);
    setTimeout(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  };

  async function run(fn: () => Promise<LibrarySummary>) {
    setBusy(true);
    setMsg(null);
    try {
      const lib = await fn();
      setMsg(`Versión ${lib.version} encolada con ${fmt(lib.videos)} videos.`);
      await loadVersions();
      open(lib.id);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const numberOrUndefined = (v: string) => (v.trim() === '' ? undefined : Math.max(0, Number(v)));

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Biblioteca de patrones</h1>
        <p className="mt-1 text-stone-500">
          Claude Sonnet busca los patrones que explican el éxito de los videos elegidos (solo análisis listos; los
          incompletos nunca entran). Cada generación se guarda como una versión nueva. En la fase 6 se generará sola en
          cada análisis de libro, con los filtros de "Nuevo análisis".
        </p>
      </div>

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">Videos de referencia</h2>
          {options?.aiMode === 'mock' ? (
            <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
              Modo simulado: biblioteca desde fixtures/patrones, sin llamar a Claude ($0)
            </span>
          ) : options ? (
            <span className="rounded bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">
              Modo live: Claude Sonnet (tiene costo)
            </span>
          ) : null}
          {options && <span className="text-sm text-stone-500">{fmt(options.listos)} videos con análisis listo</span>}
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-4">
          <label className="text-sm">
            <div className={label}>Fuentes</div>
            <select value={filters.fuentes} onChange={(e) => set({ fuentes: e.target.value as ReferenceFiltersInput['fuentes'] })} className={input}>
              <option value="ambas">Propia y externa</option>
              <option value="propia">Solo propia</option>
              <option value="externa">Solo externa</option>
            </select>
          </label>
          <label className="text-sm">
            <div className={label}>Plataforma</div>
            <select value={filters.plataforma} onChange={(e) => set({ plataforma: e.target.value as ReferenceFiltersInput['plataforma'] })} className={input}>
              <option value="todas">Todas</option>
              <option value="TIKTOK">TikTok</option>
              <option value="INSTAGRAM">Instagram</option>
            </select>
          </label>
          <label className="text-sm">
            <div className={label}>Views mín.</div>
            <input type="number" min={0} className={`${input} w-28`} value={filters.minViews ?? ''} onChange={(e) => set({ minViews: numberOrUndefined(e.target.value) })} />
          </label>
          <label className="text-sm">
            <div className={label}>Views máx.</div>
            <input type="number" min={0} className={`${input} w-28`} value={filters.maxViews ?? ''} onChange={(e) => set({ maxViews: numberOrUndefined(e.target.value) })} />
          </label>
          <label className="text-sm">
            <div className={label}>Desde</div>
            <input type="date" className={input} value={filters.desde ?? ''} onChange={(e) => set({ desde: e.target.value || undefined })} />
          </label>
          <label className="text-sm">
            <div className={label}>Hasta</div>
            <input type="date" className={input} value={filters.hasta ?? ''} onChange={(e) => set({ hasta: e.target.value || undefined })} />
          </label>
          <label className="text-sm">
            <div className={label}>Máx. videos</div>
            <input
              type="number"
              min={1}
              max={maxLimit}
              className={`${input} w-24`}
              value={maxDraft}
              onChange={(e) => {
                // Se puede borrar y escribir libremente; el filtro cambia solo con un número válido
                setMaxDraft(e.target.value);
                const n = Number(e.target.value);
                if (e.target.value.trim() && Number.isInteger(n) && n >= 1) set({ maxVideos: Math.min(maxLimit, n) });
              }}
              onBlur={() => setMaxDraft(String(filters.maxVideos))}
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap gap-4">
          <MultiPick title="Cuentas" options={options?.cuentas ?? []} value={filters.cuentas} onChange={(cuentas) => set({ cuentas })} empty="—" />
          <MultiPick title="Tipo de hook" options={options?.tiposHook ?? []} value={filters.tiposHook} onChange={(tiposHook) => set({ tiposHook })} empty="—" />
          <MultiPick title="Tropes" options={options?.tropes ?? []} value={filters.tropes} onChange={(tropes) => set({ tropes })} empty="—" />
          <MultiPick
            title="Etiqueta (fuente externa)"
            options={options?.etiquetas ?? []}
            value={filters.etiquetas}
            onChange={(etiquetas) => set({ etiquetas })}
            empty="Los videos aún no tienen etiqueta en Airtable."
          />
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-stone-100 pt-4">
          {previewError ? (
            <p className="text-sm text-red-700">{previewError}</p>
          ) : preview ? (
            <p className="text-sm text-stone-700">
              Se enviarán <strong>{fmt(preview.videos)}</strong> videos ({fmt(preview.propios)} propios, {fmt(preview.externos)} externos)
              {preview.matched > preview.videos && <> de {fmt(preview.matched)} que cumplen los filtros (los de más views)</>}
              {' · '}≈ {fmt(preview.estimatedInputTokens)} tokens de entrada
              {' · '}costo estimado <strong>${preview.estimatedCostUsd.toFixed(2)}</strong>
              {options?.aiMode === 'mock' && ' (simulado)'}
            </p>
          ) : (
            <p className="text-sm text-stone-400">Calculando…</p>
          )}
          <button
            onClick={() => void run(() => createPatternLibrary(filters))}
            disabled={busy || !preview?.enough}
            className="ml-auto rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40"
          >
            Generar biblioteca
          </button>
        </div>
        {preview && !preview.enough && (
          <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Se necesitan al menos {preview.minVideos} videos con análisis listo. Amplía los filtros.
          </p>
        )}
        {msg && <p className="mt-2 text-sm text-stone-600">{msg}</p>}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">Versiones</h2>
        {versions.length === 0 ? (
          <p className="mt-2 text-sm text-stone-500">Todavía no hay bibliotecas generadas.</p>
        ) : (
          <table className="mt-3 w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="py-1.5">Versión</th>
                <th>Estado</th>
                <th>Creada</th>
                <th className="text-right">Videos</th>
                <th className="text-right">Patrones</th>
                <th>Modo</th>
                <th className="text-right">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => (
                <tr key={v.id} className={`border-t border-stone-100 ${v.id === selected ? 'bg-rose-50/50' : ''}`}>
                  <td className="py-2 font-medium">v{v.version}</td>
                  <td>
                    <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${LIB_STATUS[v.status][1]}`}>{LIB_STATUS[v.status][0]}</span>
                    {v.error && v.status !== 'LISTO' && (
                      <div className="mt-0.5 max-w-xs truncate text-xs text-red-700" title={v.error}>
                        {v.error}
                      </div>
                    )}
                  </td>
                  <td className="text-stone-600">{new Date(v.createdAt).toLocaleString('es')}</td>
                  <td className="text-right">{fmt(v.videos)}</td>
                  <td className="text-right">{v.patrones ?? '—'}</td>
                  <td className="text-stone-600">{v.mock ? 'Simulado' : v.model}</td>
                  <td className="space-x-3 whitespace-nowrap text-right">
                    <button onClick={() => open(v.id)} className="text-rose-700 hover:underline">
                      Ver
                    </button>
                    <button
                      onClick={() => void run(() => regeneratePatternLibrary(v.id))}
                      disabled={busy}
                      className="text-stone-700 hover:underline disabled:opacity-40"
                      title="Crea otra versión con los mismos filtros"
                    >
                      Regenerar
                    </button>
                    <a href={patternPromptUrl(v.id)} className="text-stone-500 hover:underline" title="El prompt exacto enviado (o que se enviaría) al modelo">
                      Prompt
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {running && <p className="mt-2 text-sm text-indigo-700">Generando… se actualiza solo.</p>}
      </section>

      <div ref={detailRef}>{detail && <PatternLibraryView lib={detail} />}</div>
    </section>
  );
}
