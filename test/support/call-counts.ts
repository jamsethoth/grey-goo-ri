// What the Events and Provenance count of each agent call a Ticket started: a `call` intent in its Execution Record
// is a call that ran, however it ended, and each is counted once (#739).
import type * as events from '../../lib/events.ts';
import * as marker from '../../lib/marker.ts';
import * as render from '../../lib/render.ts';
import * as executionReads from './execution-reads.ts';

type Counted = { commonDir: string; readEvents: () => events.ReadEvent[] };
export type AgentEvent = Extract<events.ReadEvent, { type: 'action' }> & { agent: true };

const isAgentEvent = (event: events.ReadEvent): event is AgentEvent => event.type === 'action' && event.agent;

// The agent Action Events of the call an Action Marker names: its Attempt's, whichever Run wrote them, since a call
// gg's exit cut off is written by the Run after it.
export function eventsOfCall(fixture: Counted, actionMarker: string): AgentEvent[] {
  const parts = marker.partsOf(actionMarker);
  return fixture
    .readEvents()
    .filter(isAgentEvent)
    .filter(
      (event) =>
        event.execution === parts.execution &&
        event.vertex === parts.vertex &&
        String(event.visit) === parts.visit &&
        event.action === parts.action &&
        String(event.recovery) === parts.recovery &&
        String(event.attempt) === parts.attempt,
    );
}

// Each call the Ticket started, by its Action Marker, with the number of agent Action Events that name it, and the
// calls the PR's Provenance table counts.
export function callCounts(fixture: Counted) {
  const executionRecord = executionReads.loadTicket(fixture);
  const started = executionReads.intents(executionRecord, 'call').map((entry) => entry.actionMarker);
  return {
    events: Object.fromEntries(
      started.map((actionMarker) => [actionMarker, eventsOfCall(fixture, actionMarker).length]),
    ),
    started: started.length,
    provenance: render.provenance(executionRecord).reduce((sum, { calls }) => sum + calls, 0),
  };
}

// The counts a Ticket whose every call is counted once gives, for `started` calls named by `markers`.
export const eachOnce = (markers: string[]) => ({
  events: Object.fromEntries(markers.map((actionMarker) => [actionMarker, 1])),
  started: markers.length,
  provenance: markers.length,
});
