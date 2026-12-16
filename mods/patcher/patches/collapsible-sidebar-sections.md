# collapsible-sidebar-sections

The sidebar's Spaces and Agents lists fold to their header: click the title (a chevron after
it says which way) and the list goes, its block shrinks to the header, and the lists below
or above take the room. Click again and it comes back at the size it had. Each list remembers
it across restarts. The rail (the folded sidebar) shows every list, folded or not.

The lines between the lists resize the unfolded ones, past a folded one: with Agents folded,
dragging either line around it trades height between Spaces and Inbox.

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
  `layout.resize` doesn't go below `min`.
- Resizing: `my-main`'s `sidebar-lists` is `"resizable": false`, because Herdr's own drag resizes
  the two blocks that touch: a folded one between two lists took the drag, and `syncSection` put
  it right back. `resizeHandle` draws a 6 px handle instead, at Spaces' bottom edge and at Inbox's
  top edge, and trades height with the nearest unfolded list on the other side (Agents, else the
  far one; none: no handle). Those two edges are enough: the line under Spaces only has Spaces
  above it, the one over Inbox only has Inbox below it. It changes the two lists' weights and keeps
  their sum; no list gets shorter than 90 px, the `min` Herdr gives them.
- `mods/inbox` (our own mod, not this patch) folds and resizes the same way, with the same four
  methods; its block's `min` is in `sidebar-inbox`.

## What it expects from Herdr's original

- `layouts/main.json`: the column `sidebar-lists`, its `"type": "column",` right before its
  `"divider"`, with lists sized by weight (a folded one is the only one in px).
- `layouts/main.json`: the `spaces` and `agents` blocks inside `sidebar-lists`, each with
  `"min": 90,` right before its `"content": { "mod": "sheet-side", "props": { "part": … } }`.
  The mod resizes the blocks by those ids (`syncSection`'s `id`).
- `mods/sheet-side/main.js` (`SheetSide`):
  - `init()`: `const persist = !checking();` (the fold is read after it).
  - `spaceList(t, narrow, mac, width)` starting with
    `const searchRow = mac && !narrow && !window()?.fullscreen;`; the search row
    (`this.search(…)`, 28 px) then `this.heading(t, narrow ? "" : "Spaces").mt(1)…`; the list's
    last line `.children(spaceRows));` (it gets `.hidden()` while folded, so the active-space
    scrolling and the ordering keep running). The resize handle goes after the list, and the
    returned `v_flex().size_full().min_h(0).text_size(13)` gets an id and `on_size_change`
    for the list's height.
  - `agentList(t, narrow)` starting with `const grouped = groupedBySpace();`, its heading
    `this.heading(t, this.agentsTitle(t)).mx(8).mt(6).child(sort)`, the
    `.when(!narrow && agents().length === 0, …)` line, and the list
    `.overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))` (hidden while
    folded; `rows()` still runs, so `setAgentOrder` keeps `agent.next` / `agent.prev` in the list's order).
  - `heading(t, title)` as `h_flex().h(30)…child(title)`; `findNode` (sidebar.js), `layout`,
    `run` and `icon` (menus.js) in scope, `settings` added to the `herdr` import; `render()` right
    after `agentList()` (the four methods go before it).

## How to check it works

1. Click "Spaces" in the sidebar: the list goes, the chevron turns right, Agents and Inbox
   grow into the room. The + still makes a space.
2. Click it again: the list comes back at its size.
3. The same with "Agents" (the sort button still opens its menu) and "Inbox".
4. Fold one, then fold the sidebar to the rail (the sidebar button): every list shows.
   Widen it again: the folded one folds again.
5. Fold one and quit Herdr: it starts folded.
6. Fold Agents and drag the line above it, then the one below: both move its header and trade
   height between Spaces and Inbox. Unfold it: each line resizes the two lists it separates.
7. Fold Spaces or Inbox: the line next to it no longer drags (no row-resize cursor).
