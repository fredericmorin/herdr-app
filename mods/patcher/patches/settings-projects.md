# settings-projects

A **Projects** section in Herdr's Settings (Cmd+,) that edits `~/.config/herdr-app/projects.json`:
the defaults and every project, with live pickers for the Board.

Made on top of: nothing. It patches only `frame/settings/main.js` in place (`to` = `from` in
`COPIES`), which `use-patched-copies` doesn't touch.

## What it does

- `frame/settings/main.js` (patched in place) gets five hooks. Everything else is in
  `frame/settings/projects.js`, our own file: its source is `mods/patcher/files/frame/settings/projects.js`
  (in `FILES`, installed beside the patched screen, with `folder.svg` for the nav icon).
- The section, top to bottom:
  - the projects as chips, *Defaults* first, then *+ Add project*. The focused space's repo is selected
    on open and marked with a dot. A chip shows the repo's folder name (the full key when two share one).
  - *Add project*: the local spaces' repos that aren't listed yet, as chips, or *Choose folder…*. A folder
    is resolved to its repo's main checkout and written as `~/…`.
  - A header card: the project's key, what it sets itself ("Sets its own worktree folder, … and a Linear
    board"), and *Remove…* with an inline confirmation. For Defaults, what they are.
  - Cards, each a titled box of settings. A dot before a setting's title marks a value set in this scope
    (the project, or the top level on Defaults); without it, the value is inherited.
  - Worktrees: *Folder* and *Setup script* (per project), and *Delete branch on remove*.
  - Claude sessions: *Config folder* (per project, `board.claudeConfig`: *Default (<$CLAUDE_CONFIG_DIR of
    the app, else ~/.claude>)*, each other `~/.claude*` folder with a `settings.json` or `projects/`, or
    *Choose…*), then worktree and Plan mode for *Board Start* and for *New session*.
  - Board (per project): *None*, *Vikunja* or *Linear*. `claudeConfig` sits in `board` beside the
    tracker: choosing a tracker, or None, keeps it, and a board with only `claudeConfig` is *None*.
    - Vikunja: a project list from Vikunja's MCP `projects_list` (curl with the headers of the server
      added to Claude Code, the same call as `mods/status-hub/board/vikunja.js`, from the board's
      `claudeConfig` dir if it has one), or an id field if that fails.
    - Linear: scope (My issues, Team cycle, Project, View), a team list (`list_teams`), and a project or
      view list (`list_projects` / `list_custom_views`, by team) plus a URL field, then an optional title,
      then *Columns*: `order` and `hidden` as one list (order's names, then hidden names not in it), each
      with Shown/Hidden, ↑ ↓ and ×, an *Add* field, and the names the Board shows for this repo now
      (shared `status.board`) as `+ Name` chips. Any edit writes the whole list as `order` and the hidden
      ones as `hidden`. Every Linear edit keeps `order` and `hidden`.
      Calls go through `node mods/status-hub/board/linear-mcp.mjs call`, signed in from the Board.
      A choice that isn't complete yet (a cycle with no team, a project with no URL) stays a draft
      on screen and isn't written.
  - GitHub: *Account* (defaults and per project), the `github.account` the status hub's PR badges
    run gh as: *Default (…)* or one of gh's github.com logins (`gh auth status --hostname github.com
    --json hosts`, read once per opening). *Default* shows the top-level account for a project, else
    gh's active one. A set account gh isn't logged in as gets its own `(not logged in)` choice.
  - Inbox (projects only): *GitLab*, *GitHub* and *Linear notifications*, the sources this repo adds to
    the sidebar inbox (`inbox.gitlab`, `inbox.github`, `inbox.linear`). The inbox shows once any project
    turns one on; there's no top-level switch.
- Yes/no settings are `Default (on|off)` / `On` / `Off`. *Default* removes the key. Its label shows what
  is inherited: the top-level value for a project, else the reader's built-in.
- Every change is written at once, in order, with a compare-and-swap write that re-reads and retries
  (like Settings' own `save()`). Text fields are written as they're typed. The reference block at the
  top is kept byte for byte; the rest is `JSON.stringify(…, null, 2)`, so hand comments below the
  reference are dropped. Empty groups are pruned; an added project with nothing set stays `{}`.
- A file that doesn't parse shows the error and a *Read again* button, and nothing is written. A value
  the section doesn't understand (a string for a yes/no, a board with two trackers) is named in the
  row, and choosing a control replaces it.
- Clicking *Projects* in the nav reads the file again, so hand edits show.
- `herdr-app do app.settings --section projects` opens it.

When a patch or mod adds a setting to `projects.json`, add it here too (a flag list such as
`SESSION_FLAGS`, or an item in a card in `render()`), and to `REFERENCE` in `mods/patcher/projects.js`.

## What it expects from Herdr's original

`frame/settings/main.js`. If Herdr renames or rewrites these, put the same hooks where the
equivalent code now lives.

- The `import { … } from "herdr";` line (line 5, ending `notify, window } from "herdr";`): the
  `ProjectsSection` import goes right after it.
- `SECTIONS`: an array of `{ id, title, icon }`, with `icon` naming `frame/settings/<icon>.svg`
  (through `I()`). The Projects entry goes after `machines`.
- `init()`: the run of `this.machine… = null;` assignments, then (since 0.1.19)
  `this.wslDistros = [];` and `this.wslListError = null;`, then `this.handle = cx.focus_handle();`.
  `new ProjectsSection(this, cx)` goes right before the `this.handle` line.
- The nav's `on_click` in `render()`: the line
  `if (s.id === "machines") cx.spawn(async (cx) => { await this.loadMachines(); cx.notify(); });`,
  after which the Projects reload goes.
- The body's chained ternary on `this.section` (`"look"`, `"keyboard"`, `"machines"`, …): the
  `"projects"` branch goes after `"machines"`.
- What `projects.js` uses of the Settings view (`host`):
  - `heading(t, text)` and `button(t, id, label, onClick)`, as elements (the cards and their items are
    `projects.js`'s own);
  - `person`, settings.json parsed (for `worktrees.directory`, the Folder row's default).
- `herdr-app check` of `frame/settings` with both files must pass: the patcher checks the whole
  screen folder, copied from Herdr's with the patched `main.js` and our files over it. On Herdr
  0.1.20 Herdr's own Settings screen fails the check (it imports `unavailableLayoutOptions`,
  which the check's `herdr` module lacks), so the patcher accepts the patched screen when Herdr's
  unpatched one fails with exactly the same error (`failsLikeHerdrs` in `main.js`). That error
  stops the check at import, before our code runs: try the Projects section in the app.
- Outside Settings: `mods/status-hub/board/linear-mcp.mjs` (`call <tool> <json>`, printing one JSON line
  `{ok, value}` or `{ok: false, status, error}`), Vikunja's MCP at `https://todo.endor.one/api/v2/mcp`,
  shared `status.board` (`spaces[].repo`/`key`, `boards[key].columns[].title`, for the Columns chips),
  and the shapes of `projects.json` that `mods/my-worktree`, `mods/claude-new`, `mods/issue-board`
  and `mods/status-hub` read; `gh auth status --json hosts` (`hosts["github.com"][].login`, `active`).

## How to check it works

- Open the patcher (`herdr-app do mod.open --name patcher`): `settings-projects` ✓ applied, and
  `frame/settings/main.js`, `frame/settings/projects.js` and `frame/settings/folder.svg` are up to date
  or updated.
- `herdr-app do app.settings --section projects`: the section opens on the focused space's repo.
- Toggle a yes/no setting, then set it back to Default. In `projects.json`, the key comes and goes and
  the reference block is unchanged.
- Board → Vikunja shows your projects as "Parent › Child". Picking one writes `"board": { "vikunja": <id> }`,
  and the Board shows it.
- Board → Linear → Team cycle → a team writes `{ "team": …, "cycle": true }`. Project with no URL writes
  nothing until one is picked or pasted.
- GitHub → Account lists gh's logins. Picking one writes `"github": { "account": "<login>" }` in that
  project (or at the top for Defaults); a project's *Default* label names the top-level account.
- Add a stray comma to `projects.json`: the section shows the error and writes nothing.
- Restart Herdr: Settings still has Projects (the patcher re-applies on Herdr's fresh `frame/settings`).
