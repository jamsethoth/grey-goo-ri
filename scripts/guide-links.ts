// The reading guide's links (#786), for the Flow's `guide-links` Declared Command: `list` prints one Markdown reference
// line for each changed file. The PR's body carries those lines, so GitHub makes each [`path`] in it a link to that
// file in the PR's diff.
import { createHash } from 'node:crypto';
import * as exec from '../lib/exec.ts';
import * as ghAnswer from '../lib/gh-answer.ts';

export const USAGE = 'usage: node scripts/guide-links.ts list';

// The lines the script prints and its exit code: 0 for the list, 1 for a failed read, 2 for a usage error.
export interface GuideLinksResult {
  code: number;
  lines: string[];
}

async function list(gh: (args: string[]) => Promise<string>): Promise<string[]> {
  const view = ['pr', 'view', '--json', 'url,number'];
  const field = ghAnswer.fields(ghAnswer.answered(JSON.parse(await gh(view)), view));
  const [url, number] = [ghAnswer.text(field('url')), ghAnswer.count(field('number'))];
  // Not `gh pr diff --name-only`, which gives a path as git quotes it and cuts one that holds ` b/`.
  const files = ['api', '--paginate', '--slurp', `repos/{owner}/{repo}/pulls/${number}/files?per_page=100`];
  const paths = ghAnswer
    .pagedItems(ghAnswer.answered(JSON.parse(await gh(files)), files))
    .map((file) => ghAnswer.text(ghAnswer.fields(file)('filename')));
  return (
    paths
      // A reference's name cannot hold a bracket: Markdown would read its line, and each one below it, as text.
      .filter((path) => !/[[\]]/.test(path))
      // GitHub's anchor for a file of a diff is the SHA-256 of its path.
      .map((path) => `[\`${path}\`]: ${url}/files#diff-${createHash('sha256').update(path).digest('hex')}`)
  );
}

export async function main(argv: string[], gh: (args: string[]) => Promise<string>): Promise<GuideLinksResult> {
  if (argv[0] !== 'list') return { code: 2, lines: [USAGE] };
  try {
    return { code: 0, lines: await list(gh) };
  } catch (err) {
    return { code: 1, lines: [`failed: ${(err as Error).message.split('\n')[0]}`] };
  }
}

if (import.meta.main) {
  const gh = async (args: string[]) => (await exec.run('gh', args, { cwd: process.cwd(), timeoutMs: 60_000 })).stdout;
  const { code, lines } = await main(process.argv.slice(2), gh);
  for (const line of lines) console.log(line);
  process.exitCode = code;
}
