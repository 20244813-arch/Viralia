import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AirtableCheckReport } from '../../shared/airtable';
import { getAirtableStatus, verifyAirtable } from './api';

// Estado de la verificación de Airtable, compartido por el aviso global y la pantalla Virales.

interface AirtableStatusValue {
  report: AirtableCheckReport | null;
  loading: boolean;
  error: string | null;
  verify: () => Promise<void>;
}

const Ctx = createContext<AirtableStatusValue | null>(null);

export function AirtableStatusProvider({ children }: { children: ReactNode }) {
  const [report, setReport] = useState<AirtableCheckReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (fn: () => Promise<AirtableCheckReport>) => {
    setLoading(true);
    setError(null);
    try {
      setReport(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo verificar Airtable');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(getAirtableStatus);
  }, [load]);

  const verify = useCallback(() => load(verifyAirtable), [load]);

  return <Ctx.Provider value={{ report, loading, error, verify }}>{children}</Ctx.Provider>;
}

export function useAirtableStatus(): AirtableStatusValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useAirtableStatus fuera de AirtableStatusProvider');
  return value;
}
