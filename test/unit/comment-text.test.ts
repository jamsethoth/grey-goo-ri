import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as commentText from '../../lib/comment-text.ts';
import * as fence from '../../lib/fence.ts';
import * as leftFiles from '../../lib/left-files.ts';
import * as render from '../../lib/render.ts';
import * as actionMarkerParts from '../support/action-marker-parts.ts';
import * as keptText from '../support/kept-text.ts';
import * as tempDirectory from '../support/temp-directory.ts';
import * as marker from '../../lib/marker.ts';

const MARKER_LINE = marker.markerComment(marker.formatMarker(actionMarkerParts.parts));
const KEPT = () => 'the file keeps it all';
// A fence as gg writes one in a comment it saves.
const ggFence = (text: string, char = '~', ticks = 3) => fence.signedFenceOf(`\n${text}\n`, { char, ticks });

// A comment that says why the Ticket stopped is worth more than the file that keeps the rest of it.
test('a text gg cannot keep in a file is still cut, and its comment says it was not kept (#774)', (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-comment-text-');
  // A file where the directory of Runs would be.
  writeFileSync(join(commonDir, 'gg'), '');
  const keep = commentText.keepIn({ record: { commonDir }, run: 'run-1' });
  const posted = commentText.posted(`It stopped.\n${'x'.repeat(300_000)}\nRun gg run 15.\n`, keep);
  assert.ok(posted.startsWith('```\nIt stopped.\n'), posted.slice(0, 100));
  assert.ok(posted.endsWith('\nRun gg run 15.\n```'), posted.slice(-100));
  assert.match(posted, /gg could not keep the rest in a file \(E[A-Z]+\)/);
});

// A resume finds a posted comment by its Action Marker; one it cannot find is posted twice.
test('a cut comment keeps an Action Marker its template put in the middle, inside a block (#774)', () => {
  const lines = 'a line of the text\n'.repeat(10_000);
  const body = `<details>\n\n${lines}\n${MARKER_LINE}\n\n${lines}\n</details>\n`;
  const posted = commentText.posted(body, KEPT);
  assert.ok(Buffer.byteLength(posted) <= 262_144, `posted at ${Buffer.byteLength(posted)} bytes`);
  assert.deepEqual(marker.parseMarker(posted), marker.parseMarker(body));
});

test('a cut comment that ends inside a fence longer than its end closes it once (#774)', () => {
  const posted = commentText.posted(
    `Before.\n\n${ggFence('text\n'.repeat(60_000).trimEnd(), '~', 4)}\n\n${MARKER_LINE}\n`,
    KEPT,
  );
  assert.equal(posted.match(/^~~~$/gm)?.length, 2);
  assert.ok(posted.endsWith(`text\n~~~\n\n${MARKER_LINE}\n`), posted.slice(-200));
});

test('a comment names the file where it cut a text, and none for a whole text (#774)', async () => {
  const template = '```\n{{long}}\n```\n\n```\n{{short}}\n```\n\n{{marker}}\n';
  const context = { long: `first\n${'x'.repeat(2990)}\nlast`, short: 'short' };
  const actionMarker = marker.formatMarker(actionMarkerParts.parts);
  const body = await render.publicComment(template, context, actionMarker, String);
  assert.equal(
    commentText.posted(body, KEPT),
    `\`\`\`\nfirst\n${'x'.repeat(1454)}\n` +
      `[... 81 characters left out: the file keeps it all ...]\n${'x'.repeat(1455)}\nlast\n` +
      `\`\`\`\n\n\`\`\`\nshort\n\`\`\`\n\n${MARKER_LINE}\n`,
  );
});

// Agent text can open a fence longer than the end of the comment, which then closes it nowhere.
test('a comment whose fence line is near the limit is still cut to the limit (#774)', () => {
  const body = `${'Before.\n'.repeat(3000)}${'`'.repeat(250_000)}\n${MARKER_LINE}\n`;
  const posted = commentText.posted(body, KEPT);
  assert.ok(Buffer.byteLength(posted) <= 262_144, `posted at ${Buffer.byteLength(posted)} bytes`);
  assert.deepEqual(marker.parseMarker(posted), marker.parseMarker(body));
});

// The line that tells a person how to reply, in the last place each shape of an over-long comment can put it. The case
// knows no HTML, so it cannot share a wrong idea of what closes a block with the code.
const EVIDENCE = 'evidence line\n'.repeat(22_000);
const REPLY = 'Reply: Q1A';
const SHAPES = {
  'after plain text': `${EVIDENCE}\n${REPLY}\n`,
  'after a details block': `<details>\n${EVIDENCE}\n</details>\n\n${REPLY}\n`,
  'inside the last details block': `<details>\n${EVIDENCE}\n${REPLY}\n</details>\n`,
  'after two details blocks on one line': `<details><details>\n${EVIDENCE}\n</details></details>\n\n${REPLY}\n`,
  'at the end of a line of 48,000 characters': `${EVIDENCE}\n${'Q0A '.repeat(12_000)}${REPLY}\n`,
  'at the start of a line of 48,000 characters': `${EVIDENCE}\n${REPLY} ${'x'.repeat(48_000)}\n`,
  'after a details tag in a fence': `~~~\n<details>\n~~~\n${EVIDENCE}\n${REPLY}\n`,
  'after a details tag named in a sentence': `The \`<details>\` tag.\n${EVIDENCE}\n${REPLY}\n`,
  'after a closing tag in a sentence': `<details>\n\nThe \`</details>\` tag.\n${EVIDENCE}\n</details>\n\n${REPLY}\n`,
  'after a closing tag in a comment': `<details>\n\n<!-- </details> -->\n${EVIDENCE}\n</details>\n\n${REPLY}\n`,
  'after an indented closing tag': `<details>\n\n    </details>\n\n${EVIDENCE}\n</details>\n\n${REPLY}\n`,
  'after an HTML comment closed in the middle': `<!--\n${EVIDENCE}\n-->\n${EVIDENCE}\n${REPLY}\n`,
  'after a script closed in the middle': `<script>\n${EVIDENCE}\n</script>\n${EVIDENCE}\n${REPLY}\n`,
};

test('a comment cut to the limit is one fence and its Action Marker, so nothing hides its end (#774 D4 A)', () => {
  const wrong = Object.entries(SHAPES).filter(([, text]) => {
    const posted = commentText.posted(`### gg: questions\n\n${text}\n${MARKER_LINE}\n`, KEPT);
    const [opening, closing, ...more] = fence.fences(posted);
    const outside = posted.slice(0, opening?.index) + posted.slice(closing?.end);
    const inside = posted.slice(opening?.end, closing?.index);
    return more.length || outside.trim() !== MARKER_LINE || !inside.includes(REPLY);
  });
  assert.deepEqual(
    wrong.map(([shape]) => shape),
    [],
  );
});

test('a comment that fits once its long fence is cut keeps its formatting and its Reply line (#774 D4 A)', () => {
  const texts = [`${ggFence(EVIDENCE.trimEnd())}\n\n${REPLY}\n`, `${ggFence(EVIDENCE + REPLY)}\n`];
  for (const text of texts) {
    const posted = commentText.posted(`### gg: questions\n\n${text}\n${MARKER_LINE}\n`, KEPT);
    assert.ok(posted.startsWith('### gg: questions\n\n~~~\nevidence line\n'), posted.slice(0, 100));
    assert.ok(posted.includes(`\n${REPLY}\n`), posted.slice(-200));
    assert.ok(posted.length < 3300, `posted at ${posted.length} characters`);
  }
});

test('a text of many runs of backticks is fenced and cut as any other (#774 D4 A)', () => {
  let posted = '';
  assert.doesNotThrow(() => {
    posted = commentText.posted(`${ggFence('` '.repeat(150_000), '`')}\n${MARKER_LINE}\n`, KEPT);
  });
  assert.match(posted, /left out/);
  assert.ok(posted.length < 3300, `posted at ${posted.length} characters`);
});

test('a text that is one run of 240,000 backticks is shortened at once (#817)', () => {
  const body = `${ggFence('`'.repeat(240_000), '`')}\n${MARKER_LINE}\n`;
  // No test timeout can stop a synchronous regular expression, so the case times it and fails by name.
  const started = performance.now();
  const posted = commentText.posted(body, KEPT);
  const elapsedMs = performance.now() - started;
  assert.match(posted, /left out/);
  assert.ok(
    elapsedMs < 1000,
    `shortening took ${Math.round(elapsedMs)} ms, so a closing run is sought at every character`,
  );
});

test('a comment whose Action Marker alone passes the limit is returned, for GitHub to refuse (#774 D4 A)', () => {
  const line = marker.markerComment(marker.formatMarker({ ...actionMarkerParts.parts, vertex: 'v'.repeat(270_000) }));
  const posted = commentText.posted(`It stopped.\n${line}\n`, KEPT);
  assert.deepEqual(marker.parseMarker(posted), marker.parseMarker(line));
});

test('a cut comment stays within the limit whatever its characters weigh (#774 D4 A)', () => {
  const texts = ['`'.repeat(400_000), '\u20ac'.repeat(400_000), '\u20ac'.repeat(200_000) + '`'.repeat(200_000)];
  const bytes = texts.map((text) => Buffer.byteLength(commentText.posted(`${text}\n${MARKER_LINE}\n`, KEPT)));
  assert.deepEqual(
    bytes.map((count) => count <= 262_144),
    [true, true, true],
    `posted at ${bytes.join(', ')} bytes`,
  );
});

test('a comment that cuts two long texts names one file, which holds the comment whole (#774 D4 A)', (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-comment-text-');
  const long = (name: string) => `${ggFence(`${name} line\n`.repeat(1000).trimEnd())}\n`;
  const body = `### gg: needs-human\n\n${long('error')}\n${long('detail')}\n${MARKER_LINE}\n`;
  const posted = commentText.posted(body, commentText.keepIn({ record: { commonDir }, run: 'run-1' }));
  assert.equal(posted.match(/left out/g)?.length, 2, 'both texts are cut');
  assert.equal(new Set(posted.match(/comment-\w+\.txt/g)).size, 1, 'one file is named');
  assert.ok(keptText.keptText(posted, commonDir).startsWith(fence.unsigned(body)), 'the file holds the comment whole');
});

const FILES = Array.from({ length: 120 }, (_, index) => {
  const number = String(index).padStart(3, '0');
  return `the committed tests: test/unit/module-${number}.test.ts`;
});

test('a long list shows its first and last lines and counts the lines between them (#774 D4 A, #670 D2B)', () => {
  const posted = commentText.posted(`${ggFence(FILES.join('\n'))}\n\n${MARKER_LINE}\n`, KEPT);
  assert.deepEqual(
    posted.split('\n').filter((line) => FILES.includes(line)),
    [...FILES.slice(0, 29), ...FILES.slice(-29)],
  );
  assert.match(posted, /\n\[\.\.\. 62 lines, 3101 characters left out\b/);
});

const numbered = (name: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${name} ${String(index).padStart(5, '0')}`);

test('a comment cut to the limit counts every line it does not show, those of a text cut in it too (#774 D4 A)', () => {
  // The end of the comment starts in the last lines, so the fenced list is left out with the lines around it.
  const given = [numbered('first', 25_000), numbered('fenced', 1000), numbered('last', 10_000)] as const;
  const body = `${given[0].join('\n')}\n${ggFence(given[1].join('\n'))}\n${given[2].join('\n')}\n${MARKER_LINE}\n`;
  const posted = commentText.posted(body, KEPT);
  const shown = new Set(posted.split('\n'));
  const missing = body.split('\n').filter((line) => !shown.has(line)).length;
  assert.ok(missing > 1000 && !posted.includes('fenced 00000'), `the fenced list is left out, of ${missing} lines`);
  assert.equal(posted.match(/\[\.\.\. (\d+) lines, /)?.[1], String(missing));
});

test('a cut comment counts the lines it does not show wherever its cut meets one made in a fence (#774 D4 A)', () => {
  // Every place, a line at a time, at which the end of the shown start meets the gap line of the fenced list, and one
  // where a start four times as long would meet it.
  const wrong = [18_986, ...Array.from({ length: 40 }, (_, index) => 1530 + index)].filter((first) => {
    const [before, fenced, after] = [numbered('first', first), numbered('fenced', 1000), numbered('last', 30_000)];
    const body = `${before.join('\n')}\n${ggFence(fenced.join('\n'))}\n${after.join('\n')}\n${MARKER_LINE}\n`;
    const posted = commentText.posted(body, KEPT);
    const shown = new Set(posted.split('\n'));
    const missing = body.split('\n').filter((line) => /\d$/.test(line) && !shown.has(line)).length;
    const said = [...posted.matchAll(/\[\.\.\. (\d+) lines, /g)].reduce((sum, [, count]) => sum + Number(count), 0);
    // The two fence lines are counted when they are left out.
    return said < missing || said > missing + 2;
  });
  assert.deepEqual(wrong, []);
});

// Text an Agent writes can hold a fence inside a list item. gg takes none of those as the start of a text to cut.
const PROSE = 'a line of the text\n'.repeat(400);
const LIST_FENCES = {
  'on a line of its own in a list item': '- item\n\n  ```\n  x\n  ```\n\n',
  'on the line of a list item': '- ```\n  x\n  ```\n\n',
  'long, on a line of its own in a numbered item': `1. item\n\n   ~~~\n${'   x\n'.repeat(1000)}   ~~~\n\n`,
  'on a line of its own in a list item, never closed': '- item\n\n  ```\n  x\n\n',
};

test("a fence in a list item is left whole, and gg's own fence after it is still cut (#774 Q2 A)", () => {
  const own = ggFence('error line\n'.repeat(500).trimEnd(), '`');
  const cut = commentText.posted(own, KEPT);
  assert.match(cut, /left out/);
  const wrong = Object.entries(LIST_FENCES).filter(
    ([, given]) => commentText.posted(`${given}${PROSE}\n${own}`, KEPT) !== `${given}${PROSE}\n${cut}`,
  );
  assert.deepEqual(
    wrong.map(([place]) => place),
    [],
  );
});

// Every way Agent text can open, close or hold a fence, each of which a reader of the finished comment can take wrong.
// gg cuts the fences it signed as it wrote them, so none may move a cut (#774 D6 A).
const TICKS = '```';
const AGENT_TEXTS = {
  'no fence': 'plain',
  'in a list item': `- item\n\n  ${TICKS}\n  x\n  ${TICKS}`,
  'on the line of a list item': `- ${TICKS}\n  x\n  ${TICKS}`,
  'in a nested list item': `- a\n  - b\n\n    ${TICKS}\n    x\n    ${TICKS}`,
  'on the line of a numbered item': `1. ${TICKS}\n   x\n   ${TICKS}`,
  'in a list item, never closed': '- item\n\n  ~~~\n  x',
  'in a list item, after a tab': `- item\n\n\t${TICKS}\n\tx\n\t${TICKS}`,
  'in a quote': `> ${TICKS}\n> x\n> ${TICKS}`,
  'in a quote, closed outside it': `> ${TICKS}\n> x\n${TICKS}`,
  'in a list item, closed outside it': `- item\n\n  ${TICKS}\n  x\n${TICKS}`,
  indented: ` ${TICKS}\nx\n ${TICKS}`,
  'indented, closed at the start of a line': `  ${TICKS}\nx\n${TICKS}`,
  'indented, never closed': `  ${TICKS}\nx`,
  'never closed': `${TICKS}\nx`,
  closed: `${TICKS}\nx\n${TICKS}`,
  'closed by an indented line': `${TICKS}\nx\n   ${TICKS}`,
  'closed by a longer line': `${TICKS}\nx\n${TICKS}\``,
  'in a pre block': `<pre>\n${TICKS}\nx\n${TICKS}\n</pre>`,
  'in a pre block, never closed': `<pre>\n${TICKS}\nx\n</pre>`,
  'in an HTML comment, never closed': `<!--\n${TICKS}\n-->`,
  'in a longer fence': `\`${TICKS}\n${TICKS}\nx\n\`${TICKS}`,
  'in an indented longer fence': `  \`${TICKS}\n${TICKS}\nx\n  \`${TICKS}`,
  'in a longer fence in a list item': `- a\n\n  \`${TICKS}\n  ${TICKS}\n  x\n  \`${TICKS}`,
  'in an indented tilde fence': `  ~~~\n${TICKS}\n  ~~~`,
  'after a line separator': `a\u2028${TICKS}`,
  'long and closed': `${TICKS}\n${'agent line\n'.repeat(500)}${TICKS}`,
};
// The character gg ends the first line of its own fences with. An Agent can write it too.
const SIGN = '\u2063';
const ACTION_MARKER = marker.formatMarker(actionMarkerParts.parts);
const LONG_TEXT = 'error line\n'.repeat(500);
const flowComment = (template: string) => (agent: string) =>
  render.publicComment(template, { agent, error: LONG_TEXT }, ACTION_MARKER, String);
// Comments that hold Agent text, before and after gg's own, with the cuts each needs.
const COMMENTS: Record<string, { cuts: number; made: (agent: string) => Promise<string> }> = {
  'a Flow comment with no fence of its own': {
    cuts: 0,
    made: flowComment(`Evidence: {{agent}}\n\n${PROSE}\nEvidence:\n\n{{agent}}\n\n${PROSE}\n{{marker}}\n`),
  },
  'a Flow comment with a fence of its own': {
    cuts: 1,
    made: flowComment(`Evidence: {{agent}}\n\n${PROSE}\n~~~ts\n{{error}}\n~~~\n\n{{agent}}\n\n${PROSE}\n{{marker}}\n`),
  },
  'a Terminal Reason comment': {
    cuts: 2,
    made: (agent) =>
      render.terminalComment({
        end: 'needs-human',
        reason: { text: `${agent}\n\n${PROSE}` },
        error: LONG_TEXT,
        interrupted: { terminal: 'replan', terminalReason: { text: agent } },
        detail: LONG_TEXT,
        marker: ACTION_MARKER,
        redact: String,
      }),
  },
};

test("no fence an Agent writes, gg's sign in it or not, moves a cut (#774 D6 A)", async () => {
  const wrong: string[] = [];
  for (const [comment, { cuts, made }] of Object.entries(COMMENTS)) {
    const plain = commentText.posted(await made('AGENT TEXT'), KEPT);
    assert.equal(plain.match(/left out/g)?.length ?? 0, cuts, comment);
    for (const [shape, agent] of Object.entries(AGENT_TEXTS)) {
      const signed = agent.replace(/^.*(?:`{3}|~{3}).*$/gm, (line) => line + SIGN);
      const expected = plain.replaceAll('AGENT TEXT', () => agent);
      if (commentText.posted(await made(agent), KEPT) !== expected) wrong.push(`${comment}: ${shape}`);
      if (commentText.posted(await made(signed), KEPT) !== expected) wrong.push(`${comment}: ${shape}, signed`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('no text gg posts, keeps or renders elsewhere carries the sign a saved comment does (#774 D6 A)', async () => {
  const template = `{{agent}}\n\n${TICKS}\n{{error}}\n{{agent}}\n${TICKS}\n\n{{marker}}\n`;
  const context = { agent: `${TICKS}${SIGN}\nx${SIGN}`, error: LONG_TEXT };
  const saved = await render.publicComment(SIGN + template, context, ACTION_MARKER, String);
  assert.equal(saved.split(SIGN).length - 1, 1, 'the one fence gg wrote is signed');
  let kept = '';
  const keep = (text: string) => (kept = text) && 'the file';
  const texts = {
    'a posted comment': commentText.posted(saved, keep),
    'its file': kept,
    'a comment past the limit': commentText.posted(`${'x\n'.repeat(150_000)}${saved}`, keep),
    'its own file': kept,
    'a PR description': await render.publicBody(SIGN + template, context, ACTION_MARKER, String),
    'a Brief': await render.renderTemplate(template, { error: LONG_TEXT }),
  };
  const signed = Object.entries(texts).filter(([, text]) => !text || text.includes(SIGN));
  assert.deepEqual(
    signed.map(([name]) => name),
    [],
  );
});

test("gg's sign inside a local path does not hide the path from redaction (#774 D6 A)", async () => {
  const redact = (text: string) => text.replaceAll('/home/alice', '[local]');
  const path = `/home/${SIGN}alice/x`;
  const template = `{{path}}\n\n${TICKS}\n{{path}}\n${TICKS}\n\n{{marker}}\n`;
  const left = {
    git: { statusPaths: async () => ({ untracked: [path], changed: [path] }) },
    publicText: redact,
    log: () => undefined,
  };
  const texts = [
    await render.publicComment(template, { path }, ACTION_MARKER, redact),
    await render.terminalComment({ end: 'e', reason: { text: path }, detail: path, marker: ACTION_MARKER, redact }),
    await leftFiles.withLeftFiles(left, { name: 'needs-human', worktree: 'w', ticket: 1 }, 'It stopped.\n'),
  ];
  for (const text of texts) {
    const posted = commentText.posted(text, KEPT);
    assert.equal(posted.match(/^(?:\*\*Terminal Reason:\*\* )?\[local\]\/x\b/gm)?.length, 2, posted);
  }
});

// A line of the fence that lost its indent would end the list item, and the closing line would then open a fence.
test("a template's own fence in a list item is cut inside the item (#774 Q2 A, D6 A)", async () => {
  const template = `- item\n\n  ${TICKS}\n  {{error}}\n  ${TICKS}\n\nReply: Q1A\n\n{{marker}}\n`;
  const body = await render.publicComment(template, { error: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const posted = commentText.posted(body, KEPT);
  const [start, end] = [`- item\n\n  ${TICKS}\n`, `\n  ${TICKS}\n\nReply: Q1A\n\n${MARKER_LINE}\n`];
  assert.ok(posted.startsWith(start) && posted.endsWith(end), posted);
  const lines = posted.slice(start.length, -end.length).split('\n');
  assert.deepEqual(
    lines.map((line) => line.slice(0, 7)),
    ['  xxxxx', '  [... ', '  xxxxx'],
  );
});

// A template's fence closes at whatever starts a line for lib/fence.ts `FENCE`, a line feed or not, so gg signs a fence
// whose closing run follows one of these. Each is cut as it was when a closing run was sought at every character.
// The line end and the indent before the closing run are part of the text, whose last line they end.
test('a long text whose closing ``` follows a carriage return is still cut (#817 R1)', async () => {
  const template = '```text\n{{value}}\r```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `\`\`\`text\n${'x'.repeat(1460)}\n[... 2081 characters left out: the file keeps it all ...]`;
  const end = `\n${'x'.repeat(1459)}\r\n\`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a carriage return and 1 space is still cut (#817 R1)', async () => {
  const template = ' ```text\n {{value}}\r ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = ` \`\`\`text\n ${'x'.repeat(1459)}\n [... 2083 characters left out: the file keeps it all ...]`;
  const end = `\n ${'x'.repeat(1458)}\r \n \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a carriage return and 2 spaces is still cut (#817 R1)', async () => {
  const template = '  ```text\n  {{value}}\r  ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `  \`\`\`text\n  ${'x'.repeat(1458)}\n  [... 2085 characters left out: the file keeps it all ...]`;
  const end = `\n  ${'x'.repeat(1457)}\r  \n  \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a carriage return and 3 spaces is still cut (#817 R1)', async () => {
  const template = '   ```text\n   {{value}}\r   ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `   \`\`\`text\n   ${'x'.repeat(1457)}\n   [... 2087 characters left out: the file keeps it all ...]`;
  const end = `\n   ${'x'.repeat(1456)}\r   \n   \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a carriage return is still cut (#817 R1)', async () => {
  const template = '~~~text\n{{value}}\r~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `~~~text\n${'x'.repeat(1460)}\n[... 2081 characters left out: the file keeps it all ...]`;
  const end = `\n${'x'.repeat(1459)}\r\n~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a carriage return and 1 space is still cut (#817 R1)', async () => {
  const template = ' ~~~text\n {{value}}\r ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = ` ~~~text\n ${'x'.repeat(1459)}\n [... 2083 characters left out: the file keeps it all ...]`;
  const end = `\n ${'x'.repeat(1458)}\r \n ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a carriage return and 2 spaces is still cut (#817 R1)', async () => {
  const template = '  ~~~text\n  {{value}}\r  ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `  ~~~text\n  ${'x'.repeat(1458)}\n  [... 2085 characters left out: the file keeps it all ...]`;
  const end = `\n  ${'x'.repeat(1457)}\r  \n  ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a carriage return and 3 spaces is still cut (#817 R1)', async () => {
  const template = '   ~~~text\n   {{value}}\r   ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `   ~~~text\n   ${'x'.repeat(1457)}\n   [... 2087 characters left out: the file keeps it all ...]`;
  const end = `\n   ${'x'.repeat(1456)}\r   \n   ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a line separator is still cut (#817 R1)', async () => {
  const template = '```text\n{{value}}\u2028```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `\`\`\`text\n${'x'.repeat(1460)}\n[... 2081 characters left out: the file keeps it all ...]`;
  const end = `\n${'x'.repeat(1459)}\u2028\n\`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a line separator and 1 space is still cut (#817 R1)', async () => {
  const template = ' ```text\n {{value}}\u2028 ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = ` \`\`\`text\n ${'x'.repeat(1459)}\n [... 2083 characters left out: the file keeps it all ...]`;
  const end = `\n ${'x'.repeat(1458)}\u2028 \n \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a line separator and 2 spaces is still cut (#817 R1)', async () => {
  const template = '  ```text\n  {{value}}\u2028  ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `  \`\`\`text\n  ${'x'.repeat(1458)}\n  [... 2085 characters left out: the file keeps it all ...]`;
  const end = `\n  ${'x'.repeat(1457)}\u2028  \n  \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a line separator and 3 spaces is still cut (#817 R1)', async () => {
  const template = '   ```text\n   {{value}}\u2028   ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `   \`\`\`text\n   ${'x'.repeat(1457)}\n   [... 2087 characters left out: the file keeps it all ...]`;
  const end = `\n   ${'x'.repeat(1456)}\u2028   \n   \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a line separator is still cut (#817 R1)', async () => {
  const template = '~~~text\n{{value}}\u2028~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `~~~text\n${'x'.repeat(1460)}\n[... 2081 characters left out: the file keeps it all ...]`;
  const end = `\n${'x'.repeat(1459)}\u2028\n~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a line separator and 1 space is still cut (#817 R1)', async () => {
  const template = ' ~~~text\n {{value}}\u2028 ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = ` ~~~text\n ${'x'.repeat(1459)}\n [... 2083 characters left out: the file keeps it all ...]`;
  const end = `\n ${'x'.repeat(1458)}\u2028 \n ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a line separator and 2 spaces is still cut (#817 R1)', async () => {
  const template = '  ~~~text\n  {{value}}\u2028  ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `  ~~~text\n  ${'x'.repeat(1458)}\n  [... 2085 characters left out: the file keeps it all ...]`;
  const end = `\n  ${'x'.repeat(1457)}\u2028  \n  ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a line separator and 3 spaces is still cut (#817 R1)', async () => {
  const template = '   ~~~text\n   {{value}}\u2028   ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `   ~~~text\n   ${'x'.repeat(1457)}\n   [... 2087 characters left out: the file keeps it all ...]`;
  const end = `\n   ${'x'.repeat(1456)}\u2028   \n   ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a paragraph separator is still cut (#817 R1)', async () => {
  const template = '```text\n{{value}}\u2029```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `\`\`\`text\n${'x'.repeat(1460)}\n[... 2081 characters left out: the file keeps it all ...]`;
  const end = `\n${'x'.repeat(1459)}\u2029\n\`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a paragraph separator and 1 space is still cut (#817 R1)', async () => {
  const template = ' ```text\n {{value}}\u2029 ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = ` \`\`\`text\n ${'x'.repeat(1459)}\n [... 2083 characters left out: the file keeps it all ...]`;
  const end = `\n ${'x'.repeat(1458)}\u2029 \n \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a paragraph separator and 2 spaces is still cut (#817 R1)', async () => {
  const template = '  ```text\n  {{value}}\u2029  ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `  \`\`\`text\n  ${'x'.repeat(1458)}\n  [... 2085 characters left out: the file keeps it all ...]`;
  const end = `\n  ${'x'.repeat(1457)}\u2029  \n  \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ``` follows a paragraph separator and 3 spaces is still cut (#817 R1)', async () => {
  const template = '   ```text\n   {{value}}\u2029   ```\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `   \`\`\`text\n   ${'x'.repeat(1457)}\n   [... 2087 characters left out: the file keeps it all ...]`;
  const end = `\n   ${'x'.repeat(1456)}\u2029   \n   \`\`\`\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a paragraph separator is still cut (#817 R1)', async () => {
  const template = '~~~text\n{{value}}\u2029~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `~~~text\n${'x'.repeat(1460)}\n[... 2081 characters left out: the file keeps it all ...]`;
  const end = `\n${'x'.repeat(1459)}\u2029\n~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a paragraph separator and 1 space is still cut (#817 R1)', async () => {
  const template = ' ~~~text\n {{value}}\u2029 ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = ` ~~~text\n ${'x'.repeat(1459)}\n [... 2083 characters left out: the file keeps it all ...]`;
  const end = `\n ${'x'.repeat(1458)}\u2029 \n ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a paragraph separator and 2 spaces is still cut (#817 R1)', async () => {
  const template = '  ~~~text\n  {{value}}\u2029  ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `  ~~~text\n  ${'x'.repeat(1458)}\n  [... 2085 characters left out: the file keeps it all ...]`;
  const end = `\n  ${'x'.repeat(1457)}\u2029  \n  ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

test('a long text whose closing ~~~ follows a paragraph separator and 3 spaces is still cut (#817 R1)', async () => {
  const template = '   ~~~text\n   {{value}}\u2029   ~~~\n\n{{marker}}\n';
  const body = await render.publicComment(template, { value: 'x'.repeat(5000) }, ACTION_MARKER, String);
  const start = `   ~~~text\n   ${'x'.repeat(1457)}\n   [... 2087 characters left out: the file keeps it all ...]`;
  const end = `\n   ${'x'.repeat(1456)}\u2029   \n   ~~~\n\n${MARKER_LINE}\n`;
  assert.equal(commentText.posted(body, KEPT), start + end);
});

// The info string of a signed fence runs over a line separator, so the fence found here opens on the Agent's line and
// closes at the first `~~~` after it, which starts no line.
test('a long text in a fence that opens after a line separator is posted as it was (#817)', async () => {
  const template = '{{agent}}\u2028~~~\n{{error}}\n~~~\n\n{{marker}}\n';
  const error = 'error line\n'.repeat(250) + 'see a ~~~ b here\n' + 'error line\n'.repeat(250);
  const body = await render.publicComment(template, { agent: 'See:\n~~~ts', error }, ACTION_MARKER, String);
  const saved = 'See:\n~~~ts\u2028~~~~\n' + error.trimEnd() + '\n~~~~\n\n' + MARKER_LINE + '\n';
  assert.equal(commentText.posted(body, KEPT), saved);
});
