// A configured MCP server as `codex mcp list --json` prints it, written by hand from Codex 0.171.0's tagged source
// (codex-rs/cli/src/mcp_cmd.rs, its `json!` per server and transport), since no recording lists a server (#517 Q3 A).
// Each key is printed whether set or not: an unset map or name as null, an unset env_vars as [], and a headers helper
// as "<redacted>" in place of its command.

// A server's entry around its `transport`.
const entry = (name: string, transport: Record<string, unknown>, authStatus: string) => ({
  name,
  enabled: true,
  disabled_reason: null,
  transport,
  startup_timeout_sec: null,
  tool_timeout_sec: null,
  auth_status: authStatus,
});

// A stdio server holding no token, its launcher command resolving any it needs, changed by `transport`.
export const stdioServer = (name: string, transport: Record<string, unknown> = {}) =>
  entry(
    name,
    { type: 'stdio', command: 'op', args: ['run', '--', name], env: null, env_vars: [], cwd: null, ...transport },
    'unsupported',
  );

// A streamable HTTP server holding no token, which logs in through Codex's own OAuth, changed by `transport`.
export const httpServer = (name: string, transport: Record<string, unknown> = {}) =>
  entry(
    name,
    {
      type: 'streamable_http',
      url: `https://${name}.example.test/mcp`,
      bearer_token_env_var: null,
      http_headers: null,
      env_http_headers: null,
      http_headers_helper: null,
      ...transport,
    },
    'o_auth',
  );

// A listing of the stdio servers `names`, none holding a token.
export const serverList = (...names: string[]) => JSON.stringify(names.map((name) => stdioServer(name)));
