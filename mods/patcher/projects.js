// Keeps ~/.config/herdr-app/projects.json (per-repo settings read by our mods and patched ones) present,
// with a commented reference at its top. Whenever a patch or mod adds or changes a setting, update
// REFERENCE and the Projects section in Settings that edits the file (files/frame/settings/projects.js).

import { appHome, readTextFile, writeTextFile } from "herdr";

const START = "// ---- Reference (kept current by mods/patcher at every start; edits inside are replaced) ----";
const END = "// ---- End of reference ----";
const REFERENCE = `${START}
// Settings for Herdr, per repo. // and /* */ comments are allowed anywhere in this file.
// Each setting comes from the repo's project, else its profile, else the top level (Defaults),
// else built in; "board" is taken whole from one of them. Settings → Projects edits all of it.
//
// {
//   <settings>,                                // Defaults: every repo, unless its profile or project sets its own
//   "profiles": {                              // presets, such as work and personal
//     "work": { <settings> }                   // its name: a-z, 0-9 and -
//   },
//   "projects": {
//     "~/code/app": {                          // the repo's main checkout (absolute or ~/); its worktrees too
//       "profile": "work",                     // its profile; without one, Defaults only
//       "worktrees": { "directory": "~/code/app/.worktrees" }, // a project's own only: where New worktree puts
//                                              // checkouts, <directory>/<branch>; default
//                                              // <settings.json worktrees.directory>/<repo>/<branch>
//       <settings>
//     }
//   }
// }
//
// <settings>, each optional:
//   "worktrees": {
//     "setup": "direnv allow",                 // sh script run in each new worktree's first terminal, before any agent
//     "deleteBranch": true                     // Remove worktree also deletes its branch (git branch -D); default false
//   },
//   "board_start": { "worktree": true, "plan": true },  // New Claude session's boxes on Board Start; default both
//                                                       // ticked (Plan unticked for a card in Plan)
//   "new_session": { "worktree": true, "plan": false }, // ... on Cmd+Shift+N and New worktree; default worktree
//                                                       // ticked, plan not
//   "claude": { "configDir": "~/.claude-personal" },    // CLAUDE_CONFIG_DIR of the Claude sessions Herdr starts in the
//                                                       // repo (Board Start, Cmd+Shift+N, New worktree, forks, the
//                                                       // + menu), and whose vikunja MCP server (its token) the Board
//                                                       // uses; default $CLAUDE_CONFIG_DIR, else ~/.claude
//   "git": { "email": "me@example.com" },               // the repo's local user.email, written when Herdr starts a
//                                                       // Claude session there or makes a worktree; never cleared
//   "github": { "account": "my-login" },                // the gh account of the PR badges and the GitHub inbox (gh auth
//                                                       // status lists them); default gh's active account, never another
//   "vikunja": { "url": "https://vikunja.example.com" }, // the server of a Vikunja board; no default
//   "board": { "vikunja": 16 },                         // the Board of the repo's spaces: a Vikunja project by id, or
//                                                       // one Linear scope, "board": { "linear": … }:
//                                                       //   { "team": "API", "mine": true }  my issues (no team: every team)
//                                                       //   { "team": "API", "cycle": true } a team's active cycle
//                                                       //   { "project": "https://linear.app/<org>/project/<name>-<id>" }
//                                                       //   { "view": "https://linear.app/<org>/view/<name>-<id>" }
//                                                       // with "team", + adds issues to a project or view; "title" names it
//                                                       // "order": ["Backlog", "Open", …] orders statuses as in Linear
//                                                       // (its MCP gives no order); "hidden": [ … ] as Linear's Hidden columns
//                                                       // "board": false: no Board, over a profile's or the top level's
//   "inbox": { "gitlab": true, "github": true, "linear": true }
//                                                       // what the repo adds to the sidebar inbox (mods/inbox), each off
//                                                       // by default; only repos listed under "projects" count:
//                                                       //   gitlab: to-dos and MR activity of its GitLab remote's project
//                                                       //   github: your unread notifications in its github.com remote,
//                                                       //           as its github account
//                                                       //   linear: your unread Linear assignments, mentions, comments and
//                                                       //           unblocked issues, every team
// Linear (the Board and the inbox) signs in once per profile, from the Board or Settings; the token is in
// <app home>/.linear-mcp.<profile>.json, or .linear-mcp.json for repos without a profile.
${END}`;
const EMPTY = `{\n  "projects": {}\n}\n`;
// The existing block: from a line starting like START (its wording may be older) through END.
const BLOCK = /^\/\/ ---- Reference\b[^\n]*\n[\s\S]*?^\/\/ ---- End of reference ----[^\n]*/m;

// Creates the file if missing, adds the reference if absent, replaces it if out of date.
export async function ensureProjects() {
  const path = `${appHome()}/projects.json`;
  const old = await readTextFile(path);
  let text;
  if (old === null) text = `${REFERENCE}\n${EMPTY}`;
  else if (BLOCK.test(old)) text = old.replace(BLOCK, () => REFERENCE);
  else text = `${REFERENCE}\n${old}`;
  if (text !== old) await writeTextFile(path, text, old);
}
