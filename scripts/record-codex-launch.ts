// What scripts/record-codex.ts launches every call on, its model and schema, and the Codex Harness's own launch a
// scenario may run under instead of the recorder's (#481 Q1 A): its launchArgs for a read-only Agent on that model
// listing the scenario's plugins, over the listings it reads of the home, with the skills list it gives written before
// the prompt, as #482's run writes it before the Brief, and its scratch directory when the scenario asks for one.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as containment from '../lib/containment.ts';
import * as exec from '../lib/exec.ts';
import * as codex from '../lib/harnesses/codex.ts';
import * as realClis from '../lib/harnesses/real-clis.ts';
import type { Scenario } from './record-codex-scenarios.ts';

// The cheapest model the catalog lists ("Fast and affordable model for easier tasks"), at its lowest effort.
export const MODEL = 'gpt-6-luna';
export const SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};

export interface Launched {
  argv: string[];
  prompt: string;
  lastMessage: string;
}

// What a scratch directory's make.js writes where it runs, as a Declared Command would.
const MAKE = "require('node:fs').writeFileSync('command-made.txt', 'made\\n');\n";

// The scenario's scratch directory with its make.js, or null when it asks for none.
function scratchOf(scenario: Scenario, base: string) {
  if (!scenario.scratch) return null;
  const scratch = join(base, 'scratch');
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, 'make.js'), MAKE);
  return scratch;
}

// The Harness's launch of a scenario that asks for it, or undefined.
export async function launched(
  scenario: Scenario,
  home: string,
  directories: { base: string; repo: string; run: string },
): Promise<Launched | undefined> {
  if (scenario.harness === undefined) return undefined;
  const runner = exec.createExec({ kernel32: containment.openKernel32() });
  const listings = await codex.list(runner, home);
  const agent = { harness: 'codex', persona: 'recorder.md', model: MODEL, effort: 'low', ...scenario.harness };
  const call = {
    marker: 'gg-recording',
    agent,
    schema: SCHEMA,
    cwd: directories.repo,
    resume: null,
    runDirectory: directories.run,
    access: 'read-only',
    scratch: scratchOf(scenario, directories.base),
  };
  const launch = codex.createCodex({ codexHome: home }).launchArgs(call, codex.resolveTools(agent), listings);
  for (const [path, text] of Object.entries(launch.files)) writeFileSync(path, text);
  realClis.placeStandIns(call);
  return { argv: launch.argv, prompt: `${launch.skills}\n${scenario.prompt}`, lastMessage: launch.lastMessage };
}
