// An await-approval's own keys checked, for lib/validate/actions.ts alone: its Decisions and its reply check.

import * as procedures from '../procedures.ts';
import * as referencePaths from '../reference-paths.ts';
import * as report from './report.ts';

const REPLY_KEYS = ['ids', 'outcomes'];

export function checkAwaitApproval(problems: report.Report, action: Record<string, unknown>, location: string) {
  if (action.decisions !== undefined) checkDecisions(problems, action.decisions, location);
  if (action.reply === undefined) return;
  for (const mistake of replyMistakes(action.reply, procedures.decisionsOf(action)))
    report.error(problems, location, 'malformed-reply-check', `reply: ${mistake}`);
}

// A Decide Label carries a Decision, and a Decision is an Outcome the engine may reserve (X1a, V4).
function checkDecisions(problems: report.Report, decisions: unknown, location: string) {
  const message = 'decisions must be a non-empty list of names';
  if (!Array.isArray(decisions)) report.error(problems, location, 'not-a-list', message);
  else if (!decisions.length) report.error(problems, location, 'empty-list', message);
  else {
    // Every mistake in the list at once, so one round of fixing clears it.
    if (new Set(decisions).size !== decisions.length)
      report.error(problems, location, 'repeated-decision', 'a Decision is repeated');
    for (const decision of decisions) {
      const shown = JSON.stringify(decision);
      if (typeof decision !== 'string' || !/^[a-z][a-z0-9-]*$/.test(decision))
        report.error(problems, location, 'invalid-name', `Decision ${shown} must match [a-z][a-z0-9-]*`, {
          name: decision,
        });
      else report.checkReserved(problems, location, 'Decision', decision);
    }
  }
}

// A reply check names the asking Vertex's input lists whose items' ids a reply must name, and the Decisions it covers
// (#710); every way it breaks that shape, each as a sentence. Each list's type is checked at each Vertex
// (references.ts).
function replyMistakes(reply: unknown, decisions: string[]): string[] {
  if (!referencePaths.isRecord(reply)) return ['must be an object of ids and outcomes'];
  const inputList = (path: unknown) => (referencePaths.parse(path).steps ?? [])[0] === 'inputs';
  return [
    ...Object.keys(reply)
      .filter((key) => !REPLY_KEYS.includes(key))
      .map((key) => `${JSON.stringify(key)} is not a key of a reply check: ${REPLY_KEYS.join(', ')}`),
    ...listMistakes('ids', reply.ids, (path) => (inputList(path) ? null : 'is not a reference path into inputs')),
    ...listMistakes('outcomes', reply.outcomes, (outcome) =>
      typeof outcome === 'string' && decisions.includes(outcome)
        ? null
        : `is not a Decision of this await-approval: ${decisions.join(', ')}`,
    ),
  ];
}

function listMistakes(key: string, list: unknown, itemMistake: (item: unknown) => string | null): string[] {
  if (list === undefined) return [`a reply check must name its ${key}`];
  if (!Array.isArray(list) || !list.length) return [`${key} must be a non-empty list`];
  return list.flatMap((item, index) => {
    const mistake = list.indexOf(item) < index ? 'is repeated' : itemMistake(item);
    return mistake ? [`${key}[${index}] ${JSON.stringify(item)} ${mistake}`] : [];
  });
}
