# This setup

**Patcher:** changes to Herdr's own behavior that settings or a separate mod can't
reach are kept as patches by the `patcher` mod, in `mods/patcher/patches/`. At every
start it rebuilds patched copies of Herdr's originals (`mods/my-*`,
`layouts/my-main.json`, `frame/settings/main.js`) so they follow Herdr's updates.
Never edit those copies; edit the patches. How it works and how to add or fix a
patch: `mods/patcher/README.md`.

**Shared status:** `mods/status-hub` fetches each space's git facts, worktrees and
PR/MR status once and publishes them as shared `status.*` keys (contract:
`mods/status-hub/README.md`); a new mod reads those instead of running git or gh
itself.

**Worktree sessions:** `mods/worktree-request/worktree.sh` is the one way to start a Claude
session in a new worktree space: programs outside the app (skills, scripts) run it, never write
its request file themselves. All the git work (branch, fetch, base) is there; the
`worktree-request` mod only opens Herdr's worktree dialog, and runs `worktree.sh --prepare` for
the Claude New / Claude Fork dialogs. Claude Fork's Move (the session itself and its branch, to a
worktree) is `--prepare --move`, then `mods/claude-fork/take-over.sh` in the new space's terminal.

**Dialogs:** our dialogs (`claude-new`, `claude-fork`, `issue-board`'s edit dialog, the
`patcher` window) share their look and keyboard through `dialog.js`, the same file in each
of those mods (a mod can't import another mod's files, symlinks included). A new dialog
uses it too. Change `mods/claude-new/dialog.js`, then copy it over the others (the command
is at its top). The dialogs where a prompt is written (`claude-new`, `issue-board`'s edit
dialog) also share `skills.js` the same way: the skills column beside the prompt.

**Project settings:** every reader of `projects.json` goes through `project-settings.js`, the
resolver of its layers (the project, else its `profile`'s entry in `profiles`, else the top
level, else built in). The master is `mods/claude-new/project-settings.js`; it's copied into
`mods/status-hub/board`, `mods/inbox` and `mods/patcher/files/frame/settings`, and is a new-file
hunk of `mods/patcher/patches/project-worktree-settings.patch` (the command is at its top). A
new setting goes in its `BUILT_IN` and `check()`, the Settings → Projects section and
`REFERENCE` in `mods/patcher/projects.js`.
