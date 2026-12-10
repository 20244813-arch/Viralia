import type { AirtableCapabilities, AirtableCheckReport, CheckItem, MappingProblem } from '../../../shared/airtable.js';
import type { AirtableField, AirtableTable } from './client.js';
import { isMapped, type AirtableMapping, type SourceMapping } from './mapping.js';

// Compara el mapeo configurado con el esquema real de la base de Airtable.
// Función pura: no llama a la red, así se puede probar con un esquema guardado.

export interface VerifySettings {
  /** Tabla de la fuente A; si falta, se usa propia.tabla del mapeo */
  ownTable?: string;
  ownView: string | undefined;
  externalTable: string | undefined;
  hooksTable: string | undefined;
}

/** Tipos de campo que Airtable calcula solo: no se pueden escribir. */
const READ_ONLY_TYPES = new Set([
  'formula',
  'rollup',
  'multipleLookupValues',
  'count',
  'autoNumber',
  'createdTime',
  'lastModifiedTime',
  'createdBy',
  'lastModifiedBy',
  'button',
  'aiText',
]);

const SELECT_TYPES = new Set(['singleSelect', 'multipleSelects']);
/** Calculados: su tipo real depende de la fórmula o del campo de origen */
const COMPUTED_TYPES = new Set(['formula', 'rollup', 'multipleLookupValues']);

/** Tipo esperado de cada dato de lectura. */
const EXPECTED_TYPES: Record<string, { label: string; types: Set<string> }> = {
  views: { label: 'numérico', types: new Set(['number', 'count', 'percent', 'currency']) },
  likes: { label: 'numérico', types: new Set(['number', 'count', 'percent', 'currency']) },
  guardados: { label: 'numérico', types: new Set(['number', 'count', 'percent', 'currency']) },
  comentarios: { label: 'numérico', types: new Set(['number', 'count', 'percent', 'currency']) },
  shares: { label: 'numérico', types: new Set(['number', 'count', 'percent', 'currency']) },
  fecha: { label: 'de fecha', types: new Set(['date', 'dateTime', 'createdTime']) },
  link: { label: 'URL o texto', types: new Set(['url', 'singleLineText', 'multilineText']) },
};

/** Datos sin los cuales una fuente no se puede sincronizar o un hook no se puede guardar. */
const REQUIRED_READ = new Set(['id', 'link', 'cuenta']);
const REQUIRED_HOOK_WRITE = new Set(['hookFinal']);

const FIX_FIELD = 'Crea o renombra el campo en Airtable, o corrige el nombre en config/airtable-fields.json.';

const norm = (s: string) => s.trim().toLowerCase();

/** Acumula comprobaciones; los problemas salen de las que no están OK. */
export class CheckList {
  readonly items: CheckItem[] = [];
  ok(where: string, label: string, message = 'OK') {
    this.items.push({ status: 'ok', where, label, message });
  }
  problem(status: 'error' | 'aviso', where: string, label: string, message: string, fix?: string) {
    this.items.push({ status, where, label, message, ...(fix ? { fix } : {}) });
  }
  get problems(): MappingProblem[] {
    return this.items
      .filter((c) => c.status !== 'ok')
      .map((c) => ({ severity: c.status as 'error' | 'aviso', where: c.where, message: c.message }));
  }
}

function findTable(schema: AirtableTable[], name: string) {
  return schema.find((t) => t.name === name);
}

/** Sugiere el nombre real cuando solo difiere en mayúsculas o espacios. */
function suggestion(candidates: { name: string }[], wanted: string): string {
  const close = candidates.find((c) => c.name !== wanted && norm(c.name) === norm(wanted));
  return close ? ` ¿Quisiste decir "${close.name}"?` : '';
}

function checkTable(checks: CheckList, schema: AirtableTable[], label: string, name: string) {
  const table = findTable(schema, name);
  if (table) checks.ok(label, `Tabla "${name}"`, 'Existe en la base');
  else
    checks.problem(
      'error',
      label,
      `Tabla "${name}"`,
      `No existe la tabla "${name}" en la base.${suggestion(schema, name)}`,
      'Revisa el nombre exacto de la tabla en la variable de entorno o en config/airtable-fields.json.',
    );
  return table;
}

function checkFields(
  checks: CheckList,
  table: AirtableTable,
  where: string,
  fields: Record<string, string | null>,
  opts: { write: boolean; required: Set<string> },
): Map<string, AirtableField> {
  const found = new Map<string, AirtableField>();

  for (const [dato, fieldName] of Object.entries(fields)) {
    if (!isMapped(fieldName)) continue;
    const label = `Campo "${fieldName}" (${dato})`;
    const field = table.fields.find((f) => f.name === fieldName);
    if (!field) {
      const required = opts.required.has(dato);
      checks.problem(
        required ? 'error' : 'aviso',
        where,
        label,
        `Falta el campo "${fieldName}" (dato "${dato}").${suggestion(table.fields, fieldName)}` +
          (required ? '' : opts.write ? ' Ese dato no se escribirá.' : ' Ese dato quedará vacío.'),
        FIX_FIELD,
      );
      continue;
    }
    if (opts.write && READ_ONLY_TYPES.has(field.type)) {
      checks.problem(
        'error',
        where,
        label,
        `El campo "${fieldName}" (dato "${dato}") es calculado por Airtable (${field.type}) y no se puede escribir.`,
        'Mapea un campo editable (texto, número, URL o select).',
      );
      continue;
    }
    found.set(dato, field);

    const expected = opts.write ? undefined : EXPECTED_TYPES[dato];
    if (!expected || expected.types.has(field.type)) {
      checks.ok(where, label, `Existe (${field.type})`);
    } else if (COMPUTED_TYPES.has(field.type)) {
      checks.problem(
        'aviso',
        where,
        label,
        `El campo es calculado (${field.type}); se espera un valor ${expected.label}. Se intentará convertir y, si no se puede, quedará vacío.`,
        `Verifica que la fórmula o el campo de origen devuelva un valor ${expected.label}.`,
      );
    } else {
      checks.problem(
        'aviso',
        where,
        label,
        `El campo es de tipo ${field.type}; se espera un valor ${expected.label}. Los valores que no se puedan convertir quedarán vacíos.`,
        `Cambia el tipo del campo en Airtable a uno ${expected.label}.`,
      );
    }
  }
  return found;
}

function choiceNames(field: AirtableField | undefined): string[] | null {
  if (!field || !SELECT_TYPES.has(field.type)) return null;
  return (field.options?.choices ?? []).map((c) => c.name);
}

function checkSource(
  checks: CheckList,
  schema: AirtableTable[],
  label: string,
  tableName: string,
  source: SourceMapping,
  view?: { name: string | undefined },
) {
  const table = checkTable(checks, schema, label, tableName);
  if (!table) return { table, read: new Map<string, AirtableField>(), write: new Map<string, AirtableField>() };
  const where = `${label} · tabla "${tableName}"`;

  if (view) {
    if (!view.name) {
      checks.problem('error', where, 'Vista AIRTABLE_VIEW', 'Falta la variable AIRTABLE_VIEW (vista de videos propios).', 'Agrega AIRTABLE_VIEW en .env.');
    } else if (!table.views.some((v) => v.name === view.name)) {
      const elsewhere = schema.find((t) => t.views.some((v) => v.name === view.name));
      checks.problem(
        'error',
        where,
        `Vista "${view.name}"`,
        `No existe la vista "${view.name}" en esta tabla.${suggestion(table.views, view.name)}` +
          (elsewhere ? ` Existe en la tabla "${elsewhere.name}".` : ''),
        elsewhere
          ? `Pon AIRTABLE_OWN_TABLE=${elsewhere.name} en .env.`
          : 'Corrige AIRTABLE_VIEW o crea la vista en Airtable.',
      );
    } else {
      checks.ok(where, `Vista "${view.name}"`, 'Existe en esta tabla');
    }
  }

  const read = checkFields(checks, table, where, source.lectura, { write: false, required: REQUIRED_READ });
  const write = checkFields(checks, table, `${where} (escritura del análisis)`, source.escrituraAnalisis, {
    write: true,
    required: new Set(),
  });

  // Valores de la plataforma: cada opción del select debe estar traducida
  const choices = choiceNames(read.get('plataforma'));
  if (choices) {
    const missing = choices.filter((c) => !(c in source.valoresPlataforma));
    if (missing.length) {
      checks.problem(
        'aviso',
        where,
        `Opciones de "${source.lectura.plataforma}"`,
        `Las opciones ${missing.map((c) => `"${c}"`).join(', ')} no están en valoresPlataforma; esos videos se tomarán como ${source.plataformaPorDefecto}.`,
        'Agrega esas opciones en valoresPlataforma de config/airtable-fields.json.',
      );
    } else {
      checks.ok(where, `Opciones de "${source.lectura.plataforma}"`, `Todas traducidas (${choices.join(', ')})`);
    }
  }

  return { table, read, write };
}

/** Tabla de la fuente A: la variable AIRTABLE_OWN_TABLE manda sobre el mapeo. */
export const ownTableName = (mapping: AirtableMapping, settings: Pick<VerifySettings, 'ownTable'>) =>
  settings.ownTable?.trim() || mapping.propia.tabla;

export function verifyMapping(
  schema: AirtableTable[],
  mapping: AirtableMapping,
  settings: VerifySettings,
  checks = new CheckList(),
): Omit<AirtableCheckReport, 'checkedAt' | 'configured'> {
  const tables: AirtableCheckReport['tables'] = [];

  // Fuente A: videos propios
  const ownTable = ownTableName(mapping, settings);
  const own = checkSource(checks, schema, 'Fuente propia', ownTable, mapping.propia, { name: settings.ownView });
  tables.push({ fuente: 'propia', name: ownTable, found: Boolean(own.table) });

  // Fuente B: virales externos
  let ext: ReturnType<typeof checkSource> | null = null;
  if (!settings.externalTable) {
    checks.problem('error', 'Fuente externa', 'Variable AIRTABLE_EXTERNAL_TABLE', 'Falta la variable AIRTABLE_EXTERNAL_TABLE.', 'Agrégala en .env.');
  } else {
    ext = checkSource(checks, schema, 'Fuente externa', settings.externalTable, mapping.externa);
  }
  tables.push({ fuente: 'externa', name: settings.externalTable ?? null, found: Boolean(ext?.table) });

  // Tabla de hooks (AIRTABLE_HOOKS_TABLE, p. ej. "Hooks virales")
  let hooksFound = false;
  if (!settings.hooksTable) {
    checks.problem('error', 'Hooks', 'Variable AIRTABLE_HOOKS_TABLE', 'Falta la variable AIRTABLE_HOOKS_TABLE.', 'Agrégala en .env.');
  } else {
    const table = checkTable(checks, schema, 'Hooks', settings.hooksTable);
    hooksFound = Boolean(table);
    if (table) {
      const where = `Hooks · tabla "${settings.hooksTable}"`;
      const found = checkFields(checks, table, where, mapping.hooks.escritura, { write: true, required: REQUIRED_HOOK_WRITE });

      // Las opciones de "fuente" (Own / External) deben existir en el select
      const choices = choiceNames(found.get('fuente'));
      if (choices) {
        for (const [ours, theirs] of Object.entries(mapping.hooks.valoresFuente)) {
          const label = `Opción "${theirs}" de "${mapping.hooks.escritura.fuente}"`;
          if (choices.includes(theirs)) checks.ok(where, label, `Existe (fuente ${ours.toLowerCase()})`);
          else
            checks.problem(
              'error',
              where,
              label,
              `El campo "${mapping.hooks.escritura.fuente}" no tiene la opción "${theirs}" (para fuente ${ours.toLowerCase()}). Opciones actuales: ${choices.map((c) => `"${c}"`).join(', ') || 'ninguna'}.`,
              'Agrega la opción en Airtable o corrige valoresFuente en config/airtable-fields.json.',
            );
        }
      }
    }
  }
  tables.push({ fuente: 'hooks', name: settings.hooksTable ?? null, found: hooksFound });

  const capabilities: AirtableCapabilities = {
    etiqueta: own.read.has('etiqueta') || Boolean(ext?.read.has('etiqueta')),
    descripcion: own.read.has('descripcion') || Boolean(ext?.read.has('descripcion')),
    escrituraAnalisisPropia: own.write.size > 0,
    escrituraAnalisisExterna: Boolean(ext && ext.write.size > 0),
  };

  const problems = checks.problems;
  return { ok: !problems.some((p) => p.severity === 'error'), checks: checks.items, problems, tables, capabilities };
}
