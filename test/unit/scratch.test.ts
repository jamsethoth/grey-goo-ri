import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';
import * as locks from '../../lib/locks.ts';
import * as paths from '../../lib/paths.ts';
import type * as runContext from '../../lib/run-context.ts';
import * as scratch from '../../lib/scratch.ts';
import * as fakeGit from '../support/fake-git.ts';
import * as tempDirectory from '../support/temp-directory.ts';

// Ticket 7's worktree in the fake git, one commit past main, with an uncommitted change, an untracked file and an
// ignored installed package; and the scratch root beside it.
async function ticketRepo(t: TestContext) {
  const root = tempDirectory.tempDirectory(t, 'gg-scratch-');
  const fake = fakeGit.fakeGit();
  const files = { '.gitignore': 'node_modules/\n', 'lib/add.mjs': 'export const add = () => 0;\n' };
  const { mainRoot, commonDir } = fake.init(root, { files });
  const worktree = join(root, 'wt', 'ticket-7');
  await fake.git.ensureWorktree({ mainRoot, path: worktree, branch: 'ticket/7-add', base: 'main' });
  writeFileSync(join(worktree, 'lib', 'add.mjs'), 'export const add = (a, b) => a + b;\n');
  fake.commit(worktree, 'feat: add');
  writeFileSync(join(worktree, 'lib', 'add.mjs'), 'export const add = (a, b) => b + a;\n');
  writeFileSync(join(worktree, 'notes.txt'), 'untracked\n');
  mkdirSync(join(worktree, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(worktree, 'node_modules', 'pkg', 'index.js'), 'ignored\n');
  const scratchRoot = join(root, 'scratch');
  return { root, mainRoot, commonDir, worktree, git: fake.git, scratchRoot };
}
type TicketRepo = Awaited<ReturnType<typeof ticketRepo>>;

const scratchOf = ({ scratchRoot }: TicketRepo, execution = '7.a1b2c3') =>
  scratch.pathOf(scratchRoot, execution, { vertex: 'qa', visit: 1 });
const listed = async ({ git, mainRoot }: TicketRepo) =>
  (await git.detachedWorktrees(mainRoot)).map((path) => paths.pathKey(path));
const quiet = () => {};

test("a Visit's scratch directory is named for its Execution and Visit, under the scratch root", () => {
  const root = join('home', 'scratch');
  assert.equal(scratch.pathOf(root, '7.a1b2c3', { vertex: 'qa', visit: 2 }), join(root, '7.a1b2c3.qa.2'));
});

test('the copy holds every worktree file, uncommitted, untracked and ignored, but not its .git file', async (t) => {
  const repo = await ticketRepo(t);
  const path = scratchOf(repo);
  await scratch.create({ git: repo.git, worktree: repo.worktree, path });

  for (const file of ['.gitignore', 'lib/add.mjs', 'notes.txt', 'node_modules/pkg/index.js']) {
    assert.ok(existsSync(join(path, file)), `the copy holds ${file}`);
    assert.equal(readFileSync(join(path, file), 'utf8'), readFileSync(join(repo.worktree, file), 'utf8'), file);
  }
  assert.ok(existsSync(join(path, '.git')), 'the copy has a .git file of its own');
  assert.notEqual(
    readFileSync(join(path, '.git'), 'utf8'),
    readFileSync(join(repo.worktree, '.git'), 'utf8'),
    "the copy's .git file is not the worktree's",
  );
});

test("the copy is a git worktree of its own, detached at the worktree's HEAD, HEAD's tree its index", async (t) => {
  const repo = await ticketRepo(t);
  const { git, worktree } = repo;
  const path = scratchOf(repo);
  await scratch.create({ git, worktree, path });

  assert.deepEqual(await listed(repo), [paths.pathKey(path)], 'git lists the copy as a detached worktree');
  assert.equal(await git.headSha(path), await git.headSha(worktree));
  assert.equal(await git.currentBranch(path), null, 'on no branch');
  assert.equal(await git.writeTree(path), await git.treeOf(worktree), "HEAD's tree, not the copied files'");
});

test('a link in the worktree is copied as its files, so removing the copy leaves its target', async (t) => {
  const repo = await ticketRepo(t);
  const target = join(repo.root, 'outside');
  mkdirSync(target);
  writeFileSync(join(target, 'kept.txt'), 'kept\n');
  symlinkSync(target, join(repo.worktree, 'linked'), 'junction');
  const path = scratchOf(repo);
  await scratch.create({ git: repo.git, worktree: repo.worktree, path });

  assert.ok(existsSync(join(path, 'linked', 'kept.txt')), 'the copy holds the linked files');
  assert.equal(lstatSync(join(path, 'linked')).isSymbolicLink(), false, 'as a directory, not a link');
  await scratch.remove({ git: repo.git, worktree: repo.worktree, path, log: quiet });
  assert.equal(readFileSync(join(target, 'kept.txt'), 'utf8'), 'kept\n', "the link's target is untouched");
});

test('a link with no target, or to a directory the copy entered on its way, is left out of the copy', async (t) => {
  const repo = await ticketRepo(t);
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
  const path = scratchOf(repo);

  await scratch.create({ git: repo.git, worktree: repo.worktree, path });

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
  for (const [link, held] of rows) assert.equal(existsSync(join(path, 'node_modules', link)), held, link);
});

test('a worktree whose own path is a link is copied as its files', async (t) => {
  const repo = await ticketRepo(t);
  const linked = join(repo.root, 'linked-ticket-7');
  symlinkSync(repo.worktree, linked, 'junction');
  symlinkSync(join(repo.worktree, 'node_modules', 'pkg'), join(repo.worktree, 'alias'), 'junction');
  const path = scratchOf(repo);

  await scratch.create({ git: repo.git, worktree: linked, path });

  for (const file of ['notes.txt', 'node_modules/pkg/index.js', 'alias/index.js'])
    assert.ok(existsSync(join(path, file)), `the copy holds ${file}`);
  assert.notEqual(
    readFileSync(join(path, '.git'), 'utf8'),
    readFileSync(join(repo.worktree, '.git'), 'utf8'),
    "the copy's .git file is not the worktree's",
  );
});

test('a directory is held by a link target when it is the target or below it, and never on another drive', () => {
  const root = paths.pathKey(parse(process.cwd()).root);
  const key = (...parts: string[]) => paths.pathKey(join(root, ...parts));
  const rows: [string, string, string, boolean][] = [
    ['the target itself', key('b'), key('b'), true],
    ['below it', key('b'), key('b', 'a'), true],
    ['below it, named with two dots', key('b'), key('b', '..c'), true],
    ['the filesystem root holds every path', root, key('b', 'a'), true],
    ['a sibling', key('b'), key('bc'), false],
    ['its parent', key('b', 'a'), key('b'), false],
  ];
  if (process.platform === 'win32') rows.push(['another drive', 'q:\\b', key('b'), false]);
  for (const [name, target, directory, held] of rows) assert.equal(scratch.holds(target, directory), held, name);
});

test('removal deletes the copy and prunes its git worktree entry', async (t) => {
  const repo = await ticketRepo(t);
  const path = scratchOf(repo);
  await scratch.create({ git: repo.git, worktree: repo.worktree, path });
  assert.ok(existsSync(path), 'the copy was made');
  const logged: string[] = [];

  await scratch.remove({ git: repo.git, worktree: repo.worktree, path, log: (line) => logged.push(line) });

  assert.equal(existsSync(path), false);
  assert.deepEqual(await listed(repo), [], 'no entry is left');
  assert.deepEqual(logged, [], 'and nothing is warned');
});

test('a removal that fails warns with the path, never throws, and leaves the entry for the next Run', async (t) => {
  const repo = await ticketRepo(t);
  const path = scratchOf(repo);
  await scratch.create({ git: repo.git, worktree: repo.worktree, path });
  const logged: string[] = [];
  const busy = () => {
    throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${path}'`), { code: 'EBUSY' });
  };

  await scratch.remove({ git: repo.git, worktree: repo.worktree, path, log: (line) => logged.push(line), rm: busy });

  assert.equal(logged.length, 1, 'one warning');
  assert.ok(logged[0]!.includes(path), `the warning names ${path}: ${logged[0]}`);
  assert.ok(
    logged[0]!.endsWith('remove it by hand once nothing holds it'),
    `it asks for a removal by hand: ${logged[0]}`,
  );
  assert.deepEqual(await listed(repo), [paths.pathKey(path)], 'the entry the next sweep finds');
});

// ADR 0039 point 3: a copy that fails after its git worktree is made is removed like any other ending.
test("a Visit's copy that fails after its git worktree is made is removed with its entry", async (t) => {
  const repo = await ticketRepo(t);
  const git = {
    ...repo.git,
    addDetachedWorktree: async (worktree: string, path: string) => {
      await repo.git.addDetachedWorktree(worktree, path);
      writeFileSync(join(path, 'lib'), 'a file where the copy needs a directory');
    },
  };
  const scratchVisit = {
    scratchRoot: repo.scratchRoot,
    flow: { procedures: new Map([['qa', { scratch: true }]]) },
    record: {
      execution: '7.a1b2c3',
      worktree: repo.worktree,
      configurationSnapshot: { procedure: { name: 'qa' }, vertex: 'qa', visit: 1 },
    },
    git,
    log: quiet,
  } as unknown as runContext.RunContext;
  let ran = false;

  await assert.rejects(
    scratch.during(scratchVisit, () => {
      ran = true;
      return Promise.resolve();
    }),
  );

  assert.equal(ran, false, 'the work never starts');
  assert.equal(existsSync(scratchOf(repo)), false, 'the half-made copy is gone');
  assert.deepEqual(await listed(repo), [], 'and its entry');
});

test("a Run's sweep removes every leftover scratch directory but one whose Ticket a live Run holds", async (t) => {
  const repo = await ticketRepo(t);
  const { git, worktree, mainRoot, commonDir, scratchRoot } = repo;
  const live = scratchOf(repo, '7.a1b2c3');
  const left = scratchOf(repo, '8.d4e5f6');
  const elsewhere = join(repo.root, 'detached-by-hand');
  for (const path of [live, left]) await scratch.create({ git, worktree, path });
  await git.addDetachedWorktree(worktree, elsewhere);
  assert.ok(existsSync(left), 'the leftover was made');
  const ticketLocks = locks.createLocks();
  const held = await ticketLocks.tryAcquire(commonDir, 'ticket-7');
  assert.ok(held, "ticket 7's lock is held");

  // Released before the temp directory's after hook, since Windows will not remove a lock's open database file.
  try {
    await scratch.sweep({ git, mainRoot, root: scratchRoot, commonDir, locks: ticketLocks, log: quiet });
  } finally {
    await ticketLocks.release(held);
  }

  assert.equal(existsSync(left), false, "ticket 8's leftover is removed");
  assert.ok(existsSync(live), "ticket 7's directory stays: its Run may be using it");
  assert.deepEqual(
    (await listed(repo)).sort(),
    [paths.pathKey(live), paths.pathKey(elsewhere)].sort(),
    'a detached worktree outside the scratch root is not a leftover',
  );
});
