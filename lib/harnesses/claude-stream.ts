// What a Claude call's stream-json lines say (#425): its session, its failure, its response and its counts, read from
// the lines as Claude Code wrote them. Only lib/harnesses/claude.ts imports it.
import type * as jsonValue from '../json-value.ts';
import * as referencePaths from '../reference-paths.ts';
import type * as visit from '../visit.ts';

// The init line's report of what loaded: diagnostic only (docs/interfaces/harness.md, sessionInit).
export type SessionInit = {
  plugins: jsonValue.JsonValue;
  pluginErrors: jsonValue.JsonValue;
  mcpServers: jsonValue.JsonValue;
  mcpServerErrors: jsonValue.JsonValue;
  capabilities: jsonValue.JsonValue;
};

// The result line's per-model totals, summed: the Session's running total, not this call's share. A count any model
// leaves out is null (#549 Q3 A).
export interface Totals {
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

// A call's stream, read: what the init line, the assistant lines and the result line said. `failure` is null only for a
// result that is no error, or that gave up on the schema, after an init that loaded everything; a stream with no result
// line is a failure.
export interface ClaudeStream {
  sessionId: string | null;
  cliVersion: string | null;
  model: string | null;
  sessionInit: SessionInit | null;
  failure: visit.HarnessFailure | null;
  finalEventSubtype: string | null;
  response: jsonValue.JsonValue;
  permissionDenials: jsonValue.JsonValue;
  commandsRun: number;
  toolCalls: number;
  turns: number | null;
  compactions: number;
  // The largest context a request was sent with; null when none sent its whole usage (#549 Q2 A).
  peakContextTokens: number | null;
  // The context the first request was sent with, where a fresh Session starts (#497); null when none was sent.
  startContextTokens: number | null;
  totals: Totals | null;
}

type Line = Record<string, unknown>;

// Each error value Claude sends, by its Failure Class (issue decision 4, plan A3); any other value is unknown.
const FAILURE_CLASSES: Record<string, string> = {
  authentication_failed: 'auth',
  oauth_org_not_allowed: 'auth',
  account_on_hold: 'auth',
  cloud_credential_error: 'auth',
  billing_error: 'quota',
  rate_limit: 'rate-limited',
  overloaded: 'transient',
  server_error: 'transient',
};

// Claude's own tool that carries the Structured Response: no tool call of the Agent's.
const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput';
const SHELL_TOOLS = ['Bash', 'PowerShell'];

function parsed(line: string): Line | null {
  try {
    const value: unknown = JSON.parse(line);
    return referencePaths.isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

// What Claude sent, as JSON it parsed: diagnostic values gg passes on unread.
const sent = (value: unknown) => (value ?? null) as jsonValue.JsonValue;
// A count Claude never sent is null, never 0 (decision 3 of #482), and so is any sum it is part of.
const numberOf = (value: unknown) => (typeof value === 'number' ? value : null);
const sumOf = (counts: (number | null)[]) =>
  counts.reduce<number | null>((total, count) => (total === null || count === null ? null : total + count), 0);
const stringOf = (value: unknown) => (typeof value === 'string' ? value : null);
const recordsOf = (value: unknown) => (Array.isArray(value) ? value.filter(referencePaths.isRecord) : []);

// The init line's report; a server that did not connect is an MCP server error.
function sessionInitOf(init: Line): SessionInit {
  const mcpServers = recordsOf(init.mcp_servers);
  return {
    plugins: sent(init.plugins),
    pluginErrors: sent(init.plugin_errors ?? []),
    mcpServers: sent(mcpServers),
    mcpServerErrors: sent([
      ...(Array.isArray(init.mcp_server_errors) ? init.mcp_server_errors : []),
      ...mcpServers.filter((server) => server.status !== 'connected'),
    ]),
    capabilities: sent(init.capabilities),
  };
}

const initFailed = (sessionInit: SessionInit | null) =>
  [sessionInit?.pluginErrors, sessionInit?.mcpServerErrors].some((errors) => Array.isArray(errors) && errors.length);

// The result line's per-model totals, summed; none when it names no model.
function totalsOf(modelUsage: unknown): Totals | null {
  // An empty modelUsage names no model; one left out or unreadable, or a model's entry unreadable, reports no count.
  const models = referencePaths.isRecord(modelUsage) ? Object.values(modelUsage) : [null];
  if (!models.length) return null;
  const sum = (key: string) =>
    sumOf(models.map((usage) => numberOf(referencePaths.isRecord(usage) ? usage[key] : undefined)));
  return {
    inputTokens: sum('inputTokens'),
    cacheReadTokens: sum('cacheReadInputTokens'),
    cacheWriteTokens: sum('cacheCreationInputTokens'),
    outputTokens: sum('outputTokens'),
    costUsd: sum('costUSD'),
  };
}

// The status comes from the result's is_error, never its subtype, which says success on an API failure, but for one
// error: Claude gave up after its own schema retries, so the call completed with no response (ADR 0041). The class
// comes from the synthetic assistant line's error, else the last api_retry line's; only rate_limit waits, and only
// the delay a rate_limit retry sent, none when no such retry was sent.
function failureOf(stream: Line[], result: Line | null, sessionInit: SessionInit | null): visit.HarnessFailure | null {
  if (!result) return { failureClass: 'unknown', message: 'the stream ended with no result line' };
  if (result.is_error !== true || result.subtype === 'error_max_structured_output_retries')
    return initFailed(sessionInit)
      ? { failureClass: 'unknown', message: 'the init line reported plugin or MCP server errors' }
      : null;
  const message = stringOf(result.result) ?? 'the result is an error';
  if (result.subtype === 'error_max_budget_usd') return { failureClass: 'budget', message };
  const retry = stream.findLast((line) => line.type === 'system' && line.subtype === 'api_retry');
  const error = stream.findLast((line) => line.type === 'assistant' && typeof line.error === 'string')?.error;
  const failureClass = FAILURE_CLASSES[String(error ?? retry?.error)] ?? 'unknown';
  if (failureClass !== 'rate-limited') return { failureClass, message };
  const rateLimitRetry = stream.findLast(
    (line) => line.type === 'system' && line.subtype === 'api_retry' && line.error === 'rate_limit',
  );
  return {
    failureClass,
    retryAfterMs: typeof rateLimitRetry?.retry_delay_ms === 'number' ? rateLimitRetry.retry_delay_ms : null,
    message,
  };
}

// The assistant lines' tool uses by id, Claude's StructuredOutput left out: Claude repeats a message's line for each of
// its content blocks, so an id counts once.
function toolUsesOf(stream: Line[]) {
  const toolUses = new Map<string, unknown>();
  for (const line of stream)
    if (line.type === 'assistant' && referencePaths.isRecord(line.message))
      for (const block of recordsOf(line.message.content))
        if (block.type === 'tool_use' && typeof block.id === 'string' && block.name !== STRUCTURED_OUTPUT_TOOL)
          toolUses.set(block.id, block.name);
  return toolUses;
}

// The context each assistant message was sent with, in order: its uncached input, cache reads and cache writes.
const contextsOf = (stream: Line[]) =>
  stream.flatMap((line) => {
    // The synthetic line Claude writes for a failed call was never sent, so its zero usage measures nothing.
    const message = referencePaths.isRecord(line.message) ? line.message : undefined;
    if (line.type !== 'assistant' || message?.model === '<synthetic>') return [];
    // A request whose usage Claude left out or sent unreadable measured no context.
    const usage = referencePaths.isRecord(message?.usage) ? message.usage : {};
    return [
      sumOf(
        ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].map((key) => numberOf(usage[key])),
      ),
    ];
  });

// A call's stream, from its lines; a line that is not a JSON object is skipped.
export function read(lines: string[]): ClaudeStream {
  const stream = lines.map(parsed).filter((line) => line !== null);
  const init = stream.find((line) => line.type === 'system' && line.subtype === 'init');
  const result = stream.findLast((line) => line.type === 'result') ?? null;
  const sessionInit = init ? sessionInitOf(init) : null;
  const toolUses = toolUsesOf(stream);
  const denied = new Set(recordsOf(result?.permission_denials).map((denial) => denial.tool_use_id));
  const shellRuns = [...toolUses].filter(([id, name]) => SHELL_TOOLS.includes(String(name)) && !denied.has(id));
  const contexts = contextsOf(stream);
  const measured = contexts.filter((context) => context !== null);
  return {
    sessionId: stringOf(init?.session_id),
    cliVersion: stringOf(init?.claude_code_version),
    model: stringOf(init?.model),
    sessionInit,
    failure: failureOf(stream, result, sessionInit),
    finalEventSubtype: stringOf(result?.subtype),
    response: sent(result?.structured_output),
    permissionDenials: sent(result?.permission_denials),
    commandsRun: shellRuns.length,
    toolCalls: toolUses.size,
    turns: numberOf(result?.num_turns),
    compactions: stream.filter((line) => line.type === 'system' && line.subtype === 'compact_boundary').length,
    peakContextTokens: measured.length ? Math.max(...measured) : null,
    startContextTokens: contexts[0] ?? null,
    totals: result ? totalsOf(result.modelUsage) : null,
  };
}
