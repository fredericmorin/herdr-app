// The headers Claude Code sends to an HTTP MCP server, as curl config lines on stdout, so the Board can
// call Vikunja's MCP server with the token Claude already has (never on a command line).
//   node claude-mcp-headers.mjs <server url> [config dir]
// Looks in Claude Code's user-scope servers (`claude mcp add --scope user`): <config dir>/.claude.json,
// where the config dir is the one given (the repo's claude.configDir in projects.json), else
// $CLAUDE_CONFIG_DIR, else the home folder. The app usually has no $CLAUDE_CONFIG_DIR of its own.
// Headers come from the server's static `headers` and its `headersHelper` command.
// Exits 3 with the reason on stderr when no server there has that URL or it sends no headers.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const fail = (message) => { process.stderr.write(`${message}\n`); process.exit(3); };

// The server's headersHelper, run as Claude Code runs it (a shell command printing a JSON object of headers,
// 10 s at most, with the server's name and URL in its environment); its headers win over static ones.
function helperHeaders(name, server) {
  if (!server.headersHelper) return {};
  const r = spawnSync(server.headersHelper, {
    shell: true, encoding: "utf8", timeout: 10000,
    env: { ...process.env, CLAUDE_CODE_MCP_SERVER_NAME: name, CLAUDE_CODE_MCP_SERVER_URL: server.url },
  });
  if (r.error || r.status !== 0) fail(`Claude Code's "${name}" MCP server's headersHelper failed: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim()}`);
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = null; }
  if (!out || typeof out !== "object" || Array.isArray(out) || Object.values(out).some(v => typeof v !== "string"))
    fail(`Claude Code's "${name}" MCP server's headersHelper didn't print a JSON object of string headers.`);
  return out;
}
const bare = (url) => String(url ?? "").replace(/\/+$/, "");

const want = bare(process.argv[2]);
const file = path.join(process.argv[3] || process.env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json");
let config;
try {
  config = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (e) {
  fail(`Can't read Claude Code's config ${file}: ${e.message}`);
}
const found = Object.entries(config.mcpServers ?? {}).find(([, s]) => bare(s?.url) === want);
if (!found) fail(`No MCP server for ${want} in Claude Code's user config (${file}).`);
const [name, server] = found;
const headers = Object.entries({ ...server.headers, ...helperHeaders(name, server) });
if (!headers.length) fail(`Claude Code's "${name}" MCP server sends no headers: add it again with --header "Authorization: Bearer <token>".`);
// JSON's string quoting is curl config's: \" and \\ escaped, UTF-8 kept as is.
for (const [key, value] of headers) process.stdout.write(`header = ${JSON.stringify(`${key}: ${value}`)}\n`);
