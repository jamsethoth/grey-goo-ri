// What scripts/record-codex.ts commits of a call (#479, owner Q4 A): the local paths, the user's name, email addresses,
// keys and tokens replaced wherever they appear, by scripts/cli-recording.ts's redaction with Codex's own paths and
// patterns (#534); the account's ids and the repository URL replaced by key; and a session file trimmed of OpenAI's
// base instructions, encrypted reasoning, and the developer messages' text, which lists the user's own skills and
// plugins.
import { homedir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as cliRecording from './cli-recording.ts';

// The keys whose string value names the account or the machine.
export const ACCOUNT_KEYS = /account_id|user_id|^email$|repository_url|installation_id|^creator_/i;
// The gg checkout the recorder runs from, which the job listing names (lib/containment-gate.ts).
const CHECKOUT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const TRIMMED_KEYS = new Set(['base_instructions', 'encrypted_content']);
// The placeholders the trim writes, before redaction: a developer message's label as one pattern with its count, so
// the redaction keeps its fixed words whole where the trim wrote them and redacts the quoted text after them, those
// same words there included (owner Q1 A and D1 A of #534).
const TRIMMED = '<trimmed>';
const REDACTED = '<redacted>';
const DEVELOPER_TEXT = '<trimmed developer text, ';
const CHARACTERS = ' characters: ';
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const TRIM_LABELS = [TRIMMED, REDACTED, new RegExp(`${escape(DEVELOPER_TEXT)}\\d+${escape(CHARACTERS)}`, 'g')];

// The user's name only where it is not joined to letters, digits, `_` or `-`.
const wholeNameRule = (name: string): [RegExp, string] => [
  new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`, 'gi'),
  '<user>',
];

// The shared redaction over the recording's directory, the gg checkout and the home, with Codex's keys and tokens.
// `wholeName`, for the privacy test's check of committed text alone, matches the user's name only standing whole:
// Ubuntu CI's `runner` is inside Codex's own `codex-command-runner.exe`, which the recorder, on that machine, would
// redact. A null `username` reads no name: the privacy test's scan under CI, where nothing is recorded (owner D1 A).
export function redactorOf(
  base: string,
  { username = userInfo().username, wholeName = false }: { username?: string | null; wholeName?: boolean } = {},
) {
  return cliRecording.redactorOf({
    paths: [
      [base, '<recording>'],
      [CHECKOUT, '<gg>'],
      [homedir(), '<home>'],
    ],
    username: wholeName ? null : username,
    patterns: [
      [/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>'],
      [/sk-[\w-]{16,}/g, 'sk-<redacted>'],
      ...(wholeName && username !== null ? [wholeNameRule(username)] : []),
    ],
    labels: TRIM_LABELS,
  });
}

const firstLine = (text: string) => text.split('\n').find((line) => line.trim()) ?? '';

// A developer message's text, or a tool list, reduced to what names it.
function trimmedItem(item: Record<string, unknown>): Record<string, unknown> | null {
  if (item.type === 'message' && item.role === 'developer' && Array.isArray(item.content))
    return {
      ...item,
      content: item.content.map((part: unknown) =>
        typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string'
          ? { ...part, text: `${DEVELOPER_TEXT}${part.text.length}${CHARACTERS}${firstLine(part.text)}>` }
          : part,
      ),
    };
  if (item.type === 'additional_tools') return { ...item, tools: toolNames(item.tools) };
  return null;
}

// The names of a tool list, nested namespaces as name[members].
export function toolNames(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((tool: unknown) => {
    if (typeof tool !== 'object' || tool === null || !('name' in tool) || typeof tool.name !== 'string') return [];
    const members = 'tools' in tool ? toolNames(tool.tools) : [];
    return [members.length ? `${tool.name}[${members.join(',')}]` : tool.name];
  });
}

// A parsed value with the trims and the by-key redactions applied, at any depth.
export function trimmed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(trimmed);
  if (typeof value !== 'object' || value === null) return value;
  const item = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(trimmedItem(item) ?? item).map(([key, child]) => {
      if (TRIMMED_KEYS.has(key) && child != null) return [key, TRIMMED];
      if (ACCOUNT_KEYS.test(key) && typeof child === 'string') return [key, REDACTED];
      return [key, trimmed(child)];
    }),
  );
}

// A JSON line trimmed, or a line that is not JSON as it came.
function trimmedLine(line: string): string {
  try {
    const parsed: unknown = JSON.parse(line);
    return JSON.stringify(trimmed(parsed));
  } catch {
    return line;
  }
}

// The Codex saves: each line and the meta trimmed, then saved and redacted by scripts/cli-recording.ts's (#534).
type Redact = (text: string) => string;
export const writeLines = (path: string, redact: Redact, lines: string[]) =>
  cliRecording.writeLines(path, redact, lines.map(trimmedLine));
export const save = (output: string, name: string, { redact, lines, meta }: Parameters<typeof cliRecording.save>[2]) =>
  cliRecording.save(output, name, { redact, lines: lines.map(trimmedLine), meta: trimmed(meta) });

// What a debug prompt-input output shows before its trim: the sentinels, the skill roots and the tools.
export function promptInputFacts(stdout: string) {
  const parsed: unknown = JSON.parse(stdout);
  const items = Array.isArray(parsed) ? parsed : [];
  return {
    sentinels: [...new Set(stdout.match(/SENTINEL-[A-Z-]+[A-Z]/g) ?? [])].toSorted(),
    skillRoots: [...stdout.matchAll(/`(r\d+)` = `([^`]*)`/g)].map((found) => `${found[1]} = ${found[2]}`),
    items: items.map((item: unknown) => trimmed(item)),
  };
}
