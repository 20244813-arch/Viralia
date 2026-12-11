import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import type { AiMode } from '../../../shared/api';
import { logout } from '../api';
import AirtableBanner from './AirtableBanner';

const links = [
  { to: '/virales', label: 'Virales' },
  { to: '/biblioteca', label: 'Biblioteca' },
  { to: '/guia', label: 'Guía de estilo' },
  { to: '/nuevo', label: 'Nuevo análisis' },
  { to: '/libros', label: 'Resultados' },
  { to: '/costos', label: 'Costos' },
];

export default function Layout({
  aiMode,
  onLoggedOut,
  children,
}: {
  aiMode: AiMode;
  onLoggedOut: () => void;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen">
      {aiMode === 'mock' && (
        <div className="bg-amber-400 px-4 py-2 text-center text-sm font-semibold text-amber-950" role="status">
          Modo simulado: Claude y Gemini no se llaman; las respuestas salen de /fixtures y el costo es $0.
        </div>
      )}
      <AirtableBanner />
      <header className="border-b border-stone-200 bg-white">
        <nav className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
          <span className="text-lg font-bold text-rose-700">Viralia</span>
          {links.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              className={({ isActive }) =>
                `text-sm ${isActive ? 'font-semibold text-rose-700' : 'text-stone-600 hover:text-stone-900'}`
              }
            >
              {l.label}
            </NavLink>
          ))}
          <button
            onClick={() => logout().finally(onLoggedOut)}
            className="ml-auto text-sm text-stone-500 hover:text-stone-900"
          >
            Salir
          </button>
        </nav>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
    </div>
  );
}
