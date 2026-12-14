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

export interface AirtableRecord {
  id: string;
  createdTime?: string;
  fields: Record<string, unknown>;
}

export interface ListResult {
  records: AirtableRecord[];
  /** Páginas pedidas (Airtable devuelve como máximo 100 registros por página) */
  pages: number;
}

type FetchFn = (
  url: string,
  init: { headers: Record<string, string>; method?: string; body?: string },
) => Promise<Response>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AirtableClient {
  constructor(
    private token: string,
    private baseId: string,
    /** Se reemplaza en las pruebas para simular respuestas de Airtable */
    private fetchFn: FetchFn = (url, init) => fetch(url, init),
    private retryDelayMs = 1000,
  ) {}

  /** GET de solo lectura, con reintentos ante límite de velocidad (429) o errores del servidor (5xx). */
  private async get<T>(pathAndQuery: string, kind: 'schema' | 'records' = 'records'): Promise<T> {
    let delay = this.retryDelayMs;
    for (let attempt = 1; ; attempt++) {
      const res = await this.fetchFn(`${API}${pathAndQuery}`, {
        headers: { Authorization: `Bearer ${this.token}` },
      });
      if (res.ok) return (await res.json()) as T;

      const retriable = res.status === 429 || res.status >= 500;
      if (retriable && attempt < 5) {
        await sleep(delay);
        delay *= 2;
        continue;
      }
      throw new AirtableError(res.status, await describeError(res, kind));
    }
  }

  /** Esquema de la base (API de metadata). Requiere el permiso schema.bases:read. */
  async getSchema(): Promise<AirtableTable[]> {
    const body = await this.get<{ tables: AirtableTable[] }>(
      `/meta/bases/${encodeURIComponent(this.baseId)}/tables`,
      'schema',
    );
    return body.tables;
  }

  /** POST o PATCH de un registro, con reintentos ante 429 o 5xx. Requiere el permiso data.records:write. */
  private async write(method: 'POST' | 'PATCH', table: string, recordId: string | null, fields: Record<string, unknown>) {
    const url = `${API}/${encodeURIComponent(this.baseId)}/${encodeURIComponent(table)}${recordId ? `/${encodeURIComponent(recordId)}` : ''}`;
    let delay = this.retryDelayMs;
    for (let attempt = 1; ; attempt++) {
      const res = await this.fetchFn(url, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields, typecast: true }),
      });
      if (res.ok) return (await res.json()) as AirtableRecord;
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await sleep(delay);
        delay *= 2;
        continue;
      }
      throw new AirtableError(res.status, `No se pudo escribir en Airtable: ${await describeError(res, 'write')}`);
    }
  }

  /** Actualiza campos de un registro (PATCH). Requiere el permiso data.records:write. */
  async updateRecord(table: string, recordId: string, fields: Record<string, unknown>): Promise<void> {
    await this.write('PATCH', table, recordId, fields);
  }

  /** Crea un registro y devuelve su id. Requiere el permiso data.records:write. */
  async createRecord(table: string, fields: Record<string, unknown>): Promise<string> {
    return (await this.write('POST', table, null, fields)).id;
  }

  /**
   * Lee TODOS los registros de una tabla (o de una vista), siguiendo el "offset"
   * de Airtable página por página. Requiere el permiso data.records:read.
   */
  async listRecords(table: string, opts: { view?: string; maxRecords?: number } = {}): Promise<ListResult> {
    const records: AirtableRecord[] = [];
    let offset: string | undefined;
    let pages = 0;
    do {
      const q = new URLSearchParams({ pageSize: '100' });
      if (opts.view) q.set('view', opts.view);
      if (opts.maxRecords) q.set('maxRecords', String(opts.maxRecords));
      if (offset) q.set('offset', offset);
      const body = await this.get<{ records: AirtableRecord[]; offset?: string }>(
        `/${encodeURIComponent(this.baseId)}/${encodeURIComponent(table)}?${q}`,
      );
      records.push(...body.records);
      offset = body.offset;
      pages++;
      if (pages > 1000) throw new Error(`Paginación sin fin en la tabla "${table}"`);
    } while (offset);
    return { records, pages };
  }
}

async function describeError(res: Response, kind: 'schema' | 'records' | 'write'): Promise<string> {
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
      if (kind === 'write') return 'al token le falta el permiso data.records:write o no tiene acceso a esta base.';
      return kind === 'schema'
        ? 'El token de Airtable no tiene acceso a esta base o le falta el permiso schema.bases:read.'
        : 'El token de Airtable no tiene acceso a esta base o le falta el permiso data.records:read.';
    case 404:
      if (kind === 'write') return `no se encontró la tabla o el registro${detail ? ` (${detail})` : ''}.`;
      return kind === 'schema'
        ? 'No se encontró la base de Airtable (revisa AIRTABLE_BASE_ID).'
        : `No se encontró la tabla o la vista en Airtable${detail ? ` (${detail})` : ''}.`;
    case 422:
      if (kind === 'write') return `Airtable rechazó los datos${detail ? `: ${detail}` : ''}.`;
      return `Airtable rechazó la consulta${detail ? `: ${detail}` : ''} (¿la vista existe en esa tabla?).`;
    default:
      return `Airtable respondió ${res.status}${detail ? `: ${detail}` : ''}`;
  }
}
