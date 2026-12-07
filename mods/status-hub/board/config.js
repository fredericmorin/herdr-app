// Which issue board a repo has: its `board` in projects.json, keyed by the repo's main checkout
// (a worktree space shows its repo's), through its layers (./project-settings.js: the project, its
// profile, the top level). Each tracker parses what follows its name; false means no board:
//   "board": { "vikunja": 16 }                          a Vikunja project, at the repo's vikunja.url
//   "board": { "linear": { "team": "API", "mine": true } }  one Linear scope, as the profile's sign-in
// The Vikunja token is the one the repo's Claude Code config dir (claude.configDir) has for its MCP
// server; without one, $CLAUDE_CONFIG_DIR, else ~. Claude sessions started in the repo get that dir
// too (mods/claude-new/claude.sh).
// Also the GitHub account gh runs as for a repo's pull requests (../reviews.js): its `github.account`.
import { readTextFile, appHome, home } from "herdr";
import { parseProjects, projectKey, resolve, use, absolute } from "./project-settings.js";

// A path as projects.json writes it: ~/… under home.
export const tilde = (path) => (path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);

// The repo's settings (its main checkout `main`; null: not a repo here, so the top level's only).
// Throws "projects.json: …" on an invalid file or profile.
async function repoSettings(main) {
  const file = parseProjects(await readTextFile(`${appHome()}/projects.json`));
  return resolve(file, main ? projectKey(file, main, home()) : undefined);
}

// The repo's board entry: { tracker, value, key, where, claude, url, profile } (value: what follows the
// tracker's name, key: the repo as projects.json writes it, where: the layer that set the board,
// claude: claude.configDir as a full path or null, url: vikunja.url or null, profile: the repo's
// profile or null), null without one. Throws "projects.json: …" on an invalid file or entry.
export async function boardEntry(main, trackers) {
  const r = await repoSettings(main);
  const values = use(r, ["board", "claude.configDir", "vikunja.url"]);
  const board = values.board;
  if (board === null || board === false) return null;
  const where = r.from.board.where;
  const names = trackers.filter(t => board[t] !== undefined);
  if (names.length !== 1) throw new Error(`projects.json: ${where}: board needs exactly one of ${trackers.join(", ")}`);
  const dir = values.claude.configDir;
  return { tracker: names[0], value: board[names[0]], key: r.key, where, claude: dir ? absolute(dir, home()) : null,
    url: values.vikunja.url, profile: r.profile };
}

// The GitHub login gh runs as for the repo (its main checkout `main`, null on another machine): its
// `github.account` through its layers; null: gh's active account. Never another one.
// Throws "projects.json: …" on an invalid file or entry.
export async function githubAccount(main) {
  return use(await repoSettings(main), ["github.account"]).github.account;
}
