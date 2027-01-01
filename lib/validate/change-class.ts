// A change-class Check's own keys checked, for lib/validate/actions.ts alone: its classes and its `otherwise` (#785).
// references.ts types its `since`.

import * as referencePaths from '../reference-paths.ts';
import * as settings from '../settings.ts';
import * as report from './report.ts';

export function checkChangeClass(
  problems: report.Report,
  { classes, otherwise }: Record<string, unknown>,
  location: string,
) {
  const names = classNames(problems, classes, location);
  if (otherwise === undefined) {
    const message = 'a change-class Check must name in otherwise the class of a path that no class takes';
    report.error(problems, location, 'required-key-missing', message, { key: 'otherwise' });
  } else if (!report.isReported(names) && !names.includes(otherwise)) {
    const message = `otherwise ${JSON.stringify(otherwise)} is not one of the classes: ${names.join(', ')}`;
    report.error(problems, location, 'undeclared-class', message, { class: otherwise });
  }
}

// The classes' names, or Reported when one is unknown, so `otherwise` waits on the list that would hold it.
function classNames(problems: report.Report, classes: unknown, location: string): unknown[] | report.Reported {
  if (!Array.isArray(classes)) {
    const message = 'classes must be a list of classes, lightest first';
    return report.errorOf(problems, location, report.absentOr(classes, 'classes', 'not-a-list', message));
  }
  if (!classes.length) return report.error(problems, location, 'empty-list', 'classes must hold at least one class');
  const names: (string | report.Reported)[] = [];
  classes.forEach((declared, index) => names.push(className(problems, declared, { index, names, location })));
  return names.find(report.isReported) ?? names;
}

// One class checked: its name, or Reported when that was refused.
function className(
  problems: report.Report,
  declared: unknown,
  { index, names, location }: { index: number; names: unknown[]; location: string },
): string | report.Reported {
  const place = `classes[${index}]`;
  if (!referencePaths.isRecord(declared))
    return report.error(problems, location, 'not-an-object', `${place} must be an object of name, paths`);
  const { name } = declared;
  report.unknownKeys(problems, declared, ['name', 'paths'], location);
  checkPaths(problems, declared.paths, { place, location });
  if (name === undefined)
    return report.error(problems, location, 'required-key-missing', `${place} must have a name`, { key: 'name' });
  if (names.includes(name)) {
    const message = `class name ${JSON.stringify(name)} is repeated`;
    report.error(problems, location, 'repeated-class-name', message, { name: name as string });
  }
  return report.checkedName(problems, location, name, { what: 'class name', carried: false });
}

function checkPaths(problems: report.Report, paths: unknown, { place, location }: { place: string; location: string }) {
  if (!Array.isArray(paths)) {
    const message = `${place} must list the globs of its paths, none for a class only otherwise gives`;
    report.errorOf(problems, location, report.absentOr(paths, 'paths', 'not-a-list', message));
    return;
  }
  for (const glob of paths as unknown[])
    if (!settings.isGlob(glob)) {
      const message = `${place}: ${JSON.stringify(glob)} ${settings.GLOB_RULE}`;
      report.error(problems, location, 'invalid-glob', message, { glob });
    }
}
