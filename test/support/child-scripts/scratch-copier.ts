// Spawned by the scratch link cases: makes worktree's scratch directory at path over real git, in a process of its own,
// since a copy that never ends blocks the process it runs in.
// The test runner also loads this file with no arguments, where it does nothing.
import * as git from '../../../lib/git.ts';
import * as scratch from '../../../lib/scratch.ts';

const [worktree, path] = process.argv.slice(2);
if (worktree && path) await scratch.create({ git, worktree, path });
