// A response Check's conditions and an items-kept Check's lists (#722), read against the agent's response schema (R4a,
// P5d), and the item fields a condition, a repeat Check or an items-kept Check names.

import * as procedures from '../procedures.ts';
import * as referencePaths from '../reference-paths.ts';
import * as report from './report.ts';

type Value = Record<string, unknown>;

export const isObjectList = (type: referencePaths.FieldType | null | undefined) =>
  type?.kind === 'list' && (type as { of: referencePaths.FieldType | null }).of?.kind === 'object';

// briefs.assertStrict already holds every enum to strings.
export const isStringType = (type: referencePaths.FieldType | null | undefined) =>
  type?.kind === 'string' || type?.kind === 'enum';

const isStringList = (type: referencePaths.FieldType) =>
  type.kind === 'list' && isStringType((type as { of: referencePaths.FieldType | null }).of);

// A field of each item of a list, as checks reads it (item[field] in a where or a repeat Check's fields): one key, not
// a path.
export function itemField(items: referencePaths.SchemaNode | undefined, field: string) {
  if (items === referencePaths.ANY) return { type: null };
  const node =
    items?.type === 'object' && referencePaths.isRecord(items.properties) && Object.hasOwn(items.properties, field)
      ? items.properties[field]
      : null;
  return node
    ? { node, type: referencePaths.kindOf(node) }
    : { error: `${JSON.stringify(field)} is not a field of the list's items` };
}

// Why a response condition's value cannot match its field, or null.
function valueProblem(field: unknown, type: referencePaths.FieldType | null, value: unknown): report.Finding | null {
  if (type === null) return null;
  if (type.kind === 'boolean') {
    const message = `${JSON.stringify(value)} is not true or false`;
    return typeof value === 'boolean' ? null : { code: 'condition-value-mismatch', message, params: { field, value } };
  }
  if (type.kind === 'enum') {
    const { values } = type as { values: string[] };
    const message = `${JSON.stringify(value)} is not one of ${values.join(' | ')}`;
    return values.includes(value as string)
      ? null
      : { code: 'condition-value-mismatch', message, params: { field, value, values } };
  }
  const message = `the field is ${JSON.stringify(type)}; a condition reads only enum and boolean fields`;
  return { code: 'invalid-condition-field', message, params: { field, type } };
}

const typedPath = (schema: referencePaths.SchemaNode, path: unknown) =>
  referencePaths.resolve(schema, path, 'defined', { read: true });

function fieldProblems(condition: Value, schema: referencePaths.SchemaNode): report.Finding[] {
  const resolved = typedPath(schema, condition.field);
  if (resolved.error) return [resolved.finding];
  const { type } = resolved;
  const field = JSON.stringify(condition.field);
  const named = { field: condition.field };
  if (type?.kind === 'boolean' && typeof condition.is !== 'boolean') {
    const message = `${field} is a boolean, so is must be true or false`;
    return [report.absentOr(condition.is, 'is', 'condition-value-mismatch', message, named)];
  }
  if (type?.kind === 'enum' && condition.is === undefined) {
    const { values } = type as { values: string[] };
    const message = `${field} is an enum, so is must be one of ${values.join(' | ')}`;
    return [{ code: 'required-key-missing', message, params: { key: 'is', ...named, values } }];
  }
  const problem = valueProblem(condition.field, type ?? null, condition.is);
  return problem ? [{ ...problem, message: `${field}: ${problem.message}` }] : [];
}

// The list of objects the response has at `path`, which `key` names, or why it has none there.
function objectListAt(
  schema: referencePaths.SchemaNode,
  key: string,
  path: unknown,
): { node: referencePaths.SchemaNode; finding?: undefined } | { finding: report.Finding } {
  const resolved = typedPath(schema, path);
  if (resolved.error !== undefined) return { finding: resolved.finding };
  const { type, node } = resolved;
  if (!type || isObjectList(type)) return { node };
  const message = `${key} must read a list of objects; ${JSON.stringify(path)} is ${JSON.stringify(type)}`;
  return { finding: { code: 'not-a-list-of-objects', message, params: { path, type } } };
}

function listProblems(condition: Value, form: string, schema: referencePaths.SchemaNode): report.Finding[] {
  const { unnamedIn } = condition;
  const list = itemListAt(schema, form, condition[form], unnamedIn === undefined ? [] : ['id']);
  if (list.finding) return [list.finding];
  const problems = unnamedIn === undefined ? [] : unnamedInProblems(unnamedIn, schema);
  if (form === 'count') {
    const ops = procedures.OPERATORS.filter((op) => Object.hasOwn(condition, op));
    if (ops.length !== 1 || !Number.isInteger(condition[ops[0]]))
      problems.push({
        code: 'malformed-count',
        message: `count takes one of ${procedures.OPERATORS.join(', ')} with an integer`,
      });
  }
  if (!referencePaths.isRecord(condition.where))
    return [
      ...problems,
      report.absentOr(condition.where, 'where', 'not-an-object', 'where must be an object of item fields'),
    ];
  return [...problems, ...whereProblems(condition.where, list.node)];
}

const unknownKeys = (value: Value, known: string[]) =>
  Object.keys(value)
    .filter((key) => !known.includes(key))
    .map((key): report.Finding => {
      return { code: 'unknown-key', message: `unknown key ${JSON.stringify(key)}`, params: { key } };
    });

const UNNAMED_IN_KEYS = ['list', 'field'];
// The problems of a condition's `unnamedIn`: it names a list of the response and the field, a list of strings, in which
// each item names the counted ones by id (#802).
function unnamedInProblems(unnamedIn: unknown, schema: referencePaths.SchemaNode): report.Finding[] {
  if (!referencePaths.isRecord(unnamedIn))
    return [{ code: 'not-an-object', message: `unnamedIn must be an object of ${UNNAMED_IN_KEYS.join(', ')}` }];
  const { field } = unnamedIn;
  const problems = unknownKeys(unnamedIn, UNNAMED_IN_KEYS);
  const list = itemListAt(schema, 'list', unnamedIn.list, []);
  if (list.finding) problems.push(list.finding);
  if (!report.isName(field))
    problems.push(report.absentOr(field, 'field', 'invalid-name', 'field must be a field name'));
  else if (!list.finding) {
    const { type, error } = fieldOfItems(list.node, field);
    const message = `field must name a list of strings; ${JSON.stringify(field)} is ${JSON.stringify(type)}`;
    if (error) problems.push({ code: 'unknown-item-field', message: `field: ${error}`, params: { field } });
    else if (type && !isStringList(type))
      problems.push({ code: 'not-a-list-of-strings', message, params: { path: field, type } });
  }
  return problems.map((problem) => ({ ...problem, message: `unnamedIn: ${problem.message}` }));
}

// A field of a list's items, untyped when the schema could not be read.
const fieldOfItems = (list: referencePaths.SchemaNode, field: string) =>
  list === referencePaths.ANY ? { type: null } : itemField(list.items, field);

// Each `where` field is a field of the list's items, and each value one it can hold.
export function whereProblems(where: Value, list: referencePaths.SchemaNode) {
  const problems: report.Finding[] = [];
  for (const [field, wanted] of Object.entries(where)) {
    const item = fieldOfItems(list, field);
    if (item.error) {
      problems.push({ code: 'unknown-item-field', message: `where: ${item.error}`, params: { field } });
      continue;
    }
    for (const one of Array.isArray(wanted) ? wanted : [wanted]) {
      const problem = valueProblem(field, item.type ?? null, one);
      if (problem) problems.push({ ...problem, message: `where ${JSON.stringify(field)}: ${problem.message}` });
    }
  }
  return problems;
}

// Each rule a Check's fields can break has its own sentence, and each item that is not a name is named by its index,
// since one shared sentence left the reader to find the bad item (#301).
export function fieldsProblems(fields: unknown, what: string): report.Finding[] {
  if (fields === undefined) {
    const message = `${what} must name its fields, a non-empty list of field names`;
    return [{ code: 'required-key-missing', message, params: { key: 'fields' } }];
  }
  if (!Array.isArray(fields)) {
    const message = `fields must be a list of field names, not ${JSON.stringify(fields)}`;
    return [{ code: 'not-a-list', message, params: { value: fields } }];
  }
  if (!fields.length) return [{ code: 'empty-list', message: 'fields must name at least one field' }];
  return fields.flatMap((name, index): report.Finding[] => {
    if (report.isName(name)) return [];
    const message = `fields[${index}] must be a field name, not ${JSON.stringify(name)}`;
    return [{ code: 'invalid-name', message, params: { name, index } }];
  });
}

// A list a Check reads by item, so each item has every one of the `texts` fields, a string: its id, where the Check
// compares items by it, and its why, in an items-kept Check's settled list.
function itemListAt(schema: referencePaths.SchemaNode, key: string, path: unknown, texts: string[]) {
  if (path === undefined) {
    const message = `${key} must name a list of the response`;
    return { finding: { code: 'required-key-missing', message, params: { key } } satisfies report.Finding };
  }
  const list = objectListAt(schema, key, path);
  if (list.finding) return list;
  for (const field of texts) {
    const item = fieldOfItems(list.node, field);
    const message = `${key} must read a list of objects with a string ${field}; ${JSON.stringify(path)} has `;
    if (item.error)
      return {
        finding: { code: 'unknown-item-field', message: `${message}none`, params: { field } } satisfies report.Finding,
      };
    if (item.type && !isStringType(item.type))
      return {
        finding: { code: 'not-a-string', message: message + JSON.stringify(item.type) } satisfies report.Finding,
      };
  }
  return list;
}

const HELD_KEYS = ['list', 'fields', 'where'];
function heldListProblems(held: unknown, schema: referencePaths.SchemaNode): report.Finding[] {
  if (!referencePaths.isRecord(held))
    return [{ code: 'not-an-object', message: `a held list must be an object of ${HELD_KEYS.join(', ')}` }];
  const { fields, where } = held;
  const list = itemListAt(schema, 'list', held.list, ['id']);
  const problems: report.Finding[] = [...unknownKeys(held, HELD_KEYS), ...fieldsProblems(fields, 'a held list')];
  if (where !== undefined && !referencePaths.isRecord(where))
    problems.push({ code: 'not-an-object', message: 'where must be an object of item fields' });
  if (list.finding) return [...problems, list.finding];
  for (const field of Array.isArray(fields) ? fields.filter(report.isName) : []) {
    const { error } = fieldOfItems(list.node, field);
    if (error) problems.push({ code: 'unknown-item-field', message: `fields: ${error}`, params: { field } });
  }
  return [...problems, ...(referencePaths.isRecord(where) ? whereProblems(where, list.node) : [])];
}

// An items-kept Check's problems: each held list's, and the settled list's (#722).
export function itemsKeptProblems({ lists, settled }: Value, schema: referencePaths.SchemaNode): report.Finding[] {
  const problems: report.Finding[] = [];
  if (!Array.isArray(lists)) {
    const message = 'lists must be a list of held lists';
    problems.push(report.absentOr(lists, 'lists', 'not-a-list', message));
  } else if (!lists.length) problems.push({ code: 'empty-list', message: 'lists must hold at least one list' });
  else
    lists.forEach((held, index) => {
      for (const finding of heldListProblems(held, schema))
        problems.push({ ...finding, message: `lists[${index}]: ${finding.message}` });
    });
  const { finding } = itemListAt(schema, 'settled', settled, ['id', 'why']);
  return finding ? [...problems, finding] : problems;
}

// One response condition's problems.
export function conditionProblems(condition: unknown, schema: referencePaths.SchemaNode): report.Finding[] {
  if (!referencePaths.isRecord(condition)) return [{ code: 'not-an-object', message: 'a condition must be an object' }];
  const form = ['field', 'none', 'any', 'all', 'count'].filter((key) => Object.hasOwn(condition, key));
  if (form.length !== 1)
    return [
      {
        code: 'malformed-condition',
        message:
          'a condition is { field, is }, { none | any | all: <list>, where }, ' +
          'or { count: <list>, where, <op>: <integer> }',
      },
    ];
  return form[0] === 'field' ? fieldProblems(condition, schema) : listProblems(condition, form[0], schema);
}
