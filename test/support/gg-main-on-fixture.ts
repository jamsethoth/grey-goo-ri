// bin/gg.ts's own main over the `gg run` fixture's repository, GitHub and Harness, for the helper processes that run
// gg on it: the fixture's configuration goes on disk, where gg reads it, and GG_HOME names the user's.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as gg from '../../bin/gg.ts';
import type * as runFixture from './run-fixture.ts';

export function ggMain(fixture: runFixture.RunFixture) {
  const { repository, user, repositoryFile, userFile, files } = fixture.options.config;
  const named = Object.entries(files.repository as Record<string, { bytes: string }>);
  const written = [
    [repositoryFile, JSON.stringify(repository)],
    [userFile, JSON.stringify(user)],
    ...named.map(([name, { bytes }]) => [join(dirname(repositoryFile), name), bytes]),
  ] as [string, string][];
  for (const [path, text] of written) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  process.env.GG_HOME = dirname(userFile);
  return (args: string[]) =>
    gg.main([...args, '--repo', fixture.mainRoot], fixture.options.deps.gh!, {
      fake: fixture.harness as unknown as Record<string, unknown>,
    });
}
