import { Link } from 'react-router-dom';
import { useAirtableStatus } from '../airtableStatus';

/** Aviso visible en todas las pantallas cuando el mapeo de Airtable tiene errores. */
export default function AirtableBanner() {
  const { report, error } = useAirtableStatus();
  if (!report && !error) return null;

  const errors = report?.problems.filter((p) => p.severity === 'error').length ?? 0;
  const message =
    error ??
    report?.fatal ??
    (errors > 0 ? `${errors} error(es) en el mapeo de campos de Airtable: ${report!.problems[0].message}` : null);
  if (!message) return null;

  return (
    <div className="bg-red-700 px-4 py-2 text-center text-sm text-white" role="alert">
      <strong>Airtable:</strong> {message}{' '}
      <Link to="/virales" className="font-semibold underline">
        Ver detalle
      </Link>
    </div>
  );
}
