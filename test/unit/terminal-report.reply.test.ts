// A Decision's reply in its end comment: posted whole up to 60,000 characters, counted after redaction, and past that
// cut to its first whole lines (#499).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as decisionReply from '../support/decision-reply.ts';

const { FILL, REPLY_LABEL } = decisionReply;

// Enough of a comment to see what it kept, without printing 60,000 characters.
const ends = (body: string) => `${body.slice(0, 200)} ... ${body.slice(-1200)}`;

test("a Decision's end comment posts a reply of up to 60,000 characters whole, every line (#499)", async (t) => {
  // The label line and its newline are 22 characters, and 59 lines with theirs 59,000.
  const detail = `${REPLY_LABEL}\n${decisionReply.numberedLines(59).join('\n')}\n${'y'.repeat(978)}`;
  assert.equal(detail.length, 60_000);
  const body = await decisionReply.detailComment(t, detail);
  assert.ok(body.includes(`\`\`\`\n${detail}\n\`\`\``), ends(body));
});

test("a Decision's reply is measured against 60,000 characters after redaction (#499)", async (t) => {
  // Raw, the label and 59 lines of `/a/very/long/local/directory/<line>` are 60,732 characters; redacted, 59,493.
  const lines = decisionReply.numberedLines(59).join('\n');
  const detail = `${REPLY_LABEL}\n${lines}`.replaceAll('\n', '\n/a/very/long/local/directory/');
  assert.equal(detail.length, 60_732);
  const body = await decisionReply.detailComment(t, detail, {
    redact: (text) => text.replaceAll('/a/very/long/local/directory', '[local]'),
  });
  assert.ok(body.includes(`\`\`\`\n${REPLY_LABEL}\n[local]/000 ${FILL}\n[local]/001 ${FILL}\n`), ends(body));
  assert.ok(body.includes(`\n[local]/057 ${FILL}\n[local]/058 ${FILL}\n\`\`\``), ends(body));
  assert.ok(!body.includes('more lines'), ends(body));
});

// The label line is first, so the head-kept cut always keeps it.
test('a reply past 60,000 characters keeps its first whole lines and says where the rest are (#499)', async (t) => {
  // The label and 59 lines are 59,021 characters, and one more line would pass 59,800.
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\n${decisionReply.numberedLines(70).join('\n')}`);
  assert.ok(body.includes(`\`\`\`\n${REPLY_LABEL}\n000 ${FILL}\n001 ${FILL}\n`), ends(body));
  assert.ok(
    body.includes(
      `\n057 ${FILL}\n058 ${FILL}\n` +
        "and 11 more lines; the approver's comments on #15 after gg's request hold them all\n```",
    ),
    ends(body),
  );
  assert.ok(!body.includes('\n059 '), ends(body));
});

// The label line is kept apart, so the reply's own first line is the one that keeps its head (#499 review R15). The
// label line and its newline are 22 of the 59,700 characters.
test('a reply whose first line is too long to fit keeps its head under the label line (#499)', async (t) => {
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\n${'x'.repeat(70_000)}\nits second line`);
  assert.ok(
    body.includes(
      `\`\`\`\n${REPLY_LABEL}\n${'x'.repeat(59_678)}...\n` +
        "and 1 more lines; the approver's comments on #15 after gg's request hold them all\n```",
    ),
    ends(body),
  );
});

test("a detail no Decision's reason reports keeps the cut to its last 3,000 characters (#499)", async (t) => {
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\n${decisionReply.numberedLines(70).join('\n')}`, {
    rule: { table: 'failed', row: 1 },
  });
  assert.ok(body.includes(`\`\`\`\n067 ${FILL}\n068 ${FILL}\n069 ${FILL}\n\`\`\``), ends(body));
});

// A reply is the approver's own text: its trailing spaces and blank lines are lines of it too (#499 review R2).
test("a Decision's end comment keeps the spaces and blank lines its reply ends with (#499)", async (t) => {
  const body = await decisionReply.detailComment(t, `${REPLY_LABEL}\nNo.  \n\n`);
  assert.ok(body.includes('```\nReply from the-owner:\nNo.  \n\n\n```'), JSON.stringify(body));
});

test('a reply that ends in spaces and blank lines is posted whole at 60,000 characters (#499)', async (t) => {
  // 22 characters of label line, 59,000 of numbered lines, a last line of 976 and two blank lines of one each.
  const detail = `${REPLY_LABEL}\n${decisionReply.numberedLines(59).join('\n')}\n${'y'.repeat(974)}  \n\n`;
  assert.equal(detail.length, 60_000);
  const body = await decisionReply.detailComment(t, detail);
  assert.ok(body.includes(`\`\`\`\n${detail}\n\`\`\``), JSON.stringify(ends(body)));
});

test('the spaces a reply ends with count toward its 60,000 characters (#499)', async (t) => {
  // 60,001 characters with its two last spaces, which a trim would take under the limit.
  const detail = `${REPLY_LABEL}\n${decisionReply.numberedLines(59).join('\n')}\n${'y'.repeat(977)}  `;
  assert.equal(detail.length, 60_001);
  const body = await decisionReply.detailComment(t, detail);
  assert.ok(
    body.includes(
      `\n057 ${FILL}\n058 ${FILL}\n` +
        "and 1 more lines; the approver's comments on #15 after gg's request hold them all\n```",
    ),
    JSON.stringify(ends(body)),
  );
});

// The fence outruns every run of its own character in the reply, so 3,000 backticks under a backtick fence would add
// 6,000 characters to a comment GitHub is taken to cut off at 65,536 (#499 review R11).
test("a Decision's end comment fences a reply with a long backtick run inside GitHub's limit (#499)", async (t) => {
  // 22 characters of label line, 3,001 of the backtick line, and a last line of 56,977.
  const detail = `${REPLY_LABEL}\n${'`'.repeat(3000)}\n${'x'.repeat(56_977)}`;
  assert.equal(detail.length, 60_000);
  const body = await decisionReply.detailComment(t, detail);
  const start = body.indexOf(`\n${detail}\n`);
  assert.ok(start > 0, ends(body));
  const opening = body.slice(body.lastIndexOf('\n', start - 1) + 1, start);
  const closing = body.slice(start + detail.length + 2).split('\n', 1)[0]!;
  assert.match(opening, /^(`{3,}|~{3,})$/);
  assert.equal(closing, opening);
  const runs = detail.match(opening.startsWith('~') ? /~+/g : /`+/g) ?? [];
  const longest = Math.max(0, ...runs.map((run) => run.length));
  assert.ok(longest < opening.length, `a fence of ${opening.length} characters`);
  assert.ok(body.length <= 65_536, `a comment of ${body.length} characters`);
});
