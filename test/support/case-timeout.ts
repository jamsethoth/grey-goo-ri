// The one case timeout every timed case takes (docs/testing.md, Priority): sized for the load the suite must survive,
// normal-priority work on every core while the suite runs at the idle class, at about twice the slowest case measured
// there (433 s, #600).
export const CASE_TIMEOUT_MS = 900_000;
