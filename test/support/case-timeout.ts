// The one case timeout every timed case takes (docs/testing.md, Priority): the load the suite must survive,
// normal-priority work on up to three quarters of the cores while the suite runs at the idle class, leaves it a wide
// margin, and it stays under Windows CI's 30-minute suite job, so CI names a hung case (#600).
export const CASE_TIMEOUT_MS = 900_000;
