// Opens the worktree dialog (my-worktree) with props, so the project's setup runs and
// worktree-sync leaves the new checkout alone, or shows the space of a branch that's already
// checked out. The git work (the branch, the fetch before it) is ./worktree.sh's. The request is
// my-worktree's props ({ space, folder, branch, argv, tab }, plus progress: the dialog shows only a
// spinner), from either:
// - a mod: openOverlay({ mod: "worktree-request", props: { request } }), used by claude-new
//   and claude-fork. `worktree.sh --prepare` makes the branch first (the dialog has no base option):
//   at origin's default branch after a fetch; without one, <current-branch>_fork, numbered when
//   taken. A branch that exists is reused; one that's already checked out just gets its space shown.
//   With move: true (claude-fork's Move), the branch is the one folder's checkout has out: `--move`
//   detaches the checkout from it.
// - worktree.sh itself, which `herdr-app do` can't pass props for: it writes
//   ~/.cache/herdr/worktree-request.json (the request plus `created`, ms; or { created, space, show,
//   checkouts } for a branch already checked out) and runs `herdr-app do mod.open --name worktree-request`.
//   Programs outside the app go through worktree.sh (the herdr-new / herdr-fork skills,
//   fanout-run-step's spawn.sh), never through that file.
// Every request starts a Claude session. Its new space is shown unless the request has
// focus: false (claude-new, claude-fork, worktree.sh --background), which keeps the shown space.
import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { home, appHome, exec, run, readTextFile, openOverlay, props, closeOverlay, notify, theme, spaces, panes, checking } from "herdr";

// A request older than this was left behind by a script that gave up: ignore it.
const FRESH = 60_000;

const inside = (path, dir) => path === dir || path.startsWith(dir + "/");

// Shows the checkout's space: the one whose first terminal is in it (not in a checkout nested
// inside it), else a new one there.
function show(path, list, on) {
  const ps = panes();
  const space = spaces().find((s) => {
    if ((s.machine ?? null) !== on) return false;
    const tabs = new Set((s.tabs ?? []).map((c) => c.id));
    const at = ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
    if (!at || !inside(at, path)) return false;
    return !list.some((o) => o.length > path.length && inside(o, path) && inside(at, o));
  });
  if (space) run("space.select", { id: space.id });
  else run("space.new", { folder: path, machine: on ?? "" });
}

// A mod's request gets its branch from `worktree.sh --prepare`: { folder, branch } (the checkout's
// top folder), or { show, checkouts } when the branch is already checked out.
async function prepare(request, on) {
  const args = ["--prepare"];
  if (request.folder) args.push("--folder", request.folder);
  if (request.branch?.trim()) args.push("--branch", request.branch.trim());
  if (request.move) args.push("--move");
  if (on) args.push("--machine", on);
  const r = await exec(`${appHome()}/mods/worktree-request/worktree.sh`, args, { timeout: 600_000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `worktree.sh exited ${r.code}.`);
  return JSON.parse(r.stdout);
}

// worktree.sh's request, its branch already made.
async function fromFile() {
  const file = `${home()}/.cache/herdr/worktree-request.json`;
  const text = await readTextFile(file);
  if (text === null) throw new Error(`No request in ${file}.`);
  // One request, one dialog: a second mod.open must not reuse it.
  await exec("rm", ["-f", file]);
  const { created, ...request } = JSON.parse(text);
  if (!(Date.now() - created < FRESH)) throw new Error(`The request in ${file} is stale.`);
  return request;
}

const machineOf = (request) => spaces().find((s) => s.id === request.space)?.machine ?? null;

export default class WorktreeRequest extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async () => {
      try {
        await this.open();
      } catch (e) {
        notify({ title: "Worktree request failed", body: String(e?.message ?? e), level: "error" });
      }
      closeOverlay(props().overlay);
    });
  }

  async open() {
    let request = props()?.request;
    if (request) {
      request = { ...request, ...(await prepare(request, machineOf(request))) };
    } else {
      request = await fromFile();
    }
    if (request.show) {
      show(request.show, request.checkouts, machineOf(request));
      return;
    }
    openOverlay({ mod: "my-worktree", kind: "dialog", width: 440, height: 260, props: { ...request, progress: true } });
  }

  render() {
    const t = theme();
    return v_flex().p(18).bg(t.popover).text_color(t.muted).text_size(13)
      .child(div().child("Opening worktree…"));
  }
}
