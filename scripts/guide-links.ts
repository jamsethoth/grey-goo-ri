// The reading guide's links (#786), for the Flow's two Declared Commands: `list` prints each changed file's link into
// the PR's diff with the lines the diff shows, for the guide's writer; `check` reads the guide in the PR's body and
// fails on a link that names no place in the diff, or a changed file or test named with no link.

export const USAGE = 'usage: node scripts/guide-links.ts list|check';

// The lines the script prints and its exit code: 0 for the list, or a guide whose links hold; 1 for a guide with a
// fault, a line for each, or a failed read; 2 for a usage error.
export interface GuideLinksResult {
  code: number;
  lines: string[];
}

export function main(argv: string[], gh: (args: string[]) => Promise<string>): Promise<GuideLinksResult> {
  return Promise.resolve({ code: -1, lines: [`not built: ${argv.length} ${typeof gh}`] });
}
