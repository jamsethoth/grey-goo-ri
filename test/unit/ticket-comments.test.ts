// Which comments on a Ticket reach its Agents (#809).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type * as commandCleanup from '../../lib/command-cleanup.ts';
import * as commentText from '../../lib/comment-text.ts';
import * as effects from '../../lib/effects/index.ts';
import * as github from '../../lib/github.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as leftFiles from '../../lib/left-files.ts';
import * as locks from '../../lib/locks.ts';
import * as marker from '../../lib/marker.ts';
import * as render from '../../lib/render.ts';
import * as run from '../../lib/run.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as ticketComments from '../../lib/ticket-comments.ts';
import * as work from '../../lib/work.ts';
import * as fakeGh from '../support/fake-gh.ts';
import * as firstVisit from '../support/first-visit.ts';
import * as golden from '../support/golden.ts';
import * as keys from '../support/keys.ts';
import * as ownerBatchFlow from '../support/owner-batch-flow.ts';
import * as runFixture from '../support/run-fixture.ts';
import * as stoppedTicket from '../support/stopped-ticket.ts';

const { TICKET } = golden;
// The login gg runs under, which gg's own comments carry too.
const { HUMAN_LOGIN } = fakeGh;

const newGh = () => fakeGh.fakeGh({ branch: golden.BRANCH, ticket: TICKET });
// The bodies of the Ticket's comments that reach its Agents under `settings`.
const passing = async (fake: fakeGh.FakeGh, settings: ticketComments.Reading['settings'] = {}) =>
  (await ticketComments.read(TICKET, { gh: github.createGh(fake.gh), settings })).map(({ body }) => body);

// Each kind of commenter by login, with the collaborator permission GitHub gives it. A deleted account has no login.
const COMMENTERS = [
  { login: HUMAN_LOGIN, permission: 'write', body: 'by the login gg runs under' },
  { login: 'Octo-Human', permission: 'write', body: 'by that login in other letter case' },
  { login: 'an-admin', permission: 'admin', body: 'by an admin' },
  { login: 'a-writer', permission: 'write', body: 'by a writer' },
  { login: 'listed-reader', permission: 'read', body: 'by a reader listed in approvers' },
  { login: 'a-reader', permission: 'read', body: 'by a reader' },
  { login: 'a-stranger', body: 'by a login with no permission' },
  { login: 'some-app[bot]', body: 'by a bot' },
  { login: null, body: 'by a deleted account' },
];
function commentedByEach(): fakeGh.FakeGh {
  const fake = newGh();
  for (const { login, permission, body } of COMMENTERS) {
    fake.humanComments(body, login ?? '');
    if (login === null) (fake.comments.at(-1) as { user: unknown }).user = null;
    else if (permission) fake.permissions.set(login, permission);
  }
  return fake;
}

const OWN_LOGIN_ALONE = ['by the login gg runs under', 'by that login in other letter case'];
const EVERY_APPROVER = [...OWN_LOGIN_ALONE, 'by an admin', 'by a writer', 'by a reader listed in approvers'];
for (const { approverComments, expected } of [
  { approverComments: undefined, expected: OWN_LOGIN_ALONE },
  { approverComments: false, expected: OWN_LOGIN_ALONE },
  { approverComments: true, expected: EVERY_APPROVER },
]) {
  const who = approverComments ? 'every Approver' : 'the login gg runs under alone';
  test(`with approverComments ${approverComments ?? 'absent'}, comments by ${who} pass, oldest first`, async () => {
    const settings = { approvers: ['Listed-Reader'], approverComments };
    assert.deepEqual(await passing(commentedByEach(), settings), expected);
  });
}

test('with approverComments true, the login gg runs under passes only as an Approver', async () => {
  const fake = newGh();
  fake.permissions.set(HUMAN_LOGIN, 'read');
  fake.permissions.set('a-writer', 'write');
  fake.humanComments('by the login gg runs under', HUMAN_LOGIN);
  fake.humanComments('by a writer', 'a-writer');
  assert.deepEqual(await passing(fake, { approverComments: true }), ['by a writer']);
});

test('with approverComments true, GitHub is asked once for each commenter, however often they commented', async () => {
  const fake = newGh();
  fake.permissions.set('a-writer', 'write');
  for (const login of ['a-writer', 'a-stranger', 'a-writer', 'a-stranger']) fake.humanComments(`by ${login}`, login);
  assert.deepEqual(await passing(fake, { approverComments: true }), ['by a-writer', 'by a-writer']);
  const asked = fake.calls.flatMap(
    ({ args }) => args.join(' ').match(/collaborators\/([^/\s]+)\/permission/)?.[1] ?? [],
  );
  assert.deepEqual(asked.toSorted(), ['a-stranger', 'a-writer']);
});

// gg posts under the login of whoever runs it, where the fake gives its comments a login of their own.
function underOwnLogin(fake: fakeGh.FakeGh): fakeGh.FakeGh {
  for (const comment of fake.comments) comment.user.login = HUMAN_LOGIN;
  return fake;
}

const CLEANUP_UNCONFIRMED: commandCleanup.CleanupReport = {
  confirmed: false,
  survivors: [],
  reason: 'termination refused',
  containment: { kind: 'group', pgid: 4242 },
};
const GREEN_CALL = keys.responseKey({ vertex: 'green', visit: 1, action: 'green' });

// A comment template of a Flow whose author left the Action Marker out.
const UNMARKED = '### The heading\n\nThe last line.\n';

// What each module of lib that posts on a Ticket says there, and a Ticket it has said it on.
interface Post {
  says: string;
  on: (t: TestContext) => Promise<runFixture.RunFixture>;
}
const POSTS: Record<string, Post[]> = {
  'approval-action.ts': [{ says: 'gg: Approval Request', on: (t) => stoppedTicket.waitingForApproval(t) }],
  'cleanup-hold.ts': [
    {
      says: 'gg: cleanup hold',
      on: async (t) => {
        const held = { ...golden.firstVisitResponses[GREEN_CALL], cleanup: CLEANUP_UNCONFIRMED };
        const fixture = runFixture.fixture(t, { responses: firstVisit.firstVisitWith({ [GREEN_CALL]: held }) });
        await run.runTarget(fixture.options);
        return fixture;
      },
    },
  ],
  'corrupt-record-hold.ts': [
    {
      says: 'could not be read, so no agent ran',
      on: async (t) => {
        const fixture = runFixture.fixture(t);
        stateDatabase
          .open(fixture.commonDir)
          .prepare("INSERT INTO records (kind, n, json) VALUES ('ticket', ?, ?)")
          .run(TICKET, '{');
        await run.runTarget(fixture.options);
        return fixture;
      },
    },
    {
      says: 'Left in the worktree',
      on: async (t) => {
        const fixture = runFixture.fixture(t);
        const { commonDir, mainRoot, options, worktree } = fixture;
        await options.deps.git.ensureWorktree({ mainRoot, path: worktree, branch: golden.BRANCH, base: 'main' });
        writeFileSync(join(worktree, 'left.txt'), 'x');
        stateDatabase
          .open(commonDir)
          .prepare("INSERT INTO records (kind, n, json) VALUES ('ticket', ?, ?)")
          .run(TICKET, '{');
        await run.runTarget(options);
        return fixture;
      },
    },
  ],
  'effect-actions.ts': [
    {
      says: '### The batch',
      on: async (t) => {
        const items = [{ id: 'R1', text: 'Which name?' }];
        const fixture = ownerBatchFlow.ticketRun(t, ownerBatchFlow.reviewed(1, { items }));
        await run.runTarget(fixture.options);
        return fixture;
      },
    },
    {
      says: 'The last line.',
      on: async (t) => {
        const fixture = ownerBatchFlow.ticketRun(t, ownerBatchFlow.reviewed(1, {}));
        fixture.options.config.files.repository['batch.md'] = golden.sourceFile(UNMARKED);
        await run.runTarget(fixture.options);
        return fixture;
      },
    },
  ],
  'terminal-report.ts': [
    { says: 'gg: needs-human', on: (t) => stoppedTicket.faulted(t) },
    {
      says: 'The last line.',
      on: async (t) => {
        const blocked = { files: {}, response: { ...golden.redResponse, claim: 'blocked', diagnosis: 'No.' } };
        const redCall = keys.responseKey({ vertex: 'red', visit: 1, action: 'red' });
        const fixture = runFixture.fixture(t, { responses: { [redCall]: blocked } });
        fixture.options.config.files.repository['templates/stop.md'] = golden.sourceFile(UNMARKED);
        await run.runTarget(fixture.options);
        return fixture;
      },
    },
    {
      says: 'Left in the worktree',
      on: async (t) => {
        const blocked = { files: { 'left.txt': 'x' }, response: { ...golden.redResponse, claim: 'blocked' } };
        const redCall = keys.responseKey({ vertex: 'red', visit: 1, action: 'red' });
        const fixture = runFixture.fixture(t, { responses: { [redCall]: blocked } });
        fixture.options.config.files.repository['templates/stop.md'] = golden.sourceFile('{{marker}}\n');
        await run.runTarget(fixture.options);
        return fixture;
      },
    },
    {
      says: 'gg: done',
      on: async (t) => {
        const fixture = await stoppedTicket.faulted(t);
        const { commonDir, mainRoot, options } = fixture;
        const deps = { ...options.deps, locks };
        await work.done({ ticket: TICKET, commonDir, cwd: mainRoot, labelPrefix: 'gg', deps, close: true, log() {} });
        return fixture;
      },
    },
  ],
};

// The code that posts a comment on a Ticket. Left out are the two effect modules and lib/pending-report.ts, which post
// what their callers give them, and gg work approve, which posts a person's own words.
const POSTING = /\bcomment\.effect\b(?!\.name)|\.commentAction\(|\bgh!?\.comment\(/;
const NOT_GG_WORDS = ['approval-answer.ts', 'effects/comment.ts', 'effects/index.ts', 'pending-report.ts'];
const lib = new URL('../../lib/', import.meta.url);
const postingModules = readdirSync(lib, { recursive: true, encoding: 'utf8' })
  .map((path) => path.replaceAll('\\', '/'))
  .filter((path) => path.endsWith('.ts') && POSTING.test(readFileSync(new URL(path, lib), 'utf8')))
  .filter((path) => !NOT_GG_WORDS.includes(path));

for (const path of new Set([...postingModules, ...Object.keys(POSTS)])) {
  test(`nothing lib/${path} posts under the owner's login passes, only the owner's comment`, async (t) => {
    assert.ok(postingModules.includes(path), `lib/${path} no longer posts; remove its row`);
    const posts = POSTS[path];
    assert.ok(posts, `lib/${path} posts on a Ticket; add what it posts to POSTS`);
    for (const { says, on } of posts) {
      const fake = underOwnLogin((await on(t)).gh);
      assert.ok(
        fake.comments.some(({ body }) => body.includes(says)),
        `gg posted "${says}"`,
      );
      fake.humanComments('Also add a --json flag.', HUMAN_LOGIN);
      assert.deepEqual(await passing(fake), ['Also add a --json flag.'], says);
    }
  });
}

// An earlier try's answers and gg's words quoted in a reply are the owner's words (Q3 A of #809).
test("the owner's answers to an earlier try pass, posted by gg work approve or quoting gg's request", async (t) => {
  const { commonDir, gh, mainRoot, options, root } = await stoppedTicket.waitingForApproval(t);
  const request = gh.comments.at(-1)!.body;
  const quoting = `${request.replace(/^/gm, '> ')}\n\nThe second one.`;
  gh.humanComments(quoting, HUMAN_LOGIN);
  gh.permissions.set(fakeGh.GG_LOGIN, 'write');
  const replyFile = join(root, 'reply.md');
  writeFileSync(replyFile, 'Q1a q3a');
  const verb = { ticket: TICKET, commonDir, cwd: mainRoot, labelPrefix: 'gg', gh: options.deps.gh };
  await work.approve({ ...verb, outcome: 'approved', replyFile });
  underOwnLogin(gh);
  gh.permissions.set(HUMAN_LOGIN, 'write');

  assert.deepEqual(await passing(gh, { approverComments: true }), [quoting, 'Q1a q3a']);
});

const QUOTED_MARKER = 'gg:809.a:red:1:red:0:r1:1';
const quotedComment = `### gg: needs-human\n${marker.markerComment(QUOTED_MARKER)}`;
for (const { quotes, body } of [
  { quotes: "a fenced copy of gg's comment", body: `\`\`\`\n${quotedComment}\n\`\`\`\n\nAlso add a --json flag.` },
  { quotes: "an unfenced copy of gg's comment", body: `${quotedComment}\n\nAlso add a --json flag.` },
  {
    quotes: "the message of gg's commit",
    body: `Also undo this one:\n\n    Add it\n\n    ${marker.markerTrailer(QUOTED_MARKER)}`,
  },
]) {
  test(`the owner's comment passes when it quotes ${quotes}`, async () => {
    const fake = newGh();
    fake.humanComments(body, HUMAN_LOGIN);
    assert.deepEqual(await passing(fake), [body]);
  });
}

test("gg's comment is told as its own when its lines end in CRLF and white space follows the marker", async () => {
  const fake = newGh();
  fake.humanComments(`${quotedComment} \n\n`.replaceAll('\n', '\r\n'), HUMAN_LOGIN);
  assert.deepEqual(await passing(fake), []);
});

// gg tells its own comments by the marker line at their end, wherever a Flow's template puts it (#809).
const [OWN_LINE, OTHER_LINE] = [QUOTED_MARKER, 'gg:809.a:red:1:red:0:r1:2'].map(marker.markerComment);
for (const { template, expected } of [
  { template: 'Words.\n\n{{marker}}\n', expected: `Words.\n\n${OWN_LINE}\n` },
  { template: 'Words.\r\n\r\n{{marker}}\r\n', expected: `Words.\r\n\r\n${OWN_LINE}\r\n` },
  { template: '{{marker}}', expected: OWN_LINE },
  { template: 'Words.\n', expected: `Words.\n\n${OWN_LINE}\n` },
  { template: 'Trace: {{marker}}\n', expected: `Trace: ${OWN_LINE}\n\n${OWN_LINE}\n` },
  { template: '{{marker}}\n\nWords.\n', expected: `${OWN_LINE}\n\nWords.\n\n${OWN_LINE}\n` },
  { template: `Words.\n\n${OTHER_LINE}\n`, expected: `Words.\n\n${OTHER_LINE}\n\n${OWN_LINE}\n` },
]) {
  test(`a comment from the template ${JSON.stringify(template)} ends in its own Action Marker`, async () => {
    const body = await render.publicComment(template, {}, QUOTED_MARKER);
    assert.equal(body, expected);
    const fake = newGh();
    fake.humanComments(body, HUMAN_LOGIN);
    assert.deepEqual(await passing(fake), []);
  });
}

// Every way a comment reaches GitHub from a template: where its marker stands, the white space after it, whether gg
// adds the files left in the worktree, and whether it is cut. Each must be told as gg's own, and be found by a resume.
const LEFT = {
  git: { statusPaths: async () => ({ untracked: ['left.txt'], changed: [] }) },
  publicText: String,
  log: () => undefined,
};
const LONG = 'x\n'.repeat(150_000);
for (const template of ['{{marker}}', 'Words.\n\n{{marker}}', 'Trace: {{marker}}', '{{marker}}\n\nWords.', 'Words.'])
  for (const named of [false, true])
    for (const long of ['', LONG]) {
      const how = `${named ? ', with files left in the worktree' : ''}${long && ', past the limit'}`;
      test(`the comment posted from ${JSON.stringify(template)}${how} is gg's own`, async () => {
        for (const space of ['', '\n', '\r\n', ' \t\n', '\v\n', '\f\n', '\u00a0\n', '\u2003\n', '\u2028', '\ufeff\n']) {
          const body = await render.publicComment(`${long}${template}${space}`, {}, QUOTED_MARKER);
          const end = { name: 'needs-human', worktree: '/repo', ticket: TICKET };
          const saved = named ? await leftFiles.withLeftFiles(LEFT, end, body) : body;
          const posted = commentText.posted(saved, () => 'the file keeps it all');
          const fake = newGh();
          fake.humanComments(posted, HUMAN_LOGIN);
          assert.deepEqual(await passing(fake), [], JSON.stringify(space));
          assert.ok(effects.carries(posted, QUOTED_MARKER), `found by its marker before ${JSON.stringify(space)}`);
        }
      });
    }

test("a stop's comment and its copy on the Epic are gg's own, each found by its own marker", async (t) => {
  const misscoped = { files: {}, response: { ...golden.redResponse, claim: 'misscoped', diagnosis: 'No.' } };
  const redCall = keys.responseKey({ vertex: 'red', visit: 1, action: 'red' });
  const fixture = await golden.fixture(t, { responses: { [redCall]: misscoped } });
  golden.configure(fixture, ({ files }) => {
    files['templates/stop.md'] = golden.sourceFile('Words.\n\n{{marker}}\u00a0\n');
  });
  await interpreter.runExecution(fixture.options);

  const fake = underOwnLogin(fixture.gh);
  const posted = fake.comments.map(({ number, body }) => ({ number, action: marker.parseMarker(body)?.action }));
  assert.deepEqual(posted, [
    { number: TICKET, action: 'end-comment' },
    { number: fixture.executionRecord.epic, action: 'end-epic-comment' },
  ]);
  for (const { number } of posted)
    assert.deepEqual(await ticketComments.read(number, { gh: github.createGh(fake.gh), settings: {} }), []);
});
