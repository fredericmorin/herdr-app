---
name: herdr-upgrade
description: After the Herdr app is upgraded, make mods/patcher's patches apply again and our own mods work again, verify in scratch and in the app, and report. Use when herdr-app was upgraded, patcher.error exists, the patcher's toast says a patch doesn't apply, or one of our mods broke after a Herdr update; also for "/herdr-upgrade".
---

# Fix the patches and our mods after a Herdr upgrade

Herdr replaces its shipped mods and layouts at every start. `mods/patcher` rebuilds the
`my-*` copies (and the in-place Settings screen) from them with `patches/*.patch`; after an
upgrade some patches stop applying, `patcher.error` says which, and the last good copies
stay. Our own mods (the `mods/` folders in git) can break on API changes.

Read `mods/patcher/README.md` first: one change per patch, feature patches made on
`use-patched-copies` alone and touching lines no other feature patch touches, and a
current `.md` for each patch.

The helper does the mechanical parts and never writes under `~/.config/herdr-app`:

```sh
U=~/.config/herdr-app/.claude/skills/herdr-upgrade/upgrade.py
W=<scratchpad>/herdr-upgrade     # a mktemp -d when there is no scratchpad
python3 -I $U <step> ...
```

## 1. See what broke

```sh
python3 -I $U prepare $W
python3 -I $U mods
```

- `prepare` prints the Herdr version and the last version the patches were fixed for (the
  latest "Patches apply again on Herdr X" commit). It names the lines of
  `update-notes-cache.md` with the release notes since then. It builds `$W/new` (Herdr's
  originals now) and `$W/old` (the installed copies with every patch reversed, so the
  originals they were built from). It then lists which originals changed and whether each
  patch applies on `new/` plus the base.
- If `prepare` says some patches didn't reverse cleanly, they were edited after the last
  good build. Find the version that built the copies with `git log -p` on that patch.
- `mods` runs `herdr-app check` on each of our own mods and reads `herdr-app status`. It
  also lists commands named in our mods, patches and `keys.json` that Herdr no longer has,
  and layout node ids our mods address (`layout.show {id}`, `find(layout(), id)`) that the
  installed `my-main` lacks. That last list means most after the install (step 7).
- Read the release notes in that range. Note anything about the mods in `COPIES`
  (`mods/patcher/main.js`), the main layout, and the mod API (`herdr.d.ts`).
- If every patch applies and every mod passes, say so and stop. If `patcher.error` still
  exists, run `herdr-app do mod.open --name patcher` to make the patcher apply again.

## 2. Understand each failure before editing

Look at each failing patch, starting with the base:

- Read its `patches/<name>.md`, especially "What it expects from Herdr's original".
- To see what Herdr changed there, run `diff -u $W/old/<path> $W/new/<path>` on the files
  it fails on.
- Decide which kind of failure it is:
  - **Mechanical:** the patch's hook is still there, but moved or reworded (the import
    line grew, a function moved, a string changed, new context). Fix it.
  - **A decision for the user:** Herdr removed or redesigned what the patch hooks into,
    or Herdr now does what the patch does. It also counts when Herdr added behaviour the
    patch would override, such as a new safety check. Don't pick for the user. After
    surveying every failure, ask about all of these together with AskUserQuestion. Give a
    one-line summary of what Herdr changed, and options such as "port it to the new
    code", "keep our behaviour", or "drop the patch". Dropping a patch means removing its
    `.patch`, its `.md` and its `PATCHES` entry.
- **Herdr replaced a copied original** (its layout stopped using `mods/spaces` and started
  using `mods/sheet-side`, say): that's a decision for the user too, since porting can mean
  rewriting most patches. Once decided, change `COPIES` (and `PATCHES`) in
  `mods/patcher/main.js` first: the helper reads them from there. Saving it makes the live
  patcher run again and fail, which is harmless: the last good copies stay until every patch
  applies. Then run `prepare` again. `fix` then lists the parts of a patch whose files are
  "NOT A COPY ANY MORE": port those by hand to the copies that took over, and move the
  patch's own files (an icon, a module) to the new copy's folder, fixing paths that name it
  (`mods/my-<copy>/…`).

## 3. Fix, base first

```sh
python3 -I $U fix <name> $W       # $W/fix/<name>/a = new + base (+ NEEDS), b = a + the patch, failed hunks as .rej
# redo each .rej in b/ by hand, delete the .rej files
python3 -I $U mkpatch <name> $W   # -> $W/fixed/<name>.patch (add --u1 for one line of context)
```

- Redo each rejected hunk with the same intent, changing as few lines as before. Use Edit,
  or Python that checks `s.count(old) == 1` before replacing. Don't touch lines another
  feature patch touches. Find another anchor instead, as the README describes.
- `mkpatch` keeps each file's old section verbatim when it still gives the same result, so
  hand-trimmed `-U1` hunks stay. It regenerates the other sections with the same diff
  flags, and new files' sections with three lines of context. It refuses while any `.rej`
  remains or `b/` has files outside every copy, and checks that the patch turns `a/` into `b/`.
- Use `mkpatch --u1` when a hunk sits next to lines another feature patch changes (the
  patch's `.md` says "one line of context"): every section it writes gets one line, so
  the two patches apply in either order. `verify`'s reversed check catches the case you miss.
- A feature patch made on top of another feature patch (its `.md`'s "Made on top of" names
  one, as `remove-locked-worktrees` names `project-worktree-settings`) is listed in `NEEDS`
  in `upgrade.py`: `fix` builds its `a/` with it and `verify` applies it first.
- Once `use-patched-copies` is in `$W/fixed`, run `prepare` again. Its feature-patch
  results are only provisional while the base fails. `prepare` uses `$W/fixed` over the
  installed patches and leaves `$W/fixed` alone. `fix` also builds on the fixed base.
- A patch can still apply while its hook now means something else. The patch's `.md` is
  how you notice that, so read it for the patches that pass too, wherever Herdr changed
  their files.

## 4. Verify in scratch

```sh
python3 -I $U verify $W
```

It checks that every patch applies in `PATCHES` order on `new/`, and that each feature
patch also applies alone on the base. It checks that applying them in reverse order gives
the same result. It runs `herdr-app check` on every copy and on the Settings screen, and
checks that the layouts are valid JSON. All of it must pass. "FAIL alone" means a patch
depends on another feature patch: rebuild it on the base alone, or, when its `.md` says it
is made on top of that one, add it to `NEEDS`. An app screen (Settings) that fails `check`
passes when Herdr's own screen fails with exactly the same error, as the patcher accepts:
then `check` never reached our code, so open that screen in the app.

## 5. Update the docs

For each fixed patch whose hook moved, update "What it expects" in its `patches/<name>.md`.
Also update "What it does" if the behaviour changed. The README requires both.

## 6. Install and check the app

```sh
cp $W/fixed/*.patch ~/.config/herdr-app/mods/patcher/patches/
python3 -I $U installed $W
```

- The patcher runs again a few seconds after a patch is saved. Wait with the Monitor tool
  until `patcher.error` is gone, or until it changes. If it doesn't rerun, open the
  patcher with `herdr-app do mod.open --name patcher`, which applies again and shows why.
- `installed` must show that every installed copy matches the build, that there is no
  `patcher.error`, and that `herdr-app status` has no errors.
- If `COPIES` changed: the copies no longer in it stay on disk (`mods/my-<old>`), generated
  and unused. Check that nothing names them (`grep -rn my-<old>` outside `patches/`), then
  delete them.
- If the layout's blocks changed: clicks saved for the old blocks (`layouts/.state/my-main.json`,
  never edited by hand) still apply to blocks with the same id. A size an old mod set (a
  folded list's height) can squeeze a new block: fix it with a command such as
  `herdr-app do layout.resize '{"id":"agents","weight":1}'`, and say so in the report.

## 7. Our own mods

Run `python3 -I $U mods` again. Our mods aren't generated, so fix them in place. `check`
doesn't run deferred rows, later async states or click handlers. So compare what each mod
uses against the release notes and the current `herdr.d.ts`, `gpui-kit.d.ts` and
`AGENTS.md`. Run `mods` again until it is clean.

Some of our mods copy the look of Herdr's, so they need checking by eye after a redesign.
`inbox` sits in the sidebar under Agents and copies its heading and fold height (36 px:
`syncSection`'s `head` and the block's `min` in `sidebar-inbox`).

## 8. Look at the window

Run `herdr-app shot $W/shot.png` and Read the PNG. Check that the patched features are
there, following each `.md`'s "How to check it works". Try the flows the fixes touched
when you can.

## 9. Report

Report in short bullets:

- each patch: what Herdr changed and how you fixed it
- the user's decisions
- our own mods you changed
- the checks you ran and their results
- what you didn't try live

Don't commit unless asked. When asked, commit only the patches, their docs and the mods
you changed. Subject: `Patches apply again on Herdr <version>`, because `prepare` finds
the last fixed version by it. Body: one bullet per patch, then a Checks paragraph (example:
`git show 9f9f59d`).

Then add one line under Past upgrades below for anything the next upgrade should know.

## Past upgrades

- **0.1.17:** Herdr added a name to the worktree dialog's `herdr` import, so our `notify`
  went after it. Herdr began refusing to remove a locked worktree, which conflicted with
  `remove-locked-worktrees`. After asking the user, we matched Herdr's new safety: the
  space closes only once the removal succeeds (`worktree-jobs`).
- **0.1.18:** `window()` became null during `herdr-app check`, so an own module reading
  `window().platform` failed the check (`window()?.platform` fixed it). Herdr's Remove
  worktree began closing the space and waiting for its terminals. The patch keeps that
  block and queues the background removal after it.
- **0.1.19:** The main layout was redone (`sheet-side`, `sheet-tabs`, `sheet-pane`, no
  status row). `layouts/main.json` changed throughout, so `use-patched-copies` and every
  patch that adds a block to the layout failed.
- **0.1.20 (with 0.1.19's redesign):** The user chose to port to the new look: the copies
  are now `sheet-side` and `sheet-tabs` (the space menu lives in `sheet-side/menus.js`);
  `spaces`, `agents`, `tabs`, `menu` and `workspace-status` stopped being copies, and
  `status-ticket-pr` was dropped with the status row (the focused session's ticket isn't
  shown anywhere now). Herdr's own Settings screen fails `herdr-app check`
  (`unavailableLayoutOptions`), hence the "fails like Herdr's" rule. This upgrade added
  `NEEDS`, `mkpatch --u1`, the "NOT A COPY ANY MORE" report and the layout-id check.
- **0.1.21:** The tab bar's scrollbar became hidden-tab counts whose popup opens
  `sheet-tabs` itself, a new self-reference the base now points at `my-sheet-tabs`: look
  for new `openOverlay({ mod: "<copy>" … })` calls in changed copies. `prepare` lists
  `remove-locked-worktrees` as FAIL because it checks feature patches without `NEEDS`;
  `verify` is the one to trust.
