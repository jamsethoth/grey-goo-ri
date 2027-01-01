// The validator's findings, one report passed to each part that checks, and the value tests every part shares.

import * as labels from '../labels.ts';
import * as outcome from '../outcome.ts';
import * as problemCodes from './problem-codes.ts';

export { entries, hasOwnKey, isCount, isName, shown, unique } from './configured-values.ts';

export { PROBLEM_CODES, WARNING_CODES, EITHER_CODES } from './problem-codes.ts';
export type ProblemCode = problemCodes.ProblemCode;
const { WARNING_CODES, EITHER_CODES } = problemCodes;
type WarningCode = (typeof WARNING_CODES)[number] | (typeof EITHER_CODES)[number];
type ErrorCode = Exclude<ProblemCode, (typeof WARNING_CODES)[number]>;
const isIn = (codes: readonly ProblemCode[], code: ProblemCode) => codes.includes(code);
// A Procedure's problem found while typing it at a Vertex: the Flow and Vertex whose inputs exposed it.
interface AtVertex {
  flow?: string;
  vertex?: string;
}
// A reference path that does not type, and the template that names it, if one does.
type Reference = { path: unknown; template?: string } & AtVertex;
type RuleField = { field: string } & AtVertex;
// A setting's problem names the gg.json it is declared in, the one place it may be (ADR 0013, ADR 0022).
interface InSourceFile {
  file?: string;
}
// A harness's owner: a declared Agent, or the Vertex whose own Agent keys set it.
type HarnessOwner = { agent: string; vertex?: undefined } | { vertex: string; agent?: undefined };
// A Rule Table by the name its sentence gives it, <procedure>.<table>.
type RuleTable = { table: string } & AtVertex;
// An overlap warning's values, declared once: lib/rules.ts's warning carries them as fields, the Problem as params.
export interface Overlap {
  table: string;
  rows: [number, number];
  earlier: [number, number][];
  more: number;
  from: number | null;
  fields: string[];
  example: Record<string, unknown>;
  conditions: { row: number; when: Record<string, unknown> }[];
}
// A row as an index of its table, as `at` writes it.
type RuleRow = RuleTable & { row: number; outcome: string };
// The values each code's sentence names, as Ajv's params are typed by keyword, even where `at` spells one too; a code
// missing here names none. A label that only places the problem inside the value at `at` (`allOf[n]:`, `pick:`,
// `where "f":`, `agent X's harness`) is not repeated here, except a bad item's index in a repeat Check's fields (owner,
// #301).
interface ProblemParams {
  'required-key-missing': { key: string; id?: unknown; field?: unknown; values?: string[] } & InSourceFile;
  'empty-list': InSourceFile;
  'unknown-key': { key: string } & InSourceFile;
  'not-a-positive-integer': InSourceFile;
  'not-a-string': { path?: unknown; type?: unknown } & AtVertex & InSourceFile;
  'invalid-name': { name?: unknown; index?: number } & InSourceFile;
  'reserved-name': { name: string } & InSourceFile;
  'reserved-handoff-name': { name: string };
  'unknown-vertex': { vertex: unknown };
  'unknown-end': { end: unknown };
  'unknown-outcome': { outcome: string; outcomes: string[] };
  'undeclared-procedure': { procedure: unknown };
  'harness-unregistered': HarnessOwner & { harness: string };
  'harness-unset': HarnessOwner;
  'undeclared-agent': { agent: unknown };
  'unknown-permission-intent': { access: unknown };
  'unused-agent': { agent: string };
  'vertex-needs-agent': { procedure: string };
  'vertex-takes-no-agent': { procedure: string };
  'unsupported-agent-field': { field: string; harness: string };
  'unenforceable-permission-intent': { field: string; harness: string; capability: string };
  'session-resume-unsupported': { procedure: string; harness: string };
  'fallback-cycle': { cycle: string[] };
  'fallback-access-differs': { agent: string; access: string; expected: string };
  'fallback-never-caught': { field: string; value: string };
  'fallback-user-fixed': { failureClass: string };
  'access-conflict': { procedure: string; agent?: string };
  'check-after-effect': { id?: unknown; effect: string; effectId?: unknown };
  'claim-enum-mismatch': { schema: string; enum?: string[]; tokens: string[] };
  'file-not-named': { key: string };
  'pr-ready-without-checks': { token: string };
  'repeated-action-id': { id: string };
  'repeated-class-name': { name: string };
  'undeclared-check': { check: unknown };
  'undeclared-class': { class: unknown };
  'undeclared-command': { id?: unknown; command: unknown };
  'unknown-action-kind': { kind: unknown };
  'unknown-check-kind': { kind: unknown };
  'schema-not-strict': { schema: string; reason: string };
  'schema-unreadable': { schema: string; reason: string };
  'template-unreadable': { template: string; reason: string } & AtVertex;
  'malformed-reference': Reference;
  'not-a-list-of-objects': Reference & { type: unknown };
  'not-a-list-of-strings': Reference & { type: unknown };
  'malformed-reply-check': { path?: unknown; type?: unknown } & AtVertex;
  'reference-into-list': Reference & { list: string };
  'source-types-differ': { sources: unknown[] };
  'undefined-reference': Reference & { missing: string };
  'unknown-item-field': { field: unknown } & AtVertex;
  'condition-value-mismatch': { field: unknown; value?: unknown; values?: string[] } & AtVertex;
  'invalid-condition-field': { field: unknown; type: unknown } & AtVertex;
  'invalid-rule-condition': RuleField;
  'invalid-rule-field': RuleField & { type: unknown };
  'never-firing-row': RuleRow;
  'overlapping-rows': Overlap & AtVertex;
  'rule-condition-mismatch': RuleField & { condition: unknown; type: unknown };
  'rule-table-too-large': RuleTable & { work: number; limit: number; largest: [string, number][] };
  'undeclared-rule-field': RuleTable & { fields: string[] };
  'unreachable-row': RuleRow;
  'commit-without-check': { vertex: string; token: string };
  'not-a-list': { table?: string; value?: unknown } & InSourceFile;
  'not-an-object': { value?: unknown } & InSourceFile;
  'invalid-command-line': { command: string; file: string };
  'invalid-glob': { glob: unknown } & InSourceFile;
  'harness-preflight-failed': { vertex: string; harness: string; reason: string };
  'harness-preflight-covered': { vertex: string; harness: string; reason: string };
  'mcp-server-refused': { vertex: string; harness: string; server: string; key: string };
  'harness-doctor-failed': { harness: string; check: string; reason: string };
  'harness-doctor-covered': { harness: string; check: string; reason: string };
  'repository-unread': { path: string; reason: string };
  'state-database-missing': { path: string };
  'unknown-flow': { name: string; declared: string[]; ticket?: number };
  'corrupt-record': { ticket: number; field?: string; reason: string };
  'table-never-applies': { table: string };
  'optional-input-unsure': { input: string; vertex: string };
  'required-input-unsure': { input: string; vertex: string };
  'unreachable-vertex': { vertex: string };
  'repository-labels-missing': { labels: string[] };
  'repository-labels-unread': { reason: string };
  'exhausted-loop': { loop: string[] };
  'pr-ready-skippable': { outcome: string };
  'unbounded-cycle': { cycle: string[] };
  'unrouted-outcome': { outcome: string };
  'write-without-commit': { vertex: string; procedure: string };
}
type ParamsOf<C extends ProblemCode> = C extends keyof ProblemParams ? ProblemParams[C] : never;
// What follows a code: its sentence, then its params where it takes any, which may be left out only when every key of
// them is optional.
type Detail<C extends ProblemCode> = [ParamsOf<C>] extends [never]
  ? [message: string]
  : object extends ParamsOf<C>
    ? [message: string, params?: ParamsOf<C>]
    : [message: string, params: ParamsOf<C>];

// A problem found away from the report: the caller gives it its location.
export type Finding<C extends ProblemCode = ProblemCode> = C extends ProblemCode
  ? { code: C; message: string } & ([ParamsOf<C>] extends [never]
      ? { params?: undefined }
      : object extends ParamsOf<C>
        ? { params?: ParamsOf<C> }
        : { params: ParamsOf<C> })
  : never;

// `at` is the key gg doctor and admission print and tests read, so it keeps the short name the rules otherwise deny. It
// is a plain path in the merged configuration, dotted keys and [index], and '' for the whole of it.
export type Problem<C extends ProblemCode = ProblemCode> = Finding<C> & {
  // eslint-disable-next-line id-denylist -- the location each printed error and warning starts with
  at: string;
};
// Errors fail admission and gg doctor; warnings only print.
export interface Report {
  errors: Problem[];
  warnings: Problem[];
}
export const newReport = (): Report => ({ errors: [], warnings: [] });

// eslint-disable-next-line id-denylist -- builds the Problem's location
const problemAt = (location: string, finding: Finding): Problem => ({ at: location, ...finding });
// A Problem whose sentence names no value has no params, not empty ones.
const findingOf = <C extends ProblemCode>(code: C, [message, params]: Detail<C>) =>
  ({ code, message, ...(Object.keys(params ?? {}).length ? { params } : {}) }) as Finding;

// Params a key left out moves into required-key-missing, so they take only the keys it can carry.
// Each code of a union on its own, so one code's keys never excuse another's.
type LeftOutFitting<P> = P extends unknown
  ? P & { [K in Exclude<keyof P, keyof ProblemParams['required-key-missing']>]?: never }
  : never;
type LeftOutDetail<C extends ProblemCode> = [ParamsOf<C>] extends [never]
  ? [message: string]
  : object extends ParamsOf<C>
    ? [message: string, params?: LeftOutFitting<ParamsOf<C>>]
    : [message: string, params: LeftOutFitting<ParamsOf<C>>];
// A required key left out breaks that rule, whichever rule a value there would break, and its params name the key
// beside the values the sentence names.
export function absentOr<C extends ProblemCode>(
  value: unknown,
  key: string,
  code: C,
  ...[message, params]: LeftOutDetail<C>
): Finding {
  if (value === undefined) return { code: 'required-key-missing', message, params: { ...params, key } };
  return findingOf(code, [message, params] as unknown as Detail<C>);
}

// What a check gives in place of a value it refused. Only error and errorOf make one, so a check gives up on a value
// only by reporting it, and a Flow with no error resolves from the values its checks gave (#391).
class Reported {
  static readonly one = new Reported();
  // A private field makes the class nominal, so no other object is one.
  readonly #reported = true;
  private constructor() {}
  static is(value: unknown): value is Reported {
    return value instanceof Reported && #reported in value;
  }
  // Reported when an error was reported since the count `before`: the checks of a value made of parts.
  static since(report: Report, before: number) {
    return report.errors.length > before ? Reported.one : undefined;
  }
}
export type { Reported };
export const isReported = (value: unknown): value is Reported => Reported.is(value);
export const reportedSince = (report: Report, before: number) => Reported.since(report, before);

export function error<C extends ErrorCode>(report: Report, location: string, code: C, ...detail: Detail<C>): Reported {
  report.errors.push(problemAt(location, findingOf(code, detail)));
  return Reported.one;
}
export function warn<C extends WarningCode>(report: Report, location: string, code: C, ...detail: Detail<C>) {
  report.warnings.push(problemAt(location, findingOf(code, detail)));
}
// A problem a part found on its own, located where the caller says. Its code is not typed by severity there, so it is
// checked here (#434).
export function errorOf(report: Report, location: string, finding: Finding): Reported {
  if (isIn(WARNING_CODES, finding.code)) throw new Error(`${finding.code} is reported only as a warning`);
  report.errors.push(problemAt(location, finding));
  return Reported.one;
}
export function warnOf(report: Report, location: string, finding: Finding) {
  if (!isIn(WARNING_CODES, finding.code) && !isIn(EITHER_CODES, finding.code))
    throw new Error(`${finding.code} is reported only as an error`);
  report.warnings.push(problemAt(location, finding));
}
// A printed line ends in its code, as ESLint prints a rule id, so each line keeps the prefix it had.
export const line = (severity: 'error' | 'warning', problem: Problem) =>
  `${severity}: ${problem.at === '' ? '' : `${problem.at}: `}${problem.message} [${problem.code}]`;

export function unknownKeys(report: Report, value: Record<string, unknown>, keys: readonly string[], location: string) {
  const before = report.errors.length;
  for (const key of Object.keys(value))
    if (!keys.includes(key)) error(report, location, 'unknown-key', `unknown key ${JSON.stringify(key)}`, { key });
  return reportedSince(report, before);
}
// A check reached on two paths reports once. A Procedure's problem found at two Vertices is two: its sentence names
// the Vertex.
export const dedupe = (list: Problem[]) => [
  ...new Map(list.map((problem) => [`${problem.at}\n${problem.message}`, problem])).values(),
];

// Every configured name has a character other than whitespace. A carried one has no ":", ".", "/", "--" or whitespace
// at all: the Action Marker and the Await and Decide Labels split on ":", a reference path on ".", an Action's retry
// key joins its parts with "/", the HTML comment a marker rides in on GitHub ends at "-->" or "--!>", and a marker is
// read back only without whitespace. A Procedure name takes the carried form by the same rule (3.3).
export function checkedName(
  report: Report,
  location: string,
  name: unknown,
  { what, carried }: { what: string; carried: boolean },
): string | Reported {
  const valid =
    typeof name === 'string' && (carried ? /^[^\s:./]+$/.test(name) && !name.includes('--') : name.trim() !== '');
  if (valid) return name;
  const rule = carried
    ? 'must be non-empty with no ":", ".", "/", "--" or whitespace'
    : 'must not be empty or only whitespace';
  return error(report, location, 'invalid-name', `${what} ${JSON.stringify(name)} ${rule}`, { name });
}
export function checkName(
  report: Report,
  location: string,
  name: unknown,
  naming: { what: string; carried: boolean },
): name is string {
  return !isReported(checkedName(report, location, name, naming));
}
// What a Procedure's Outcomes and Claim tokens may not be named.
const isReserved = (name: string) =>
  [...outcome.ENGINE_OUTCOMES, ...labels.END_STATES].includes(name) || name.startsWith('harness-');
const RESERVED = 'is reserved for the engine: failed, nothing-to-publish, an end name or harness-*';
export function checkReserved(report: Report, location: string, what: string, name: string) {
  if (isReserved(name))
    error(report, location, 'reserved-name', `${what} ${JSON.stringify(name)} ${RESERVED}`, { name });
}
