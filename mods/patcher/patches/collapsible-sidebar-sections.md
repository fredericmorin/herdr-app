# collapsible-sidebar-sections

The sidebar's Spaces and Agents lists fold to their header: click the title (a chevron after
it says which way) and the list goes, its block shrinks to the header, and the lists below
or above take the room. Click again and it comes back at the size it had. Each list remembers
it across restarts. The rail (the folded sidebar) shows every list, folded or not.

Made on top of: `use-patched-copies`. Its hunks have one line of context (`diff -U1`): the Spaces
heading is two lines above the + button that `new-space-here` changes, whose hunk uses one line
of context too.

## What it does

- `my-sheet-side`, the `spaces` and `agents` parts: the heading's title is a button
  (`sectionTitle`) that flips `section.folded` (the copy's `localStorage`, which is kept per
  part since the parts have different props). Folded, `syncSection` resizes the block
  (`layout.resize`) to the header's height and the mod hides the list:
  - `spaces`: 31 px (the heading's `mt(1)` and 30 px), plus 28 px on macOS outside full screen,
    where the search field sits above the heading;
  - `agents`: 36 px (the heading's `mt(6)` and 30 px). Its "Agents show up here…" line hides too.
  Unfolded, it gives the block back the size it had before folding (`weight: 1` from the
  layout). It runs on every draw, so it folds the block again when the layout comes back
  unfolded and lets it out while the sidebar is the rail.
- `my-main`: the `spaces` and `agents` blocks' `min` goes from 90 to 31 and 36:
  `layout.resize` doesn't go below `min`. Dragging the line between two lists can now shrink
  one to its header too (on macOS the Spaces search field can then be cut off).
- `mods/inbox` (our own mod, not this patch) folds the same way, with the same three
  methods; its block's `min` is in `sidebar-inbox`.

## What it expects from Herdr's original

- `layouts/main.json`: the `spaces` and `agents` blocks inside `sidebar-lists`, each with
  `"min": 90,` right before its `"content": { "mod": "sheet-side", "props": { "part": … } }`.
  The mod resizes the blocks by those ids (`syncSection`'s `id`).
- `mods/sheet-side/main.js` (`SheetSide`):
  - `init()`: `const persist = !checking();` (the fold is read after it).
  - `spaceList(t, narrow, mac, width)` starting with
    `const searchRow = mac && !narrow && !window()?.fullscreen;`; the search row
    (`this.search(…)`, 28 px) then `this.heading(t, narrow ? "" : "Spaces").mt(1)…`; the list's
    last line `.children(spaceRows));` (it gets `.hidden()` while folded, so the active-space
    scrolling and the ordering keep running).
  - `agentList(t, narrow)` starting with `const grouped = groupedBySpace();`, its heading
    `this.heading(t, this.agentsTitle(t)).mx(8).mt(6).child(sort)`, the
    `.when(!narrow && agents().length === 0, …)` line, and the list
    `.overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))` (hidden while
    folded; `rows()` still runs, so `setAgentOrder` keeps `agent.next` / `agent.prev` in the list's order).
  - `heading(t, title)` as `h_flex().h(30)…child(title)`; `findNode` (sidebar.js), `layout`,
    `run` and `icon` (menus.js) in scope; `render()` right after `agentList()` (the three
    methods go before it).

## How to check it works

1. Click "Spaces" in the sidebar: the list goes, the chevron turns right, Agents and Inbox
   grow into the room. The + still makes a space.
2. Click it again: the list comes back at its size.
3. The same with "Agents" (the sort button still opens its menu) and "Inbox".
4. Fold one, then fold the sidebar to the rail (the sidebar button): every list shows.
   Widen it again: the folded one folds again.
5. Fold one and quit Herdr: it starts folded.
