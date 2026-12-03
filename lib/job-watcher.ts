import { setTimeout as wait } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import * as commandCleanup from './command-cleanup.ts';
import * as containment from './containment.ts';

// A Windows command's job, watched and cleaned up, for lib/process-tree.ts alone: each process its command starts
// outside the job, as Windows starts a packaged app's, linked to the job's members, held and adopted as it is linked;
// at cleanup the job terminated, and each linked process ended and confirmed gone, or named (ADR 0030 decision 3).

// Each process outside the job linked to its members, held and adopted as it is linked, keyed by pid. Every gapMs, each
// watcher over its own snapshot (#531's choices), taken on its own thread (snapshotThread), started at the first after
// one gap, so a command that ends sooner starts none. A process closed to gg is linked only once a fresh read of the
// system's list, the thread's next snapshot or a later one, or cleanup's last poll's, still gives it at its listed
// start (#583 D2 A). Its lifetime is its command's (#531 D1 A): stop answers once the thread has exited, after the
// snapshot in flight. Cleanup polls once more, on gg's thread, before it ends the job, since a process can start
// outside it after the last poll. onEscapee runs once, at the first process linked outside the job, before any is held
// (#532, ADR 0030 decisions 1 and 4); when it throws, each linked process is ended through its handle, never adopted
// (Q2 A).
export function watch(job: containment.Job, kernel32: containment.Kernel32, gapMs: number, onEscapee = () => {}) {
  const [linked, waiting] = [new Map() as commandCleanup.Linked, new Map<number, commandCleanup.ProcessEntry>()];
  let sighted = false;
  let fate: 'adopt' | 'end' = 'adopt';
  const sight = (pids: number[]) => {
    if (sighted || !pids.some((pid) => !linked.has(pid))) return;
    sighted = true;
    try {
      onEscapee();
    } catch {
      fate = 'end';
    }
  };
  // It links no closed process: each waits for confirm, a later read of the system's list. It throws when it cannot
  // read the job, or a process's open or start read proves neither that it is gone nor that it is closed to gg, which a
  // periodic poll leaves to the next and the last poll records (#588 Q1 A, D2 A).
  const link = (entries: commandCleanup.ProcessEntry[]) => {
    const starts = new Map<number, bigint | 'closed' | null>();
    const startOf = (pid: number) => {
      if (!starts.has(pid)) starts.set(pid, containment.startOf(kernel32, pid));
      return starts.get(pid) ?? null;
    };
    const outside = (pid: number) => job.outside(pid, starts.get(pid) as bigint); // one ended stays in the job (#564)
    // closedLinked's fresh read, here a collector: each candidate waits for confirm, so closedLinked links none
    const systemStartOf = (pid: number) =>
      void waiting.set(pid, entries.find((entry) => entry.pid === pid) as commandCleanup.ProcessEntry);
    const members = job.members();
    const watchReads = { selfPid: process.pid, startOf, systemStartOf, exited: job.exited };
    const toLink = commandCleanup.newlyLinked(linked, members, entries, watchReads).filter(outside);
    sight(toLink);
    for (const entry of entries) {
      // a linked pid gg could not open, or whose handle has signalled, is never held twice
      if (linked.has(entry.pid)) continue;
      // held only if it is still the process linked at this start
      const held = toLink.includes(entry.pid) ? job.hold(entry, starts.get(entry.pid) as bigint, fate) : null;
      if (held) linked.set(entry.pid, held);
    }
    // after the holds, so a closed child of a process this poll first held is a candidate, though none follows (#588)
    commandCleanup.closedLinked(linked, members, entries, watchReads);
  };
  // whether a closed process not linked since waits, so a process a later poll held needs no read (#583 D9 A)
  const waits = () => [...waiting.keys()].some((pid) => !linked.has(pid));
  const confirm = (fresh: () => Starts) => confirmWaiting(waiting, linked, sight, fresh());
  const steps: PollSteps = { link, waits, confirm };
  const cancel = new AbortController();
  const loop = periodicPolls(gapMs, cancel.signal, steps);
  const poll = () => lastPoll(kernel32, steps);
  return { linked, unconfirmed: false, poll, stop: () => (cancel.abort(), loop) };
}

// What a poll does with a snapshot: link what it gives, whether a closed process waits, and confirm what waits.
type PollSteps = {
  link: (entries: commandCleanup.ProcessEntry[]) => void;
  waits: () => boolean;
  confirm: (fresh: () => Starts) => void;
};

// Every gapMs, a poll over the snapshot thread's next snapshot, until signal aborts; the thread starts at the first.
async function periodicPolls(gapMs: number, signal: AbortSignal, { link, waits, confirm }: PollSteps) {
  let snapshots: ReturnType<typeof snapshotThread> | null = null;
  for (;;) {
    await wait(gapMs, undefined, { signal }).catch(() => {});
    if (signal.aborted) break;
    snapshots ??= snapshotThread();
    const entries = await snapshots.take().catch(() => null);
    if (!entries || signal.aborted) continue;
    try {
      link(entries);
    } catch {} // a job that cannot be read links nothing this time; the next poll reads it again
    if (!waits()) continue;
    // the fresh read is the thread's next snapshot; with none, what waits is read at the next poll
    const again = await snapshots.take().catch(() => null);
    if (again && !signal.aborted) confirm(() => startsIn(again));
  }
  await snapshots?.close();
}

// Each closed process a poll saw waits until a fresh read: the ones it gives at their listed start are linked, the rest
// have ended (#583 D2 A). The job is not read again, so a member that left it since drops none. Closed to gg: named at
// cleanup, never ended (#531 decision 1), by what was listed, not read by pid again.
function confirmWaiting(
  waiting: Map<number, commandCleanup.ProcessEntry>,
  linked: commandCleanup.Linked,
  sight: (pids: number[]) => void,
  system: Starts,
) {
  const closed = [...waiting.values()].filter(({ pid, started }) => !linked.has(pid) && system.get(pid) === started);
  waiting.clear();
  sight(closed.map(({ pid }) => pid));
  for (const { pid, parentPid } of closed)
    linked.set(pid, { pid, created: null, commandLine: null, parentPid, started: null, held: false });
}

// Each listed process's start, by pid, undefined where the list gives none.
type Starts = Map<number, bigint | undefined>;
const startsIn = (entries: commandCleanup.ProcessEntry[]): Starts =>
  new Map(entries.map(({ pid, started }) => [pid, started]));

// Cleanup's last poll, on gg's thread, with its fresh read there too, which settles each closed process this poll or
// an earlier one saw. That read failing, no closed process is named, since no read confirmed its start (#583 D2 A). Its
// snapshot, the job's members or an escapee's open or start read failing, an escapee started since the last periodic
// poll goes unseen, though a closed process seen before still gets its fresh read. It gives each failure, which cleanup
// records as a cleanup error, so cleanup is not confirmed while one may run (ADR 0030 decisions 3 and 4, #583 D3 A,
// #588 Q1 A and D2 A).
function lastPoll(kernel32: containment.Kernel32, { link, waits, confirm }: PollSteps) {
  const unread: string[] = [];
  try {
    link(containment.processes(kernel32));
  } catch (err) {
    unread.push(`could not look for escapees at the last poll: ${(err as Error).message}`);
  }
  if (!waits()) return unread;
  confirm(() => {
    try {
      return startsIn(containment.processes(kernel32));
    } catch (err) {
      unread.push(`could not confirm a closed process at its listed start: ${(err as Error).message}`);
      return new Map();
    }
  });
  return unread;
}

type Answer = { entries: commandCleanup.ProcessEntry[] } | { error: string };

// A thread that answers each take with a process snapshot (lib/snapshot-worker.ts), so a slow one blocks no timer or
// exit event on gg's thread (#531 D1 A). Unref'd, it never keeps gg running; once it fails, every take rejects.
function snapshotThread() {
  const worker = new Worker(new URL('./snapshot-worker.ts', import.meta.url));
  worker.unref();
  let pending: PromiseWithResolvers<commandCleanup.ProcessEntry[]> | null = null;
  let failed: Error | null = null;
  const fail = (err: Error) => {
    failed = err;
    pending?.reject(err);
  };
  worker.on('message', (answer: Answer) =>
    'entries' in answer ? pending?.resolve(answer.entries) : pending?.reject(new Error(answer.error)),
  );
  worker.on('error', fail);
  worker.on('exit', () => fail(new Error('the snapshot thread exited')));
  return {
    take: () => {
      if (failed) return Promise.reject(failed);
      pending = Promise.withResolvers();
      worker.postMessage(null);
      return pending.promise;
    },
    close: () => worker.terminate(),
  };
}

export type JobWatcher = ReturnType<typeof watch>;

// The watcher's last poll, the job terminated and waited on until it is empty, then each linked process gg holds ended
// and confirmed gone, or named, and the watcher's thread ended. A cleanup not confirmed keeps gg's handles, so
// kill-on-close takes what is left when gg exits, or when the Run closes them (closeJob).
export async function terminate(
  job: containment.Job,
  rootPid: number,
  kernel32: containment.Kernel32 | null,
  watcher: JobWatcher | null,
): Promise<commandCleanup.Cleanup> {
  const unread = watcher?.poll() ?? [];
  const cleanup = await emptyJob(job, rootPid, kernel32);
  if (unread.length && watcher) {
    cleanup.cleanupErrors.push(...unread);
    // a process its last poll could not see or confirm is an escapee, though not linked (#583 D5 A, #588 Q1 A)
    watcher.unconfirmed = true;
  }
  const linked = watcher?.linked ?? new Map();
  await job.endHeld(commandCleanup.linkedToEnd(linked, job.exited));
  const named = new Set(cleanup.survivors.map(({ pid }) => pid));
  const linkedSurvivors = commandCleanup.linkedSurvivors(linked, job.exited).filter(({ pid }) => !named.has(pid));
  cleanup.survivors.push(...linkedSurvivors);
  if (!cleanup.survivors.length && !cleanup.cleanupErrors.length) job.close();
  await watcher?.stop();
  return cleanup;
}

// The job terminated and waited on until it is empty.
async function emptyJob(
  job: containment.Job,
  rootPid: number,
  kernel32: containment.Kernel32 | null,
): Promise<commandCleanup.Cleanup> {
  let refused: string | undefined;
  try {
    job.terminate();
  } catch (err) {
    refused = (err as Error).message;
  }
  const cleanupErrors = refused ? [refused] : [];
  try {
    if (refused) {
      const survivors = job
        .members()
        .map((pid) => ({ ...containment.describe(kernel32, pid), error: `termination refused: ${refused}` }));
      return { survivors, cleanupErrors };
    }
    await job.emptied();
    return { survivors: [], cleanupErrors };
  } catch (err) {
    cleanupErrors.push(`could not verify the job is empty: ${(err as Error).message}`);
    return { survivors: [{ ...containment.describe(kernel32, rootPid), error: 'not verified gone' }], cleanupErrors };
  }
}

// The job's command exited: what it left running in the job is named, then the job is terminated. An unreadable job
// names nothing, and its termination says the rest.
export async function settle(
  job: containment.Job,
  rootPid: number,
  kernel32: containment.Kernel32 | null,
  watcher: JobWatcher | null,
): Promise<commandCleanup.Cleanup & { leftovers: commandCleanup.NamedProcess[] }> {
  let leftovers: commandCleanup.NamedProcess[] = [];
  try {
    leftovers = job.leftovers(rootPid).map((pid) => containment.describe(kernel32, pid));
  } catch {}
  return { ...(await terminate(job, rootPid, kernel32, watcher)), leftovers };
}
