# use-patched-copies

The base patch: `my-main` shows the patched copies, the copies open each other, and the
layout runs the patcher. Every other patch is made on top of this one.

## What it does

- `layouts/main.json` → `my-main.json`: every `sheet-side` block (the sidebar's `sidebar-top`,
  `spaces`, `agents` and `sidebar-footer`, told apart by `props.part`) shows `my-sheet-side`, the
  `tabs` block shows `my-sheet-tabs`, and a floating `patcher` block on the root runs the
  patcher at every start (it draws nothing; a mod only runs while it has a place in the layout).
- `mods/sheet-side` → `my-sheet-side`: the popups it opens on itself (the space right-click
  menu, the footer's machines menu) open the copy, and the space menu's worktree items open
  `my-worktree`.
- `mods/sheet-tabs` → `my-sheet-tabs`: the + button opens `my-new-menu`, and the hidden-tab
  counts at either end of the tab bar list those tabs in a popup of the copy.
- `mods/new-menu` → `my-new-menu`: New worktree… and Open worktree… open `my-worktree`.

Herdr's own `sheet-pane` (pane headers), `menu` (tab and terminal right-click menus) and
`agents` (the Agents sort popup) stay Herdr's: no patch changes them.

Nothing changes for the person by itself: the copies behave like Herdr's until other
patches change them.

## What it expects from Herdr's original

- `layouts/main.json` (Herdr's "Herdr" layout since 0.1.19):
  - The root's `"terminal_padding": [ 6, 18 ],` right before `"children": [`; the floating
    list goes between them.
  - Blocks with `"mod": "sheet-side",` (four, each with `props.part`: top, spaces, agents, foot)
    and `"mod": "sheet-tabs"` (the `tabs` block), in Herdr's formatting (2-space indent, one
    key per line).
  - If Herdr moves, renames or adds blocks: every `sheet-side` block shows `my-sheet-side`,
    every `sheet-tabs` block shows `my-sheet-tabs`, the `patcher` floating block sits on the root.
- `mods/sheet-side/main.js`: `footer()`'s
  `openOverlay({ mod: "sheet-side", kind: "popup", width: 220, height: 320, props: { menu: "machines" } })`.
- `mods/sheet-side/spaces.js`: `SpaceList.menu(w)`'s
  `openOverlay({ mod: "sheet-side", kind: "popup", width: 216, height: 260, props: { menu: "space", space: w.id } })`.
- `mods/sheet-side/menus.js`: `SidebarMenu.spaceItems()`'s `worktree(label, action)` helper,
  `openOverlay({ mod: "worktree", kind: "dialog", …, props: { space: id, action } })`.
- `mods/sheet-tabs/main.js`: the + button,
  `button("tab-new", svg(…plus.svg…), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))`,
  and (since 0.1.21) `render()`'s `more(side, hidden)` helper, the hidden-tab count whose click
  opens `openOverlay({ mod: "sheet-tabs", kind: "popup", width: 220, …, props: { hidden } })`.
  Its icons load from Herdr's folders (`mods/sheet-tabs/foot-*.svg`, `mods/tabs/win-*.svg`),
  which stay, so the copy needs no asset changes.
- `mods/new-menu/main.js`: the rows `this.row("worktree", …)` (New worktree…) and
  `this.row("worktree-open", …)` (Open worktree…) each call `openOverlay({ mod: "worktree", … })`.
- `sheet-side` and `sheet-tabs` each have their own `sidebar.js` (the same file in both), so
  each copy brings its own. A copy keeps its own `localStorage` (machine and helper folds,
  Idle open), separate from Herdr's `sheet-side`; shared state (`space.colors`,
  `agents.sort`, sidebar widths) is common.

Not in the patch: clicks on `my-main` (theme, sizes) live in `layouts/.state/my-main.json`
and survive each rebuild. The layout's options (Settings › Look: pane gaps, sidebar button,
space marks, helpers) come with `main.json` and are saved under `layouts.my-main` in
settings.json.

## How to check it works

- The patcher window lists every copy, no `layouts/my-main.error`.
- `herdr-app status` shows `"layout": "my-main"` and a float `patcher` with 0×0 bounds.
- Right-click a space (the menu is `my-sheet-side`'s), click + in the tab bar
  (`my-new-menu`), and the footer's machine button: each menu opens.
- With more tabs than fit, click a hidden-tab count (`‹ 3`, `2 ›`): the list opens and Enter
  or a click selects a tab.
