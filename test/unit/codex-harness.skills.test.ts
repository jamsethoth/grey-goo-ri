import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as codex from '../../lib/harnesses/codex.ts';
import type * as model from '../../lib/model.ts';
import * as cliReplay from '../support/cli-replay.ts';
import * as codexPluginHome from '../support/codex-plugin-home.ts';
import * as tempDirectory from '../support/temp-directory.ts';

const { READER, CONTEXT, RECORDED_PLUGINS, codexCli, commandsOf, codexHomeWith, callFor, overrides } = codexPluginHome;

// The Codex Harness's skills list at the launch.

const AGENT: model.Agent = {
  harness: 'codex',
  persona: 'reviewer.md',
  model: 'gpt-6.1-sol',
  effort: 'high',
  access: 'read-only',
  plugins: ['pages'],
  skills: ['review'],
};
const PLUGIN = { pluginId: 'pages@m', name: 'pages', marketplaceName: 'm', version: '1' };

// A skill Codex uses only on request: its agents/openai.yaml turns implicit invocation off.
function requestOnlySkill(root: string, name: string) {
  mkdirSync(join(root, name, 'agents'), { recursive: true });
  writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Does ${name}.\n---\n`);
  writeFileSync(join(root, name, 'agents', 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
}

// Each request-only skill as its folder's caller decides: a bundled one stays out (D7 A), a declared one is listed as
// its Agent names it, a listed plugin's is listed marked (D8 C).
test('a request-only skill is listed when declared, marked from a listed plugin, left out when bundled', async (t) => {
  const home = tempDirectory.tempDirectory(t, 'gg-codex-home-');
  const plugin = join(home, 'plugins', 'cache', 'm', 'pages', '1');
  mkdirSync(join(plugin, '.codex-plugin'), { recursive: true });
  writeFileSync(join(plugin, '.codex-plugin', 'plugin.json'), '{"name":"pages","skills":"./skills/"}');
  requestOnlySkill(join(plugin, 'skills'), 'publish');
  requestOnlySkill(join(home, 'skills', '.system'), 'installer');
  const cli = cliReplay.replayLaunch((args) => ({
    stdout: args[0] === 'plugin' ? JSON.stringify({ installed: [PLUGIN] }) : '[]',
    exitCode: 0,
  }));
  const skillsHome = tempDirectory.tempDirectory(t, 'gg-skills-');
  requestOnlySkill(skillsHome, 'review');
  const harness = codex.createCodex({ codexHome: home, skillsHome });
  const call = {
    marker: 'm',
    agent: AGENT,
    schema: {},
    cwd: 'cwd',
    resume: null,
    runDirectory: 'run',
    access: 'read-only',
  };
  const { skills } = harness.launchArgs(
    call,
    harness.resolveTools(AGENT, { commands: {}, platform: 'win32' }),
    await codex.list(cli, home),
  );
  assert.match(skills, /^- pages:publish: Does publish\. \(use only when the task names this skill\) \(file: /m);
  assert.match(skills, /^- review: Does review\. \(file: /m);
  assert.doesNotMatch(skills, /installer/);
});

// --- The skills list gg writes into the prompt (D2 A)

// A skill folder under `root` whose SKILL.md's front matter gives `name` and `description`.
function writeSkill(root: string, folder: string, name: string, description: string) {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(
    join(root, folder, 'SKILL.md'),
    `---\nname: "${name}"\ndescription: ${description}\n---\n\n# ${name}\n`,
  );
}

// Where gg's Codex home keeps an installed plugin's skills: the skills/ folder its manifest names.
const pluginSkills = (home: string, name: string) => {
  const { installed } = JSON.parse(RECORDED_PLUGINS) as { installed: codex.InstalledPlugin[] };
  const plugin = installed.find((entry) => entry.name === name)!;
  return join(home, 'plugins', 'cache', plugin.marketplaceName, plugin.name, plugin.version, 'skills');
};

// The launch of a call for `agent` over a Codex home and a user's skills folder, each filled by `fill` first.
async function skillsLaunch(t: TestContext, agent: model.Agent, fill: (home: string, skills: string) => void) {
  const home = codexHomeWith(t);
  const skills = tempDirectory.tempDirectory(t, 'gg-skills-');
  fill(home, skills);
  const harness = codex.createCodex({ codexHome: home, skillsHome: skills });
  const listings = await codex.list(codexCli(), home);
  const launch = harness.launchArgs(callFor(agent), harness.resolveTools(agent, CONTEXT), listings);
  return { home, skills, launch };
}

test("every call lists Codex's bundled skills by their front matter's name, description and file", async (t) => {
  const { home, launch } = await skillsLaunch(t, READER, (codexHome) =>
    writeSkill(join(codexHome, 'skills', '.system'), 'image-folder', 'imagegen', 'Generate or edit raster images.'),
  );
  const file = join(home, 'skills', '.system', 'image-folder', 'SKILL.md');
  assert.ok(launch.skills.includes(`- imagegen: Generate or edit raster images. (file: ${file})`), launch.skills);
  assert.ok(overrides(launch.argv).includes('skills.include_instructions=false'), JSON.stringify(launch.argv));
});

test("a declared skill from the user's skills folder is listed, and one not declared is not", async (t) => {
  const { skills, launch } = await skillsLaunch(t, { ...READER, skills: ['tdd'] }, (_home, skillsFolder) => {
    writeSkill(skillsFolder, 'tdd', 'tdd', 'Write the failing test first.');
    writeSkill(skillsFolder, 'caveman', 'caveman', 'Talk like a caveman.');
  });
  assert.ok(launch.skills.includes(`- tdd: Write the failing test first. (file: ${join(skills, 'tdd', 'SKILL.md')})`));
  assert.doesNotMatch(launch.skills, /caveman/);
});

test("a declared skill the user's skills folder lacks fails preflight and the launch, naming it", async (t) => {
  const home = codexHomeWith(t);
  const skills = tempDirectory.tempDirectory(t, 'gg-skills-');
  const agent: model.Agent = { ...READER, skills: ['tdd'] };
  const cli = codexCli();
  const { ok, errors } = await codex.createCli(cli, { codexHome: home, skillsHome: skills }).validate(agent);
  assert.equal(ok, false);
  assert.match(errors.join('; '), /skill tdd/);
  assert.deepEqual(commandsOf(cli.launches), [], 'a skill is found without listing plugins');
  const harness = codex.createCodex({ codexHome: home, skillsHome: skills });
  const listings = await codex.list(codexCli(), home);
  assert.throws(() => harness.launchArgs(callFor(agent), harness.resolveTools(agent, CONTEXT), listings), /skill tdd/);
});

test('validate refuses skills that are not a list of names', async (t) => {
  const { validate } = codex.createCli(codexCli(), { codexHome: codexHomeWith(t) });
  const { ok, errors } = await validate({ ...READER, skills: 'tdd' });
  assert.equal(ok, false);
  assert.match(errors.join('; '), /skills must be a list of names/);
});

test("a listed plugin's skills are listed under its name, and an unlisted plugin's are not", async (t) => {
  const { launch } = await skillsLaunch(t, { ...READER, plugins: ['superpowers'] }, (home) => {
    writeSkill(pluginSkills(home, 'superpowers'), 'brainstorming', 'brainstorming', 'Explore before building.');
    writeSkill(pluginSkills(home, 'build-web-apps'), 'shadcn-best-practices', 'shadcn', 'Manages shadcn.');
  });
  assert.match(launch.skills, /^- superpowers:brainstorming: Explore before building\. \(file: .*SKILL\.md\)$/m);
  assert.doesNotMatch(launch.skills, /shadcn/);
});

test('a call with no skill to list gets no skills list', async (t) => {
  const { launch } = await skillsLaunch(t, READER, () => undefined);
  assert.equal(launch.skills, '');
});
