// lib/git-temp-index.ts over real git: the removal of its temporary directory while another process is in it (#648).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as exec from '../../../lib/exec.ts';
import type * as gitModule from '../../../lib/git.ts';
import * as gitTempIndex from '../../../lib/git-temp-index.ts';
import * as caseTimeout from '../../support/case-timeout.ts';
import * as childScripts from '../../support/child-scripts.ts';
import * as gitShell from '../../support/git-shell.ts';
import * as processProbe from '../../support/process-probe.ts';
import * as tempDirectory from '../../support/temp-directory.ts';
import * as templateRepos from '../../support/template-repos.ts';

// Real git, with `beforeRemoval` given the temporary directory once its index's tree is written, the last git call
// before the removal.
function runnerWith(beforeRemoval: (directory: string) => Promise<void>): gitModule.Runner {
  const runGit: gitModule.Runner['runGit'] = (args, options) => exec.run('git', args, options);
  return {
    runGit,
    git: async (args, cwd, options = {}) => {
      const output = (await runGit(args, { ...options, cwd })).stdout.trim();
      const index = options.env?.GIT_INDEX_FILE;
      if (args[0] === 'write-tree' && index) await beforeRemoval(dirname(index));
      return output;
    },
    listPaths: () => Promise.reject(new Error('a fingerprint lists no paths')),
  };
}

// Starts a process whose working directory is `directory`, which Windows then refuses to remove. It ends as fs.rm makes
// its first retry timer, so after a removal that failed and before the next, or when the case ends. Whether a retry
// ended it. `onCaseEnd` is given the cleanup the case runs as it ends.
async function holdUntilRetry(directory: string, onCaseEnd: (cleanUp: () => void) => void) {
  const script = `console.log('started'); setTimeout(() => {}, ${childScripts.LIVES_MS})`;
  const holder = spawn(process.execPath, ['-e', script], { cwd: directory, stdio: ['ignore', 'pipe', 'inherit'] });
  const pid = holder.pid!;
  // A synchronous wait, so the retry cannot come before the process has gone. The case's timeout cannot end it either:
  // it gives up at that timeout instead.
  const end = () => {
    const deadline = Date.now() + caseTimeout.CASE_TIMEOUT_MS;
    processProbe.endProcess(pid);
    while (processProbe.alive(pid) && Date.now() < deadline)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  };
  let retried = false;
  const onTimer = createHook({
    init(_id, type) {
      if (type !== 'Timeout' || retried) return;
      retried = true;
      end();
    },
  });
  onCaseEnd(() => {
    onTimer.disable();
    end();
    rmSync(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  });
  processProbe.remember(pid);
  await once(holder.stdout, 'data');
  onTimer.enable();
  return () => retried;
}

test(
  'a snapshot whose temporary directory another process holds for a moment gives its result and leaves no directory',
  { skip: process.platform !== 'win32' && 'only Windows refuses to remove a directory a process is in' },
  async (t) => {
    let endHold = () => {};
    const root = tempDirectory.tempDirectory(t, 'gg-git-', undefined, () => endHold());
    const head = templateRepos.seedRepos(root);
    const mainRoot = join(root, 'main');
    const tree = gitShell.sh(mainRoot, 'rev-parse', 'HEAD^{tree}');
    let held = '';
    let retried = () => false;
    const runner = runnerWith(async (directory) => {
      held = directory;
      retried = await holdUntilRetry(directory, (cleanUp) => (endHold = cleanUp));
    });

    const [snapshot] = await Promise.allSettled([gitTempIndex.fingerprint(runner, mainRoot)]);

    assert.deepEqual(snapshot, { status: 'fulfilled', value: { head, index: tree, tree } });
    assert.equal(existsSync(held), false, `${held} is left`);
    assert.equal(retried(), true, 'the removal never met the held directory, so the case shows nothing');
  },
);
