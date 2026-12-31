// The `change-class` Check's rule (#785), for lib/check-action.ts alone: which of the declared classes a change is in.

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

// Stub (#785): the class of a change to `paths`.
export function classOf({ otherwise }: ChangeClass, paths: string[]): string {
  return `${otherwise}: ${paths.length}`;
}
