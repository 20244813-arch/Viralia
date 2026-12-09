import AirtablePanel from '../components/AirtablePanel';

export default function Virales() {
  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Virales</h1>
        <p className="mt-1 text-stone-500">
          La lista de videos de ambas fuentes, con filtros y estado del análisis, llega en la fase 2.
        </p>
      </div>
      <AirtablePanel />
    </section>
  );
}
