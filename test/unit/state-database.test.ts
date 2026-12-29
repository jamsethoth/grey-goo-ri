import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import * as eventRead from '../../lib/event-read.ts';
import * as events from '../../lib/events.ts';
import * as record from '../../lib/record.ts';
import * as stateDatabase from '../../lib/state-database/index.ts';
import * as writeAhead from '../../lib/write-ahead.ts';
import * as caseDatabase from '../support/case-database.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const dbPath = (commonDir: string) => join(commonDir, 'gg', 'gg.db');

// Reads gg.db directly, as another SQLite client would.
function withDb<Result>(commonDir: string, query: (db: DatabaseSync) => Result) {
  const db = new DatabaseSync(dbPath(commonDir));
  try {
    return query(db);
  } finally {
    db.close();
  }
}

const knownRecord = (commonDir: string) =>
  record.createExecutionRecord({
    commonDir,
    repository: 'o/r',
    ticket: 8,
    epic: 1,
    flow: { name: 'default', entry: 'implement' },
    configHash: 'abc123',
    run: 'run-1',
    worktree: join(commonDir, 'wt'),
    branch: 'ticket/8',
    base: 'main',
  });

const MARKER = 'gg:8.run-1:implement:1:commit:1';

// A record whose write-ahead log holds an open intent, so evidence and complete reach their save.
function withIntent(commonDir: string) {
  const executionRecord = knownRecord(commonDir);
  executionRecord.writeAheadLog.push(
    writeAhead.entryOf('intent', MARKER, 'commit', { payload: { message: 'red', tree: 't1', parent: 'p1' } }),
  );
  return executionRecord;
}

test('create makes a State Database in WAL mode at the version this gg reads, which open then reads', (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-state-');
  assert.equal(stateDatabase.create(commonDir), true, 'create says it created one');
  assert.ok(existsSync(dbPath(commonDir)), 'create made gg.db');
  assert.deepEqual(readdirSync(join(commonDir, 'gg')), ['gg.db'], 'no temp file is left beside it');
  assert.deepEqual(
    withDb(commonDir, (db) => ({
      mode: db.prepare('PRAGMA journal_mode').get()?.journal_mode,
      version: db.prepare('PRAGMA user_version').get()?.user_version,
    })),
    { mode: 'wal', version: stateDatabase.SCHEMA_VERSION },
  );
  assert.deepEqual(record.loadAll(commonDir, 'ticket'), []);
});

test('create keeps an existing State Database and the records it holds', (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-state-');
  stateDatabase.create(commonDir);
  record.save(knownRecord(commonDir));
  stateDatabase.close(commonDir);
  assert.equal(stateDatabase.create(commonDir), false, 'create says it kept the existing one');
  assert.equal(record.load(commonDir, 'ticket', 8)?.ticket, 8, 'the saved record is still there');
});

test('open refuses a missing State Database by name, telling the person to run gg init, and creates nothing', (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-state-');
  assert.throws(() => stateDatabase.open(commonDir), {
    message: `no State Database at ${dbPath(commonDir)}: run gg init`,
  });
  assert.equal(existsSync(join(commonDir, 'gg')), false, 'no gg directory');
});

// Each export of the modules that reach the State Database, called on a common dir without one: an entry point's call,
// or null for an export that never opens it. create is the one that makes it.
const ENTRY_POINTS: Record<string, Record<string, ((commonDir: string) => unknown) | null>> = {
  stateDatabase: {
    filePath: null,
    missingMessage: null,
    create: null,
    open: (commonDir) => stateDatabase.open(commonDir),
    close: null,
    savePinnedConfiguration: (commonDir) => stateDatabase.savePinnedConfiguration(commonDir, 'hash-1', '{}'),
    loadPinnedConfiguration: (commonDir) => stateDatabase.loadPinnedConfiguration(commonDir, 'hash-1'),
    saveCheckResult: (commonDir) =>
      stateDatabase.saveCheckResult(commonDir, {
        tree: 't',
        command: 'npm test',
        state: 'passed',
        marker: MARKER,
        output: '',
      }),
    reusablePass: (commonDir) => stateDatabase.reusablePass(commonDir, 't', 'npm test'),
    createStateDatabase: null,
    load: (commonDir) => stateDatabase.load(commonDir, 'ticket', 8),
    abandonedIds: (commonDir) => stateDatabase.abandonedIds(commonDir, 8),
    abandonRecord: (commonDir) => stateDatabase.abandonRecord(commonDir, 8, '8.run-1'),
    restoreRecord: (commonDir) =>
      stateDatabase.restoreRecord(commonDir, 8, { restored: '8.run-1', current: '8.run-2' }),
    loadAll: (commonDir) => stateDatabase.loadAll(commonDir, 'ticket'),
    save: (commonDir) => stateDatabase.save(knownRecord(commonDir)),
    intent: (commonDir) =>
      stateDatabase.intent(knownRecord(commonDir), MARKER, 'commit', { message: 'red', tree: 't1', parent: 'p1' }),
    evidence: (commonDir) => stateDatabase.evidence(withIntent(commonDir), MARKER, { sha: 'abc' }),
    complete: (commonDir) => stateDatabase.complete(withIntent(commonDir), MARKER),
    appendEvent: (commonDir) =>
      stateDatabase.appendEvent(commonDir, {
        schemaVersion: events.EVENT_SCHEMA_VERSION,
        time: 't',
        ...events.lifecycleEvent('run_start', { run: 'r1' }),
      }),
    readEvents: (commonDir) => stateDatabase.readEvents(commonDir),
    executionEvents: (commonDir) => stateDatabase.executionEvents(commonDir, '8.run-1'),
    hasTicketEnd: (commonDir) => stateDatabase.hasTicketEnd(commonDir, '8.run-1'),
    rowsNaming: (commonDir) => stateDatabase.rowsNaming(commonDir, '8.run-1', () => {}),
  },
  record: {
    terminalCursor: null,
    createExecutionRecord: null,
    createEpicRecord: null,
    toJson: null,
    fromJson: null,
    rowOf: null,
    sessionTotal: null,
    admissionStopOf: null,
    load: (commonDir) => record.load(commonDir, 'ticket', 8),
    loadAll: (commonDir) => record.loadAll(commonDir, 'ticket'),
    save: (commonDir) => record.save(knownRecord(commonDir)),
    intent: (commonDir) =>
      record.intent(knownRecord(commonDir), MARKER, 'commit', { message: 'red', tree: 't1', parent: 'p1' }),
    evidence: (commonDir) => record.evidence(withIntent(commonDir), MARKER, { sha: 'abc' }),
    complete: (commonDir) => record.complete(withIntent(commonDir), MARKER),
  },
  events: {
    actionEvent: null,
    lifecycleEvent: null,
    diffStats: null,
    eventLog: (commonDir) => events.eventLog(commonDir)('run_start', { run: 'r1' }),
  },
  eventRead: {
    checkedRows: null,
    ofExecution: null,
    readEvents: (commonDir) => eventRead.readEvents(commonDir),
    executionEvents: (commonDir) => eventRead.executionEvents(commonDir, '8.run-1'),
    hasTicketEnd: (commonDir) => eventRead.hasTicketEnd(commonDir, '8.run-1'),
    rowsNaming: (commonDir) => eventRead.rowsNaming(commonDir, '8.run-1', () => {}),
  },
};
const MODULES: Record<string, object> = { stateDatabase, record, events, eventRead };

// A thrown class is no entry point; every other function export is one or says it is not.
const isClass = (value: unknown) => /^class\b/.test(Function.prototype.toString.call(value));
const functionExports = (module: object) =>
  Object.entries(module)
    .filter(([, value]) => typeof value === 'function' && !isClass(value))
    .map(([name]) => name)
    .sort();

test('the entry point table names every function each State Database module exports, so a new one is classed', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(MODULES).map(([name, module]) => [name, functionExports(module)])),
    Object.fromEntries(Object.entries(ENTRY_POINTS).map(([name, calls]) => [name, Object.keys(calls).sort()])),
  );
});

for (const [moduleName, calls] of Object.entries(ENTRY_POINTS)) {
  for (const [name, call] of Object.entries(calls)) {
    if (call === null) continue;
    test(`${moduleName}.${name} refuses a missing State Database and creates nothing`, (t) => {
      const commonDir = tempDirectory.tempDirectory(t, 'gg-state-');
      assert.throws(() => call(commonDir), { message: `no State Database at ${dbPath(commonDir)}: run gg init` });
      assert.equal(existsSync(join(commonDir, 'gg')), false, 'no gg directory');
    });
  }
}

// A lost gg.db must not come back empty (#150): with gg/ still there, SQLite would create the file but for mode=rw.
test('open refuses a gg.db deleted from an existing gg directory, and creates no empty one in its place', (t) => {
  const commonDir = tempDirectory.tempDirectory(t, 'gg-state-');
  stateDatabase.create(commonDir);
  rmSync(dbPath(commonDir));
  assert.throws(() => stateDatabase.open(commonDir), {
    message: `no State Database at ${dbPath(commonDir)}: run gg init`,
  });
  assert.equal(existsSync(dbPath(commonDir)), false, 'no gg.db is created');
});

// Every lib module, by its path from the repository root.
const LIB_ROOT = new URL('../../', import.meta.url);
const libModules = (): string[] =>
  readdirSync(new URL('lib/', LIB_ROOT), { recursive: true, encoding: 'utf8' })
    .map((path) => `lib/${path.replaceAll('\\', '/')}`)
    .filter((path) => path.endsWith('.ts'))
    .sort();
const sourceOf = (path: string) => readFileSync(new URL(path, LIB_ROOT), 'utf8');

// A statement run on a SQLite connection: prepare, or exec given SQL text, never RegExp's exec over a value.
const SQL_CALL = /\.prepare\(|\.exec\(\s*[`'"A-Z]/;
const sqlSites = (path: string, text: string) =>
  text.split('\n').flatMap((line, index) => (SQL_CALL.test(line) ? [`${path}:${index + 1}`] : []));

test("the State Database's SQL lives under lib/state-database/, the locks apart (#367)", () => {
  // The census finds each form of statement, and passes over RegExp's exec.
  assert.deepEqual(
    sqlSites('sample.ts', "db.prepare('SELECT 1')\nconnection.exec('BEGIN')\nbuilding.exec(SCHEMA)\n/x/.exec(text)"),
    ['sample.ts:1', 'sample.ts:2', 'sample.ts:3'],
  );
  const sites = libModules().flatMap((path) => sqlSites(path, sourceOf(path)));
  assert.deepEqual(
    sites.filter((site) => !site.startsWith('lib/state-database/') && !site.startsWith('lib/locks.ts:')),
    [],
  );
  assert.ok(
    sites.some((site) => site.startsWith('lib/state-database/')),
    'the census reaches the SQL itself',
  );
});

// The modules whose exports reach the State Database by a repository's commonDir: the real instance's reads and
// writes, and the connection.
const REAL_INSTANCE = /^import \* as (\w+) from '(?:\.\.?\/)+(?:state-database(?:\/index)?|record|event-read)\.ts';$/gm;
const BY_COMMON_DIR = ['open', ...Object.keys(stateDatabase.createStateDatabase())];
const directCalls = (text: string): string[] =>
  [...text.matchAll(REAL_INSTANCE)]
    .flatMap(([, alias]) =>
      [...text.matchAll(new RegExp(`\\b${alias}\\s*\\.(${BY_COMMON_DIR.join('|')})\\(`, 'g'))].map(
        ([, method]) => `${alias}.${method}`,
      ),
    )
    .sort();
// Only the commands that take no dependency read or write it by commonDir: gg doctor and gg init (lib/doctor.ts), the
// owner's decision 2, gg work (lib/work.ts), which opens it before the ticket lock and hands it to its verbs' modules,
// and gg ask-session, which runs outside any Run (#430).
const TAKES_NO_DEPENDENCY: Record<string, string[]> = {
  'lib/doctor.ts': ['stateDatabase.open'],
  'lib/harnesses/ask-session.ts': ['stateDatabase.loadAll'],
  'lib/work.ts': ['stateDatabase.open'],
};

test("no lib module on a Run's path reaches the State Database by commonDir: each goes through database (#367)", () => {
  // The census sees a call on any name the module gives the real instance.
  assert.deepEqual(
    directCalls(
      "import * as records from './record.ts';\nrecords.load(commonDir, 'ticket', 1);\n" +
        'records\n  .loadAll(commonDir);\n' +
        'records.toJson(x);\n',
    ),
    ['records.load', 'records.loadAll'],
  );
  const found = Object.fromEntries(
    libModules()
      .filter((path) => !path.startsWith('lib/state-database/'))
      .map((path) => [path, directCalls(sourceOf(path))] as const)
      .filter(([, calls]) => calls.length > 0),
  );
  assert.deepEqual(found, TAKES_NO_DEPENDENCY);
});

// The records table whole, as kind, number and JSON, so a case sees every row a call moved, changed or left.
const recordRows = (commonDir: string) =>
  withDb(commonDir, (db) => db.prepare('SELECT kind, n, json FROM records ORDER BY kind, n').all()).map((row) =>
    Object.values(row),
  );

// #818, Q2 A: the row stays in the table under another kind, so no read of a Ticket's record finds it and the next
// Execution's first save does not overwrite it.
test("abandonRecord keeps a Ticket's record as abandoned, its JSON untouched, and leaves every other row", (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  record.save(knownRecord(commonDir));
  record.save({ ...knownRecord(commonDir), ticket: 9 });
  record.save(record.createEpicRecord({ commonDir, epic: 8 }));
  const [epic, eight, nine] = recordRows(commonDir);
  const replaced = stateDatabase.abandonRecord(commonDir, 8, '8.first');
  assert.deepEqual(recordRows(commonDir), [['abandoned:8.first', 8, eight?.[2]], epic, nine]);
  assert.equal(replaced, false, 'it says it replaced no earlier abandoned record');
  assert.equal(stateDatabase.load(commonDir, 'ticket', 8), null, 'load finds no record of the Ticket');
  assert.deepEqual(
    stateDatabase.loadAll(commonDir, 'ticket').map(({ ticket }) => ticket),
    [9],
    'loadAll leaves it out',
  );
});

// Saves Ticket 8's Execution `execution` as its current record and gives its JSON.
function saveEight(commonDir: string, execution: string) {
  record.save({ ...knownRecord(commonDir), execution });
  return caseDatabase.savedJson(commonDir, 'ticket', 8);
}

// #818, Q3 C: a Ticket keeps every abandoned record, each under an id of its own.
test('abandonRecord keeps a second record beside the first, and replaces only one of the same id', (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  const first = saveEight(commonDir, '8.first');
  assert.equal(stateDatabase.abandonRecord(commonDir, 8, '8.first'), false);
  const second = saveEight(commonDir, '8.second');
  assert.equal(stateDatabase.abandonRecord(commonDir, 8, '8.second'), false, 'it says it replaced none');
  assert.deepEqual(caseDatabase.abandonedJson(commonDir, 8), { '8.first': first, '8.second': second });
  const third = saveEight(commonDir, '8.third');
  assert.equal(stateDatabase.abandonRecord(commonDir, 8, '8.second'), true, 'it says it replaced one');
  assert.deepEqual(caseDatabase.abandonedJson(commonDir, 8), { '8.first': first, '8.second': third });
});

test('abandonRecord of a Ticket with no current record keeps its abandoned one', (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  const saved = saveEight(commonDir, '8.first');
  caseDatabase.keepAsAbandoned(commonDir, 8, '8.first');
  const replaced = stateDatabase.abandonRecord(commonDir, 8, '8.first');
  assert.deepEqual(recordRows(commonDir), [['abandoned:8.first', 8, saved]]);
  assert.equal(replaced, false, 'it says it replaced none');
});

// gg work restore without an id takes the first of them (#818, Q3 C).
test("abandonedIds lists a Ticket's abandoned records alone, the last abandoned first", (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  for (const execution of ['8.b', '8.c', '8.a']) {
    saveEight(commonDir, execution);
    stateDatabase.abandonRecord(commonDir, 8, execution);
  }
  record.save({ ...knownRecord(commonDir), ticket: 9 });
  stateDatabase.abandonRecord(commonDir, 9, '9.x');
  saveEight(commonDir, '8.current');
  assert.deepEqual(stateDatabase.abandonedIds(commonDir, 8), ['8.a', '8.c', '8.b']);
  stateDatabase.restoreRecord(commonDir, 8, { restored: '8.b', current: '8.current' });
  assert.deepEqual(stateDatabase.abandonedIds(commonDir, 8), ['8.current', '8.a', '8.c'], 'a swap abandons last');
  stateDatabase.abandonRecord(commonDir, 8, '8.b');
  assert.deepEqual(stateDatabase.abandonedIds(commonDir, 8), ['8.b', '8.current', '8.a', '8.c'], 'abandoned again');
  saveEight(commonDir, '8.d');
  stateDatabase.abandonRecord(commonDir, 8, '8.a');
  assert.deepEqual(
    stateDatabase.abandonedIds(commonDir, 8),
    ['8.a', '8.b', '8.current', '8.c'],
    'one replaced is last',
  );
  assert.deepEqual(stateDatabase.abandonedIds(commonDir, 7), []);
});

// Ticket 8's Executions 8.first and 8.last abandoned in that order and, with `current`, 8.current as its current one,
// beside another Ticket's abandoned record and Epic 8. It gives the JSON of Ticket 8's rows, and the other rows.
function restorable(commonDir: string, { current }: { current: boolean }) {
  record.save({ ...knownRecord(commonDir), ticket: 9 });
  caseDatabase.keepAsAbandoned(commonDir, 9, '8.first');
  record.save(record.createEpicRecord({ commonDir, epic: 8 }));
  const others = recordRows(commonDir);
  const [first, last] = ['8.first', '8.last'].map((execution) => {
    const json = saveEight(commonDir, execution);
    caseDatabase.keepAsAbandoned(commonDir, 8, execution);
    return json;
  });
  return { first, last, current: current ? saveEight(commonDir, '8.current') : undefined, others };
}

// Ticket 8's rows, once every row beside them is found as `restorable` left it.
function ticketRows(commonDir: string, others: unknown[][]) {
  const isTicket = ([kind, number]: unknown[]) => kind !== 'epic' && number === 8;
  const rows = recordRows(commonDir);
  const beside = rows.filter((row) => !isTicket(row));
  assert.deepEqual(beside, others, 'every other row is as it was');
  return rows.filter(isTicket);
}

const FIRST = { restored: '8.first', current: '8.current' };

test("restoreRecord makes a Ticket's abandoned record of that id its current one, its JSON untouched", (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  const { first, last, others } = restorable(commonDir, { current: false });
  const replaced = stateDatabase.restoreRecord(commonDir, 8, FIRST);
  assert.deepEqual(ticketRows(commonDir, others), [
    ['abandoned:8.last', 8, last],
    ['ticket', 8, first],
  ]);
  assert.equal(replaced, false, 'it says it replaced none');
});

test("restoreRecord swaps a Ticket's abandoned record with its current one, each JSON untouched", (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  const { first, last, current, others } = restorable(commonDir, { current: true });
  const replaced = stateDatabase.restoreRecord(commonDir, 8, FIRST);
  assert.deepEqual(ticketRows(commonDir, others), [
    ['abandoned:8.current', 8, current],
    ['abandoned:8.last', 8, last],
    ['ticket', 8, first],
  ]);
  assert.equal(replaced, false, 'it says it replaced none');
});

test('restoreRecord whose current record goes under an id already kept replaces that one and says so', (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  const { first, current, others } = restorable(commonDir, { current: true });
  const replaced = stateDatabase.restoreRecord(commonDir, 8, { restored: '8.first', current: '8.last' });
  assert.deepEqual(ticketRows(commonDir, others), [
    ['abandoned:8.last', 8, current],
    ['ticket', 8, first],
  ]);
  assert.equal(replaced, true, 'it says it replaced one');
});

// A record kept as unreadable that gg can read by now, brought back over a current one it cannot read (#818, Q3 C).
test('restoreRecord swaps two records that share an id and says it replaced none', (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  const { first, last, current, others } = restorable(commonDir, { current: true });
  const replaced = stateDatabase.restoreRecord(commonDir, 8, { restored: '8.first', current: '8.first' });
  assert.deepEqual(ticketRows(commonDir, others), [
    ['abandoned:8.first', 8, current],
    ['abandoned:8.last', 8, last],
    ['ticket', 8, first],
  ]);
  assert.equal(replaced, false);
});

test('restoreRecord of an id the Ticket keeps no record under changes nothing', (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  restorable(commonDir, { current: true });
  const before = recordRows(commonDir);
  const replaced = stateDatabase.restoreRecord(commonDir, 8, { restored: '8.unknown', current: '8.last' });
  assert.deepEqual(recordRows(commonDir), before);
  assert.equal(replaced, false, 'it says it replaced none');
});

// A swap writes more than one row, so a failure at either must undo the other. The triggers fail the write that leaves
// a row under `kind`, whichever statement makes it.
for (const kind of ['ticket', 'abandoned:8.current'])
  test(`restoreRecord leaves every record as it was when the write of its ${kind} row fails`, (t) => {
    const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
    restorable(commonDir, { current: true });
    const before = recordRows(commonDir);
    for (const write of ['INSERT', 'UPDATE'])
      stateDatabase
        .open(commonDir)
        .exec(
          `CREATE TEMP TRIGGER fail_${write} AFTER ${write} ON records WHEN NEW.kind = '${kind}' ` +
            "BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END",
        );
    assert.throws(() => stateDatabase.restoreRecord(commonDir, 8, FIRST), { message: 'disk I/O error' });
    assert.deepEqual(recordRows(commonDir), before);
  });

// A save whose Event fails and whose ROLLBACK then fails too is a failed save like any other, which stops the Run: the
// next save on that connection would report success and never reach the disk (#367, D6 A).
test('a save whose rollback fails is a RecordSaveError carrying the rollback failure', (t) => {
  const commonDir = tempDirectory.stateDatabaseDirectory(t, 'gg-state-');
  const connection = stateDatabase.open(commonDir);
  const exec = connection.exec.bind(connection);
  connection.exec = (sql: string) => {
    exec(sql);
    if (sql === 'ROLLBACK') throw new Error('rollback failed');
  };
  t.after(() => {
    connection.exec = exec;
  });
  assert.throws(
    () =>
      stateDatabase.save(knownRecord(commonDir), () => {
        throw new Error('event failed');
      }),
    (err: Error) => err instanceof record.RecordSaveError && err.message.endsWith('not saved: rollback failed'),
  );
  connection.exec = exec;
  assert.equal(stateDatabase.load(commonDir, 'ticket', 8), null, 'the row rolled back');
});
