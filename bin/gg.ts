#!/usr/bin/env node
import { accessSync, constants, statSync } from 'node:fs';
import { resolve } from 'node:path';
import * as clock from '../lib/clock.ts';
import * as config from '../lib/config.ts';
import * as containment from '../lib/containment.ts';
import * as doctor from '../lib/doctor.ts';
import * as exec from '../lib/exec.ts';
import * as git from '../lib/git.ts';
import * as github from '../lib/github.ts';
import * as interpreter from '../lib/interpreter.ts';
import * as locks from '../lib/locks.ts';
import * as options from '../lib/options.ts';
import * as record from '../lib/record.ts';
import * as run from '../lib/run.ts';
import * as settingsModule from '../lib/settings.ts';
import * as stateDatabase from '../lib/state-database/index.ts';
import * as report from '../lib/validate/report.ts';
import * as work from '../lib/work.ts';

// A command: its usage line, the flags it takes, and what runs it; one with no `run` is not implemented.
interface Command {
  summary: string;
  flags?: options.OptionSpec;
  run?: (parsed: options.ParsedOptions, gh: github.Gh, harnesses: Harnesses) => Promise<void>;
}

// Harnesses by name that join the shipped ones, which the tests that spawn gg pass (F4, #481).
type Harnesses = Record<string, Record<string, unknown>>;

// What a Run reaches outside itself, built once here and passed down as one `deps`; a test passes fakes in their place
// (ADR 0019).
const realDeps = (gh: github.Gh) =>
  ({
    gh,
    git: git.createGit(),
    exec: exec.createExec({ kernel32: containment.openKernel32() }),
    locks: locks.createLocks(),
    database: stateDatabase.createStateDatabase(),
    clock: clock.WALL_CLOCK,
  }) satisfies interpreter.Deps;

// The repository a command acts on: the one --repo names, else the one holding the current directory. Node reports a
// working directory that is missing or a file as `spawn git ENOENT`, as if git were missing, so gg names it first.
function repositoryPath(parsed: options.ParsedOptions) {
  const path = resolve((parsed.repo as string | undefined) ?? process.cwd());
  let directory = false;
  try {
    directory = statSync(path).isDirectory();
  } catch {
    // A path gg cannot read (missing, an unreachable share, a link loop) is not a directory to act on (#548).
  }
  if (!directory) throw new Error(`--repo ${path}: not a directory`);
  return path;
}

function runCommand(parsed: options.ParsedOptions, gh: github.Gh, harnesses: Harnesses) {
  return runTickets({ parsed, gh, harnesses }, options.positiveInteger(parsed._[0], 'ticket'));
}

// gg run over `target`, and gg work resume, which re-enters its Ticket first (Q3 A).
async function runTickets(
  { parsed, gh, harnesses: joined }: { parsed: options.ParsedOptions; gh: github.Gh; harnesses: Harnesses },
  target: number,
  resume?: { vertex: string; resumeNote?: string },
) {
  const deps = realDeps(gh);
  const { mainRoot } = await deps.git.repoInfo(repositoryPath(parsed));
  const harnesses = { ...(await import('../lib/harnesses/shipped.ts')).shipped(deps.exec), ...joined };
  const results = await run.runTarget({
    deps,
    target,
    flow: parsed.flow as string | undefined,
    config: config.loadSources(mainRoot),
    harnesses,
    protectedPaths: interpreter.protectedFiles(harnesses),
    cwd: mainRoot,
    log: (line) => process.stdout.write(`${line}\n`),
    ...(resume && { resume }),
  });
  process.exitCode = run.runExitCode(results);
}

// Text gg keeps nowhere else. A file can take part of a write and report no error, so the last byte goes alone: after
// a cut the file is full, that write fails, and gg.main's listener reports it (#740). Splitting bytes rather than
// UTF-16 code units keeps a final character that takes two units whole.
function printWhole(text: string) {
  const bytes = Buffer.from(text);
  process.stdout.write(bytes.subarray(0, -1));
  process.stdout.write(bytes.subarray(-1));
}

async function initCommand(parsed: options.ParsedOptions) {
  const { mainRoot, gitCommonDir } = await git.repoInfo(repositoryPath(parsed));
  const baseBranch = await git.defaultBranch(mainRoot);
  const harness = parsed.harness as string | undefined;
  printWhole(doctor.init(mainRoot, { baseBranch, commonDir: gitCommonDir, harness }));
}

async function doctorCommand(parsed: options.ParsedOptions, gh: github.Gh, joined: Harnesses) {
  const { mainRoot, gitCommonDir } = await git.repoInfo(repositoryPath(parsed));
  const runner = exec.createExec({ kernel32: containment.openKernel32() });
  const harnesses = { ...(await import('../lib/harnesses/shipped.ts')).shipped(runner), ...joined };
  const { text, exitCode } = await doctor.doctor({
    config: config.loadSources(mainRoot),
    harnesses,
    gh,
    cwd: mainRoot,
    commonDir: gitCommonDir,
    probe: parsed.probe === true,
  });
  printWhole(text);
  // A lost write's error event comes after this line, so the listener's exit 1 stands (#740).
  process.exitCode = exitCode;
}

// gg work's verbs: abandon sets a Ticket's record aside and keeps its worktree (request 3.5), and restore brings
// that record back (#818); done and resume let a person resolve or hand back a stopped Ticket (L12); approve answers
// its Approval Request (#708), and withdraw takes the answer back (#712); the rest wait for gg work.
const WORK_VERBS = ['list', 'resume', 'done', 'abandon', 'restore', 'reset', 'approve', 'withdraw'];

// The flags a gg work verb takes, checked before gg reads the repository, and the outcome approve takes.
function workUsage(parsed: options.ParsedOptions, verb: string): string | undefined {
  if (parsed.close !== undefined && verb !== 'done') throw new options.UsageError('--close is for work done only');
  if (parsed.replace !== undefined && verb !== 'approve')
    throw new options.UsageError('--replace is for work approve only');
  for (const flag of ['at', 'reply'])
    if (parsed[flag] !== undefined && verb !== 'resume')
      throw new options.UsageError(`--${flag} is for work resume only`);
  if (parsed['reply-file'] !== undefined && !['resume', 'approve'].includes(verb))
    throw new options.UsageError('--reply-file is for work resume and approve only');
  const outcome = parsed._[2];
  if (verb === 'approve' && outcome === undefined) throw new options.UsageError('work approve takes an outcome');
  return outcome;
}

// The repository a gg work verb other than resume acts on, with the label prefix its configuration declares.
async function workWhere(parsed: options.ParsedOptions, ticket: number) {
  const { mainRoot, gitCommonDir } = await git.repoInfo(repositoryPath(parsed));
  const { repository, repositoryFile } = config.loadSources(mainRoot);
  const problems = settingsModule.labelPrefixProblems(repository.labelPrefix, repositoryFile);
  if (problems.length) throw new Error(problems.map((problem) => report.line('error', problem)).join('\n'));
  return { ticket, commonDir: gitCommonDir, cwd: mainRoot, labelPrefix: repository.labelPrefix as string };
}

// gg work approve (#708). A reply file it cannot read stops it before gg reads the repository, as resume's does
// (#675 Q5 A); approve reads the file once, so standard input is not checked here. --replace's gg run names the
// record's Flow, since a repository may declare none named default, and the old answer is gone once that run starts
// (#712).
async function approveCommand(
  { parsed, gh, harnesses }: { parsed: options.ParsedOptions; gh: github.Gh; harnesses: Harnesses },
  ticket: number,
  outcome: string,
) {
  const replyFile = parsed['reply-file'] as string | undefined;
  if (replyFile !== undefined && replyFile !== '-') accessSync(replyFile, constants.R_OK);
  const where = await workWhere(parsed, ticket);
  const run = () => {
    const flow = record.load(where.commonDir, 'ticket', ticket)?.flow;
    return runTickets({ parsed: { ...parsed, flow }, gh, harnesses }, ticket);
  };
  const replace = parsed.replace === true ? { locks: locks.createLocks(), run } : undefined;
  process.stdout.write(await work.approve({ ...where, outcome, replyFile, gh, replace }));
}

async function workCommand(parsed: options.ParsedOptions, gh: github.Gh, harnesses: Harnesses) {
  const [verb, ticket] = parsed._;
  if (!WORK_VERBS.includes(verb as string))
    throw new options.UsageError(`work takes a verb, one of ${WORK_VERBS.join(', ')}`);
  if (!['abandon', 'approve', 'done', 'restore', 'resume', 'withdraw'].includes(verb as string)) {
    process.stderr.write(`gg work ${verb}: not implemented\n`);
    process.exitCode = 1;
    return;
  }
  const outcome = workUsage(parsed, verb as string);
  const target = options.positiveInteger(ticket, 'ticket');
  if (verb === 'resume') {
    if (typeof parsed.at !== 'string') throw new options.UsageError('work resume takes --at <vertex>');
    // Read before gg touches the repository, so a file it cannot read stops the resume there (#675 Q5 A).
    const resumeNote = work.resumeNoteGiven({
      reply: parsed.reply as string | undefined,
      replyFile: parsed['reply-file'] as string | undefined,
    });
    return runTickets({ parsed, gh, harnesses }, target, {
      vertex: parsed.at,
      ...(resumeNote !== undefined && { resumeNote }),
    });
  }
  if (verb === 'approve') return approveCommand({ parsed, gh, harnesses }, target, outcome!);
  const where = await workWhere(parsed, target);
  const text =
    verb === 'done'
      ? await work.done({
          ...where,
          deps: { ...realDeps(gh), locks: locks.createLocks() },
          close: parsed.close === true,
          log: (line) => process.stdout.write(`${line}\n`),
        })
      : await work[verb as 'abandon' | 'restore' | 'withdraw']({
          ...where,
          gh,
          locks: locks.createLocks(),
          ...(verb === 'restore' && { execution: parsed._[2] }),
        });
  process.stdout.write(text);
}

// gg ask-session: a question to a Session an agent handed off past its contextBudget (#430 Q1 A).
async function askSessionCommand(parsed: options.ParsedOptions) {
  const [sessionId, question] = parsed._;
  if (!sessionId || !question) throw new options.UsageError('ask-session takes a handed-off Session and a question');
  const { gitCommonDir } = await git.repoInfo(repositoryPath(parsed));
  const { askSession } = await import('../lib/harnesses/ask-session.ts');
  const runner = exec.createExec({ kernel32: containment.openKernel32() });
  printWhole(`${await askSession({ runner, commonDir: gitCommonDir, sessionId, question })}\n`);
}

const COMMANDS: Record<string, Command> = {
  init: {
    summary: "write the example into the repository and the user's gg.json; --harness <name> names each Agent's",
    flags: { values: ['harness', 'repo'] },
    run: initCommand,
  },
  doctor: {
    summary: 'validate the configuration and print each Resolved Flow; --probe adds the model probes',
    flags: { bools: ['probe'], values: ['repo'] },
    run: doctorCommand,
  },
  plan: {
    summary: 'produce the Plan for an Epic; plan --finish <planId> finishes one',
    flags: { bools: ['bg'], values: ['name', 'session', 'replan', 'finish'] },
  },
  publish: { summary: 'publish Tickets from a Plan' },
  run: {
    summary: 'carry Tickets through the default Flow, or the one --flow <name> names',
    flags: { values: ['flow', 'repo'] },
    run: runCommand,
  },
  work: {
    summary:
      'abandon <ticket> marks its Execution Record abandoned; restore <ticket> [<Execution id>] brings ' +
      'that record back, swapped with a newer one; done <ticket> [--close] records it as finished, and removes the ' +
      'worktree, branch and Rescue Refs of a ready-for-qa one whose PR is merged; resume <ticket> ' +
      '--at <vertex> [--reply <text> | --reply-file <path>] hands it back with a Resume Note; approve <ticket> ' +
      '<outcome> [--replace] [--reply-file <path>] answers its Approval Request, with --replace in place of an ' +
      'answer gg run has not taken; withdraw <ticket> takes back such an answer; list, reset',
    flags: { bools: ['close', 'replace'], values: ['at', 'reply', 'reply-file', 'repo'] },
    run: workCommand,
  },
  'ask-session': {
    summary: 'ask-session <session> <question> asks a Session an agent handed off, through a read-only copy of it',
    flags: { values: ['repo'] },
    run: askSessionCommand,
  },
  trace: { summary: 'export a Trajectory' },
  stats: {
    summary: 'show usage and outcome statistics',
    flags: { bools: ['refresh', 'by-label', 'json'], values: ['label'] },
  },
};

const usage = `Usage: gg <command>

Commands:
${Object.entries(COMMANDS)
  .map(([name, { summary, run: runs }]) => `  ${name.padEnd(13)}${summary}${runs ? '' : ' (not implemented)'}\n`)
  .join('')}
init, doctor, run, work and ask-session act on the repository holding the current directory, or the one
--repo <path> names.
`;

// gg with `argv` after its own path, over `gh`: the entry point passes the real gh, and the tests that spawn gg pass
// the fake one, since no test runs the real gh (#372). `harnesses` joins the shipped Harnesses by name, so the tests
// that spawn gg run their Agents on a stand-in that starts no CLI (F4, #481).
export async function main(argv: string[], gh: github.Gh, harnesses: Harnesses = {}): Promise<void> {
  // A console that takes no more lines (its reader gone, its disk full) does not end gg (#720 D4 A).
  process.stderr.on('error', () => {});
  process.stdout.on('error', (err) => {
    // A Run's lines are in run.log, and each gg work verb has saved what it did. What any other command prints is kept
    // nowhere else, so losing it is a failure (#720 D5 A).
    if (argv[0] === 'run' || argv[0] === 'work') return;
    process.stderr.write(`gg: output lost: ${err.message}\n`);
    process.exitCode = 1;
  });
  const name = argv[0];
  if (name === undefined || name === '--help') {
    printWhole(usage);
  } else if (Object.hasOwn(COMMANDS, name)) {
    const command = COMMANDS[name];
    try {
      const parsed = options.parseOptions(argv.slice(1), command.flags ?? {});
      if (command.run) await command.run(parsed, gh, harnesses);
      else {
        process.stderr.write(`gg ${name}: not implemented\n`);
        process.exitCode = 1;
      }
    } catch (err) {
      const { message, exitCode } = err as Error & { exitCode?: number };
      if (err instanceof options.UsageError) {
        process.stderr.write(`gg ${name}: ${message}\n\n${usage}`);
        process.exitCode = 1;
      } else {
        process.stderr.write(`gg ${name}: ${message}\n`);
        process.exitCode = exitCode ?? 1;
      }
    }
  } else {
    process.stderr.write(`gg: unknown command ${name}\n\n${usage}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) await main(process.argv.slice(2), github.createGh());
