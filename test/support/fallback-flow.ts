// A golden case's Vertex given an Agent's fallback list, in the Resolved Flow the validator gives for it
// (validate.agents.test.ts, #611 Q1 A): the list on the Vertex's Agent and each Agent it reaches at the Vertex's
// `fallbacks`. The case edits the Resolved Flow, so it reaches the interpreter whatever the validator says of the key.
import * as model from '../../lib/model.ts';
import * as golden from './golden.ts';
import * as pinnedValue from './pinned-value.ts';

// One entry of a fallback list as configured.
export interface ListedEntry {
  use: string;
  when: Record<string, unknown>;
}

// A fallback Agent: the Vertex's own Agent with another model and Persona, so a case tells the two apart by either.
export interface Backup {
  name: string;
  model: string;
  persona: { name: string; bytes: string };
}

// Gives Vertex `vertex`'s Agent the list `entries`, each Backup resolved beside it and its Persona among the files.
export function withFallback(
  fixture: golden.GoldenFixture,
  vertex: string,
  entries: ListedEntry[],
  backups: Backup[],
): void {
  for (const backup of backups) fixture.config.files[backup.persona.name] = golden.sourceFile(backup.persona.bytes);
  const flowJson = model.toJson(fixture.flow);
  const resolved = flowJson.ticket.vertices[vertex]!;
  const own = resolved.agent!;
  resolved.agent = { ...own, fallback: entries as unknown as model.Agent[string] };
  resolved.fallbacks = Object.fromEntries(
    backups.map((backup) => [backup.name, { ...own, model: backup.model, persona: backup.persona.name }]),
  );
  fixture.flow = model.fromJson(flowJson);
  fixture.options.pinned = pinnedValue.pinnedOf(fixture.config, fixture.flow, fixture.options.pinned.hash);
}
