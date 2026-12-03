// Keeps ~/.config/herdr-app/projects.json (per-project settings read by patched mods) present,
// with a commented reference at its top. Whenever a patch or mod adds or changes a setting, update
// REFERENCE and the Projects section in Settings that edits the file (files/frame/settings/projects.js).

import { appHome, readTextFile, writeTextFile } from "herdr";

const START = "// ---- Reference (kept current by mods/patcher at every start; edits inside are replaced) ----";
const END = "// ---- End of reference ----";
const REFERENCE = `${START}
// Per-project settings for Herdr. // and /* */ comments are allowed anywhere in this file.
//
// {
//   "worktrees": {                             // defaults for every repo; a project's own setting wins
//     "deleteBranch": true
//   },
//   "board_start": { ... },                    // defaults for every repo, same shape as a project's
//   "new_session": { ... },
//   "github": { "account": "my-login" },       // the gh account the PR badges use (gh auth status lists them);
//                                              // default gh's active account. Never falls back to another one
//   "projects": {
//     "~/code/app": {                          // the repo's main checkout (absolute or ~/)
//       "worktrees": {                         // New worktree, in this repo
//         "directory": "~/code/app/.worktrees", // where checkouts go: <directory>/<branch>; default <settings.json worktrees.directory>/<repo>/<branch>
//         "setup": "direnv allow",             // sh script run in each new worktree's first terminal, before any agent
//         "deleteBranch": true                 // Remove worktree also deletes its branch (git branch -D); default: top-level worktrees.deleteBranch, else false
//       },
//       "board_start": { "worktree": true, "plan": true },  // New Claude session's boxes on Board Start; default: top-level
//                                                           // board_start, else both ticked (Plan unticked for a card in Plan)
//       "new_session": { "worktree": true, "plan": false }, // ... on Cmd+Shift+N and New worktree; default: top-level
//                                                           // new_session, else worktree ticked, plan not
//       "board": { "vikunja": 16 }                          // the Board for this repo's spaces (worktrees too): a Vikunja
//                                                           // project by id, or one Linear scope, "board": { "linear": … }:
//                                                           //   { "team": "API", "mine": true }  my issues (no team: every team)
//                                                           //   { "team": "API", "cycle": true } a team's active cycle
//                                                           //   { "project": "https://linear.app/<org>/project/<name>-<id>" }
//                                                           //   { "view": "https://linear.app/<org>/view/<name>-<id>" }
//                                                           // with "team", + adds issues to a project or view; "title" names it
//                                                           // "order": ["Backlog", "Open", …] orders statuses as in Linear
//                                                           // (its MCP gives no order); "hidden": [ … ] as Linear's Hidden columns
//                                                           // "claudeConfig": "~/.claude-personal" beside it: the Claude Code
//                                                           // config dir whose vikunja MCP server (its token) the Board uses;
//                                                           // default $CLAUDE_CONFIG_DIR, else ~ (the app rarely has the former).
//                                                           // Claude sessions Herdr starts in this repo (Board Start, Cmd+Shift+N,
//                                                           // New worktree, forks, the + menu) get it as CLAUDE_CONFIG_DIR.
//                                                           // Alone, "board": { "claudeConfig": … } sets that with no Board
//       "github": { "account": "my-login" },                // this repo's gh account (its worktrees too); default: top-level
//       "inbox": { "gitlab": true, "github": true, "linear": true }
//                                                           // what this repo adds to the sidebar inbox (mods/inbox), each
//                                                           // off by default; the inbox shows once any project turns one on:
//                                                           //   gitlab: to-dos and MR activity of its GitLab remote's project
//                                                           //   github: your unread notifications in its github.com remote,
//                                                           //           as its github account (above)
//                                                           //   linear: your unread Linear assignments, mentions, comments and
//                                                           //           unblocked issues, every team (signed in from the Board)
//     }
//   }
// }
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
