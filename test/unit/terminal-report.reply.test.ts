// A Decision's reply in its end comment: posted whole up to 3,000 characters, counted after redaction, and past that
// cut to its first and last whole lines (#499, #774 D4 A).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as decisionReply from '../support/decision-reply.ts';

const { FILL, REPLY_LABEL } = decisionReply;

// eslint-disable-next-line @stylistic/max-len -- a case name stays whole, so grep finds it
test("a Decision's end comment posts its reply whole up to 3,000 characters, and cuts it past them (#774)", async (t) => {
  // The label line and its newline are 22 characters, and 29 lines with theirs 2,900.
  const whole = `${REPLY_LABEL}\n${decisionReply.numberedLines(29).join('\n')}\n${'y'.repeat(78)}`;
  assert.equal(whole.length, 3000);
  const posted = await decisionReply.detailComment(t, whole);
  assert.ok(posted.includes(`\`\`\`\n${whole}\n\`\`\``), posted);
  const cut = await decisionReply.detailComment(t, `${whole}y`);
  assert.ok(!cut.includes(`\n015 ${FILL}\n`), `one character more leaves a line in the middle out: ${cut}`);
});

test("a Decision's reply is measured against 3,000 characters after redaction (#499)", async (t) => {
  // Raw, the label and 27 lines of `/a/very/long/local/directory/<line>` are 3,504 characters; redacted, 2,937.
  const lines = decisionReply.numberedLines(27).join('\n');
  const detail = `${REPLY_LABEL}\n${lines}`.replaceAll('\n', '\n/a/very/long/local/directory/');
  assert.equal(detail.length, 3504);
  const body = await decisionReply.detailComment(t, detail, {
    redact: (text) => text.replaceAll('/a/very/long/local/directory', '[local]'),
  });
  assert.ok(body.includes(`\`\`\`\n${REPLY_LABEL}\n[local]/000 ${FILL}\n[local]/001 ${FILL}\n`), body);
  assert.ok(body.includes(`\n[local]/025 ${FILL}\n[local]/026 ${FILL}\n\`\`\``), body);
});

test('a reply past 3,000 characters keeps its first and last whole lines and counts the rest (#774)', async (t) => {
  // The label and 14 lines are 1,422 characters, and the last 14 lines 1,400.
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\n${decisionReply.numberedLines(70).join('\n')}`);
  assert.ok(body.includes(`\`\`\`\n${REPLY_LABEL}\n000 ${FILL}\n001 ${FILL}\n`), body);
  assert.match(body, /\n013 x{95}\n\[\.\.\. 42 lines, \d+ characters left out: [^\n]*\n056 x{95}\n/);
  assert.ok(body.includes(`\n068 ${FILL}\n069 ${FILL}\n\`\`\``), body);
});

// The reply's own first line keeps its head under the label, and not the label alone (#499 review R15).
test('a reply whose first line is too long to fit keeps its head under the label line (#774)', async (t) => {
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\n${'x'.repeat(70_000)}\nits second line`);
  assert.match(
    body,
    /```\nReply from the-owner:\nx{1438}\n\[\.\.\. 67118 characters left out: [^\n]*\nx{1444}\nits second line\n```/,
  );
});

test("a detail no Decision's reason reports is cut as a reply is (#774 D4 A)", async (t) => {
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\n${decisionReply.numberedLines(70).join('\n')}`, {
    rule: { table: 'failed', row: 1 },
  });
  assert.match(body, /\n013 x{95}\n\[\.\.\. 42 lines, \d+ characters left out: [^\n]*\n056 x{95}\n/);
  assert.ok(body.includes(`\n068 ${FILL}\n069 ${FILL}\n\`\`\``), body);
});

// A reply is the approver's own text: its trailing spaces and blank lines are lines of it too (#499 review R2).
test("a Decision's end comment keeps the spaces and blank lines its reply ends with (#499)", async (t) => {
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\nNo.  \n\n`);
  assert.ok(body.includes('```\nReply from the-owner:\nNo.  \n\n\n```'), JSON.stringify(body));
});

test('the spaces and blank lines a reply ends with count toward its 3,000 characters (#774)', async (t) => {
  // 22 characters of label line, 2,900 of numbered lines, a last line of 76 and two blank lines of one each.
  const whole = `${REPLY_LABEL}\n${decisionReply.numberedLines(29).join('\n')}\n${'y'.repeat(74)}  \n\n`;
  assert.equal(whole.length, 3000);
  const posted = await decisionReply.detailComment(t, whole);
  assert.ok(posted.includes(`\`\`\`\n${whole}\n\`\`\``), JSON.stringify(posted));
  const cut = await decisionReply.detailComment(t, `${whole}\n`);
  assert.ok(!cut.includes(`\n015 ${FILL}\n`), `one blank line more leaves a line out: ${JSON.stringify(cut)}`);
  assert.ok(cut.includes(`\n${'y'.repeat(74)}  \n\n\n\n\`\`\``), 'the lines it ends with are kept');
});
