// A Procedure's reference paths and Rule Table fields typed in a scope: alone, with `inputs` of any type, and at each
// Vertex, with that Vertex's inputs. A table whose fields all type is analysed (rules.ts).

import * as procedures from '../procedures.ts';
import * as referencePaths from '../reference-paths.ts';
import * as rules from '../rules.ts';
import * as conditions from './conditions.ts';
import * as checked from './procedures.ts';
import * as report from './report.ts';

const STATES = ['passed', 'failed'];
const RULE_KINDS = ['enum', 'boolean', 'integer'];

// A reference that does not type, at `where` in the Procedure.
export type Found = report.Finding & {
  where: string;
  path: unknown;
};
// A table whose every field typed: its fields and rows, for the analysis.
interface Typed {
  fields: rules.FieldMap;
  rows: rules.RuleRow[];
}
// What a typing reads of where it runs: the scope of `inputs`, and whether an input is optional.
interface Typing {
  inputs: referencePaths.SchemaNode;
  optional: (input: string) => boolean;
}
interface Reference {
  where: string;
  path: unknown;
  scope: referencePaths.SchemaNode;
}
// Why a typed reference cannot be read as its parameter needs, or null.
type Want = (type: referencePaths.FieldType, node: referencePaths.SchemaNode, path: unknown) => report.Finding | null;

// What a Visit reads of itself: its own outputs by Action id and its `inputs` (lib/visit-scope.ts), and the response.
export const ownScope = (procedure: checked.CheckedProcedure, inputs: referencePaths.SchemaNode) => ({
  ...(procedure.agent && { response: procedure.schema }),
  inputs,
  ...Object.fromEntries(
    procedure.actions
      .filter((action) => referencePaths.isRecord(action) && typeof action.id === 'string')
      .map((action) => [
        (action as procedures.Action).id,
        procedures.outputs(action as procedures.Action, procedure.schema),
      ]),
  ),
});
// ...and the Claim token, the pass and each Check's state, as a reference reads them in `table`.
export function visitScopeSchema(
  procedure: checked.CheckedProcedure,
  table: checked.TableName,
  inputs: referencePaths.SchemaNode,
) {
  const recoverMax = referencePaths.isRecord(procedure.recover) ? procedure.recover.max : undefined;
  return {
    claim: { type: 'string', enum: procedure.tokens[table] },
    pass: { type: 'integer', min: 1, max: 1 + (report.isCount(recoverMax) ? recoverMax : 0) },
    check: procedures.object(
      Object.fromEntries(procedure.checkIds.map((id) => [id, { type: 'string', enum: STATES }])),
    ),
    ...ownScope(procedure, inputs),
  };
}

function typeReference(found: Found[], reference: Reference, want: Want) {
  const resolved = referencePaths.resolve(reference.scope, reference.path, 'defined', { read: true });
  const problem =
    resolved.error === undefined
      ? resolved.type && want(resolved.type, resolved.node, reference.path)
      : resolved.finding;
  if (problem) found.push({ where: reference.where, path: reference.path, ...problem });
  return resolved;
}

const stringList =
  (label: string): Want =>
  (type, _, path) =>
    type.kind === 'list' && (type as { of: referencePaths.FieldType | null }).of?.kind === 'string'
      ? null
      : {
          code: 'not-a-list-of-strings',
          message: `${label} must read a list of strings; ${JSON.stringify(path)} is ${JSON.stringify(type)}`,
          params: { path, type },
        };
const anyType: Want = () => null;
const commit: Want = (type, _, path) =>
  conditions.isStringType(type)
    ? null
    : {
        code: 'not-a-string',
        message: `since must read a commit, a string; ${JSON.stringify(path)} is ${JSON.stringify(type)}`,
        params: { path, type },
      };
// A list of objects whose items carry `fields`: a repeat Check's `list`, or a reply check's `ids` (#710).
const objectList =
  (key: string, path: unknown, fields: unknown): Want =>
  (type, node) => {
    if (!conditions.isObjectList(type))
      return {
        code: 'not-a-list-of-objects',
        message: `${key} must read a list of objects; ${JSON.stringify(path)} is ${JSON.stringify(type)}`,
        params: { path, type },
      };
    const field = (Array.isArray(fields) ? fields : []).find(
      (name) => report.isName(name) && conditions.itemField(node.items, name).error,
    );
    return field === undefined
      ? null
      : {
          code: 'unknown-item-field',
          message: `${JSON.stringify(field)} is not a field of the items of ${JSON.stringify(path)}`,
          params: { field },
        };
  };

// A reply check's `ids`: the reply matcher reads each item's id as a string, so its type must be one (#710). An untyped
// item is no list of objects (objectList).
const idList =
  (path: unknown): Want =>
  (type, node) => {
    const problem = objectList('ids', path, [])(type, node, path);
    if (problem) return problem;
    const id = conditions.itemField(node.items, 'id');
    const message = `reply: ids must read a list of objects with a string id; the id of ${JSON.stringify(path)} is `;
    if (id.error) return { code: 'malformed-reply-check', message: message + 'missing', params: { path } };
    return conditions.isStringType(id.type)
      ? null
      : {
          code: 'malformed-reply-check',
          message: message + JSON.stringify(id.type),
          params: { path, type: id.type },
        };
  };

const isInputPath = (path: unknown) => typeof path === 'string' && referencePaths.parse(path).steps?.[0] === 'inputs';

const leftOut = (found: Found[], where: string, key: string, message: string) =>
  found.push({ where, path: undefined, code: 'required-key-missing', message, params: { key } });

// A repeat Check's list, and the item fields and values its `where` names (#334).
function repeatReferences(found: Found[], check: Record<string, unknown>, { where, scope }: Omit<Reference, 'path'>) {
  const { list: path, fields } = check;
  if (path === undefined) return leftOut(found, where, 'list', 'a repeat Check must name its list');
  const { type, node } = typeReference(found, { where, path, scope }, objectList('list', path, fields));
  if (!referencePaths.isRecord(check.where) || !node || !conditions.isObjectList(type)) return;
  for (const finding of conditions.whereProblems(check.where, node)) found.push({ where, path, ...finding });
}

// On any other kind `since` is an unknown key, which is all it reports.
const readsSince = ({ since, do: kind, kind: checkKind }: Record<string, unknown>) =>
  since !== undefined && (kind === 'agent' || (kind === 'check' && checkKind === 'change-class'));

// `tests: named` and each Action's reference parameters, all read when the Visit passes.
function actionReferences(found: Found[], procedure: checked.CheckedProcedure, scope: referencePaths.SchemaNode) {
  if (referencePaths.isRecord(procedure.tests) && procedure.tests.named !== undefined)
    typeReference(found, { where: 'tests', path: procedure.tests.named, scope }, stringList('tests: named'));
  procedure.actions.forEach((action, index) => {
    if (!referencePaths.isRecord(action)) return;
    const where = `actions[${index}]`;
    if (readsSince(action)) typeReference(found, { where, path: action.since, scope }, commit);
    if (action.do === 'check' && action.kind === 'tests-fail') {
      if (action.testNames === undefined) leftOut(found, where, 'testNames', 'a tests-fail Check must name testNames');
      else typeReference(found, { where, path: action.testNames, scope }, stringList('testNames'));
    }
    if (action.do === 'check' && action.kind === 'repeat') repeatReferences(found, action, { where, scope });
    // A reply names its items by id; a path outside inputs is the reply check's own malformed-reply-check.
    if (action.do === 'await-approval' && referencePaths.isRecord(action.reply) && Array.isArray(action.reply.ids))
      for (const path of action.reply.ids.filter(isInputPath))
        typeReference(found, { where, path, scope }, idList(path));
    if (action.do === 'pr-upsert') {
      for (const path of Object.values(referencePaths.isRecord(action.with) ? action.with : {}))
        typeReference(found, { where, path, scope }, anyType);
    }
  });
}

// One rule field's domain, or null when its path or condition does not type.
function fieldOf(found: Found[], reference: Reference & { path: string }, condition: unknown, typing: Typing) {
  const { where, path } = reference;
  if (!rules.isCondition(condition)) {
    const message =
      `condition on ${JSON.stringify(path)} must be a string, boolean or integer, ` +
      `or an object of ${procedures.OPERATORS.join(', ')} with integers`;
    found.push({ where, path, code: 'invalid-rule-condition', message, params: { field: path } });
    return null;
  }
  const { type, error } = typeReference(found, reference, (fieldType) =>
    RULE_KINDS.includes(fieldType.kind as string)
      ? null
      : {
          code: 'invalid-rule-field',
          message:
            `rule field ${JSON.stringify(path)} is ${JSON.stringify(fieldType)}; ` +
            'rules match only enum, boolean and integer fields',
          params: { field: path, type: fieldType },
        },
  );
  if (error || !type || !RULE_KINDS.includes(type.kind as string)) return null;
  const scalar = type.kind === 'boolean' ? 'boolean' : 'string';
  const fits =
    type.kind === 'integer'
      ? typeof condition !== 'string' && typeof condition !== 'boolean'
      : typeof condition === scalar;
  if (!fits) {
    const message =
      `condition ${JSON.stringify(condition)} on ${JSON.stringify(path)} ` +
      `does not fit its field, which is ${JSON.stringify(type)}`;
    found.push({ where, path, code: 'rule-condition-mismatch', message, params: { field: path, condition, type } });
    return null;
  }
  // An absent optional input is a value of the domain (T10).
  const steps = referencePaths.parse(path).steps as string[];
  return { ...type, ...(steps[0] === 'inputs' && typing.optional(steps[1]) && { absent: true }) } as rules.FieldSpec;
}

// A table's fields, and whether every row's every field typed.
function tableFields(found: Found[], procedure: checked.CheckedProcedure, table: checked.TableName, typing: Typing) {
  const fields: rules.FieldMap = {};
  let typed = !procedure.malformed.has(table);
  const scope = procedures.object(visitScopeSchema(procedure, table, typing.inputs));
  procedure.tables[table].forEach((row, index) => {
    if (!referencePaths.isRecord(row) || !referencePaths.isRecord(row.when)) return;
    for (const [path, condition] of Object.entries(row.when)) {
      const field = fieldOf(found, { where: `${table}[${index}]`, path, scope }, condition, typing);
      if (field) fields[path] = field;
      else typed = false;
    }
  });
  return { fields, typed };
}

// Every typed reference of a Procedure, given a scope for `inputs`, and each table whose fields all type.
function typeReferences(procedure: checked.CheckedProcedure, typing: Typing) {
  const found: Found[] = [];
  actionReferences(found, procedure, procedures.object(visitScopeSchema(procedure, 'passed', typing.inputs)));
  const falls: Partial<Record<checked.TableName, Typed>> = {};
  for (const table of checked.TABLES) {
    const { fields, typed } = tableFields(found, procedure, table, typing);
    if (typed && procedure.tokens[table].length)
      falls[table] = { fields, rows: procedure.tables[table] as rules.RuleRow[] };
  }
  return { found, falls };
}

// A table's domain is the union of one box per Claim token reaching it, with that token's required Checks fixed:
// passed in the passed table; in the failed table, one box per required Check, where it is the first not to pass
// (R8b, J16).
function boxesOf(procedure: checked.CheckedProcedure, table: checked.TableName) {
  return procedure.tokens[table].flatMap((token) => {
    const requiredIds = checked.requiredCheckIds(procedure, token);
    if (table === 'passed') return [{ token, checks: Object.fromEntries(requiredIds.map((id) => [id, ['passed']])) }];
    if (table === 'stopped') return [{ token, checks: {} as Record<string, string[]> }];
    return requiredIds.map((id, j) => ({
      token,
      checks: Object.fromEntries([
        ...requiredIds.slice(0, j).map((earlier) => [earlier, ['passed']]),
        [id, ['failed']],
      ]),
    }));
  });
}

function analyseTable(procedure: checked.CheckedProcedure, table: checked.TableName, { fields, rows }: Typed) {
  const boxes = boxesOf(procedure, table);
  const analysis = rules.analyse({
    name: `${procedure.name}.${table}`,
    rows,
    boxes: boxes.map(({ token, checks }) =>
      Object.fromEntries(
        Object.entries(fields).map(([path, spec]) => {
          const [head, id] = referencePaths.parse(path).steps as string[];
          if (head === 'claim') return [path, { kind: 'enum', values: [token] }];
          return [path, head === 'check' && Object.hasOwn(checks, id) ? { kind: 'enum', values: checks[id] } : spec];
        }),
      ),
    ),
  });
  return {
    errors: analysis.errors,
    warnings: analysis.warnings,
    falls: report.unique(analysis.falls.map((box) => boxes[box].token)),
  };
}

// A Vertex of a Flow, where a Procedure is typed with that Vertex's inputs.
export interface VertexPlace {
  flow: string;
  id: string;
}
// A Procedure's problem found at a Vertex names that Vertex, in its sentence and its params, so each Vertex exposing it
// reports it once (report.dedupe).
export const atVertex = (finding: report.Finding, vertex: VertexPlace | null): report.Finding =>
  vertex
    ? ({
        ...finding,
        message: `Vertex ${vertex.id} of Flow ${vertex.flow}: ${finding.message}`,
        params: { ...finding.params, flow: vertex.flow, vertex: vertex.id },
      } as report.Finding)
    : finding;

// Where a typing runs: alone (`vertex` null) it reports everything but the references to `inputs` and the tables that
// read one, which each Vertex using the Procedure reports in its own scope. Either way a problem is at the Procedure's
// own path.
export interface ReferenceContext extends Typing {
  vertex: VertexPlace | null;
}

// A Procedure's typed references, typed alone or at a Vertex; the tokens some input falls through each table for.
export function checkReferences(problems: report.Report, procedure: checked.CheckedProcedure, run: ReferenceContext) {
  const { found, falls } = typeReferences(procedure, run);
  const atTable = (table: checked.TableName) => `${procedure.location}.${table}`;
  for (const { where, path, ...finding } of found)
    if ((run.vertex !== null) === isInputPath(path))
      report.errorOf(problems, `${procedure.location}.${where}`, atVertex(finding as report.Finding, run.vertex));
  const result: Partial<Record<checked.TableName, string[]>> = {};
  for (const [table, typed] of Object.entries(falls) as [checked.TableName, Typed][]) {
    if ((run.vertex !== null) !== Object.keys(typed.fields).some(isInputPath)) continue;
    const analysis = analyseTable(procedure, table, typed);
    for (const { row, ...finding } of analysis.errors)
      report.errorOf(problems, atTable(table), atVertex(finding as report.Finding, run.vertex));
    for (const { code, message, ...params } of analysis.warnings)
      report.warnOf(problems, atTable(table), atVertex({ code, message, params }, run.vertex));
    result[table] = analysis.falls;
  }
  return result;
}
