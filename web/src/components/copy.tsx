import { useState } from 'react';

// Botones de copiar al portapapeles (con "Copiado ✓" durante un momento).

export function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    } catch {
      window.prompt('Copia el texto:', text);
    }
  };
  return { copied, copy };
}

export function CopyButton({ id, text, copy, copied, children = 'Copiar' }: {
  id: string;
  text: string;
  copy: (k: string, t: string) => void;
  copied: string | null;
  children?: React.ReactNode;
}) {
  return (
    <button
      onClick={() => copy(id, text)}
      className="shrink-0 rounded border border-stone-300 px-2 py-0.5 text-xs text-stone-700 hover:bg-stone-100"
    >
      {copied === id ? 'Copiado ✓' : children}
    </button>
  );
}
