# context-tab

The tab bar gets a **Context** button, last in the bar. It shows the focused space's Context tab, a tab
whose only pane is the Claude context view (`mods/claude-context`), and makes one when the space has none.

Made on top of: `use-patched-copies` (it touches no line of the base). It goes at the end of the bar's
chain, not beside Board: the lines after Changes belong to `board-tab`.

## What it does

- `my-sheet-tabs`, `render()`: the bar's last line (the `close-window` button of the window-buttons
  `.when`) loses one `)` and its `;`, and a `context-tab` button follows it in the right-hand group
  (icon `mods/claude-context/context.svg`, "Context", the Board button's look) that runs
  `keybind.context`. On macOS the bar draws no window buttons, so it shows right after Board; on
  Linux and Windows it comes after the window buttons.
- Depends on `mods/keybind`'s `context` command (it selects the focused space's tab with a
  `claude-context` pane, else `tab.new {space, name: "Context", mod: "claude-context", props: {space}}`),
  which `keybind-float` keeps loaded.
- The view itself is the `claude-context` mod in a tab; it shows its `props.space`'s folder and repo.

## What it expects from Herdr's original

- `mods/sheet-tabs/main.js`, `render()`: the bar's `return h_flex()…` chain ending with the
  right-hand group's `.when(w?.buttons, …)` and its last line
  `.child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));`,
  then `  }` closing `render()`.
- `h_flex`, `svg`, `run`, `t` (the theme), `stop` (`(_e, cx) => cx.stop_propagation()`) and
  `panelLabels` in scope there.
- `tab.new {space, name, mod, props}` makes a tab whose only pane is that mod, and `panes()` reports a
  mod pane's `mod` (`herdr.d.ts`).

## How to check it works

1. The tab bar's right side shows the VS Code logo, Files, Changes (when on), Board, then Context.
2. Click Context: a "Context" tab opens in this space and shows its Base, Memory and Skills sections.
   Click it again: the same tab is selected, no second one.
3. Go to another space and click Context: that space gets its own Context tab, for its own repo.
4. `mods/my-sheet-tabs/GENERATED.md` lists `context-tab`.
