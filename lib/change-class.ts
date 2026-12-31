// The `change-class` Check's rule (#785), for lib/check-action.ts alone: which of the declared classes a change is in.
import * as checks from './checks.ts';

// A class of change: its name, and the globs of the paths it takes, none for one only `otherwise` gives.
export interface PathClass {
  name: string;
  paths: string[];
}
// The Check's own keys: the classes, lightest first, and the name of the one a path that none matches is in.
export interface ChangeClass {
  classes: PathClass[];
  otherwise: string;
}

// The heaviest class of `paths`, each in the heaviest that takes it. A change of no path is in the lightest.
export function classOf({ classes, otherwise }: ChangeClass, paths: string[]): string {
  // Class globs are read as testPaths are (settings.isGlob), so the one matcher serves both.
  const matchers = classes.map((declared) => checks.testPathMatcher(declared.paths));
  const found = new Set(
    paths.map((path) => {
      const heaviest = matchers.findLastIndex((matches) => matches(path));
      return heaviest < 0 ? otherwise : classes[heaviest]!.name;
    }),
  );
  return (classes.findLast(({ name }) => found.has(name)) ?? classes[0]!).name;
}
