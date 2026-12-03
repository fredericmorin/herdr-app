// Every skill run in a Claude config dir's session transcripts, newest first, as JSON on stdout, for ./main.js:
//   node usage.mjs <config dir>
// { runs: [{ name, at, by, cwd, branch, args, session }] }: `by` is "claude" for a Skill tool call and "you" for
// a /name typed in the prompt (built-in commands such as /clear are in there too: main.js keeps only skills).
// A forked or resumed session repeats its history in a new transcript: each message counts once, by uuid.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const config = process.argv[2];
if (!config) {
  console.error("usage: node usage.mjs <config dir>");
  process.exit(2);
}
const r = spawnSync("rg", ["--no-filename", "--no-messages", "-M", "1000000",
  "-e", '"type":"tool_use","id":"[^"]*","name":"Skill"', "-e", "<command-name>/", join(config, "projects")],
  { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
// rg exits 1 when nothing matched.
if (r.error || r.status > 1) {
  console.error(r.error?.message || r.stderr.trim() || `rg exited ${r.status}`);
  process.exit(1);
}

const short = (text) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
const runs = [];
const seen = new Set();
for (const line of r.stdout.split("\n")) {
  if (!line.startsWith("{")) continue;
  let d;
  try { d = JSON.parse(line); } catch { continue; }
  if (d.type !== "user" && d.type !== "assistant") continue;
  const at = Date.parse(d.timestamp);
  const base = { at, cwd: d.cwd ?? null, branch: d.gitBranch || null, session: d.sessionId ?? null };
  const content = d.message?.content;
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  for (const [i, b] of blocks.entries()) {
    let run = null;
    if (b.type === "tool_use" && b.name === "Skill" && typeof b.input?.skill === "string") {
      run = { name: b.input.skill.replace(/^\//, ""), by: "claude", args: short(b.input.args) };
    } else if (d.type === "user" && b.type === "text") {
      const name = b.text?.match(/<command-name>\/([^<\s]+)<\/command-name>/)?.[1];
      if (name) run = { name, by: "you", args: short(b.text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1]) };
    }
    if (!run) continue;
    const key = `${d.uuid ?? line.length}:${i}`;
    if (seen.has(key)) continue;
    seen.add(key);
    runs.push({ ...run, ...base });
  }
}
runs.sort((a, b) => b.at - a.at);
process.stdout.write(JSON.stringify({ runs }));
