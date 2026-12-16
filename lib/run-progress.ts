// What a Run says of a Visit as it goes (#720): a line when the Visit starts and one when each of its Actions ends,
// with what the Execution has spent. The Run's log names the repository on each line.
import type * as events from './events.ts';
import type * as record from './record.ts';

type Spending = Pick<record.ExecutionRecord, 'ticket' | 'writeAheadLog'>;

// The line for a Visit entered, or re-entered by a later Run (`resumed`).
export const visitLine = (
  _executionRecord: Spending,
  _entered: { vertex: string; visit: number; resumed: boolean },
): string => 'stub';

// The line for an Action Event, once its Attempt is on the record, or null for an Action outside every Visit: a
// Terminal's report and an admission hold name an end state, and stay as quiet as before (Q3 A).
export const actionLine = (_executionRecord: Spending, _event: ReturnType<typeof events.actionEvent>): string | null =>
  'stub';
