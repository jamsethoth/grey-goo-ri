// A Vertex's inputs: each source typed among the outputs the Flow's Vertices produce (W2, W3), every source of one
// input one type (T6), and `pick` typed in each item of a list.

import type * as jsonValue from '../json-value.ts';
import * as procedures from '../procedures.ts';
import * as referencePaths from '../reference-paths.ts';
import type * as checked from './procedures.ts';
import * as report from './report.ts';

export const INPUT_KEYS = ['from', 'optional', 'once', 'until', 'pick'];

type Value = Record<string, unknown>;
// An input as the Resolved Flow carries it.
export interface ResolvedInput {
  from: jsonValue.JsonValue[];
  optional: boolean;
  // Absent once its Vertex, or a Vertex the value's Vertex reads, has had a Visit since the value was made (#747).
  once: boolean;
  // Absent once an Action one of these names has made an output since the value (#799).
  until?: jsonValue.JsonValue[];
  pick?: jsonValue.JsonValue;
}
// A Vertex's inputs, and the node each reads as, for the scope of `inputs`.
export interface TypedInputs {
  inputs: Record<string, ResolvedInput>;
  nodes: Record<string, referencePaths.SchemaNode>;
}
interface Source {
  source: unknown;
  node: referencePaths.SchemaNode;
}

// Two schemas are one type when they differ only in key order or in the order of required or enum.
const typeKey = (node: referencePaths.SchemaNode) =>
  JSON.stringify(node, (key, value: unknown) => {
    if (Array.isArray(value) && (key === 'required' || key === 'enum')) return [...value].sort();
    if (!referencePaths.isRecord(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((name) => [name, value[name]]),
    );
  });

// `<vertex>.<action id>.<output>` and `<vertex>.rescue`, for every input's `from`.
export function sourceScope(checkedProcedures: Map<string, checked.CheckedProcedure | undefined>, vertices: Value) {
  return procedures.object(
    Object.fromEntries(
      Object.entries(vertices).map(([id, vertex]) => {
        const procedure = referencePaths.isRecord(vertex)
          ? checkedProcedures.get(vertex.procedure as string)
          : undefined;
        if (!procedure) return [id, referencePaths.ANY];
        const actions = procedure.actions.filter(
          (action) => referencePaths.isRecord(action) && typeof action.id === 'string',
        ) as procedures.Action[];
        const outputs = actions.map((action) => [action.id, procedures.outputs(action, procedure.schema)]);
        return [id, procedures.object({ rescue: procedures.RESCUE, ...Object.fromEntries(outputs) })];
      }),
    ),
  );
}

// The first source that types, after checking every source has its type (T6).
function firstSource(problems: report.Report, location: string, from: unknown[], scope: referencePaths.SchemaNode) {
  let first: Source | null = null;
  for (const source of from) {
    const resolved = referencePaths.resolve(scope, source, 'defined', { read: true });
    if (resolved.error !== undefined) {
      report.errorOf(problems, location, resolved.finding);
      continue;
    }
    if (resolved.node === referencePaths.ANY) continue;
    if (!first) first = { source, node: resolved.node };
    else if (typeKey(first.node) !== typeKey(resolved.node)) {
      const sources = `${JSON.stringify(first.source)} and ${JSON.stringify(source)}`;
      report.error(problems, location, 'source-types-differ', `sources ${sources} have different types`, {
        sources: [first.source, source],
      });
    }
  }
  return first;
}

// The node an input reads as: its sources' type, or a list of what `pick` reads in each item.
function pickedNode(problems: report.Report, location: string, pick: unknown, first: Source | null) {
  const node = first?.node ?? referencePaths.ANY;
  if (pick === undefined) return node;
  if (node === referencePaths.ANY) {
    const parsed = referencePaths.parse(pick);
    if (parsed.error) report.error(problems, location, 'malformed-reference', `pick: ${parsed.error}`, { path: pick });
    return node;
  }
  const type = referencePaths.kindOf(node);
  if (!(type?.kind === 'list' && (type as { of: referencePaths.FieldType | null }).of?.kind === 'object')) {
    const { source } = first as Source;
    report.error(
      problems,
      location,
      'not-a-list-of-objects',
      `pick needs a list of objects; ${JSON.stringify(source)} is ${JSON.stringify(type)}`,
      { path: source, type },
    );
    return referencePaths.ANY;
  }
  // The interpreter reads `pick` in each item, so it is typed in an item, as it is read.
  const resolved = referencePaths.resolve(node.items as referencePaths.SchemaNode, pick, 'defined', { read: true });
  if (resolved.error) {
    report.errorOf(problems, location, { ...resolved.finding, message: `pick: ${resolved.error}` });
    return referencePaths.ANY;
  }
  return { type: 'array', items: resolved.node };
}

// The Action outputs that end an input's value, or undefined when none is given. Each is a whole output: a path into
// one would end the value whatever it read, and a Vertex alone would never end it (#799).
function checkUntil(problems: report.Report, location: string, until: unknown, scope: referencePaths.SchemaNode) {
  if (until === undefined) return undefined;
  const names = [until].flat() as jsonValue.JsonValue[];
  if (!names.length) report.error(problems, location, 'empty-list', 'until must name at least one Action output');
  for (const name of names) {
    const resolved = referencePaths.resolve(scope, name, 'defined', { read: true });
    if (resolved.error !== undefined) report.errorOf(problems, location, resolved.finding);
    else if (referencePaths.parse(name).steps?.length !== 2) {
      const message = `until: ${JSON.stringify(name)} is not <vertex>.<action id>`;
      report.error(problems, location, 'malformed-reference', message, { path: name });
    } else if (resolved.node.properties && !Object.keys(resolved.node.properties).length) {
      const message = `until: ${JSON.stringify(name)} makes no output, so it would never end the value`;
      report.error(problems, location, 'undefined-reference', message, { path: name, missing: name as string });
    }
  }
  return names;
}

export function checkInputs(
  problems: report.Report,
  location: string,
  declared: unknown,
  scope: referencePaths.SchemaNode,
) {
  const inputs: [string, ResolvedInput][] = [];
  const nodes: [string, referencePaths.SchemaNode][] = [];
  if (declared !== undefined && !referencePaths.isRecord(declared))
    report.error(
      problems,
      `${location}.inputs`,
      'not-an-object',
      'inputs must be an object from name to { from, optional?, once?, until?, pick? }',
    );
  for (const [input, declaration] of report.entries(declared)) {
    const inputLocation = `${location}.inputs.${input}`;
    report.checkName(problems, inputLocation, input, { what: 'input', carried: true });
    if (!referencePaths.isRecord(declaration)) {
      report.error(problems, inputLocation, 'not-an-object', 'an input is { from, optional?, once?, until?, pick? }');
      continue;
    }
    report.unknownKeys(problems, declaration, INPUT_KEYS, inputLocation);
    for (const key of ['optional', 'once'])
      if (declaration[key] !== undefined && typeof declaration[key] !== 'boolean')
        report.error(problems, inputLocation, 'not-a-boolean', `${key} must be true or false`);
    const given = declaration.from;
    const sources = Array.isArray(given) ? given : [given];
    const from = given === undefined ? [] : sources;
    if (!from.length)
      report.errorOf(
        problems,
        inputLocation,
        report.absentOr(given, 'from', 'empty-list', 'from must name at least one source'),
      );
    const until = checkUntil(problems, inputLocation, declaration.until, scope);
    const { pick } = declaration;
    // The declaration is the configuration's JSON, which the validator reads as unknown.
    const picked = pick as jsonValue.JsonValue | undefined;
    inputs.push([
      input,
      {
        from,
        // An input read once, or until an output, is absent at a later Visit, so it is optional on every path.
        optional: declaration.optional === true || declaration.once === true || until !== undefined,
        once: declaration.once === true,
        ...(until && { until }),
        ...(picked !== undefined && { pick: picked }),
      },
    ]);
    const first = firstSource(problems, inputLocation, from, scope);
    nodes.push([input, pickedNode(problems, inputLocation, pick, first)]);
  }
  // Built from entries, so an input such as __proto__ is an own key.
  const typed: TypedInputs = { inputs: Object.fromEntries(inputs), nodes: Object.fromEntries(nodes) };
  return typed;
}
