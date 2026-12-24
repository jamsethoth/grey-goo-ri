// A stop's comment that cuts a text still says why the Ticket stopped, and names the file that keeps the text (#774).
import { type TestContext, test } from 'node:test';
import assert from 'node:assert/strict';
import * as labels from '../../lib/labels.ts';
import * as marker from '../../lib/marker.ts';
import type * as record from '../../lib/record.ts';
import * as terminalReport from '../../lib/terminal-report.ts';
import type * as visit from '../../lib/visit.ts';
import * as decisionReply from '../support/decision-reply.ts';
import * as support from '../support/execution-context.ts';
import * as golden from '../support/golden.ts';
import * as keptText from '../support/kept-text.ts';
import * as reportActions from '../support/report-actions.ts';

const REASON = 'The Ticket stopped here.';
const ADVICE = 'Commit the work, then run gg run.';
const DECISION = { table: 'fixed', row: 'decision' } as const;

// The texts of any length a report's comment can carry.
type LongText = 'error' | 'detail' | 'reply' | 'response' | 'left files' | 'reason';

// The long texts each field of a stop brings to its comment, the rest being gg's own words, names and flags: a new
// field fails the type check here until it has its place.
const FIELD_TEXTS: Record<keyof record.TerminalStop, LongText[]> = {
  outcome: [],
  response: ['response'],
  actionRef: [],
  held: [],
  abandoned: [],
  inProgress: [],
  fresh: [],
  stopped: [],
  commentTemplate: [],
  advice: [],
  detail: ['detail', 'reply'],
  error: ['error'],
  failureClass: [],
  interrupted: [],
};

// Each kind of stop that posts a comment, and the texts that kind's comment carries.
const STOPS: { kind: string; name: string; stop: terminalReport.StopDeclaration; texts: LongText[] }[] = [
  { kind: 'an end', name: 'needs-human', stop: { outcome: 'failed' }, texts: ['detail', 'reply', 'left files'] },
  // Its comment goes to the Epic too.
  { kind: 'a replan', name: 'needs-replan', stop: { outcome: 'misscoped' }, texts: ['detail', 'reply'] },
  {
    kind: 'a hold',
    name: 'needs-human',
    stop: { outcome: 'needs-human', held: true, advice: ADVICE },
    texts: ['detail', 'left files'],
  },
  {
    kind: 'a fault',
    name: 'needs-human',
    stop: { outcome: 'fault', error: 'boom' },
    texts: ['error', 'detail', 'reply', 'left files'],
  },
  {
    kind: 'a stop token',
    name: 'needs-human',
    stop: {
      outcome: 'blocked',
      stopped: true,
      response: { claim: 'blocked', diagnosis: 'It is wrong.' },
      commentTemplate: 'blocked.md',
      actionRef: { vertex: 'green', visit: 1, action: 'green', recovery: 0 },
    },
    texts: ['response', 'left files'],
  },
  { kind: 'gg work done', name: labels.DONE, stop: { outcome: labels.DONE }, texts: ['reason'] },
];

// The stop with `long` in the place of `text`; a Decision's reply is a detail whose Terminal Reason a Decision decided.
function stopWith(stop: terminalReport.StopDeclaration, text: LongText | null, long: string) {
  if (text === 'error') return { ...stop, error: long };
  if (text === 'detail') return { ...stop, detail: long };
  if (text === 'reply') return { ...stop, detail: `${decisionReply.REPLY_LABEL}\n${long}` };
  if (text === 'response') return { ...stop, response: { claim: 'blocked', diagnosis: long } };
  return stop;
}

// The comments the stop posts with `lines` as its `text`, or with every text short.
async function posted(
  t: TestContext,
  { name, stop }: (typeof STOPS)[number],
  { text, lines }: { text: LongText | null; lines: string[] },
) {
  const { context, executionRecord, fakeGh, commonDir } = await support.executionContext(t);
  const reason = {
    decidedBy: { hold: null },
    outcome: null,
    rule: text === 'reply' ? DECISION : null,
    text: text === 'reason' ? `${REASON}\n${lines.join('\n')}` : REASON,
  };
  executionRecord.terminalReason = reason;
  executionRecord.epic = 3;
  executionRecord.configurationSnapshot = {
    files: {
      'blocked.md': golden.sourceFile(
        '### gg: {{end}}\n\n{{reason}}\n\n```\n{{response.diagnosis}}\n```\n\n{{marker}}\n',
      ),
    },
    inputs: {},
    testPaths: [],
  } as unknown as visit.ConfigurationSnapshot;
  const statusPaths = async () => ({ untracked: text === 'left files' ? lines : ['left.txt'], changed: [] });
  Object.assign(context, { base: 'main', git: { statusPaths, commonDir: async () => commonDir } });
  if (name === labels.DONE) await terminalReport.resolve(context, { human: 'octo-human', reason, close: false });
  else await terminalReport.report(context, name, stopWith(stop, text, lines.join('\n')));
  return fakeGh.comments.map(({ body }) => ({ body, kept: keptText.keptText(body, commonDir) }));
}

// What a posted comment gets wrong: its Terminal Reason, its hold's advice, or the whole text in the file it names.
function wrongWith(
  { body, kept }: { body: string; kept: string },
  stop: terminalReport.StopDeclaration,
  long: string[],
) {
  const whole = long.length ? kept.includes(long[0]!) && kept.includes(long.at(-1)!) : kept === '';
  return [
    ...(body.includes(REASON) ? [] : ['lacks its Terminal Reason']),
    ...(body.includes(stop.advice ?? '') ? [] : ["lacks its hold's advice"]),
    ...(whole ? [] : [long.length ? 'names no file that keeps the text whole' : 'names a file, with nothing cut']),
  ];
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("every stop's comment that cuts a text says why the Ticket stopped and names the file that keeps the text (#774)", async (t) => {
  const actions = new Set<string>();
  const wrong: string[] = [];
  for (const given of STOPS)
    for (const text of [null, ...given.texts]) {
      // A Terminal Reason has no limit of its own, so only the whole comment's, 262,144 bytes, cuts it.
      const lines = text === null ? [] : decisionReply.numberedLines(text === 'reason' ? 3000 : 100);
      for (const comment of await posted(t, given, { text, lines })) {
        const { action } = marker.parseMarker(comment.body)!;
        actions.add(action);
        const problems = wrongWith(comment, given.stop, lines);
        wrong.push(...problems.map((problem) => `${given.kind}, ${text ?? 'no'} text cut: its ${action} ${problem}`));
      }
    }
  assert.deepEqual(
    [...actions].sort(),
    reportActions.REPORT_ACTIONS.filter((action) => action.endsWith('comment')).sort(),
    'the stops above post every comment a report posts',
  );
  assert.deepEqual(
    Object.values(FIELD_TEXTS)
      .flat()
      .filter((text) => !STOPS.some(({ texts }) => texts.includes(text))),
    [],
    'the stops above carry every long text a stop can',
  );
  assert.deepEqual(wrong, []);
});
