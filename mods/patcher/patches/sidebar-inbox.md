# sidebar-inbox

Shows the `inbox` mod (GitLab, GitHub and Linear: what's waiting on you, and the agents that need you or
finished while you weren't looking) in `my-main`'s sidebar, under the agents list.

Made on top of: `use-patched-copies`. Its hunk has the base's `"mod": "my-sheet-side"` line as
context (it changes no line of the base).

## What it does

- `layouts/my-main.json`: `sidebar-lists` gets a third block, `inbox`, after `agents`,
  sized like its siblings (`weight: 1`), with `min: 36`, its header's height (6 px above a
  30 px heading, as the Agents list), so the mod can fold it to its header (`syncSection`, as
  `collapsible-sidebar-sections` does for Spaces and Agents). The column's divider draws the
  line above it. When the sidebar is folded to its rail, the mod draws an icon with the
  unread count instead of the list (it reads the `sidebar` block's width: under 160 px, as
  `my-sheet-side` does).
- Depends on `mods/inbox` (our own mod: `main.js` draws it, `inbox.py` asks GitLab through
  `glab`, GitHub through `gh`, and Linear through the Board's `linear-mcp.mjs`). Its sources
  are set per project in `projects.json`: `"inbox": { "gitlab": true, "github": true,
  "linear": true }` in a project reads that repo's GitLab project and github.com repo (from its
  remotes) and turns on Linear. Its `mod.json` stays `"place": "none"`: this block is the only
  place it shows.
- It's off until a project turns a source on (Settings → Projects → a project → Inbox). While
  off, the mod hides this block by its id (`layout.hide inbox`, which lasts until the app
  quits, not written to the layout) and asks nothing. The block is always in the layout so the
  mod starts at launch, reads the settings, and shows the block when one is on.

## What it expects from Herdr's original

- `layouts/main.json`: a column with `"id": "sidebar-lists"` whose `children` end with the
  `agents` block, whose last lines are `"mod": "sheet-side",` (`"my-sheet-side"` after the
  base), `"props": { "part": "agents" }`, then the block's closing `}` and the array's `]`. The inbox block is added
  after that `}`. If `agents` moves or `sidebar-lists` goes away, put the block after
  whatever list ends the sidebar. Keep its id `inbox`: `mods/inbox/main.js` (`BLOCK`) hides
  it by that id.

## How to check it works

1. `grep -n '"inbox"' ~/.config/herdr-app/layouts/my-main.json`: the block is there.
2. With no project's `inbox` turning a source on in `projects.json`, the sidebar shows no inbox.
3. Set `"inbox": { "gitlab": true }` in a project with a GitLab remote: within a second an "Inbox"
   list shows under the agents (it says "Loading…" until the first fetch ends, then lists that
   project's GitLab to-dos and replies).
4. Fold the sidebar to its rail (the sidebar button): the list turns into an inbox icon.
5. Turn it off again: the block goes within a second and the Dock badge clears.
