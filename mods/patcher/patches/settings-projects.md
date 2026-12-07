# settings-projects

A **Projects** section in Herdr's Settings (Cmd+,) that edits `~/.config/herdr-app/projects.json`:
Defaults, the profiles and every project, with live pickers for the Board.

Made on top of: nothing. It patches only `frame/settings/main.js` in place (`to` = `from` in
`COPIES`), which `use-patched-copies` doesn't touch.

## What it does

- `frame/settings/main.js` (patched in place) gets five hooks. Everything else is in
  `frame/settings/projects.js`, our own file: its source is `mods/patcher/files/frame/settings/projects.js`
  (in `FILES`, installed beside the patched screen, with `folder.svg` for the nav icon and
  `project-settings.js`, the resolver every reader of projects.json shares: a copy of
  `mods/claude-new/project-settings.js`, the master).
- Layers: a setting comes from the project, else its profile (`"profile": "work"` picks
  `profiles.work`), else Defaults (the top level), else built in (`BUILT_IN` in the resolver).
  `board` is taken whole from one layer.
- The section, top to bottom:
  - one row of chips: *Defaults*, each profile, *+ profile*, a divider, then each project and
    *+ Add project*. The focused space's repo is selected on open and marked with a dot. A project chip
    shows the repo's folder name (the full key when two share one).
  - *Add project*: the local spaces' repos that aren't listed yet, as chips, or *Choose folder…*. A folder
    is resolved to its repo's main checkout and written as `~/…`.
  - *+ profile*: a name (`a-z`, `0-9`, `-`, not taken) and *Add*, which writes `profiles.<name> = {}`.
  - A header card. A project: its key, what it sets itself, its *Profile* picker (*None*, each profile,
    `<name> (missing)` for one not in `profiles`; the resolver's error shows under it), and *Remove…*.
    A profile: its name, the projects that use it, what it sets, and *Remove…*, refused while a project
    uses it (checked again when written). Defaults: what they are.
  - Cards, each a titled box of settings, the same in every scope but *Folder* (projects only). A dot
    before a setting's title marks a value set in this scope; without it, the value is inherited.
  - Worktrees: *Folder* (per project), *Setup script* and *Delete branch on remove*.
  - Claude sessions: *Config folder* (`claude.configDir`: the inherited one, each other `~/.claude*`
    folder with a `settings.json` or `projects/`, or *Choose…*), then worktree and Plan mode for *Board
    Start* and for *New session*.
  - Board: the inherited board (*From work (Linear)*, *Default (none)*), *None* (`false`), *Vikunja* or
    *Linear*; on Defaults, *None* is no key. A tracker's own rows show only where it's set.
    - Vikunja: a project list from Vikunja's MCP `projects_list` at the scope's `vikunja.url` (curl with
      the headers of the server added to Claude Code, the same call as `mods/status-hub/board/vikunja.js`,
      from the scope's `claude.configDir` if it has one), or an id field without a URL or if that fails.
    - Linear: scope (My issues, Team cycle, Project, View), a team list (`list_teams`), and a project or
      view list (`list_projects` / `list_custom_views`, by team) plus a URL field, then an optional title,
      then *Columns*: `order` and `hidden` as one list (order's names, then hidden names not in it), each
      with Shown/Hidden, ↑ ↓ and ×, an *Add* field, and the names the Board shows for this repo now
      (shared `status.board`) as `+ Name` chips. Any edit writes the whole list as `order` and the hidden
      ones as `hidden`. Every Linear edit keeps `order` and `hidden`.
      Calls go through `node mods/status-hub/board/linear-mcp.mjs [--profile <p>] call`, as the scope's
      profile's sign-in.
      A choice that isn't complete yet (a cycle with no team, a project with no URL) stays a draft
      on screen and isn't written.
  - Accounts:
    - *GitHub account*, the `github.account` the status hub's PR badges and the GitHub inbox run gh as:
      the inherited one or one of gh's github.com logins (`gh auth status --hostname github.com --json
      hosts`, read once per opening). A set account gh isn't logged in as gets its own `(not logged in)`
      choice.
    - *Git email* (`git.email`) and *Vikunja server* (`vikunja.url`): text fields, written once the
      resolver's `check()` takes them (a red note says why not), removed when emptied.
    - *Linear sign-in*: whether the scope's profile (none on Defaults) is signed in
      (`linear-mcp.mjs [--profile <p>] status`) and its token file, with *Sign in* / *Sign in again*
      (`login`, up to 5 minutes in the browser).
  - Inbox: *GitLab*, *GitHub* and *Linear notifications* (`inbox.gitlab`, `inbox.github`,
    `inbox.linear`). Only repos listed as projects count; the inbox shows once one has a source on.
- Yes/no settings are `<source> (on|off)` / `On` / `Off`. The first removes the key. Its label shows what
  is inherited and from where: *From <profile>*, else *Default* (Defaults' value or the built-in).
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
- Outside Settings: `mods/status-hub/board/linear-mcp.mjs` (`[--profile <p>] call <tool> <json>`,
  `status`, `login`, printing one JSON line `{ok, …}` or `{ok: false, status, error}`), Vikunja's MCP at
  `<vikunja.url>/api/v2/mcp`,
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
- Accounts → GitHub account lists gh's logins. Picking one writes `"github": { "account": "<login>" }` in
  that scope; a project whose profile sets one shows *From <profile> (<login>)*.
- *+ profile* `test`, then pick it in a project: the project's header says *Profile test*; *Remove…* on
  `test` is refused until the project picks *None*. A name like `Bad` isn't accepted.
- A project with `"profile": "nope"` by hand: its picker shows `nope (missing)` and the error under it.
- Add a stray comma to `projects.json`: the section shows the error and writes nothing.
- Restart Herdr: Settings still has Projects (the patcher re-applies on Herdr's fresh `frame/settings`).
