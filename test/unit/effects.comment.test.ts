import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as config from '../../lib/config.ts';
import * as comment from '../../lib/effects/comment.ts';
import * as marker from '../../lib/marker.ts';
import * as render from '../../lib/render.ts';
import * as golden from '../support/golden.ts';
import * as effectFixture from '../support/effect-fixture.ts';
import * as keptText from '../support/kept-text.ts';

// A comment on the Ticket whose body carries `actionMarker`, as every comment Action renders it.
const onTicket = (actionMarker: string): comment.Payload => {
  const body = `A comment.\n${marker.markerComment(actionMarker)}`;
  return { target: { kind: 'issue', number: golden.TICKET }, body, bodyHash: config.sha256(body) };
};

test('a comment made, then looked for, is found by the marker in its body', async (t) => {
  const given = await effectFixture.effectFixture(t);
  const actionMarker = given.markerOf('comment');
  const evidence = await comment.effect.perform(given.context, onTicket(actionMarker), { redo: false });
  assert.equal(given.fixture.gh.comments.length, 1, 'one comment posted');
  const [posted] = given.fixture.gh.comments;
  assert.equal(posted.number, golden.TICKET);
  assert.deepEqual(evidence, { id: posted.id });
  assert.deepEqual(await given.lookedFor(given.intent(comment.effect, actionMarker, onTicket(actionMarker))), {
    status: 'found',
    evidence: { id: posted.id },
  });
});

// A comment's finder cannot conflict: a comment carrying another marker is someone else's.
for (const [state, made] of [
  ['no comment made', false],
  ['only a comment carrying another marker', true],
] as const) {
  test(`a comment with ${state} is absent`, async (t) => {
    const given = await effectFixture.effectFixture(t);
    if (made) await comment.effect.perform(given.context, onTicket(given.markerOf('other')), { redo: false });
    const actionMarker = given.markerOf('comment');
    assert.deepEqual(await given.lookedFor(given.intent(comment.effect, actionMarker, onTicket(actionMarker))), {
      status: 'absent',
    });
  });
}

test('the comments this Execution posted are the ids its comment evidence saved', async (t) => {
  const given = await effectFixture.effectFixture(t);
  given.database.intent(given.executionRecord, 'gg:comment', comment.effect.name, onTicket('gg:comment'));
  given.database.evidence(given.executionRecord, 'gg:comment', { id: 31 });
  given.database.intent(given.executionRecord, 'gg:pr', 'pr-upsert', {
    branch: 'b',
    title: '',
    body: '',
    bodyHash: '',
  });
  given.database.evidence(given.executionRecord, 'gg:pr', { id: 99 });
  assert.deepEqual(comment.postedIds(given.executionRecord), [31]);
});

// One rule for every comment gg writes, on a Ticket or a PR (#774). The limit is GitHub's own, met by a run on the
// sandbox repository: 262,144 bytes accepted, one more refused with HTTP 422. The Effect cuts what it posts and leaves
// its intent whole, so `gg run` can still print a request the comment cut.

// `count` lines of 100 bytes, their newline included: a number from 0000, a space, then `fill` (94 bytes of it).
const numberedLines = (count: number, fill = 'x'.repeat(94)) =>
  Array.from({ length: count }, (_, index) => `${String(index).padStart(4, '0')} ${fill}\n`).join('');

// What GitHub holds once the comment Effect has posted `text`, with its Action Marker after it, on `target`.
async function postedBody(t: TestContext, text: string, target = { kind: 'issue', number: golden.TICKET }) {
  const given = await effectFixture.effectFixture(t);
  const markerLine = marker.markerComment(given.markerOf('comment'));
  const body = `${text}\n${markerLine}`;
  await comment.effect.perform(given.context, { target, body, bodyHash: config.sha256(body) }, { redo: false });
  return { given: body, posted: given.fixture.gh.comments[0].body, markerLine };
}

for (const [where, target] of [
  ['a Ticket', { kind: 'issue', number: golden.TICKET }],
  ['a PR', { kind: 'pr', number: 7 }],
] as const) {
  test(`a comment on ${where} is cut only past 262,144 UTF-8 bytes, its Action Marker counted (#774)`, async (t) => {
    // 31 euro signs are 93 bytes, so characters would put these lines at about a third of their bytes.
    const lines = numberedLines(2600, `${'\u20ac'.repeat(31)}x`);
    const room = 262_144 - Buffer.byteLength((await postedBody(t, lines, target)).given);
    const atLimit = await postedBody(t, lines + 'y'.repeat(room), target);
    assert.equal(Buffer.byteLength(atLimit.given), 262_144);
    assert.ok(atLimit.posted === atLimit.given, 'a comment at the limit is posted whole');
    const past = await postedBody(t, lines + 'y'.repeat(room + 1), target);
    const bytes = Buffer.byteLength(past.posted);
    assert.ok(bytes <= 262_144, `a comment one byte past the limit is posted at ${bytes} bytes`);
  });
}

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a cut comment keeps its first lines, its Reply line and its Action Marker, and says text was left out (#774)', async (t) => {
  const end = '`Reply: Q1 your answer; Q2 your answer;`\n\nAnswer with `answered`, or ask first with `asked`.\n';
  const { posted, markerLine } = await postedBody(t, `### gg: questions\n\n${numberedLines(3000)}\n${end}`);
  assert.ok(Buffer.byteLength(posted) <= 262_144, `posted at ${Buffer.byteLength(posted)} bytes`);
  assert.ok(posted.startsWith(`### gg: questions\n\n${numberedLines(2000)}`), 'its first 2,000 lines are kept');
  assert.ok(posted.endsWith(`\n${end}\n${markerLine}`), `it ends with: ${posted.slice(-400)}`);
  assert.match(posted.replaceAll(/^\d{4} x+\n/gm, ''), /left out/, 'it says that text was left out');
});

// A block left open would take the rest of the comment into it: a fence shows it as code, a details block hides it.
test('a comment cut inside a fence closes the fence before the lines it ends with (#774)', async (t) => {
  const text = `### gg review\n\n\`\`\`\`\`\n${numberedLines(3000)}\`\`\`\`\`\n\nVerdict: ready\n`;
  const { posted } = await postedBody(t, text);
  assert.ok(Buffer.byteLength(posted) <= 262_144, `posted at ${Buffer.byteLength(posted)} bytes`);
  // The template reader finds fences as Markdown does, and throws on one left open.
  const outside = render.parseTemplate(posted).filter((node) => typeof node === 'string');
  assert.match(outside.join(''), /\nVerdict: ready\n/, `it ends with: ${posted.slice(-400)}`);
});

test('a comment cut inside a details block closes the block before the lines it ends with (#774)', async (t) => {
  const block = `<details>\n<summary>Evidence</summary>\n\n${numberedLines(3000)}\n</details>\n`;
  const { posted } = await postedBody(t, `### gg: questions\n\n${block}\n\`Reply: Q1 your answer;\`\n`);
  assert.ok(Buffer.byteLength(posted) <= 262_144, `posted at ${Buffer.byteLength(posted)} bytes`);
  assert.equal(posted.split('<details>').length, 2, 'the block is opened once');
  assert.equal(posted.split('</details>').length, 2, `it is closed once, and it ends with: ${posted.slice(-400)}`);
  assert.ok(posted.indexOf('</details>') < posted.indexOf('`Reply: Q1'), 'it is closed before the Reply line');
});

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test('a comment whose one line is past the limit keeps the start of the line, cut between characters (#774)', async (t) => {
  // 8 bytes of 1, 3 and 4 a character, 320,000 in all, so a cut at a byte count is likely to split one.
  const { posted, markerLine } = await postedBody(t, 'a\u20ac\u{1f600}'.repeat(40_000));
  assert.ok(Buffer.byteLength(posted) <= 262_144, `posted at ${Buffer.byteLength(posted)} bytes`);
  assert.ok(posted.startsWith('a\u20ac\u{1f600}'.repeat(25_000)), 'its first 200,000 bytes are kept');
  // A half of a surrogate pair is a character of its own under the u flag.
  assert.doesNotMatch(posted, /[\ufffd\ud800-\udfff]/u, 'no character is split');
  assert.ok(posted.endsWith(markerLine), `it ends with: ${posted.slice(-200)}`);
});

// Q3 A of #774: the comment names a file on the owner's machine that keeps what it left out.
test('the file each cut comment of a Run names keeps that comment whole (#774)', async (t) => {
  const given = await effectFixture.effectFixture(t);
  const { commonDir } = given.executionRecord;
  const bodies = ['first', 'second'].map(
    (name) => `### ${name}\n\n${numberedLines(3000)}\n${marker.markerComment(given.markerOf(name))}`,
  );
  for (const body of bodies) {
    const payload = { target: { kind: 'issue', number: golden.TICKET }, body, bodyHash: config.sha256(body) };
    await comment.effect.perform(given.context, payload, { redo: false });
  }
  const kept = given.fixture.gh.comments.map((posted) => keptText.keptText(posted.body, commonDir));
  assert.deepEqual(
    bodies.map((body, index) => kept[index]!.includes(body)),
    [true, true],
    'whether the file each comment names keeps it whole',
  );
});

// Each place in lib and bin that takes gh's comment verb, called, handed on or destructured, or posts to the comments
// endpoint itself: its file, once for each.
const TAKES_COMMENT =
  /\bgh[!?]*\.comment\b|\{[^{}]*\bcomment\b[^{}]*\}\s*=\s*[^;=]*\bgh\b|'POST',\s*[`'"][^`'"]*\/comments[`'"]/g;
const commentPosts = (path: string, text: string) =>
  [...text.replaceAll(/^\s*\/\/.*$/gm, '').matchAll(TAKES_COMMENT)].map(() => path);

// Q4 A of #774: the owner's own reply, posted for them by gg work approve --reply-file, is never cut.
// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("only the comment Effect posts gg's comments, so its limit holds for each, and the owner's reply is exempt (#774)", () => {
  const samples = [
    'await gh.comment(ticket, body, cwd);',
    'const post = deps.gh!.comment;',
    'const { comment } = context.gh;',
    "await ghJson(['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${issue}/comments`]);",
    'const all = await gh.comments(ticket, cwd);',
    '  // gh.comment posts it',
  ];
  assert.deepEqual(
    samples.map((text) => commentPosts('a.ts', text).length),
    [1, 1, 1, 1, 0, 0],
  );
  const root = new URL('../../', import.meta.url);
  const paths = ['lib', 'bin'].flatMap((directory) =>
    readdirSync(new URL(directory, root), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .map((file) => `${directory}/${file.replaceAll('\\', '/')}`),
  );
  assert.deepEqual(
    paths.flatMap((path) => commentPosts(path, readFileSync(new URL(path, root), 'utf8'))).sort(),
    ['lib/approval-answer.ts', 'lib/effects/comment.ts', 'lib/github.ts'],
    "the owner's reply, the Effect, and the transport that defines the verb",
  );
});
