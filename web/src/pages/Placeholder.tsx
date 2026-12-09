export default function Placeholder({ title, phase }: { title: string; phase: number }) {
  return (
    <section>
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="mt-2 text-stone-500">Esta pantalla se construye en la fase {phase}.</p>
    </section>
  );
}
