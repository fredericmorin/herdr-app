# new-space-here

New space starts where you are: the focused terminal's folder, else the shown space's
first terminal's, instead of what Herdr picks when the focus isn't on a terminal (the folder
the space was made in, or home).

Made on top of: `use-patched-copies`. Copied from flozero/herdr-mods (made there on top of
`new-worktree-dialog`) and rebuilt on this base. Hunks use one line of context so it
applies in any order with the other patches: `new-menu`'s New space row (`open-all-worktrees` changes the
rows two lines below it; its own `new-menu` hunks also use one line of context for this),
and `sheet-side`'s Spaces + button (`collapsible-sidebar-sections` changes the `"Spaces"` heading
two lines above it, also with one line of context).

## What it does

- `my-new-menu` (+ in the tab bar): New space passes `{ folder, machine }`.
- `my-sheet-side`: the + beside the sidebar's Spaces heading, and each machine group's + (and
  its "New space there" row) when the shown space is on that machine.
- Herdr's space right-click menu has no New space item since 0.1.19, and the footer's machine
  menu makes a space only on a machine with none, so neither is changed.

## What it expects from Herdr's original

- `mods/new-menu/main.js`: `const KNOWN = "new-menu.agents";` and a blank line, then the
  functions (`here()` goes before `function shortcut(name)`), and the row
  `"New space", () => run("space.new"), shortcut("space.new")`. `spaces` and `panes` are imported.
- `mods/sheet-side/spaces.js`: the exported `place(s, ps)` ending `|| s.folder;` then `}`
  (`here()`, exported, goes after it), and the machine rows' two
  `run("space.new", { machine: m ?? "" })` (the header's + and the empty group's row).
  `spaces` and `panes` imported from `"herdr"`.
- `mods/sheet-side/main.js`: the import `import { SpaceList } from "./spaces.js";` (`here`
  is added to it) and `spaceList()`'s
  `this.button(t, "sheet-new-space", "plus", "New space", () => run("space.new"))`.

## How to check it works

- `cd` somewhere in a terminal, click a mod pane (Files), then + → New space: the new
  space's terminal starts in that folder.
- The same with the + beside the sidebar's Spaces heading, and a machine group's +.
