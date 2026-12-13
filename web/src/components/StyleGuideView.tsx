import type { ReactNode } from 'react';
import type { StyleGuideData } from '../../../shared/styleGuide';

// La guía de estilo por secciones (solo lectura: se genera una vez desde la conversación de ChatGPT).

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-stone-200 bg-white p-5">
      <header className="mb-3 flex items-center gap-2">
        <h3 className="font-semibold">{title}</h3>
        {count != null && <span className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-600">{count}</span>}
      </header>
      {children}
    </section>
  );
}

const Bullets = ({ items }: { items: string[] }) =>
  items.length ? (
    <ol className="list-decimal space-y-1.5 pl-5 text-sm text-stone-800 marker:text-stone-400">
      {items.map((x, i) => (
        <li key={i} className="whitespace-pre-wrap">
          {x}
        </li>
      ))}
    </ol>
  ) : (
    <p className="text-sm text-stone-400">—</p>
  );

const Quote = ({ children }: { children: ReactNode }) => (
  <p className="whitespace-pre-wrap rounded bg-stone-50 px-2 py-1 font-mono text-xs text-stone-800">{children}</p>
);

export default function StyleGuideView({ data }: { data: StyleGuideData }) {
  return (
    <div className="space-y-4">
      <Section title="Tono">
        <p className="whitespace-pre-wrap text-sm text-stone-800">{data.tono}</p>
      </Section>
      <Section title="Reglas" count={data.reglas.length}>
        <Bullets items={data.reglas} />
      </Section>
      <Section title="Estructuras" count={data.estructuras.length}>
        <div className="grid gap-3 md:grid-cols-2">
          {data.estructuras.map((e, i) => (
            <div key={i} className="space-y-1.5 rounded-lg border border-stone-100 p-3">
              <div className="text-sm font-semibold">{e.nombre}</div>
              {e.plantilla && <Quote>{e.plantilla}</Quote>}
              {e.ejemplo && <p className="whitespace-pre-wrap text-sm italic text-stone-600">{e.ejemplo}</p>}
            </div>
          ))}
        </div>
      </Section>
      <Section title="Largo">
        <p className="whitespace-pre-wrap text-sm text-stone-800">{data.largo || '—'}</p>
      </Section>
      <Section title="Usar" count={data.usar.length}>
        <Bullets items={data.usar} />
      </Section>
      <Section title="Evitar" count={data.evitar.length}>
        <Bullets items={data.evitar} />
      </Section>
      <Section title="Ejemplos aprobados" count={data.ejemplos_aprobados.length}>
        <ul className="space-y-1.5">
          {data.ejemplos_aprobados.map((x, i) => (
            <li key={i}>
              <Quote>{x}</Quote>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Ejemplos corregidos" count={data.ejemplos_corregidos.length}>
        <div className="space-y-3">
          {data.ejemplos_corregidos.map((c, i) => (
            <div key={i} className="grid gap-2 rounded-lg border border-stone-100 p-3 text-sm md:grid-cols-3">
              <div>
                <div className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-red-700">Antes</div>
                <Quote>{c.antes}</Quote>
              </div>
              <div>
                <div className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-stone-500">Por qué no</div>
                <p className="whitespace-pre-wrap text-stone-700">{c.por_que_no}</p>
              </div>
              <div>
                <div className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-emerald-700">Después</div>
                <Quote>{c.despues}</Quote>
              </div>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
