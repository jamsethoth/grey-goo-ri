// An agent call's write-ahead intent as gg saves it before the call: the commit it started from is its baseline's head.
import * as marker from '../../lib/marker.ts';
import * as writeAhead from '../../lib/write-ahead.ts';

export function startedCall(
  { vertex, visit, action, attempt = 1 }: { vertex: string; visit: number; action: string; attempt?: number },
  head: string,
): writeAhead.WriteAheadEntry {
  const actionMarker = marker.formatMarker({ execution: 'e1', vertex, visit, action, recovery: 0, run: 'r1', attempt });
  const own = { head, index: 'index', tree: 'tree' };
  return writeAhead.entryOf('intent', actionMarker, 'call', {
    payload: { baseline: { head, own, idle: {}, untracked: {}, tests: {} } },
  });
}
