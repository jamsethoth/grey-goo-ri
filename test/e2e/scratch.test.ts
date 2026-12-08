// A scratch Procedure's Visit on real git (ADR 0039): its copy is a git worktree of its own, so git in it never
// touches the Ticket's index, and a Visit a later Run resumes after gg's exit gets a fresh copy at the same path;
// and what the copy makes of each link a worktree may hold.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as git from '../../lib/git.ts';
import * as interpreter from '../../lib/interpreter.ts';
import * as scratch from '../../lib/scratch.ts';
import * as committingRepo from '../support/committing-repo.ts';
import { attemptsOf } from '../support/execution-reads.ts';
import * as gitShell from '../support/git-shell.ts';
import * as golden from '../support/golden.ts';
import * as interruptedCall from '../support/interrupted-call.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// red's tests-fail Procedure set to scratch, under a scratch root of the case's own; gives red's first Visit's path.
function scratchRed(t: TestContext, fixture: golden.GoldenFixture) {
  golden.configure(fixture, (configured) => {
    configured.procedures['tests-fail']!.scratch = true;
  });
  const scratchRoot = tempDirectory.tempDirectory(t, 'gg-scratch-root-');
  Object.assign(fixture.options, { scratchRoot });
  return scratch.pathOf(scratchRoot, fixture.executionRecord.execution, { vertex: 'red', visit: 1 });
}

// Runs `during` inside each red call, with the scratch path it was sent, before the Harness answers.
function duringRed(fixture: golden.GoldenFixture, during: (sent: string | null) => void) {
  const { run } = fixture.harness;
  fixture.harness.run = async (call, hooks) => {
    if (call.vertex === 'red') during(typeof call.scratch === 'string' ? call.scratch : null);
    return run(call, hooks);
  };
}

test("a git add in a Visit's copy stages in the copy's index and leaves the Ticket's alone", async (t) => {
  const fixture = await golden.fixture(t, { git: 'real', integrity: 'real' });
  const path = scratchRed(t, fixture);
  const staged: { sent: string | null; copy: string; ticket: string }[] = [];
  duringRed(fixture, (sent) => {
    if (sent === null) return void staged.push({ sent, copy: '', ticket: '' });
    writeFileSync(join(sent, 'probe.mjs'), 'export const probe = true;\n');
    gitShell.sh(sent, 'add', 'probe.mjs');
    const cached = (cwd: string) => gitShell.sh(cwd, 'diff', '--cached', '--name-only');
    staged.push({ sent, copy: cached(sent), ticket: cached(fixture.worktree) });
  });
  await interpreter.runExecution(fixture.options);

  assert.deepEqual(staged, [{ sent: path, copy: 'probe.mjs', ticket: '' }]);
  assert.equal(attemptsOf(fixture, 'red', 'red')[0]?.outcome, 'ok', 'no Integrity Violation');
  assert.equal(existsSync(path), false, 'the copy is gone after the Visit');
});

test('a resumed Interrupted Attempt gets a fresh copy at the same path', async (t) => {
  const fixture = await interruptedCall.interruptedFixture(t, { 1: 'job' });
  const path = scratchRed(t, fixture);
  const seen: { sent: string | null; leftover: boolean }[] = [];
  duringRed(fixture, (sent) => {
    seen.push({ sent, leftover: sent !== null && existsSync(join(sent, 'probe.mjs')) });
    if (sent !== null) writeFileSync(join(sent, 'probe.mjs'), 'written by an Attempt\n');
  });
  await interruptedCall.crashed(fixture);
  const leftByExit = existsSync(join(path, 'probe.mjs'));
  await interruptedCall.resumed(fixture);

  assert.deepEqual(seen, [
    { sent: path, leftover: false },
    { sent: path, leftover: false },
  ]);
  assert.ok(leftByExit, "gg's exit left the first copy, as a killed gg leaves it");
  assert.equal(existsSync(path), false, 'the copy is gone after the Visit');
});

// Ticket 7's worktree on real git, with an untracked file and an ignored installed package, and its copy's path, both
// under root.
function ticketRepo(t: TestContext) {
  const root = tempDirectory.tempDirectory(t, 'gg-scratch-links-');
  const mainRoot = committingRepo.committingRepo(t);
  writeFileSync(join(mainRoot, '.gitignore'), 'node_modules/\n');
  gitShell.sh(mainRoot, 'add', '-A');
  gitShell.sh(mainRoot, 'commit', '-q', '-m', 'init');
  const worktree = join(root, 'ticket-7');
  gitShell.sh(mainRoot, 'worktree', 'add', '-q', '-b', 'ticket/7-add', worktree);
  writeFileSync(join(worktree, 'notes.txt'), 'untracked\n');
  mkdirSync(join(worktree, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(worktree, 'node_modules', 'pkg', 'index.js'), 'ignored\n');
  return { root, worktree, path: scratch.pathOf(join(root, 'scratch'), '7.a1b2c3', { vertex: 'qa', visit: 1 }) };
}

const SCRATCH_COPIER = fileURLToPath(new URL('../support/child-scripts/scratch-copier.ts', import.meta.url));

// The copy of a worktree that holds links, made in a child process: a broken link rule can keep the copy from ending,
// and it is synchronous, so no case timeout fires in the process it runs in. Killed at 60 s, the child fails its case,
// whose temp directories then go (#615 D15 B). Each such case takes under 2 s on an idle machine.
function copyInChild(worktree: string, path: string) {
  const options = { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', windowsHide: true } as const;
  const child = spawnSync(process.execPath, [SCRATCH_COPIER, worktree, path], options);
  assert.equal(child.error, undefined, `the copy of ${worktree} ends within 60 s`);
  assert.equal(child.status, 0, child.stderr);
}

test('a link in the worktree is copied as its files, so removing the copy leaves its target', async (t) => {
  const repo = ticketRepo(t);
  const target = join(repo.root, 'outside');
  mkdirSync(target);
  writeFileSync(join(target, 'kept.txt'), 'kept\n');
  symlinkSync(target, join(repo.worktree, 'linked'), 'junction');
  copyInChild(repo.worktree, repo.path);

  assert.ok(existsSync(join(repo.path, 'linked', 'kept.txt')), 'the copy holds the linked files');
  assert.equal(lstatSync(join(repo.path, 'linked')).isSymbolicLink(), false, 'as a directory, not a link');
  await scratch.remove({ git, worktree: repo.worktree, path: repo.path, log: () => {} });
  assert.equal(readFileSync(join(target, 'kept.txt'), 'utf8'), 'kept\n', "the link's target is untouched");
});

test('a link with no target, or to a directory the copy entered on its way, is left out of the copy', (t) => {
  const repo = ticketRepo(t);
  const modules = join(repo.worktree, 'node_modules');
  const [gone, outside] = [join(repo.root, 'gone'), join(repo.root, 'outside-cycle')];
  mkdirSync(gone);
  symlinkSync(gone, join(modules, 'dead'), 'junction');
  rmSync(gone, { recursive: true });
  mkdirSync(outside);
  symlinkSync(modules, join(outside, 'back'), 'junction');
  const dotted = join(repo.root, 'b', '..c');
  mkdirSync(dotted, { recursive: true });
  symlinkSync(join(repo.root, 'b'), join(dotted, 'd'), 'junction');
  for (const [link, target] of [
    ['x', dotted],
    ['self', repo.worktree],
    ['loop', modules],
    ['out', outside],
    ['alias', join(modules, 'pkg')],
  ])
    symlinkSync(target, join(modules, link), 'junction');

  copyInChild(repo.worktree, repo.path);

  // Each row: a link's path in the copy, and whether the copy holds it.
  const rows: [string, boolean][] = [
    ['dead', false], // no target
    ['self', false], // the worktree
    ['loop', false], // the directory holding it
    ['out/back', false], // a directory the copy entered, through one outside the worktree
    ['x/d', false], // a directory the copy entered, whose name starts with two dots
    ['out', true], // the outside directory itself, no cycle
    ['alias/index.js', true], // a sibling, kept as its files
    ['pkg/index.js', true],
  ];
  for (const [link, held] of rows) assert.equal(existsSync(join(repo.path, 'node_modules', link)), held, link);
});

test('a link that leads to the scratch root is copied without it', (t) => {
  const repo = ticketRepo(t);
  const home = join(repo.root, 'home');
  const scratchRoot = join(home, 'scratch');
  const otherVisit = scratch.pathOf(scratchRoot, '8.d4e5f6', { vertex: 'qa', visit: 1 });
  mkdirSync(otherVisit, { recursive: true });
  writeFileSync(join(home, 'kept.txt'), 'kept\n');
  writeFileSync(join(otherVisit, 'probe.mjs'), 'export const probe = true;\n');
  symlinkSync(home, join(repo.worktree, 'to-home'), 'junction');
  symlinkSync(scratchRoot, join(repo.worktree, 'to-scratch-root'), 'junction');
  symlinkSync(otherVisit, join(repo.worktree, 'to-other-visit'), 'junction');
  const path = scratch.pathOf(scratchRoot, '7.a1b2c3', { vertex: 'qa', visit: 1 });

  copyInChild(repo.worktree, path);

  const held = (file: string) => existsSync(join(path, file));
  assert.equal(held('to-home/kept.txt'), true, "the link's other files are copied");
  assert.equal(held('to-home/scratch'), false, 'the scratch root below a link is left out');
  assert.equal(held('to-scratch-root'), false, 'a link to the scratch root is left out');
  assert.equal(held('to-other-visit'), false, "a link to another Visit's scratch directory is left out");
});

test('a worktree whose own path is a link is copied as its files', (t) => {
  const repo = ticketRepo(t);
  const linked = join(repo.root, 'linked-ticket-7');
  symlinkSync(repo.worktree, linked, 'junction');
  symlinkSync(join(repo.worktree, 'node_modules', 'pkg'), join(repo.worktree, 'alias'), 'junction');

  copyInChild(linked, repo.path);

  for (const file of ['notes.txt', 'node_modules/pkg/index.js', 'alias/index.js'])
    assert.ok(existsSync(join(repo.path, file)), `the copy holds ${file}`);
  assert.notEqual(
    readFileSync(join(repo.path, '.git'), 'utf8'),
    readFileSync(join(repo.worktree, '.git'), 'utf8'),
    "the copy's .git file is not the worktree's",
  );
});
