// Cliente mínimo de la API de Airtable. El token nunca se imprime ni se incluye en errores.

const API = 'https://api.airtable.com/v0';

export interface AirtableField {
  id: string;
  name: string;
  type: string;
  options?: { choices?: { id: string; name: string }[] } & Record<string, unknown>;
}

export interface AirtableTable {
  id: string;
  name: string;
  primaryFieldId: string;
  fields: AirtableField[];
  views: { id: string; name: string; type: string }[];
}

export class AirtableError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AirtableClient {
  constructor(
    private token: string,
    private baseId: string,
  ) {}

  /** GET con reintentos ante límite de velocidad (429) o errores del servidor (5xx). */
  private async get<T>(pathAndQuery: string): Promise<T> {
    let delay = 1000;
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${API}${pathAndQuery}`, {
        headers: { Authorization: `Bearer ${this.token}` },
      });
      if (res.ok) return (await res.json()) as T;

      const retriable = res.status === 429 || res.status >= 500;
      if (retriable && attempt < 5) {
        await sleep(delay);
        delay *= 2;
        continue;
      }
      throw new AirtableError(res.status, await describeError(res));
    }
  }

  /** Esquema de la base (API de metadata). Requiere el permiso schema.bases:read. */
  async getSchema(): Promise<AirtableTable[]> {
    const body = await this.get<{ tables: AirtableTable[] }>(`/meta/bases/${encodeURIComponent(this.baseId)}/tables`);
    return body.tables;
  }
}

async function describeError(res: Response): Promise<string> {
  let detail = '';
  try {
    const body = (await res.json()) as { error?: { type?: string; message?: string } | string };
    detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? body.error?.type ?? '');
  } catch {
    /* sin cuerpo JSON */
  }
  switch (res.status) {
    case 401:
      return 'Token de Airtable inválido o vencido (revisa AIRTABLE_TOKEN).';
    case 403:
      return 'El token de Airtable no tiene permiso para esta base o le falta el permiso schema.bases:read.';
    case 404:
      return 'No se encontró la base de Airtable (revisa AIRTABLE_BASE_ID).';
    default:
      return `Airtable respondió ${res.status}${detail ? `: ${detail}` : ''}`;
  }
}
