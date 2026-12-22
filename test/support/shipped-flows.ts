// The Flows gg ships, this repository's own (.agents/gg/) and the example `gg init` writes (test/fixtures/example/),
// and the files of each that the PR description rests on (#677) or that a Finding is written by (#334), found from its
// gg.json or its directory rather than listed.
import { readdirSync, readFileSync } from 'node:fs';

const DIRECTORIES = ['.agents/gg/', 'test/fixtures/example/'];

interface ShippedAction {
  id: string;
  do: string;
  brief?: string;
  schema?: string;
  body?: string;
  with?: Record<string, string>;
}
interface ShippedSource {
  agents: Record<string, { persona: string }>;
  procedures: Record<string, { actions: ShippedAction[] }>;
  flows: Record<
    string,
    {
      ticket: { vertices: Record<string, { use?: string; procedure?: string; inputs?: Record<string, ShippedInput> }> };
    }
  >;
}
interface ShippedInput {
  from: string | string[];
}

// A file of a shipped Flow, by its path from the repository root.
export interface ShippedFile {
  path: string;
  text: string;
}

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// The agent Actions whose response a pr-upsert renders as `report`, each with the Vertices that run it.
function reporters(source: ShippedSource) {
  const vertices = Object.values(source.flows).flatMap(({ ticket }) => Object.values(ticket.vertices));
  return Object.entries(source.procedures).flatMap(([name, { actions }]) => {
    const reported = actions.flatMap((action) => (action.do === 'pr-upsert' ? [action.with?.report] : []));
    return actions
      .filter((action) => action.do === 'agent' && reported.includes(`${action.id}.response`))
      .map((action) => ({ action, vertices: vertices.filter((vertex) => vertex.procedure === name) }));
  });
}

// Each shipped Flow's files that `pick` names from its gg.json, once each, sorted by path.
function shippedFiles(pick: (source: ShippedSource) => (string | undefined)[]): ShippedFile[] {
  const paths = DIRECTORIES.flatMap((directory) =>
    pick(JSON.parse(read(`${directory}gg.json`)) as ShippedSource).flatMap((name) =>
      name === undefined ? [] : [`${directory}${name}`],
    ),
  );
  return [...new Set(paths)].sort().map((path) => ({ path, text: read(path) }));
}

// Every template a pr-upsert renders the PR description from.
export const prBodyTemplates = () =>
  shippedFiles((source) =>
    Object.values(source.procedures).flatMap(({ actions }) =>
      actions.filter((action) => action.do === 'pr-upsert').map((action) => action.body),
    ),
  );

// Every schema of a report the PR description renders.
export const reportSchemas = () => shippedFiles((source) => reporters(source).map(({ action }) => action.schema));

// Every Brief of such a report at a Vertex that also reads the previous report, so it can restate the whole change.
export const restatingBriefs = () =>
  shippedFiles((source) =>
    reporters(source)
      .filter(({ vertices }) => vertices.some((vertex) => vertex.inputs && 'report' in vertex.inputs))
      .map(({ action }) => action.brief),
  );

// Every Persona of an Agent that writes such a report.
export const reportPersonas = () =>
  shippedFiles((source) =>
    reporters(source).flatMap(({ vertices }) =>
      vertices.map((vertex) => (vertex.use === undefined ? undefined : source.agents[vertex.use]?.persona)),
    ),
  );

// Every schema whose Findings a Vertex of its Flow reads: the one of the agent Action an input's
// `<Vertex>.<Action>.response.findings` names.
export const findingSchemas = () =>
  shippedFiles((source) =>
    Object.values(source.flows).flatMap(({ ticket: { vertices } }) =>
      Object.values(vertices)
        .flatMap(({ inputs = {} }) => Object.values(inputs).flatMap(({ from }) => from))
        .filter((path) => path.endsWith('.response.findings'))
        .map((path) => {
          const [vertex, action] = path.split('.');
          const { actions } = source.procedures[vertices[vertex!]!.procedure!]!;
          return actions.find(({ id }) => id === action)?.schema;
        }),
    ),
  );

// Every Brief and Persona beside a gg.json that asks an Agent for a Finding, known by the `testFile` each one names.
export const findingTexts = (): ShippedFile[] =>
  DIRECTORIES.flatMap((directory) =>
    readdirSync(new URL(`../../${directory}`, import.meta.url))
      .filter((name) => name.endsWith('.md'))
      .map((name) => ({ path: `${directory}${name}`, text: read(`${directory}${name}`) })),
  ).filter(({ text }) => text.includes('`testFile`'));

// Every review Brief: the one of the `reviewer` Vertex's agent Action.
export const reviewBriefs = () =>
  shippedFiles((source) => {
    const procedures = Object.values(source.flows).map(({ ticket }) => ticket.vertices.reviewer!.procedure!);
    return procedures.flatMap((name) => source.procedures[name]!.actions.map(({ brief }) => brief));
  });
