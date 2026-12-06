# vscode-button

The tab bar gets an **Open in VS Code** button (VS Code's full-color logo) at its right, first of
the buttons there (then Files / Changes when on, Board, Context), opening the focused space's
worktree in VS Code.

Made on top of: `use-patched-copies` (only for consistency: it touches no line of the base).
The patch has one line of context (`diff -U1`): the lines after Changes belong to `board-tab`, the
bar's last line to `context-tab`, so it goes at the start of the right-hand group.

## What it does

- `my-sheet-tabs`, `render()`: the right-hand group (`h_flex().h(TAB_HEIGHT).self_end()…`) starts
  with an `open-vscode` button, the bar's own `button()` helper (28px, hover background, tooltip
  "Open in VS Code") holding the logo at 28px so it fills the button. It runs
  `mod.open {name: "vscode"}`.
- Depends on `mods/vscode` (its `main.js` opens the folder and closes itself; its `icon.png`, VS Code's `Code.icns` converted with `sips -s format png -Z 64`).

## What it expects from Herdr's original

- `mods/sheet-tabs/main.js`, `render()`: the right-hand group
  `.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()` directly followed by
  `.when(panelIcons && enabled.includes("files"), …)`; the button goes between them.
- `button(id, icon, label, action, round = false, size = …)` defined in `render()` (28px when not
  round), and `image` (gpui-kit) and `run` (herdr) imported.
- The bar's width sums (`tabRoom`, `panelLabels`) don't count this button: on a narrow window
  the tabs scroll sooner.

## How to check it works

1. The tab bar shows the tabs and `+`; at the right, the VS Code logo, then Files / Changes (when on), Board and Context.
2. Click the logo in a space on this computer: VS Code opens that worktree's git root.
3. Click it in a space on another machine: VS Code opens it over Remote-SSH.
4. `+` still opens the new menu.
