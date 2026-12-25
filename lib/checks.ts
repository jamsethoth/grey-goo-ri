import * as config from './config.ts';
import type * as exec from './exec.ts';
import * as procedures from './procedures.ts';
import * as publicText from './public-text.ts';
import * as referencePaths from './reference-paths.ts';

// A test's status in a runner's output: failed, passed, or the TODO or SKIP directive that excuses it.
type TestStatus = boolean | string;
// Per-test status lines: node:test spec, TAP, jest, pytest. Each match yields [failed, ...names].
// A TAP description escapes `#` and `\`; an unescaped `#` starts a directive, and TODO or SKIP results do not
// decide the run's exit code, so they are recorded as the directive word instead of a failed flag.
const STATUS_LINES: [RegExp, (match: RegExpMatchArray) => [TestStatus, ...string[]]][] = [
  [/^\s*([✖✔])\s+(.+?)(?:\s+\([\d.]+m?s\))?\s*$/, (match) => [match[1] === '✖', match[2]]],
  [
    /^\s*(not )?ok(?:\s+\d+)?(?:\s+-)?\s+((?:\\.|[^\\#])+?)\s*(?:#\s*(.*))?$/,
    (match) => [
      match[3]?.match(/^(todo|skip)\b/i)?.[1].toUpperCase() ?? Boolean(match[1]),
      match[2].replace(/\\(.)/g, '$1'),
    ],
  ],
  [/^\s*([✕✓])\s+(.+?)(?:\s+\(\d+ m?s\))?\s*$/, (match) => [match[1] === '✕', match[2]]],
  // Jest's default reporter prints no per-test lines for several files, only a `● suite › test` heading per failure.
  // Only the whole diagnostic headings are excluded, so a suite named `Console` keeps its failures.
  [
    /^\s*●\s+(?!(?:Console|Test suite failed to run)\s*$)(.+?)\s*$/,
    (match) => [true, match[1], match[1].split(' › ').pop() as string],
  ],
  [
    /^(FAILED|PASSED|ERROR)\s+(\S+)/,
    (match) => [match[1] !== 'PASSED', match[2], match[2].split('::').pop() as string],
  ],
];

// Colour and cursor escapes, which runners emit when FORCE_COLOR is set.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

function testStatuses(output: string) {
  const failed = new Map<string, TestStatus>();
  for (const line of output.split(/\r?\n/)) {
    for (const [pattern, statusOf] of STATUS_LINES) {
      const match = line.match(pattern);
      if (!match) continue;
      const [fail, ...names] = statusOf(match);
      // Duplicate names are legal: a genuine failure is never overwritten by a later TODO, SKIP or pass.
      for (const name of names) failed.set(name, failed.get(name) === true || fail);
      break;
    }
  }
  return failed;
}

// A command's run as exec.runShell reports it, as far as a Check reads it.
export type ShellRun = Pick<exec.ShellResult, 'code' | 'output'> &
  Partial<Pick<exec.ShellResult, 'cleanup'>> & { timedOut?: boolean };

// A Red Check's result: on a failure an agent can fix, `failure` says which (T4c, N5).
export interface RedCheck {
  ok: boolean;
  failure?: 'passed' | 'missing';
  reason?: string;
  foundByNameOnly?: boolean;
}

// The Red Check where the runner reports per test: a named test failing, passing, or excused.
function fromStatuses(statuses: Map<string, TestStatus>, names: string[], missing: RedCheck): RedCheck {
  if (names.some((name) => statuses.get(name) === true)) return { ok: true };
  const passing = names.filter((name) => statuses.get(name) === false);
  if (passing.length)
    return {
      ok: false,
      failure: 'passed',
      reason: `The runner reports ${passing.join(', ')} as passing, so it is not evidence of a failing test.`,
    };
  const excused = names.filter((name) => typeof statuses.get(name) === 'string');
  if (excused.length)
    return {
      ok: false,
      reason: `The runner marks ${excused.join(', ')} as TODO or SKIP, so its result does not count as a failing test.`,
    };
  return missing;
}

// A red run counts only if the runner exited nonzero on its own and a reported test is failing in its output. A
// failure an agent can fix carries its `failure`: `passed` when the named tests passed, `missing` when the output does
// not name them (T4c, N5).
export function redCheck(result: ShellRun, names: string[]): RedCheck {
  if (result.timedOut)
    return { ok: false, reason: 'The red test run timed out, so it is not evidence of failing tests.' };
  if (result.code === null || result.code === 127)
    return {
      ok: false,
      reason:
        'The test runner could not start or crashed (command not found or no exit code), ' +
        'so it is not evidence of failing tests.',
    };
  if (result.code === 0)
    return { ok: false, failure: 'passed', reason: 'The new tests did not fail before implementation.' };
  const missing: RedCheck = {
    ok: false,
    failure: 'missing',
    reason: `The test output does not mention any reported failing test (${names.join(', ') || 'none reported'}).`,
  };
  const output = result.output.replace(ANSI, '');
  const statuses = testStatuses(output);
  if (statuses.size === 0)
    return names.some((name) => name && output.includes(name))
      ? { ok: true, foundByNameOnly: true }
      : { ...missing, foundByNameOnly: true };
  return fromStatuses(statuses, names, missing);
}

type RunShell = (command: string, options: { cwd: string; timeoutMs: number }) => Promise<ShellRun>;

export async function greenCheck(
  command: string,
  cwd: string,
  { runShell, timeoutMs = 30 * 60_000 }: { runShell: RunShell; timeoutMs?: number },
) {
  const startedMs = Date.now();
  const run = await runShell(command, { cwd, timeoutMs });
  return {
    passed: run.code === 0 && !run.timedOut,
    code: run.code,
    output: run.output,
    timedOut: Boolean(run.timedOut),
    durationMs: Date.now() - startedMs,
    cleanup: run.cleanup,
  };
}

// Evidence stays raw for agent Briefs and is redacted where it is published, so its storage cut keeps whole lines.
const EVIDENCE_LIMIT = 65_536;
export function checkEvidence(command: string, result: { output?: unknown }) {
  const output = publicText.lastLines(
    String(result.output ?? ''),
    EVIDENCE_LIMIT,
    (text) => `[${text.length} characters of output omitted]`,
  );
  return { command, output };
}

function globPart(part: string) {
  if (part === '**/') return '(?:.*/)?';
  if (part === '**') return '.*';
  if (part === '*') return '[^/]*';
  return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}
const globRe = (glob: string) =>
  new RegExp(
    `^${glob
      .split(/(\*\*\/|\*\*|\*)/)
      .map(globPart)
      .join('')}${glob.includes('*') ? '' : '(?:/.*)?'}$`,
    's',
  );
const foldAscii = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

// Whether a path is a test under the repository's testPaths globs: the one rule Test Immutability and diffStats share.
// It reads a glob preflight accepts as the :(glob,icase) pathspecs that list a rollback's untracked tests do: ASCII
// case only is folded, and a glob without a wildcard also matches what is under it.
export const testPathMatcher = (globs: string[]) => {
  const patterns = globs.map((glob) => globRe(foldAscii(glob)));
  return (path: string) => patterns.some((pattern) => pattern.test(foldAscii(path)));
};

// Committed tests must be byte-identical to the baseline; renames count as both a removed and an added path.
// Ignored untracked files count too, listed one by one since a runner can still pick them up; installed
// dependencies are excluded because their own tests are not the repo's.
const DEPENDENCY_DIRS = ['**/node_modules/**', '**/site-packages/**'];

// The same test paths, for listing the untracked ones a rollback must restore.
export const testPathSet = (globs: string[]) => ({ globs, exclude: DEPENDENCY_DIRS });

// The git verbs Test Immutability reads (lib/git.ts).
export interface ChangedPaths {
  changedSince(cwd: string, baseline: string): Promise<string[]>;
  untrackedPaths(cwd: string, options?: { include: 'ignored'; within: { exclude: string[] } }): Promise<string[]>;
}

export async function testImmutability(
  cwd: string,
  baseline: string,
  { globs, git }: { globs: string[]; git: ChangedPaths },
) {
  const all = [
    ...(await git.changedSince(cwd, baseline)),
    ...(await git.untrackedPaths(cwd)),
    ...(await git.untrackedPaths(cwd, { include: 'ignored', within: { exclude: DEPENDENCY_DIRS } })),
  ];
  const isTest = testPathMatcher(globs);
  const changed = [...new Set(all)].filter(isTest).sort();
  return { ok: changed.length === 0, changed };
}

// Text with whitespace and line numbers stripped, so a moved line leaves it the same.
export const normalise = (text: unknown) =>
  String(text ?? '')
    .replace(/:\d+|\bline\s+\d+|\bL\d+\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

// The `repeat` Check's fingerprint of a list (R4c): each item's fields with whitespace and line numbers stripped, in
// any order.
export const findingsHash = (findings: Record<string, unknown>[], fields = ['file', 'severity', 'issue']) =>
  config.sha256(
    findings
      .map((finding) => fields.map((field) => normalise(finding[field])).join('|'))
      .sort()
      .join('\n'),
  );

type Item = Record<string, unknown>;
// A `repeat` Check's comparison (R4c, #334): the item `fields` that make two items the same, how the lists are matched
// (the whole list when not given), and, with `where`, which items count.
export interface RepeatCondition {
  fields: string[];
  match?: procedures.RepeatMatch;
  where?: Record<string, unknown>;
}
// What the Vertex's earlier Visits left to compare with: the Findings Hashes this Check recorded, and every item its
// list held.
export interface EarlierLists {
  hashes: string[];
  items: Item[];
}
// Whether `list` repeats what earlier Visits listed, with the Findings Hash of the items of it that count.
export function repeatCheck(
  { fields, match = 'list', where = {} }: RepeatCondition,
  list: Item[],
  earlier: EarlierLists,
): { passed: boolean; findingsHash: string } {
  const counted = list.filter((item) => matches(item, where));
  const hash = findingsHash(counted, fields);
  // Kept apart by JSON, so a field holding the hash's separator makes no two items the same.
  const keyOf = (item: Item) => JSON.stringify(fields.map((field) => normalise(item[field])));
  const known = new Set(earlier.items.filter((item) => matches(item, where)).map(keyOf));
  const isKnown = (item: Item) => known.has(keyOf(item));
  const repeats = {
    list: earlier.hashes.includes(hash),
    any: counted.some(isKnown),
    all: counted.length > 0 && counted.every(isKnown),
  };
  return { passed: !repeats[match], findingsHash: hash };
}

// A `response` Check's condition (R4a, P5d): all of several, a field's value, or how many items of a list match
// `where`, as none, any, all or a count compared by one operator.
export interface ResponseCondition extends Partial<Record<procedures.Operator, number>> {
  allOf?: ResponseCondition[];
  field?: string;
  is?: unknown;
  none?: string;
  any?: string;
  all?: string;
  count?: string;
  where?: Record<string, unknown>;
  // Counts only the items whose `id` no item of `list` names in its `field`, a list of ids (#802).
  unnamedIn?: { list: string; field: string };
}
// Whether an item has each `where` field's value, or one of them where it names several.
export const matches = (item: Record<string, unknown>, where: Record<string, unknown>) =>
  Object.entries(where).every(([field, value]) => [value].flat().includes(item[field]));
const QUANTIFIERS = { none: (count: number) => count === 0, any: (count: number) => count > 0 };

const namedIds = (response: unknown, { list, field }: { list: string; field: string }) =>
  ((referencePaths.read(response, list) ?? []) as Record<string, unknown>[]).flatMap((item) => item[field]);

// A quantified condition's reasons: how many items matched `where`, against what was expected.
function quantifierFailures(response: unknown, condition: ResponseCondition) {
  const [form] = (['none', 'any', 'all', 'count'] as const).filter((key) => Object.hasOwn(condition, key));
  const items = (referencePaths.read(response, condition[form]) ?? []) as Record<string, unknown>[];
  const where = Object.entries(condition.where ?? {});
  const { unnamedIn } = condition;
  const named = new Set(unnamedIn && namedIds(response, unnamedIn));
  const counted = items.filter((item) => matches(item, condition.where ?? {}) && !named.has(item.id));
  const matching = counted.length;
  const operator = procedures.OPERATORS.find((key) => Object.hasOwn(condition, key));
  // The validator rejects a count with no comparison; one that slips through fails rather than throws.
  if (form === 'count' && !operator) return [`the count of ${condition.count} names no comparison`];
  let held;
  if (form === 'all') held = matching === items.length;
  else if (form === 'count')
    held = procedures.COMPARISONS[operator as procedures.Operator](
      matching,
      condition[operator as procedures.Operator] as number,
    );
  else held = QUANTIFIERS[form as 'none' | 'any'](matching);
  const expected =
    form === 'count'
      ? `${operator} ${condition[operator as procedures.Operator]}`
      : { none: 'none', any: 'at least one', all: 'all' }[form];
  const described = where.length
    ? ` where ${where.map(([field, value]) => `${field} is ${[value].flat().join(' or ')}`).join(' and ')}`
    : '';
  const unnamed = unnamedIn ? ` that no ${unnamedIn.list} item names in ${unnamedIn.field}` : '';
  const ids = unnamedIn && matching ? ` (${counted.map(({ id }) => id as string).join(', ')})` : '';
  return held
    ? []
    : [`${condition[form]} has ${matching} of ${items.length} items${described}${unnamed}${ids}; expected ${expected}`];
}

// The ids of the items a `none` condition with `unnamedIn` matches by `where`, named or not: what a sent-back response
// must still mark (#813).
export function markedIds(response: unknown, condition: ResponseCondition): string[] {
  const { allOf, none, where = {}, unnamedIn } = condition;
  if (allOf) return allOf.flatMap((each) => markedIds(response, each));
  if (none === undefined || !unnamedIn) return [];
  const items = (referencePaths.read(response, none) ?? []) as Record<string, unknown>[];
  return items.filter((item) => matches(item, where)).map(({ id }) => id as string);
}

// One condition of a `response` Check (R4a, P5d): the reasons it fails, empty when it holds.
function failures(response: unknown, condition: ResponseCondition): string[] {
  if (condition.allOf) return condition.allOf.flatMap((each) => failures(response, each));
  if (Object.hasOwn(condition, 'field')) {
    const value = referencePaths.read(response, condition.field);
    return value === condition.is
      ? []
      : [`${condition.field} is ${JSON.stringify(value)}, expected ${JSON.stringify(condition.is)}`];
  }
  return quantifierFailures(response, condition);
}

// `marked` is the ids the Check marked in the responses sent back before this one: it must still mark each (#813).
export function responseCheck(response: unknown, condition: ResponseCondition, marked: string[] = []) {
  const reasons = failures(response, condition);
  const still = new Set(markedIds(response, condition));
  const dropped = marked.filter((id) => !still.has(id));
  if (dropped.length)
    reasons.push(`a response sent back in this Visit marked ${dropped.join(', ')}, and this one no longer does`);
  return { passed: reasons.length === 0, reasons };
}
