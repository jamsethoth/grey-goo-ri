// The Resume Note in an Agent's Brief: each gg work resume keeps why the Ticket stopped and the person's Resume Note as
// History entries, and every later Agent Brief of the Execution shows them in gg's own section (#675, Q2 A).
import * as briefs from './briefs.ts';
import type * as record from './record.ts';
import * as referencePaths from './reference-paths.ts';
import * as render from './render.ts';
import type * as visit from './visit.ts';

const STOPPED = 'stopped';
const RESUME_NOTE = 'resume-note';
const isResume = (entry: visit.HistoryItem) => entry.kind === STOPPED || entry.kind === RESUME_NOTE;

// What a resume adds to the History: the stop's Terminal Reason with a stop token's diagnosis, which the Terminal
// Reason leaves to the stop's comment, then the Resume Note when there is one.
export function entries(
  executionRecord: Pick<record.ExecutionRecord, 'terminalReason' | 'terminalStop'>,
  resumeNote: string | null,
): visit.HistoryItem[] {
  const { terminalReason, terminalStop } = executionRecord;
  const response = terminalStop?.stopped ? terminalStop.response : null;
  const diagnosis = referencePaths.isRecord(response) ? response.diagnosis : null;
  const why = [terminalReason?.text, typeof diagnosis === 'string' && diagnosis.trim() ? diagnosis : null]
    .filter((part) => part != null)
    .join('\n\n');
  return [
    ...(why ? [{ kind: STOPPED, text: why }] : []),
    ...(resumeNote ? [{ kind: RESUME_NOTE, text: resumeNote }] : []),
  ];
}

// The History a Brief's template prints: gg's section shows the resumes, so a stop shows once in a Brief.
export const briefHistory = (history: visit.HistoryItem[]): visit.HistoryItem[] =>
  history.filter((entry) => !isResume(entry));

// A Brief with gg's section of every resume so far, oldest first; the Brief as it was when there was none.
export async function withSection(text: string, history: visit.HistoryItem[]): Promise<string> {
  const resumes = history
    .filter(isResume)
    .map((entry) => (entry.kind === STOPPED ? { stopped: entry.text } : { note: entry.text }));
  if (!resumes.length) return text;
  const section = await briefs.brief(render.engineTemplate('resume-note.md'), { resumes });
  return `${text.trimEnd()}\n\n${section}`;
}
