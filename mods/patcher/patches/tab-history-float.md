# tab-history-float

Keeps the `tab-history` mod running in `my-main`, so `ctrl--` (`tab-history.back` in
`keys.json`) goes back to the previously shown tab, like VS Code's Go Back.

Made on top of: `use-patched-copies` (only for consistency: it touches no line of the base).

## What it does

- `layouts/my-main.json`: the `work-bottom` row (the 8 px strip under the sheet) gets its own
  `floating` list holding a `tab-history` block. The mod draws nothing (0×0); it only has to
  stay alive to see every tab switch. On `work-bottom` rather than the root's `floating` list
  because `sync-new-worktrees` changes that list's lines, and `work` and `tabs` have their own
  (`keybind-float`, `run-status-hub`). Before Herdr 0.1.19 it was on the status row, which is gone.
- Depends on `mods/tab-history` (its `main.js` records the tabs left and selects the
  previous one on `back`) and the `ctrl--` binding in `keys.json`.

## What it expects from Herdr's original

- `layouts/main.json`: a node with `"id": "work-bottom"` followed directly by
  `"type": "row",`, and no `floating` key of its own. Any node that is always in the layout
  and never hidden works if `work-bottom` goes away.

## How to check it works

1. `herdr-app status`: `floats` lists `tab-history`.
2. Switch to a tab in another space, press `ctrl--`: the tab you were on is shown again.
3. Press `ctrl--` again: it keeps going back through the tabs you left.
