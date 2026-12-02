// Command Cleanup's decisions: which processes a shell command left, and what cleanup does with each. Pure functions of
// the listings lib/process-tree.ts (POSIX) and lib/containment.ts (Windows) take; they list and signal, this decides.

// A process as a listing names it: its pid, its parent's pid, its start time as the listing gives it, and, in a full
// `ps` listing, its process group and command line. A seen descendant also keeps its start in seconds after the
// cleanup's own process's, in the listing it was seen in, where both parse.
export type ProcessRow = [
  pid: number,
  parentPid: number,
  started: string,
  pgid?: number,
  commandLine?: string,
  sinceSelf?: number,
];
// The descendants a POSIX watcher has seen, keyed by pid.
export type Seen = Map<number, ProcessRow>;
// A process listing's rows, and error when the listing is unusable.
export type Listing = { processes: ProcessRow[]; error: string | undefined };
// A process as a Windows snapshot names it, with its start as a FILETIME, read from the system's process list without
// opening it, so given for a process closed to gg too; not given where that list did not have it.
export type ProcessEntry = { pid: number; parentPid: number; exe: string; started?: bigint };

// A process as gg can name it to a human: null where the system would not say.
export interface NamedProcess {
  pid: number;
  created: string | null;
  commandLine: string | null;
}

// A process that could not be killed or confirmed gone, and why.
export interface Survivor extends NamedProcess {
  error: string;
}

// How gg can check later that a command's processes are gone (L14).
export type CleanupContainment = { kind: 'job' } | { kind: 'group'; pgid: number } | { kind: 'none' };

// What a returned call's Command Cleanup found (L11).
export interface CleanupReport {
  confirmed: boolean;
  survivors: Survivor[];
  reason: string | null;
  containment: CleanupContainment;
  // An unconfirmed job's handle, for the Run to close as it ends the Ticket. Not enumerable, so never saved.
  closeJob?: () => void;
}

// A report as a record or an Event saves it: closeJob is not enumerable, so no save writes it.
export type SavedCleanup = Omit<CleanupReport, 'closeJob'>;
// What a call or a Check's command reports of its cleanup: always whether it was confirmed and what survived.
export type CallCleanup = Pick<SavedCleanup, 'confirmed' | 'survivors'> & Partial<SavedCleanup>;

// A Check that ran no command started no process (owner, 2026-11-06).
export const NO_COMMAND: Pick<CleanupReport, 'confirmed' | 'survivors'> = { confirmed: true, survivors: [] };

// What a timed-out command's cleanup left: survivors, and cleanupErrors for anything that could not be confirmed gone.
export interface Cleanup {
  survivors: Survivor[];
  cleanupErrors: string[];
}

function reasonFor({ survivors, cleanupErrors }: Cleanup) {
  if (cleanupErrors.length) return cleanupErrors.join('; ');
  const count = survivors.length;
  if (count) return `${count} process${count === 1 ? '' : 'es'} could not be confirmed gone`;
  return 'the command ran uncontained, so its orphans cannot be found';
}

// Confirmed only under a containment gg can check, with nothing left and nothing it could not check (L11, L14): an
// uncontained command's orphans cannot be found, so it never is, whatever it is seen to have left. One whose watcher
// saw an escapee and could not confirm it gone reports none, since the escapee may outlive gg's job (#532 Q3 A).
export function cleanupReport(
  containment: CleanupContainment,
  cleanup: Cleanup,
  { escaped = false }: { escaped?: boolean } = {},
): CleanupReport {
  const { survivors, cleanupErrors } = cleanup;
  const confirmed = containment.kind !== 'none' && !survivors.length && !cleanupErrors.length;
  const reported = escaped && !confirmed ? { kind: 'none' as const } : containment;
  return { confirmed, survivors, reason: confirmed ? null : reasonFor(cleanup), containment: reported };
}

// Whether a later Run finds a held call's processes gone under its containment (L14).
// A job: the Run that held it closed its only handle before it released the ticket lock, so kill-on-close has fired
// (#245). A process group: empty means every inheriting child is gone, not only the survivors listed. None, or a report
// that names none: nothing can say, so the Ticket stays held for a human.
export function confirmedUnder(
  containment: CleanupContainment | undefined,
  groupHasMembers: (pgid: number) => boolean,
): boolean {
  if (containment?.kind === 'job') return true;
  return containment?.kind === 'group' && !groupHasMembers(containment.pgid);
}

const namedProcess = ([pid, , started, , commandLine]: ProcessRow): NamedProcess => ({
  pid,
  created: started || null,
  commandLine: commandLine || null,
});
export const survivorOf = (processRow: ProcessRow, error: string): Survivor => ({ ...namedProcess(processRow), error });

// What a finished command left: what the plan kills and what its process group still holds, less the command itself and
// a zombie its reparenting has not reaped yet, which has already ended.
export const leftoverRows = (rootPid: number, { kill }: KillPlan, { processes }: Listing): NamedProcess[] =>
  processes
    .filter(([pid, , , pgid]) => pid !== rootPid && (kill.includes(pid) || pgid === rootPid))
    .filter(([, , , , commandLine]) => !commandLine?.endsWith('<defunct>'))
    .map(namedProcess);

// The pids to kill, in order, and the survivors named whatever the kills do.
export type KillPlan = { kill: number[]; survivors: Survivor[] };

// The rows of a `ps -e -o pid=,ppid=,lstart=,pgid=,args=` run, with LC_ALL=C giving lstart its five fields; a listing
// that exited non-zero or has no rows is unusable.
export function parseListing({
  code,
  stdout,
  stderr,
}: {
  code: number | null;
  stdout: string;
  stderr: string;
}): Listing {
  const processes = stdout
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields.length > 2 && /^\d+$/.test(fields[0]!) && /^\d+$/.test(fields[1]!))
    .map(([pid, parentPid, ...rest]): ProcessRow => {
      const started = rest.slice(0, 5).join(' ');
      if (rest.length <= 5) return [Number(pid), Number(parentPid), started];
      return [Number(pid), Number(parentPid), started, Number(rest[5]), rest.slice(6).join(' ')];
    });
  const failure = code === null ? 'did not start' : 'exit ' + code;
  const error =
    code !== 0 || !processes.length ? `process snapshot failed (${failure}): ${stderr.trim()}`.trim() : undefined;
  return { processes, error };
}

// Grows `tree` with every listed process whose parent is in it, until no more join; `onJoin` sees each that does, and
// `joins` can refuse one. selfPid, the process doing the cleanup, never joins.
export function growTree(
  tree: Set<number>,
  processes: ProcessRow[],
  selfPid: number,
  {
    onJoin = () => {},
    joins = () => true,
  }: { onJoin?: (processRow: ProcessRow) => void; joins?: (processRow: ProcessRow) => boolean } = {},
) {
  for (let grew = true; grew;) {
    grew = false;
    for (const processRow of processes)
      if (!tree.has(processRow[0]) && tree.has(processRow[1]) && processRow[0] !== selfPid && joins(processRow)) {
        tree.add(processRow[0]);
        onJoin(processRow);
        grew = true;
      }
  }
}

// The pids linked to rootPid through parent pids in a Windows snapshot, for the fallback that has no job to list. A
// Windows parent pid is not cleared when the parent ends and can be reused, so a process joins only if it started no
// earlier than the parent it names (#297), and only if it still opens at the start the snapshot lists for it, else its
// pid was reused since (#583). One the snapshot lists with no start had ended before its start was read, so a start
// read at its pid now is another process's (#583 D11 A). One whose start cannot be read, gone or closed to gg, is left
// out, with what it started. startOf gives a process's start as a FILETIME.
export const linkedPids = (rootPid: number, entries: ProcessEntry[], selfPid: number, startOf: StartOf): number[] =>
  linkedFrom([rootPid], entries, selfPid, startOf);

// A process's start as a FILETIME; 'closed' for one running that gg may not open, null for one gone.
export type StartOf = (pid: number) => bigint | 'closed' | null;

function linkedFrom(seeds: number[], entries: ProcessEntry[], selfPid: number, startOf: StartOf): number[] {
  const starts = new Map<number, bigint | 'closed' | null>();
  const started = (pid: number) => {
    if (!starts.has(pid)) starts.set(pid, startOf(pid));
    return starts.get(pid);
  };
  const listed = new Map(entries.map(({ pid, started: listedStart }) => [pid, listedStart]));
  const startedAfterParent = ([pid, parentPid]: ProcessRow) => {
    const [child, parent, listedStart] = [started(pid), started(parentPid), listed.get(pid)];
    const sameAsListed = child === listedStart;
    return typeof child === 'bigint' && typeof parent === 'bigint' && child >= parent && sameAsListed;
  };
  const rows = entries.map(({ pid, parentPid }): ProcessRow => [pid, parentPid, '']);
  const linked: number[] = [];
  growTree(new Set(seeds), rows, selfPid, { onJoin: ([pid]) => linked.push(pid), joins: startedAfterParent });
  return linked;
}

// A process the Windows watcher linked: its parent pid and its start as a FILETIME when it was linked, and whether gg
// holds a handle to it, which keeps its pid from reuse while it is open (ADR 0030 decision 3).
export interface LinkedProcess extends NamedProcess {
  parentPid: number;
  started: bigint | null;
  held: boolean;
}
export type Linked = Map<number, LinkedProcess>;

// The Windows watcher's update from one snapshot: each process outside the job's members newly linked to a member or a
// linked process whose handle has not signalled, by #297's rule, never selfPid. startOf gives a process's start, and
// exited whether a linked process's handle has signalled. Only a held handle keeps a pid from naming another process,
// so a linked process gg could not open, or one whose handle has signalled, is never a seed. A held seed's start is the
// one it was linked at, which a process closed to gg would not give again.
export function newlyLinked(linked: Linked, members: number[], entries: ProcessEntry[], watch: WatchReads): number[] {
  const { seeds, startOf } = seedStarts(linked, members, watch);
  return linkedFrom(seeds, entries, watch.selfPid, startOf);
}

// What the Windows watcher reads of a snapshot's processes: selfPid, each process's start, and whether a linked
// process's handle has signalled.
type WatchReads = { selfPid: number; startOf: StartOf; exited: (pid: number) => boolean };
// What closedLinked reads besides: a process's start in a fresh read of the system's process list, which opens no
// process; undefined where that list gives none.
type ClosedReads = WatchReads & { systemStartOf: (pid: number) => bigint | undefined };

// The members and each held seed, and a seed's start: a held one's the start it was linked at, which a process closed
// to gg would not give again.
function seedStarts(linked: Linked, members: number[], watch: WatchReads) {
  const heldSeeds = [...linked.values()].filter(({ pid, held }) => held && !watch.exited(pid));
  const heldStarts = new Map(heldSeeds.map(({ pid, started }) => [pid, started]));
  const startOf = (pid: number) => heldStarts.get(pid) ?? watch.startOf(pid);
  return { seeds: [...members, ...heldStarts.keys()], startOf };
}

// Each process not yet linked whose start is closed to gg, started by a member or a held seed: gg can neither open it
// to check its start nor hold it, so the watcher names it a survivor and never a seed (#531 decision 1). The snapshot
// gives its start without opening it, and one that started before the seed it names is not that seed's, its pid
// reused (#297, #583), as one is whose start or seed's start cannot be read. One a fresh read of the system's list no
// longer gives at its listed start has ended, its pid perhaps reused since the snapshot (#583 D2 A).
export function closedLinked(linked: Linked, members: number[], entries: ProcessEntry[], watch: ClosedReads): number[] {
  const { seeds, startOf } = seedStarts(linked, members, watch);
  const seedSet = new Set(seeds);
  const startedAfterSeed = ({ parentPid, started }: ProcessEntry) => {
    const parent = startOf(parentPid);
    return started !== undefined && typeof parent === 'bigint' && started >= parent;
  };
  return entries
    .filter(({ pid, parentPid }) => seedSet.has(parentPid) && !seedSet.has(pid) && !linked.has(pid))
    .filter((entry) => entry.pid !== watch.selfPid && watch.startOf(entry.pid) === 'closed' && startedAfterSeed(entry))
    .filter(({ pid, started }) => watch.systemStartOf(pid) === started)
    .map(({ pid }) => pid);
}

// What a Windows cleanup ends through its handles: each linked process gg holds that is still running.
export const linkedToEnd = (linked: Linked, exited: (pid: number) => boolean): number[] =>
  [...linked.values()].filter(({ pid, held }) => held && !exited(pid)).map(({ pid }) => pid);

// What a Windows cleanup could not confirm gone of what its watcher linked, once it has ended it: one still running,
// and one gg could not open, which it can neither end nor see end (ADR 0030 decision 3).
export function linkedSurvivors(linked: Linked, exited: (pid: number) => boolean): Survivor[] {
  return [...linked.values()]
    .filter(({ pid, held }) => !held || !exited(pid))
    .map(({ pid, created, commandLine, held }) => ({
      pid,
      created,
      commandLine,
      error: held
        ? 'not verified gone: it was still running once cleanup had ended it'
        : 'gg could not open it, so it is not verified gone',
    }));
}

// The same process: its start counted from the cleanup's own where both listings give one, else its start as listed.
const sameProcess = (known: ProcessRow, processRow: ProcessRow, since: number) =>
  known[0] === processRow[0] &&
  (known[5] === undefined || Number.isNaN(since) ? known[2] === processRow[2] : known[5] === since);

// The watcher's update from one listing: a seen pid no longer listed, or listed with another start, is forgotten and
// never a seed, since its pid may name another process by now (#531), and each new process linked to rootPid or a seen
// descendant is recorded with its start time, so it is still recognised after its parent exits and it is reparented.
export function observe(seen: Seen, rootPid: number, processes: ProcessRow[], selfPid: number) {
  const sinceSelf = sinceSelfIn(processes, selfPid);
  const listed = new Map(processes.map((processRow) => [processRow[0], processRow]));
  for (const [pid, known] of seen) {
    const processRow = listed.get(pid);
    if (!processRow || !sameProcess(known, processRow, sinceSelf(processRow))) seen.delete(pid);
  }
  growTree(new Set([rootPid, ...seen.keys()]), processes, selfPid, {
    onJoin: (processRow) => {
      const [pid, parentPid, started, pgid, commandLine] = processRow;
      const since = sinceSelf(processRow);
      seen.set(pid, Number.isNaN(since) ? processRow : [pid, parentPid, started, pgid, commandLine, since]);
    },
  });
}

// Linux lists a start as the boot time plus the start since boot, and the boot time can move a second between two
// listings, or more when the wall clock is stepped (#352). One listing reads one boot time for every row, so a start
// counted from the cleanup's own process's does not move. NaN where that row is missing or either start does not parse.
function sinceSelfIn(processes: ProcessRow[], selfPid: number) {
  const startOf = (processRow: ProcessRow | undefined) =>
    processRow ? Date.parse(`${processRow[2]} UTC`) / 1000 : Number.NaN;
  const selfStart = startOf(processes.find(([pid]) => pid === selfPid));
  return (processRow: ProcessRow) => startOf(processRow) - selfStart;
}

// A cleanup's plan from a listing taken with the group stopped: `seeds`, each seen descendant still listed with its
// start time, and whatever those have started. Never another process.
function planFrom(
  { seeds, rootPid }: { seeds: number[]; rootPid: number },
  seen: Seen,
  { processes, error }: Listing,
  selfPid: number,
): KillPlan {
  if (error) {
    // cannot tell what is alive: attempt the seeds, and name every other known descendant rather than claim success
    const survivors = [...seen.entries()]
      .filter(([pid]) => pid !== rootPid)
      .map(([, processRow]) => survivorOf(processRow, 'not verified gone: ' + error));
    return { kill: seeds, survivors };
  }
  const alive = new Set(seeds);
  const sinceSelf = sinceSelfIn(processes, selfPid);
  for (const processRow of processes) {
    const known = seen.get(processRow[0]);
    if (known && sameProcess(known, processRow, sinceSelf(processRow))) alive.add(processRow[0]);
  }
  growTree(alive, processes, selfPid);
  const listed = new Set(processes.map((processRow) => processRow[0]));
  // A listed pid with another start time is a new process under a reused pid, or ours after the boot time moved in a
  // listing with no row of the cleanup's own to count from: left alone, and not claimed gone.
  const survivors = processes
    .filter((processRow) => seen.has(processRow[0]) && !alive.has(processRow[0]))
    .map((processRow) => survivorOf(processRow, 'not verified gone: its pid now has another start time'));
  return { kill: [...alive].filter((pid) => listed.has(pid)), survivors };
}

// What a POSIX timeout kills: the plan from rootPid, the command still running.
export const killPlan = (rootPid: number, seen: Seen, listing: Listing, selfPid: number): KillPlan =>
  planFrom({ seeds: [rootPid], rootPid }, seen, listing, selfPid);

// What is killed of what a POSIX command left once it has exited. The command is left out: gg has reaped it, and its
// pid may name another process by now.
export const leftoverPlan = (rootPid: number, seen: Seen, listing: Listing, selfPid: number): KillPlan =>
  planFrom({ seeds: [], rootPid }, seen, listing, selfPid);

// A job's members still running once its command has exited. A member still exiting is in the job but no longer in
// the snapshot. windowsHide makes libuv start cmd.exe with CREATE_NO_WINDOW, so it gets a conhost.exe of its own, which
// ends just after cmd.exe does. That host is in the job, put there with cmd.exe when it started first (#564).
export function leftoverPids(members: number[], entries: ProcessEntry[], commandPid: number): number[] {
  const running = new Set(
    entries
      .filter((entry) => !(entry.parentPid === commandPid && entry.exe.toLowerCase() === 'conhost.exe'))
      .map((entry) => entry.pid),
  );
  return members.filter((pid) => running.has(pid));
}

// What a stage left running in the job its launcher holds: the job's members in the snapshot, less the launcher. A
// member not in the snapshot is still exiting. A console host ends with the last process attached to it, so it is never
// the leak: whatever keeps it alive is named, and a test's commands start hosts with any parent.
export function strayProcesses(members: number[], entries: ProcessEntry[], selfPid: number): ProcessEntry[] {
  const held = new Set(members);
  return entries.filter(({ pid, exe }) => held.has(pid) && pid !== selfPid && exe.toLowerCase() !== 'conhost.exe');
}
