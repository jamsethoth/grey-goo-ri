// The Vertex inputs a Visit pins at its entry (S4, T6), read from the outputs of the Visits before it.
import type * as model from './model.ts';
import type * as record from './record.ts';
import * as referencePaths from './reference-paths.ts';
import type * as inputs from './validate/inputs.ts';
import type * as visit from './visit.ts';

// The Flow's Vertices, by id, as far as resolving reads them: what each Vertex's inputs read from.
export type Vertices = ReadonlyMap<string, Pick<model.ResolvedVertexJson, 'inputs'>>;

interface Source {
  vertex: string | undefined;
  action: string | undefined;
  path: string;
}

// The latest output that produced any of `sources`, with its value and the outputs after it.
function latestValue(outputs: visit.ActionOutput[], sources: Source[]) {
  for (let index = outputs.length - 1; index >= 0; index--) {
    const output = outputs[index]!;
    for (const source of sources) {
      if (output.vertex !== source.vertex || output.action !== source.action) continue;
      // `<vertex>.rescue` names the whole output, with no path into it (W3).
      const value = source.path ? referencePaths.read(output.value, source.path) : output.value;
      if (value !== undefined) return { output, value, later: outputs.slice(index + 1) };
    }
  }
  return undefined;
}

// An output holding only its cleanup report is what a Visit whose Harness failed saves, without reporting (#747, D2 A).
const reported = (output: visit.ActionOutput) => Object.keys(output.value).some((field) => field !== 'cleanup');

// Whether what the value answered was made again since it: a reported output after it from the reading Vertex, or from
// a Vertex the value's own Vertex reads (a Decision answers the reviewer's and QA's outputs). The later Actions of the
// Visit that made the value are not one.
function remade(found: NonNullable<ReturnType<typeof latestValue>>, vertexId: string, vertices: Vertices) {
  const { output } = found;
  const reads = Object.values(vertices.get(output.vertex)?.inputs ?? {}).flatMap(({ from }) =>
    [from].flat().map((ref) => referencePaths.parse(ref).steps?.[0]),
  );
  const watched = new Set([vertexId, ...reads]);
  return found.later.some(
    (later) =>
      watched.has(later.vertex) && reported(later) && !(later.vertex === output.vertex && later.visit === output.visit),
  );
}

// Whether an Action `until` names has reported an output since the value (#799).
const ended = (later: visit.ActionOutput[], until: inputs.ResolvedInput['until'] = []) =>
  later.some((output) => until.includes(`${output.vertex}.${output.action}`) && reported(output));

// Each input at Visit entry: the value from the latest Visit that produced any of its sources, with that Vertex, Visit
// and Action. An optional input none produced is absent (T10); a required one stops the Execution, which admission
// prevents by checking inputs on every route (Q7, H1-H4), so this is a backstop. A `once` input is absent once its
// Vertex, or a Vertex the value's Vertex reads, has had a Visit since the value, so a later Visit never reads an answer
// as covering what was raised after it (#747). An input with `until` is absent once an Action it names has reported
// since the value, whatever other Visits came between (#799).
export function resolveInputs(
  executionRecord: record.ExecutionRecord,
  vertexId: string,
  declared: Record<string, inputs.ResolvedInput> = {},
  vertices: Vertices = new Map(),
): Record<string, visit.VertexInput> {
  return Object.fromEntries(
    Object.entries(declared).map(([name, { from, optional, once, until, pick }]) => {
      const sources = [from].flat().map((ref) => {
        const [vertex, action, ...path] = referencePaths.parse(ref).steps ?? [];
        return { vertex, action, path: path.join('.') };
      });
      const found = latestValue(executionRecord.outputs, sources);
      if (found && !(once && remade(found, vertexId, vertices)) && !ended(found.later, until)) {
        const { output, value } = found;
        const picked = pick === undefined ? value : (value as unknown[]).map((item) => referencePaths.read(item, pick));
        return [
          name,
          { value: picked, vertex: output.vertex, visit: output.visit, action: output.action, absent: false },
        ];
      }
      if (!optional)
        throw new Error(`${vertexId}'s input ${name} has no value: no Visit produced ${[from].flat().join(' or ')}`);
      return [name, { value: null, vertex: null, visit: null, action: null, absent: true }];
    }),
  );
}
