# collapsible-sidebar-sections

The sidebar's Spaces and Agents lists fold to their header: click the title (a chevron after
it says which way) and the list goes, its block shrinks to the header, and the lists below
or above take the room. Click again and it comes back at the size it had. Each list remembers
it across restarts. The rail (narrow sidebar) shows every list, folded or not.

Made on top of: `use-patched-copies`. The `mods/spaces/main.js` hunks use one line of context:
the title line (`"Spaces"`) is two lines above the + button that `new-space-here` changes, whose
hunk uses one line of context too for this.

## What it does

- `my-spaces` and `my-agents`: the title in the list's header is a button (`sectionTitle`)
  that flips `section.folded` (the mod's `localStorage`). Folded, `syncSection` resizes the
  block (`layout.resize`) to the header's height (`spaces` 31 px; `agents` 42 px: 41 px of
  header and the 1 px border above it) and the mod draws only the header. Unfolded, it
  gives the block back the size it had before folding (`weight: 1` from the layout).
  It runs on every draw, so it folds the block again when the layout comes back unfolded
  (every start, a layout reload) and lets it out while the sidebar is the rail.
- `my-main`: the `spaces` and `agents` blocks' `min` goes from 90 to their header's height
  (31, 42): `layout.resize` doesn't go below `min`. Dragging the line between two lists can
  now shrink one to its header too.
- `mods/inbox` (our own mod, not this patch) folds the same way, with the same three
  methods; its block's `min` is in `sidebar-inbox`.

## What it expects from Herdr's original

- `layouts/main.json`: the `spaces` and `agents` blocks inside `sidebar-lists`, each with
  `"min": 90,` right before its `"content": { "mod": … }`. The mods resize the blocks by
  those ids (`syncSection`'s `id`).
- `mods/spaces/main.js`:
  - `init()`'s `this.folded = new Set(…"machines.folded"…)` line (the fold is read after it);
  - a blank line then `render() {` (the three methods go before it), `find`, `layout`,
    `run`, `svg` and `h_flex` in scope;
  - in `render()`, `const collapsed = narrow();` (the rail) then `const palette = […]`;
  - the header `h_flex().h(31)…` with `.when(!collapsed, el => el.child("Spaces"))`: the
    31 is `syncSection`'s `head`;
  - the list's last line `.children(list));` (it gets `.hidden()` while folded, so the
    active-space scrolling and the ordering in `grouped()` keep running).
- `mods/agents/main.js`:
  - `init()` returning early for the sort popup (`props()?.sortMenu`), then
    `this.migratingPins = new Set();`;
  - a blank line then `render(cx) {`, and in it `const collapsed = narrow();` then
    `const sort = sortOf();`;
  - the header (`.h(41)`, under the block's `.border_t(1)`: `head` 42) with
    `.child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))`;
  - `.when(list.length === 0 && !collapsed, …)` (the "No agent status yet" line) and
    `.child(v_flex().id("ag-list")…children(rows))`.
  - A local `fold` already exists in `render()` (a row's sub-agent chevron): the fold flag
    is `hideList`.

## How to check it works

1. Click "Spaces" at the top of the sidebar: the list goes, the chevron turns right, Agents
   and Inbox grow into the room. The + still makes a space.
2. Click it again: the list comes back at its size.
3. The same with "Agents" (the sort button still opens its menu) and "Inbox".
4. Fold one, then collapse the sidebar to the rail (the brand bar's button): every list
   shows. Widen it again: the folded one folds again.
5. Fold one and quit Herdr: it starts folded.
