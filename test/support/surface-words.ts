// The words an Integrity Violation's comment names each surface in (#670, #499 item 1), keyed by every surface a
// violation can carry, so a new surface fails the type check here until it has its words.
import type * as integrity from '../../lib/integrity.ts';

export const SURFACE_WORDS: Record<integrity.IntegrityViolation['surface'], string> = {
  head: "the branch's commit (HEAD)",
  index: 'the staged changes (the index)',
  tree: 'the files of a read-only worktree',
  protected: 'a Protected File',
  'committed tests': 'a committed test',
};
