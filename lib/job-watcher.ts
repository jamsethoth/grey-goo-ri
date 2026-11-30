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
// system's list, the thread's next snapshot, still gives it at its listed start (#583 D2 A). Its lifetime is its
// command's (#531 D1 A): stop answers once the thread has exited, after the snapshot in flight. Cleanup polls once
// more, on gg's thread, before it ends the job, since a process can start outside it after the last poll. onEscapee
// runs once, at the first process linked outside the job, before any is held (#532, ADR 0030 decisions 1 and 4); when
// it throws, each linked process is ended through its handle, never adopted (Q2 A).
export function watch(job: containment.Job, kernel32: containment.Kernel32, gapMs: number, onEscapee = () => {}) {
  const linked: commandCleanup.Linked = new Map();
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
  // Without fresh, a later read of the system's list, it links no closed process and gives whether one waits on it.
  const link = (entries: commandCleanup.ProcessEntry[], fresh?: () => Starts) => {
    const starts = new Map<number, bigint | 'closed' | null>();
    const startOf = (pid: number) => {
      if (!starts.has(pid)) starts.set(pid, containment.startOf(kernel32, pid));
      return starts.get(pid) ?? null;
    };
    let [waits, system] = [false, undefined as Starts | undefined];
    const systemStartOf = (pid: number) => (fresh ? (system ??= fresh()).get(pid) : void (waits = true));
    try {
      const members = job.members();
      const watchReads = { selfPid: process.pid, startOf, systemStartOf, exited: job.exited };
      const toLink = commandCleanup.newlyLinked(linked, members, entries, watchReads);
      const closed = commandCleanup.closedLinked(linked, members, entries, watchReads);
      sight([...toLink, ...closed]);
      for (const entry of entries) {
        const { pid, parentPid } = entry;
        // a linked pid gg could not open, or whose handle has signalled, is never held twice
        if (linked.has(pid)) continue;
        // closed to gg: named at cleanup, never ended (#531 decision 1), by what was listed, not read by pid again
        if (closed.includes(pid))
          linked.set(pid, { pid, created: null, commandLine: null, parentPid, started: null, held: false });
        // held only if it is still the process linked at this start
        const held = toLink.includes(pid) ? job.hold(entry, starts.get(pid) as bigint, fate) : null;
        if (held) linked.set(pid, held);
      }
    } catch {} // a job that cannot be read links nothing this time; the job's termination says the rest
    return waits;
  };
  const cancel = new AbortController();
  const loop = (async () => {
    let snapshots: ReturnType<typeof snapshotThread> | null = null;
    for (;;) {
      await wait(gapMs, undefined, { signal: cancel.signal }).catch(() => {});
      if (cancel.signal.aborted) break;
      snapshots ??= snapshotThread();
      const entries = await snapshots.take().catch(() => null);
      if (!entries || cancel.signal.aborted || !link(entries)) continue;
      // the fresh read is the thread's next snapshot; with none, the next poll tries again
      const again = await snapshots.take().catch(() => null);
      if (again && !cancel.signal.aborted) link(entries, () => startsIn(again));
    }
    await snapshots?.close();
  })();
  return { linked, unconfirmed: false, poll: () => lastPoll(kernel32, link), stop: () => (cancel.abort(), loop) };
}

// Each listed process's start, by pid, undefined where the list gives none.
type Starts = Map<number, bigint | undefined>;
const startsIn = (entries: commandCleanup.ProcessEntry[]): Starts =>
  new Map(entries.map(({ pid, started }) => [pid, started]));

// Cleanup's last poll, on gg's thread, with its fresh read there too. That read failing, no closed process is named,
// since no read confirmed its start (#583 D2 A); it gives the failure, which cleanup records as a cleanup error, so
// cleanup is not confirmed while one may run (ADR 0030 decisions 3 and 4, #583 D3 A).
function lastPoll(
  kernel32: containment.Kernel32,
  link: (entries: commandCleanup.ProcessEntry[], fresh?: () => Starts) => boolean,
) {
  let entries: commandCleanup.ProcessEntry[];
  try {
    entries = containment.processes(kernel32);
  } catch {
    return; // a snapshot that cannot be read links nothing; the job's termination says the rest
  }
  if (!link(entries)) return;
  let unread: string | undefined;
  link(entries, () => {
    try {
      return startsIn(containment.processes(kernel32));
    } catch (err) {
      unread = `could not confirm a closed process at its listed start: ${(err as Error).message}`;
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
  const unread = watcher?.poll();
  const cleanup = await emptyJob(job, rootPid, kernel32);
  if (unread && watcher) {
    cleanup.cleanupErrors.push(unread);
    // a closed process its last poll saw and could not confirm is an escapee, though not linked (#583 D5 A)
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
