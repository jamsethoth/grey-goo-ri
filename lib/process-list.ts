// The system's process list, for lib/containment.ts alone: each process's pid, parent pid, executable and start, read
// without opening any process.
import type * as commandCleanup from './command-cleanup.ts';
import type * as containment from './containment.ts';

// Entries chained by the offset at byte 0: start at 32, name's length in bytes at 56 and its address at 64, pid at 80,
// parent pid at 88.
const SYSTEM_PROCESS_INFORMATION = 5;
const STATUS_INFO_LENGTH_MISMATCH = 0xc000_0004;

// Each kernel32's (one a thread) last room that fitted: the list's size changes little between snapshots.
const systemRooms = new WeakMap<containment.Kernel32, number>();

// The whole list, from one call that returns its own status, so a list it could not read throws and never passes for a
// shorter one, as the last poll would take it (#588, #638).
export function processes(kernel32: containment.Kernel32): Required<commandCleanup.ProcessEntry>[] {
  for (let room = systemRooms.get(kernel32) ?? 1 << 20, attempt = 0; attempt < 6; attempt++) {
    const [list, needed] = [Buffer.alloc(room), Buffer.alloc(4)];
    const status = kernel32.NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, list, room, needed) >>> 0;
    if (status === STATUS_INFO_LENGTH_MISMATCH) room = Math.max(2 * room, needed.readUInt32LE() + 65_536);
    else if (status !== 0) throw new Error(`NtQuerySystemInformation: status 0x${status.toString(16)}`);
    else {
      systemRooms.set(kernel32, room);
      return entriesIn(list, kernel32.getRawPointer(list));
    }
  }
  throw new Error('NtQuerySystemInformation: the process list kept growing past its room');
}

// The entries of a list Windows filled at address, inside which each name's own address lies.
function entriesIn(list: Buffer, address: bigint): Required<commandCleanup.ProcessEntry>[] {
  const entries: Required<commandCleanup.ProcessEntry>[] = [];
  for (let base = 0, next = 1; next; base += next) {
    next = list.readUInt32LE(base);
    const nameLength = list.readUInt16LE(base + 56); // 0 for pid 0, whose name has no address
    const name = nameLength ? Number(list.readBigUInt64LE(base + 64) - address) : 0;
    entries.push({
      pid: Number(list.readBigUInt64LE(base + 80)),
      parentPid: Number(list.readBigUInt64LE(base + 88)),
      exe: list.toString('utf16le', name, name + nameLength),
      started: list.readBigUInt64LE(base + 32),
    });
  }
  return entries;
}
