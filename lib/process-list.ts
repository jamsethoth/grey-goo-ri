// The system's process list, for lib/containment.ts alone: each process's pid, parent pid, executable and start, read
// without opening any process.
import type * as commandCleanup from './command-cleanup.ts';
import type * as containment from './containment.ts';

const SNAPSHOT_PROCESSES = 0x2;
const PROCESS_ENTRY_SIZE = 568; // PROCESSENTRY32W: pid at byte 8, parent pid at 32, exe name (260 UTF-16 units) at 44
const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;
const SYSTEM_PROCESS_INFORMATION = 5; // entries chained by the offset at byte 0: start at 32, pid at 80, parent at 88
const STATUS_INFO_LENGTH_MISMATCH = 0xc000_0004;
const ERROR_NO_MORE_FILES = 18;

export function processes(kernel32: containment.Kernel32): commandCleanup.ProcessEntry[] {
  const snapshot = kernel32.CreateToolhelp32Snapshot(SNAPSHOT_PROCESSES, 0);
  if (BigInt.asUintN(64, snapshot) === INVALID_HANDLE)
    throw new Error(`CreateToolhelp32Snapshot: win32 error ${kernel32.GetLastError()}`);
  const entry = Buffer.alloc(PROCESS_ENTRY_SIZE);
  entry.writeUInt32LE(PROCESS_ENTRY_SIZE, 0);
  const found: commandCleanup.ProcessEntry[] = [];
  for (let more = kernel32.Process32FirstW(snapshot, entry); more; more = kernel32.Process32NextW(snapshot, entry)) {
    const exe = entry.toString('utf16le', 44, 44 + 520);
    found.push({ pid: entry.readUInt32LE(8), parentPid: entry.readUInt32LE(32), exe: exe.slice(0, exe.indexOf('\0')) });
  }
  const ended = kernel32.GetLastError();
  kernel32.CloseHandle(snapshot);
  // a list a failed read cut short is not the whole list, which the last poll would take it for (#588)
  if (ended !== ERROR_NO_MORE_FILES) throw new Error(`Process32FirstW/Process32NextW: win32 error ${ended}`);
  const starts = systemStarts(kernel32);
  // a start read with another parent pid is another process's, its pid reused between the two reads
  return found.map((listed) => {
    const system = starts.get(listed.pid);
    return system?.parentPid === listed.parentPid ? { ...listed, started: system.started } : listed;
  });
}

// Each kernel32's (one a thread) last room that fitted: the list's size changes little between snapshots.
const systemRooms = new WeakMap<containment.Kernel32, number>();

// Each process's start as a FILETIME and its parent pid, from the system's process list, which opens no process (#583).
export function systemStarts(kernel32: containment.Kernel32): Map<number, { parentPid: number; started: bigint }> {
  for (let room = systemRooms.get(kernel32) ?? 1 << 20, attempt = 0; attempt < 6; attempt++) {
    const [list, needed] = [Buffer.alloc(room), Buffer.alloc(4)];
    const status = kernel32.NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, list, room, needed) >>> 0;
    if (status === STATUS_INFO_LENGTH_MISMATCH) room = Math.max(2 * room, needed.readUInt32LE() + 65_536);
    else if (status !== 0) throw new Error(`NtQuerySystemInformation: status 0x${status.toString(16)}`);
    else {
      systemRooms.set(kernel32, room);
      const starts = new Map<number, { parentPid: number; started: bigint }>();
      for (let base = 0, next = 1; next; base += next) {
        next = list.readUInt32LE(base);
        const parentPid = Number(list.readBigUInt64LE(base + 88));
        starts.set(Number(list.readBigUInt64LE(base + 80)), { parentPid, started: list.readBigUInt64LE(base + 32) });
      }
      return starts;
    }
  }
  throw new Error('NtQuerySystemInformation: the process list kept growing past its room');
}
