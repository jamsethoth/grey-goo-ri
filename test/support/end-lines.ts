// The lines a Run printed that say how a Ticket ended: `#<n> <end>: ...`, where <end> is an end state, abandoned, or
// one of the early kinds (hold, abandon, run-stop, run-stopped) a Ticket's end was once printed under. A Run's line
// carries its repository first (`[o/r] `), which is left out.
import * as labels from '../../lib/labels.ts';

const ENDS = [...labels.END_STATES, 'abandoned', 'hold', 'abandon', 'run-stop', 'run-stopped'];

export const endLines = (logs: string[], ticket: number): string[] =>
  logs
    .map((line) => line.replace(/^\[[^\]]*\] /, ''))
    .filter((line) => ENDS.some((end) => line.startsWith(`#${ticket} ${end}: `)));
