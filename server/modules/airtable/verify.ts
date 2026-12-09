import type { AirtableCapabilities, AirtableCheckReport, MappingProblem } from '../../../shared/airtable.js';
import type { AirtableField, AirtableTable } from './client.js';
import { isMapped, type AirtableMapping, type SourceMapping } from './mapping.js';

// Compara el mapeo configurado con el esquema real de la base de Airtable.
// Función pura: no llama a la red, así se puede probar con un esquema guardado.

export interface VerifySettings {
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

/** Datos sin los cuales una fuente no se puede sincronizar o un hook no se puede guardar. */
const REQUIRED_READ = new Set(['id', 'link', 'cuenta']);
const REQUIRED_HOOK_WRITE = new Set(['hookFinal']);

const norm = (s: string) => s.trim().toLowerCase();

function findTable(schema: AirtableTable[], name: string) {
  return schema.find((t) => t.name === name);
}

/** Sugiere el nombre real cuando solo difiere en mayúsculas o espacios. */
function suggestion(candidates: { name: string }[], wanted: string): string {
  const close = candidates.find((c) => c.name !== wanted && norm(c.name) === norm(wanted));
  return close ? ` ¿Quisiste decir "${close.name}"?` : '';
}

function missingTableProblem(schema: AirtableTable[], label: string, name: string): MappingProblem {
  return {
    severity: 'error',
    where: label,
    message: `No existe la tabla "${name}" en la base.${suggestion(schema, name)}`,
  };
}

function checkFields(
  table: AirtableTable,
  where: string,
  fields: Record<string, string | null>,
  opts: { write: boolean; required: Set<string> },
): { problems: MappingProblem[]; found: Map<string, AirtableField> } {
  const problems: MappingProblem[] = [];
  const found = new Map<string, AirtableField>();

  for (const [dato, fieldName] of Object.entries(fields)) {
    if (!isMapped(fieldName)) continue;
    const field = table.fields.find((f) => f.name === fieldName);
    if (!field) {
      problems.push({
        severity: opts.required.has(dato) ? 'error' : 'aviso',
        where,
        message:
          `Falta el campo "${fieldName}" (dato "${dato}").${suggestion(table.fields, fieldName)}` +
          (opts.required.has(dato) ? '' : opts.write ? ' Ese dato no se escribirá.' : ' Ese dato quedará vacío.'),
      });
      continue;
    }
    if (opts.write && READ_ONLY_TYPES.has(field.type)) {
      problems.push({
        severity: 'error',
        where,
        message: `El campo "${fieldName}" (dato "${dato}") es calculado por Airtable (${field.type}) y no se puede escribir.`,
      });
      continue;
    }
    found.set(dato, field);
  }
  return { problems, found };
}

function choiceNames(field: AirtableField | undefined): string[] | null {
  if (!field || !SELECT_TYPES.has(field.type)) return null;
  return (field.options?.choices ?? []).map((c) => c.name);
}

function checkSource(
  schema: AirtableTable[],
  label: string,
  tableName: string,
  source: SourceMapping,
  view?: { name: string | undefined },
) {
  const problems: MappingProblem[] = [];
  const table = findTable(schema, tableName);
  const where = `${label} · tabla "${tableName}"`;
  if (!table) {
    return { problems: [missingTableProblem(schema, label, tableName)], table, read: new Map(), write: new Map() };
  }

  if (view) {
    if (!view.name) {
      problems.push({ severity: 'error', where, message: 'Falta la variable AIRTABLE_VIEW (vista de videos propios).' });
    } else if (!table.views.some((v) => v.name === view.name)) {
      problems.push({
        severity: 'error',
        where,
        message: `No existe la vista "${view.name}" en esta tabla.${suggestion(table.views, view.name)}`,
      });
    }
  }

  const read = checkFields(table, where, source.lectura, { write: false, required: REQUIRED_READ });
  const write = checkFields(table, `${where} (escritura del análisis)`, source.escrituraAnalisis, {
    write: true,
    required: new Set(),
  });
  problems.push(...read.problems, ...write.problems);

  // Valores de la plataforma: cada opción del select debe estar traducida
  const choices = choiceNames(read.found.get('plataforma'));
  if (choices) {
    for (const choice of choices) {
      if (!(choice in source.valoresPlataforma)) {
        problems.push({
          severity: 'aviso',
          where,
          message: `La opción "${choice}" del campo "${source.lectura.plataforma}" no está en valoresPlataforma; esos videos se tomarán como ${source.plataformaPorDefecto}.`,
        });
      }
    }
  }

  return { problems, table, read: read.found, write: write.found };
}

export function verifyMapping(
  schema: AirtableTable[],
  mapping: AirtableMapping,
  settings: VerifySettings,
): Omit<AirtableCheckReport, 'checkedAt' | 'configured'> {
  const problems: MappingProblem[] = [];
  const tables: AirtableCheckReport['tables'] = [];

  // Fuente A: videos propios
  const own = checkSource(schema, 'Fuente propia', mapping.propia.tabla, mapping.propia, { name: settings.ownView });
  problems.push(...own.problems);
  tables.push({ fuente: 'propia', name: mapping.propia.tabla, found: Boolean(own.table) });

  // Fuente B: virales externos
  let ext: ReturnType<typeof checkSource> | null = null;
  if (!settings.externalTable) {
    problems.push({ severity: 'error', where: 'Fuente externa', message: 'Falta la variable AIRTABLE_EXTERNAL_TABLE.' });
  } else {
    ext = checkSource(schema, 'Fuente externa', settings.externalTable, mapping.externa);
    problems.push(...ext.problems);
  }
  tables.push({ fuente: 'externa', name: settings.externalTable ?? null, found: Boolean(ext?.table) });

  // Tabla de hooks (AIRTABLE_HOOKS_TABLE, p. ej. "Hooks virales")
  let hooksFound = false;
  if (!settings.hooksTable) {
    problems.push({ severity: 'error', where: 'Hooks', message: 'Falta la variable AIRTABLE_HOOKS_TABLE.' });
  } else {
    const table = findTable(schema, settings.hooksTable);
    hooksFound = Boolean(table);
    if (!table) {
      problems.push(missingTableProblem(schema, 'Hooks', settings.hooksTable));
    } else {
      const where = `Hooks · tabla "${settings.hooksTable}"`;
      const res = checkFields(table, where, mapping.hooks.escritura, { write: true, required: REQUIRED_HOOK_WRITE });
      problems.push(...res.problems);

      // Las opciones de "fuente" (Own / External) deben existir en el select
      const choices = choiceNames(res.found.get('fuente'));
      if (choices) {
        for (const [ours, theirs] of Object.entries(mapping.hooks.valoresFuente)) {
          if (!choices.includes(theirs)) {
            problems.push({
              severity: 'error',
              where,
              message: `El campo "${mapping.hooks.escritura.fuente}" no tiene la opción "${theirs}" (para fuente ${ours.toLowerCase()}). Opciones actuales: ${choices.map((c) => `"${c}"`).join(', ') || 'ninguna'}.`,
            });
          }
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

  return { ok: !problems.some((p) => p.severity === 'error'), problems, tables, capabilities };
}
