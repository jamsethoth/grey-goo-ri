// The golden fixture whose Execution is one Visit, its agent's answer a pass scripted and judged by response Checks the
// case names. It runs nothing.
import type { TestContext } from 'node:test';
import * as procedures from '../../lib/procedures.ts';
import * as golden from './golden.ts';
import * as keys from './keys.ts';

export interface Answer {
  items: { id: string; kind: 'right' | 'wrong' | 'best' }[];
  questions: { about: string[] }[];
}
// A Visit whose agent gives one of `answers` a pass, the same on that pass's second Attempt, each judged by the
// response Checks `gates`, all of which its Claim requires. `changes` edits the Procedure, which else has one recovery
// pass.
export async function gatedFixture(
  t: TestContext,
  answers: Answer[],
  gates: Record<string, object>,
  changes: object = {},
) {
  const pass = (recovery: number, attempt: number) =>
    keys.responseKey({ vertex: 'list', visit: 1, action: 'ask', recovery, attempt });
  const fixture = await golden.fixture(t, {
    responses: Object.fromEntries(
      answers.flatMap((answer, recovery) =>
        [1, 2].map((attempt) => [pass(recovery, attempt), { files: {}, response: { claim: 'ok', ...answer } }]),
      ),
    ),
  });
  golden.configure(fixture, (configured) => {
    configured.files['plain.md'] = golden.sourceFile('Do the work.\n');
    configured.files['again.md'] = golden.sourceFile('{{#sections}}\n{{.}}\n{{/sections}}\n');
    configured.files['list.schema.json'] = golden.sourceFile(
      JSON.stringify(
        procedures.object({
          claim: { type: 'string', enum: ['ok', 'blocked'] },
          items: {
            type: 'array',
            items: procedures.object({
              id: procedures.STRING,
              kind: { type: 'string', enum: ['right', 'wrong', 'best'] },
            }),
          },
          questions: { type: 'array', items: procedures.object({ about: procedures.STRING_LIST }) },
        }),
      ),
    );
    configured.procedures.list = {
      actions: [
        { id: 'ask', do: 'agent', brief: 'plain.md', schema: 'list.schema.json' },
        ...Object.entries(gates).map(([id, gate]) => ({ id, do: 'check', kind: 'response', ...gate })),
      ],
      claimTokens: { ok: { requires: Object.keys(gates) }, blocked: { stop: true } },
      recover: { max: 1, brief: 'again.md' },
      ...changes,
    };
    configured.flows.golden!.ticket = {
      entry: 'list',
      routes: { '*': { end: 'needs-human' } },
      vertices: { list: { use: 'implementer', procedure: 'list', access: 'read-only' } },
    };
  });
  return fixture;
}
