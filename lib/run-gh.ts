// The gh a Run's Tickets share, for lib/run.ts alone.
import type * as admission from './admission.ts';
import * as cleanupHold from './cleanup-hold.ts';
import type * as config from './config.ts';
import * as flowModule from './flow.ts';
import type * as github from './github.ts';
import * as labels from './labels.ts';
import type * as run from './run.ts';

// A label update that adds a label first creates gg's State Labels, and the Await and Decide Labels a cleanup hold and
// any declared Flow can write, since a resumed Execution runs the Flow its record pins, once per Run, and again after a
// failed attempt.
export function labelEnsuring(
  gh: github.Gh,
  repo: admission.Repo,
  settings: config.Settings,
  flows: run.PinnedFlow[],
): github.Gh {
  const flowLabels = [
    labels.labelsFor(settings.labelPrefix).await(cleanupHold.AWAIT_VERTEX),
    ...new Set(flows.flatMap(({ flow }) => flowModule.approvalLabels(flow))),
  ];
  let ensuredLabels: Promise<void> | undefined;
  return {
    ...gh,
    setLabels: (issue, change, cwd, report) =>
      gh.setLabels(issue, change, cwd, {
        ...report,
        ...(change.add?.length && {
          ensureLabels: () =>
            (ensuredLabels ??= gh
              .ensureLabels(repo.mainRoot, { prefix: settings.labelPrefix, flowLabels })
              .catch((err) => {
                ensuredLabels = undefined;
                throw err;
              })),
        }),
      }),
  };
}
