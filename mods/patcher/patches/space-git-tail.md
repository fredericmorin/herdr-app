# space-git-tail

A space row's git tail: the repo/branch right after the name, and the uncommitted line
counts, `+12 −3`, at the right with ahead/behind, and `⇣5`, how far it is behind origin's
default branch. A Cmd-click on `↓N` pulls; on a detached HEAD, a Cmd-click on `⇣N` fetches and
checks out origin's default branch, still detached.

Made on top of: `use-patched-copies`. One patch, not two: the branch's growth and the
counts' insertion are adjacent lines of the same chain in `gitTail`, so separate patches
would each break the other's context. Its hunks have one line of context (`diff -U1`), clear of
`space-row-badges`' and `spaces-git-from-hub`'s lines in the same file.

## What it does

- `my-sheet-side` (the Spaces list), branch beside the name: the tail's repo · branch text grows to fill the
  row (`flex_1`, and without Herdr's `max_w(110)`), so it sits right after the name (and the
  Claude icons) and everything after it is pushed to the right edge. What it shows is unchanged: master, main and a branch repeating the
  name still go unsaid. A PR badge after the tail (`space-row-badges`) stays at the right.
- `my-sheet-side`, worktrees: a worktree row (nested under its repo's space) reads as its
  branch in the name's place, with the space's own name in the tail's dim branch spot:
  `feature/login  test3`. Unchanged when the branch is the space's name or detached. Only
  the drawn row changes: the PR lookup, the menu and drag still use the real space and
  branch.
- `my-sheet-side`, line counts: `added` / `removed` from shared `status.git` (the status
  hub's `git diff --numstat HEAD`: uncommitted lines, staged and unstaged; untracked files
  aren't counted, a repo with no commit yet shows none). The tail shows them as green `+N`
  and red `−N` before ahead/behind (which Herdr draws dim since 0.1.19), only when not zero. The patch computes nothing.
- `my-sheet-side`, `↓N`: a Cmd-click (Ctrl-click on Linux and Windows) writes `status.pull`, and the
  status hub runs `git pull --ff-only` in that checkout. While the key is down over the count, it's
  underlined, in the text color, with a pointer cursor; the tooltip always says what the click does.
  The sidebar never has the keyboard, so it sees the key only as the pointer moves: pressing Cmd
  with the pointer still shows it on the next move. A plain click still selects the row. On a branch,
  `⇣N` isn't clickable: a pull takes the branch's own upstream, not the default branch.
- `my-sheet-side`, `⇣N` on a detached HEAD (it has no upstream, so no `↓N`): the same Cmd-click, look
  and tooltip line, writing `status.pull` with `base` (`"origin/main"`); the status hub fetches and
  runs `git checkout --detach origin/main` there, forward only.
- `my-sheet-side`, behind origin's default branch: `⇣N` after ahead/behind, as dim as they are,
  from `base` in shared `status.git`. Nothing when it isn't behind, nor on a branch whose upstream
  is that default branch (main itself): `↓N` says it there. The tooltip has the branch
  (`origin/main`) and when the hub last fetched. `?` after it, or `⇣?` alone, on any branch: the
  hub's last background fetch failed (`status.fetch`), so the row's arrows may be old; the tooltip says why.
- The counts refresh when the hub's do: after a command or an agent's turn ends, on any
  change in the repo's git folder, and on its 60-second fallback. Saving a file alone
  doesn't refresh them. `this.git` is the hub's map through `spaces-git-from-hub`.

## What it expects from Herdr's original

- `mods/sheet-side/spaces.js` (`SpaceList`): `g` (a row's `this.git[key]` entry, `key` the
  space's location key, the hub's `where`) carries `added`, `removed`, `base`, `repo` and `top`; they
  come from `status.git` (`mods/status-hub/README.md`). `shared`, `setShared` and `window` are
  imported from `"herdr"` there.
- `row({ w, i, g, tree }, t, fill, fromIndex, sp)`: destructured parameters it may reassign at
  its top (before `const on = w.active;`), with the name drawn from `w.name` and `g` passed on
  to `gitTail`. The patch adds the space's id to a copy of `g` (`g.space`, for `↓N`'s element id
  and its hover state `this.pullable`), and replaces `w` and
  `g` with copies for a worktree row (`tree` set): `w.name` becomes `g.branch`, and
  `g.worktree` carries the space's name. The copies keep every other field, so
  `space-row-badges`'s badge (which reads `g?.branch` and `place(w, …)`) still matches.
- `gitTail(g, tree, name, t)`: the line
  `const where = [repo, branch].filter(Boolean).join(" \u00b7 ");`, which becomes
  `g.worktree ?? …`. Also a `flex_auto()` `h_flex()` chain containing
  `.when(Boolean(where), (el) => el.child(div().min_w(0).max_w(110).truncate().tooltip(where).child(where)))`
  directly followed by `.when(g.ahead > 0, …)`. The patch swaps `max_w(110)` for `flex_1()`
  on that `div` and adds the two counts between the lines. The chain ends with
  `.when(g.behind > 0, …);`: the patch draws its count with `this.behindUpstream(g, t)`, adds
  `.children(this.behindBase(g, t))` after it, and its methods (`behindUpstream`, `clickToPull`,
  `movesDetached`, `behindBase`) between `gitTail` and `row`.
- The row selects and drags on its own `on_mouse_down` / `on_mouse_up`: `behindUpstream` stops
  those for a modified press, as `space-row-badges`' PR badge does.

## How to check it works

- A space on a feature branch shows the branch just after its name; counts and
  ahead/behind are at the right edge, the PR badge (if any) last.
- Edit a tracked file in a space's repo and run any command there: the row shows `+N −M`
  matching `git diff --numstat HEAD`. Commit or revert: the counts go away.
- A worktree on a branch made from an old `origin/main` shows `⇣N`, matching
  `git rev-list --count HEAD..origin/main`; the repo's space on main shows only `↓N`.
- Hold Cmd and move onto a row's `↓N`: it's underlined with a pointer cursor, and plain again when
  Cmd is released (on the next move) or the pointer leaves. Cmd-click: the count goes and the
  selected space stays. In a checkout with its own commits, a toast has git's error instead.
- In a worktree detached at an old `origin/main` (`git checkout --detach origin/main~3`), Cmd-click
  its `⇣3`: the count goes, `git status` still says `HEAD detached at` `origin/main`'s commit, and
  uncommitted changes in other files are kept. With a commit of its own, a toast says so instead.
- Point a test repo's origin at a missing folder: within 5 minutes its rows show `⇣?`, and
  within a minute of putting it back they don't.
- `herdr-app status` shows no errors.
