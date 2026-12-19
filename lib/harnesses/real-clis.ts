import type * as model from '../model.ts';

// Whether a call's commands may start the real claude, codex and gh. The Agent's realClis, as its Vertex resolved it,
// wins; unset, it follows the call's access: hidden from a read-only call, available to a workspace-write one (#743,
// Q1 A and Q3 A).
export function available(call: { agent: model.Agent; access: string }): boolean {
  const { realClis } = call.agent;
  return typeof realClis === 'boolean' ? realClis : call.access !== 'read-only';
}
