// A record's row in the State Database: the JSON each record kind saves, the Execution Record's Map conversion both
// ways, and the parse that tells a corrupt row from a record. lib/record.ts re-exports what its callers use.

import type * as commandCleanup from './command-cleanup.ts';
import type * as record from './record.ts';
import * as recordRead from './record-read.ts';
import * as referencePaths from './reference-paths.ts';
import * as paths from './paths.ts';
import type * as visit from './visit.ts';

// The frozen schema version of both records' rows (docs/interfaces/record.md); a change to it needs a new ADR (#23).
export const RECORD_SCHEMA_VERSION = 9;
// A row of every version from the lowest to the current one reads: each field a later version added is optional. The
// lowest rises only when a version changes what a saved field means (ADR 0044, amending ADR 0024 decision 8).
export const LOWEST_RECORD_SCHEMA_VERSION = 7;

// A row the reader refuses: its record's number, why, and the field it refused when it names one, which gg doctor
// reports as values of their own (#439).
export class RecordCorruptError extends Error {
  declare file: string;
  declare raw: string;
  declare recordNumber: number;
  declare reason: string;
  declare field: string | undefined;
  constructor(
    file: string,
    reason: string,
    raw: string,
    refused: { recordNumber: number; field?: string } = { recordNumber: 0 },
  ) {
    super(`corrupt record ${file}: ${reason}`);
    this.name = 'RecordCorruptError';
    this.file = file;
    this.raw = raw;
    this.recordNumber = refused.recordNumber;
    this.reason = reason;
    this.field = refused.field;
  }
}

// The current Visit's progress as its row saves it: the Check Maps as keyed objects, and the cleanup report without
// the job handle no save writes.
export type VisitStateJson = Omit<visit.VisitState, 'runs' | 'checks' | 'markedIds' | 'unconfirmedCleanup'> & {
  runs: Record<string, visit.CheckRun>;
  checks: Record<string, visit.CheckSignal>;
  markedIds?: Record<string, string[]>;
  unconfirmedCleanup: commandCleanup.SavedCleanup | null;
};

// The Execution Record as its row saves it: no commonDir, which is where the row is, and every Map a keyed object.
export type ExecutionRecordJson = Omit<record.ExecutionRecord, 'commonDir' | 'visits' | 'traversals' | 'visitState'> & {
  visits: Record<string, number>;
  traversals: Record<string, number>;
  visitState: VisitStateJson | null;
};

// The Visit's part of the Map conversion below. A row saved before version 9 holds no markedIds, and none is added.
const visitStateToJson = ({ markedIds, ...visitState }: visit.VisitState): VisitStateJson => ({
  ...visitState,
  runs: Object.fromEntries(visitState.runs),
  checks: Object.fromEntries(visitState.checks),
  ...(markedIds && { markedIds: Object.fromEntries(markedIds) }),
});
const visitStateFromJson = ({ markedIds, ...visitState }: VisitStateJson): visit.VisitState => ({
  ...visitState,
  runs: new Map(Object.entries(visitState.runs)),
  checks: new Map(Object.entries(visitState.checks)),
  ...(markedIds && { markedIds: new Map(Object.entries(markedIds)) }),
});

// The record's only Map conversion. Object.fromEntries defines own keys, so a name such as __proto__ stays data, and a
// spread over an existing key keeps the key's place, so the row keeps the record's field order. A row is saved at the
// current version, whichever it was read at, so its version says which fields it may hold.
export function toJson(executionRecord: record.ExecutionRecord): ExecutionRecordJson {
  const { commonDir, ...data } = executionRecord;
  const { visitState } = data;
  return {
    ...data,
    schemaVersion: RECORD_SCHEMA_VERSION,
    visits: Object.fromEntries(data.visits),
    traversals: Object.fromEntries(data.traversals),
    visitState: visitState && visitStateToJson(visitState),
  };
}

// JSON.parse gives only own keys, so every name revived is one the row holds. The row's shape is parseRow's to check.
export function fromJson(json: ExecutionRecordJson, commonDir: string): record.ExecutionRecord {
  const { visitState } = json;
  return {
    ...json,
    visits: new Map(Object.entries(json.visits)),
    traversals: new Map(Object.entries(json.traversals)),
    visitState: visitState && visitStateFromJson(visitState),
    commonDir,
  };
}

// The Epic Record as its row saves it: it holds no Map, so only commonDir is left out.
export type EpicRecordJson = Omit<record.EpicRecord, 'commonDir'>;
export const epicJson = ({ commonDir, ...row }: record.EpicRecord): EpicRecordJson => ({
  ...row,
  schemaVersion: RECORD_SCHEMA_VERSION,
});

// An `abandoned:<Execution id>` row holds an Execution Record gg work abandon set aside (#818).
export interface RecordRow {
  kind: 'ticket' | 'epic' | `abandoned:${string}`;
  n: number;
  json: string;
}

// The row read whole (lib/record-read.ts): a field of the wrong type, a key left out or one its type does not
// declare is a corrupt row naming the field's path, never a value typed by assumption (#357).
export function parseRow(
  commonDir: string,
  { kind, n: recordNumber, json }: RecordRow,
): record.ExecutionRecord | record.EpicRecord {
  const file = `${paths.stateDatabaseFile(commonDir)}#${kind}-${recordNumber}`;
  const corrupt = (reason: string, field?: string) =>
    new RecordCorruptError(file, reason, json, { recordNumber, ...(field !== undefined && { field }) });
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch (err) {
    throw corrupt(err instanceof Error ? err.message : String(err));
  }
  const version = referencePaths.isRecord(data) ? data.schemaVersion : undefined;
  if (
    !referencePaths.isRecord(data) ||
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < LOWEST_RECORD_SCHEMA_VERSION ||
    version > RECORD_SCHEMA_VERSION
  )
    throw corrupt(`unknown schemaVersion ${String(version)}`, 'schemaVersion');
  try {
    if (kind === 'epic') return { ...recordRead.epicRecord({ value: data, path: '' }), commonDir };
    return fromJson(recordRead.executionRecord({ value: data, path: '' }), commonDir);
  } catch (err) {
    if (err instanceof recordRead.RowFieldError) throw corrupt(err.message, err.path);
    throw err;
  }
}
