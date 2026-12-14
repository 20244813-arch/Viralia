import { useState } from 'react';
import type { FilterOption, PatternFilterOptions, ReferenceFiltersInput } from '../../../shared/patterns';

// Filtros de los videos de referencia (fuentes, cuentas, views, fechas, tropes, tipo de hook).
// Se usan en "Biblioteca" y en "Nuevo análisis" (cuando se pide una biblioteca nueva).

export const INITIAL_FILTERS: ReferenceFiltersInput = {
  fuentes: 'ambas',
  cuentas: [],
  etiquetas: [],
  plataforma: 'todas',
  tropes: [],
  tiposHook: [],
  maxVideos: 150,
};

export const label = 'mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500';
export const input = 'rounded-md border border-stone-300 px-2 py-1.5 text-sm';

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

export default function ReferenceFilters({
  options,
  filters,
  onChange,
}: {
  options: PatternFilterOptions | null;
  filters: ReferenceFiltersInput;
  onChange: (f: ReferenceFiltersInput) => void;
}) {
  const [maxDraft, setMaxDraft] = useState(String(filters.maxVideos));
  const maxLimit = options?.maxVideosLimit ?? 400;
  const set = (patch: Partial<ReferenceFiltersInput>) => onChange({ ...filters, ...patch });
  const numberOrUndefined = (v: string) => (v.trim() === '' ? undefined : Math.max(0, Number(v)));

  return (
    <>
      <div className="flex flex-wrap items-end gap-4">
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
    </>
  );
}
