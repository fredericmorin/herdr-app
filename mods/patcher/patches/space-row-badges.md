# space-row-badges

Shows each space's pull request (GitHub) or merge request (GitLab) at the right of its row,
from the status hub's `status.reviews`, and a Claude icon per Claude Code session in the
space right after its name. Adapted from Better Sidebar (github.com/munza/herdr-mods, Apache 2.0).

Made on top of: `use-patched-copies`. Its `spaces.js` hunks have one line of context
(`diff -U1`), clear of `space-git-tail`'s and `spaces-git-from-hub`'s. Depends on `mods/status-hub` (patch `run-status-hub`),
which finds the PRs/MRs (gh, glab) and publishes them; the copy runs no git, gh or glab.
The Claude icons are in this patch, not one of their own: they go between the name and the
tail, next to the tail line this patch changes for the badge, so separate patches would each
break the other's context.

## What it does

- `my-sheet-side` (the Spaces list): new file `pr-status.js` with the badge only, `prBadge(id, entry, t)`, drawing
  a hub entry `{ branch, items, error? }` (shape in `mods/status-hub/README.md`). Each row
  with an item ends with its icon (`mods/status-hub/icons/<look.icon>.svg`) and `#42`
  (GitHub) or `!42` (GitLab) in `theme()[look.tone]`: green Open, gray Draft, purple Merged,
  red Closed, red Conflicts, red Checks failed, yellow Changes requested, blue Needs approval,
  green Approved, checks running, green Ready to merge (with `✓`). `+N` when the branch has more open ones.
  An open one set to auto-merge (`item.autoMerge`) has the hub's clock icon (`auto-merge`)
  in blue (`ansi4`); its number keeps the state color.
  Right after the number, an open or draft one's CI (`item.ci`): a ring in `theme().working`
  pulsing (opacity 1 to 0.3, 1 s) while checks run, a still `dim` ring while they're queued, a
  yellow (`ansi3`) square while they wait on someone (a manual job or an approval), a green (`ansi2`) dot once they passed, a red (`ansi1`) one when they failed;
  nothing without CI, and none beside `✓` (ready to merge implies passed). The icon's color
  stays the review state, so a conflicted PR with passing checks is a red icon with a green dot.
  The tooltip names repository, number, `look.label`, "Auto-merge on", the CI line ("Checks running",
  "Checks queued", "Checks waiting on someone (manual job or approval)", "Checks passed", "Checks failed: <names>") and title. Cmd-click (Ctrl-click off macOS) opens its `url`; a plain
  click still selects the space. When the lookup failed and nothing is known, a dim `PR ?`
  (`MR ?` when the error is glab's: the entry names no host) holds the error in its tooltip;
  a known item stays, marked stale in its tooltip.
  While the hub's gh/glab lookup for the row runs (`entry.refreshing`), the badge pulses
  (opacity 1 to 0.4, 1.2 s, gpui-kit's `loop`); with nothing known yet, a dim
  `pull-request` icon pulses in its place. Nothing is added beside it, so the row doesn't shift.
- A plain click on the row that is already selected asks the hub for a fresh lookup: it
  writes shared `status.look = { where, at }` (README.md) instead of `space.select`, which
  changes nothing there. A click on another row selects it, and the hub looks at it then.
- A row shows the hub's entry only while its `branch` equals the row's git branch
  (`g?.branch`), so a branch switch hides the old badge at once, before the hub looks again.
- `my-sheet-side`, Claude icons: new file `claude-icons.js`, `claudeIcons(space, t)`. For every
  agent in `agents()` whose `space` is the row's and whose `program.key` is `claude`, one
  12px icon (the program table's `program.icon`: `icons/claude.svg` unless `programs.json`
  changes it), 3px apart, in the agents list's order, right after the space's name and
  before its git tail (branch text, counts, ahead/behind), so before the badge too. A
  `blocked` agent's icon (waiting on you) is drawn one color, `theme().blocked` (red); a `done`
  one (finished while you weren't looking) in `theme().done` (blue). `working` keeps the
  program's own look at its full 12px, centered in a 16px box with a ring drawn over it (the
  ring crosses the icon's corners)
  (new file `halo.svg`: a faint full circle, stroke 2.6, and a 150° arc in 8 segments fading
  from full to clear, a comet tail) in Claude's orange `#D97757`, one turn every 1500 ms with
  gpui-kit's `spin`. Chosen over a plain thin arc, which looked choppier at `spin`'s frame rate; the row's other icons sit 3px from the box.
  `idle` is the program's own look dimmed (opacity 0.4). The session with the keyboard
  (`focused`: one agent in the whole sidebar) keeps its status look centered in a box 22px tall and at least 22px wide (the working ring's
  16px plus 2px padding and the border, so the box never changes size with the status), 2px side padding,
  5px corners, 1px sides in `theme().foreground` at 25% (`#rrggbb` + `40`) and a 2px `theme().muted`
  bottom that curves up into the corners (a second box with the same corners and only
  `border_b(2)`, laid over the first: an element has one border color). Only
  agents count: a terminal where Claude has exited (a shell again) has none, and sub-agents
  without a pane aren't in `agents()`. A space with none adds nothing to its row (an empty
  array, so no extra gap). The collapsed rail draws no icons. A click on an icon runs `pane.focus { pane: a.pane }`, which shows
  that session's space and tab and gives it the keyboard; the icon stops the press and release so the
  row neither selects its space nor starts a drag (a drag can't start on an icon).

## What it expects from Herdr's original

- `mods/sheet-side/spaces.js` (`SpaceList`):
  - The `import { spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared,
    watchFolder, window, checking, layoutOptions } from "herdr";` line: the patch's own imports
    go on the line after it (`prBadge`, `claudeIcons`). Relies on `shared`, `setShared` and
    `panes` being imported there, and on the module's `place(s, ps)`.
  - `row({ w, i, g, tree }, t, fill, fromIndex, sp)`: the line
    `.child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),` as the last child of
    the row's `h_flex()`, closing `row()`, right after the name's
    `.child(div().flex_initial()….child(emoji && !tree ? … : w.name))`. The Claude icons
    (`claudeIcons(w.id, t)`; `w.id` is the real space's id even on a worktree row, where
    `space-git-tail` copies `w` but keeps `id`) go between the two, the badge after the tail,
    and a `review(w, g)` method right after `row()`. It reads
    `shared("status.reviews")?.[JSON.stringify([w.machine ?? null, place(w, panes())])]`: the
    hub's `where`, the same key as the list's location key. The row's own `on_mouse_down` /
    `on_mouse_up` drive drag and select, so the badge stops modified presses.
  - `row(...)`'s `on_mouse_up("left", ...)` ending in
    `} else if (from === w.id) run("space.select", { id: w.id });`, with `const on = w.active;`
    earlier in `row()`: the already-selected case goes in a branch before it.
  - The row is `h(30)` (`h(28)` for a worktree) with `gap(9)`: the working ring's 16px box and
    the focused session's 22px box fit.
- Icon paths are `mods/status-hub/icons/…`, the hub's own, and `mods/my-sheet-side/halo.svg`
  (this patch's own file; the path names the copy, not Herdr's `sheet-side`).
- `herdr`'s `agents()` with `space`, `pane` (the same ids as `spaces()`), `status`, `focused` (true
  for the one agent with the keyboard, not one per space) and `program.key`, `program.icon`,
  `program.tint`; `pane.focus {pane}` switching to the pane's space and tab; `theme().foreground` as `#rrggbb` (anything else draws the sides solid).

## How to check it works

- A space on a branch with an open PR shows its icon and number at the right; hovering
  shows the title, state and checks.
- Push to it: a dim ring follows the number while CI is queued, a pulsing one while it runs, then a green or red dot. A draft with
  CI shows the same dots.
- Cmd-click the number: the PR opens in the browser and the space isn't selected or
  dragged. A plain click selects the space.
- Select another space: its badge pulses for as long as gh/glab runs, then stays still.
- Click the selected space's row again: its badge pulses again, even right after the last look.
- Switch the branch: the old PR disappears at once, the new one (if any) appears.
- `gh auth logout` (or no network): a dim `PR ?` with the error, or the last PR marked
  stale; the list still works. A gitlab.com remote without glab: `MR ?` ("glab not installed").
- A space with two Claude Code sessions shows two Claude icons right after its name, before
  its branch and counts; a space with none shows none, its row as before.
- A session waiting for input shows a dimmed icon; send it a message: the icon,
  full size, inside an orange ring with a fading tail, turning every 1.5 s while it works. One asking permission is red, between two `!`; one that finished in an unselected space is blue,
  then dimmed once you look at it. Exit one (`/exit`): its icon goes.
- Click into a Claude session: its icon, and only its, sits in a faint box in the text color with a muted
  solid curved bottom, whatever its status (dimmed, ringed, red, blue). Click a shell or
  another space's session: the box moves with the keyboard; no icon has it while a
  non-Claude pane has the keyboard.
- Click a Claude icon in another space's row (or one in another tab of this space): that space and
  tab show, and that session has the keyboard (its icon gets the box).
- Fold the sidebar to its rail (the sidebar button): the rail shows no icons.
