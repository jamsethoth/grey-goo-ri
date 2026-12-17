// What a Run says of a Visit as it goes (#720): a line when the Visit starts and one when each of its Actions ends,
// with what the Execution has spent. The Run's log names the repository on each line.
import * as events from './events.ts';
import * as flow from './flow.ts';
import type * as record from './record.ts';

type Spending = Pick<record.ExecutionRecord, 'ticket' | 'writeAheadLog'>;
interface Entered {
  vertex: string;
  visit: number;
  resumed: boolean;
}

// How a Run prints one Execution's lines, in the order its Actions ended.
export interface Progress {
  // An Action Event handed to the save under way, whose line waits for `saved`.
  recorded(fields: events.EventInput<'action'>): void;
  // That save has landed. A Run that enters no Visit stays as quiet as before (Q3 A), so the line of what it records
  // before its first (a cut-off call, its rescue, a cleanup release) waits for `enterVisit`.
  saved(): void;
  enterVisit(entered: Entered): void;
}

const dollars = (cost: number) => `$${cost.toFixed(2)}`;

function time(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

// The cost of every call the Execution Record holds, an earlier Run's too (Q1 A). A call with none is counted beside
// it, never taken for zero (Q2 A): its Harness reported none, or it faulted before its Usage was saved. So the calls
// are counted by their intents.
function spent({ writeAheadLog }: Spending): string {
  const calls = writeAheadLog.filter(({ step, effect }) => step === 'intent' && effect === 'call').length;
  const costs = writeAheadLog.flatMap(({ evidence }) => evidence?.usageDelta?.costUsd ?? []);
  const total = dollars(costs.reduce((sum, cost) => sum + cost, 0));
  const unreported = calls - costs.length;
  return `spent ${total}${unreported ? ` + ${unreported} without a cost` : ''}`;
}

function costOf({ costUsd, inputTokens, cacheReadTokens, outputTokens }: events.Usage): string {
  if (costUsd !== null) return dollars(costUsd);
  const count = (tokens: number | null) => tokens ?? 'unknown';
  return `no cost reported (${count(inputTokens)} in, ${count(cacheReadTokens)} cached, ${count(outputTokens)} out)`;
}

// The line for a Visit entered, or re-entered by a later Run (`resumed`).
export const visitLine = (executionRecord: Spending, { vertex, visit, resumed }: Entered): string =>
  `#${executionRecord.ticket} ${vertex} visit ${visit} ${resumed ? 'resumed' : 'started'}; ${spent(executionRecord)}`;

// The line for an Action Event, once its Attempt is on the record, or null for an Action outside every Visit: a
// Terminal's report and an admission hold name an end state, and stay as quiet as before (Q3 A).
export function actionLine(executionRecord: Spending, event: ReturnType<typeof events.actionEvent>): string | null {
  const { vertex, visit, action, outcome, durationMs } = event;
  if (flow.isEnd(vertex)) return null;
  const line = `#${executionRecord.ticket} ${vertex} visit ${visit}: ${action} ${outcome}, ${time(durationMs)}`;
  if (!event.agent) return line;
  const model = event.effectiveModel ?? event.model;
  const ranOn = model === null ? event.harness : `${event.harness} ${model}`;
  return `${line}, ${costOf(event.usage.delta)}, ${ranOn}; ${spent(executionRecord)}`;
}

export function createProgress(executionRecord: Spending, log: (line: string) => void): Progress {
  const waiting: events.EventInput<'action'>[] = [];
  let inVisit = false;
  const saved = () => {
    if (!inVisit) return;
    for (const fields of waiting.splice(0)) {
      const line = actionLine(executionRecord, events.actionEvent(fields));
      if (line !== null) log(line);
    }
  };
  return {
    recorded: (fields) => void waiting.push(fields),
    saved,
    enterVisit(entered) {
      inVisit = true;
      saved();
      log(visitLine(executionRecord, entered));
    },
  };
}
