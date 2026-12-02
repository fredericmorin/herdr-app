# board-tab

The tab bar gets a **Board** button after Files / Changes. It shows the focused space's Board tab, a
tab whose only pane is the issue board (`mods/issue-board`), and makes one when the space has none.

Made on top of: `use-patched-copies` (it touches no line of the base). The patch has one line of
context (`diff -U1`): the `+` line two lines above is changed by both the base and
`open-all-worktrees`, so it must stay out of the hunk.

## What it does

- `my-tabs`, `render()`: after the Changes button, a `board-tab` button (board icon
  `mods/issue-board/board.svg`, "Board", the panel buttons' look without an on state) runs
  `keybind.board`.
- Depends on `mods/keybind`'s `board` command (it finds the focused space's tab with an
  `issue-board` pane and selects it, else `tab.new {space, name: "Board", mod: "issue-board",
  props: {space}}`), which `keybind-float` keeps loaded. `cmd-b` (`layout:my-main` in
  `keys.json`) and the status bar's ticket (`status-ticket-pr`) run the same command.
- The Board itself is the `issue-board` mod in a tab; it draws its `props.space`'s entry in the
  hub's `status.board` (each space with a Board tab has its own, see `mods/status-hub/README.md`).

## What it expects from Herdr's original

- `mods/tabs/main.js`, `render()`: the bar's chain with
  `.when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))`
  directly followed by `.when(w?.buttons, el => el.child(button("minimize", …`.
- `h_flex`, `svg`, `run`, `t` (the theme) and `stop` (`(_e, cx) => cx.stop_propagation()`) in scope there.
- `tab.new {space, name, mod}` makes a tab whose only pane is that mod, and `panes()` reports a
  mod pane's `mod` (`herdr.d.ts`).

## How to check it works

1. The tab bar shows `+`, the VS Code logo, Files, Changes, then Board.
2. Click Board: a "Board" tab opens in this space and shows its board. Click it again: the same tab
   is selected, no second one.
3. Go to another space and click Board: that space gets its own Board tab, showing its board.
   Switch between the two spaces: each Board tab keeps showing its own space's board, at once.
4. `cmd-b` does the same as the button; on the Board tab, `cmd-n` opens New task.
5. `mods/my-tabs/GENERATED.md` lists `board-tab`.
