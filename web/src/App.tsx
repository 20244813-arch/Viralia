import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import type { MeResponse } from '../../shared/api';
import { getMe } from './api';
import Layout from './components/Layout';
import Login from './pages/Login';
import Placeholder from './pages/Placeholder';
import Virales from './pages/Virales';
import Biblioteca from './pages/Biblioteca';
import GuiaEstilo from './pages/GuiaEstilo';
import NuevoAnalisis from './pages/NuevoAnalisis';
import Resultados from './pages/Resultados';
import { AirtableStatusProvider } from './airtableStatus';

export default function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    getMe()
      .then((m) => {
        setMe(m);
        setError(null);
      })
      .catch(() => setError('No se pudo contactar al servidor. Reintenta en unos segundos.'));

  useEffect(() => {
    void refresh();
  }, []);

  if (error) return <p className="p-8 text-red-700">{error}</p>;
  if (!me) return <p className="p-8 text-stone-500">Cargando…</p>;
  if (!me.authenticated) return <Login onLoggedIn={refresh} />;

  return (
    <AirtableStatusProvider>
      <Layout aiMode={me.aiMode} onLoggedOut={refresh}>
        <Routes>
          <Route path="/" element={<Navigate to="/virales" replace />} />
          <Route path="/virales" element={<Virales />} />
          <Route path="/biblioteca" element={<Biblioteca />} />
          <Route path="/guia" element={<GuiaEstilo />} />
          <Route path="/nuevo" element={<NuevoAnalisis />} />
          <Route path="/libros" element={<Resultados />} />
          <Route path="/libros/:id" element={<Resultados />} />
          <Route path="/costos" element={<Placeholder title="Costos" phase={9} />} />
          <Route path="*" element={<Navigate to="/virales" replace />} />
        </Routes>
      </Layout>
    </AirtableStatusProvider>
  );
}
