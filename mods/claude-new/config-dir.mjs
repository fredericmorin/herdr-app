// Prints the Claude Code config dir for a folder's repo (argument, default the current folder):
// projects.json's claude.configDir for the repo's main checkout (a worktree uses its repo's), through
// its layers (./project-settings.js), as a full path; prints an empty line without one. Outside git,
// the top level's. With --email, a second line: its git.email, empty without one or outside git.
// Exits 1 with the reason on an invalid projects.json.
// Used by ./claude.sh, which every Claude session Herdr starts goes through, and by claude-new's branch
// naming, the skills column, claude-fork and the Context tab. The Board reads the same setting itself
// (status-hub/board/config.js).
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseProjects, projectKey, resolve, use, absolute } from "./project-settings.js";

function mainCheckout(folder) {
  let common;
  try {
    common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch { return null; }
  return common.endsWith("/.git") ? common.slice(0, -5) : common;
}

const args = process.argv.slice(2);
const email = args[0] === "--email";
if (email) args.shift();
const folder = args[0] || process.cwd();
// This file is <app home>/mods/claude-new/config-dir.mjs.
const path = fileURLToPath(new URL("../../projects.json", import.meta.url));
let raw = null;
try { raw = readFileSync(path, "utf8"); } catch {}
try {
  const file = parseProjects(raw);
  const main = mainCheckout(folder);
  const values = use(resolve(file, projectKey(file, main, homedir())), ["claude.configDir", ...(email ? ["git.email"] : [])]);
  const dir = values.claude.configDir;
  console.log(dir ? absolute(dir, homedir()) : "");
  // A repo's own email only: outside git there's no repo to write it to.
  if (email) console.log(main ? values.git.email ?? "" : "");
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
