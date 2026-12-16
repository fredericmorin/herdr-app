// Forks the focused terminal's Claude Code session, history included (`mod.open claude-fork`),
// either into a new worktree space (branch <current-branch>_fork from origin's default branch,
// made by the worktree dialog so the project's setup runs; same as the herdr-fork Claude skill)
// or into a new tab of the same space. Or, with Move, the session itself and the branch its checkout has out
// go to a new worktree space: the checkout is detached at the branch's base, and once the worktree is there
// ./take-over.sh ends this terminal and resumes the session in the new one.
// Keys as in every dialog of ours (./dialog.js): Enter forks or moves, Tab moves between the checkboxes and
// the branch, Space flips a checkbox, Esc cancels. An error stays in the dialog.
// The fork runs with its source's Claude config dir: the repo's (projects.json's claude.configDir) when
// claude-new/claude.sh started the source, else Claude's default ~/.claude.
import { View } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { hc, home, appHome, exec, readTextFile, focused, openOverlay, run, props, closeOverlay, theme, checking } from "herdr";
import { Dialog } from "./dialog.js";

// projects.json's claude.configDir for folder's repo as a full path (claude-new/config-dir.mjs), null without one.
// Throws "projects.json: …" on an invalid file or value. Same as claude-new's.
async function configDir(folder) {
  const r = await exec("node", [`${appHome()}/mods/claude-new/config-dir.mjs`, folder]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `config-dir.mjs exited ${r.code}`);
  return r.stdout.trim() || null;
}

export default class ClaudeFork extends View {
  init(_props, cx) {
    // Read now: the dialog takes the keyboard, the target is what was focused before it.
    this.target = focused();
    this.worktree = true;
    this.move = false; // only with worktree
    this.error = "";
    this.dialog = new Dialog(cx, { submit: (cx) => this.submit(cx) });
    this.branch = InputState.new({ placeholder: "Branch (optional, default <current-branch>_fork)" });
    this.dialog.text("branch", this.branch);
    this.dialog.start("worktree", cx);
  }

  submit(cx) {
    if (checking() || this.busy) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.fork(this.target);
        closeOverlay(props().overlay);
      } catch (e) {
        this.busy = false;
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  async fork(target) {
    if (!target?.terminal) throw new Error("Focus the terminal running Claude Code first.");
    // Claude's session files live on this computer only.
    if (target.terminal.includes("/")) throw new Error("Only Claude sessions on this computer can be forked.");

    const got = await hc(["get", target.terminal, "--json"]);
    if (got.code !== 0) throw new Error(got.stderr.trim() || `hc get ${target.terminal} failed`);
    const pid = JSON.parse(got.stdout).foreground?.pid;

    // Claude writes <config dir>/sessions/<pid>.json with its session id and starting folder. Its config
    // dir is the repo's when claude.sh started it, else the default: --resume only finds it there.
    const own = target.cwd ? await configDir(target.cwd) : null;
    let dir = null;
    let text = null;
    for (const d of [own, `${home()}/.claude`]) {
      if (!d || !pid) continue;
      text = await readTextFile(`${d}/sessions/${pid}.json`);
      if (text) { dir = d; break; }
    }
    if (!text) throw new Error(`${target.terminal} isn't running Claude Code.`);
    const session = JSON.parse(text);
    if (!session.sessionId) throw new Error(`No session id in ${dir}/sessions/${pid}.json`);

    const folder = session.cwd ?? target.cwd;
    const move = this.worktree && this.move;
    // Moving ends the session's terminal: not while a turn or a background shell runs in it.
    if (move && session.status !== "idle") throw new Error(`Claude isn't idle (${session.status}). Move it once it is.`);
    // claude.sh gives the fork the repo's dir again (same repo, a worktree of it included).
    const launcher = dir === own ? `${appHome()}/mods/claude-new/claude.sh` : "claude";
    // --prefill (not in claude --help) leaves the text in the prompt box, unsent. Same text as worktree.sh's.
    const argv = [launcher, "--resume", session.sessionId, "--fork-session", "--prefill", "this is a new session, new focus"];
    if (!this.worktree) {
      // --resume finds sessions by the folder Claude started in, so the fork starts there too.
      run("tab.new", { space: target.space, folder, argv });
      return;
    }
    if (move) {
      const note = `This session and its branch moved to the git worktree you are now in. Use this worktree's paths, not the old checkout's (${folder}). Then run /rebase.`;
      const resume = [`${appHome()}/mods/claude-fork/take-over.sh`, target.terminal, `${dir}/sessions/${pid}.json`, launcher, "--resume", session.sessionId, "--prefill", note];
      openOverlay({ mod: "worktree-request", kind: "dialog", width: 340, props: { request: { space: target.space, folder, argv: resume, focus: false, move } } });
      return;
    }
    // The worktree branches off the repo of the folder Claude started in.
    const request = { space: target.space, folder, argv, focus: false };
    const branch = this.branch.value().trim();
    if (branch) request.branch = branch;
    openOverlay({ mod: "worktree-request", kind: "dialog", width: 340, props: { request } });
  }

  render() {
    const t = theme();
    const d = this.dialog;
    const move = this.worktree && this.move;
    return d.frame(t, "claude-fork")
      .child(d.header(t, move ? "Move Claude session" : "Fork Claude session"))
      .child(d.detail(t, move ? "Its branch goes too: this checkout returns to the branch's base"
        : this.worktree ? "A new worktree of this repo, from origin's default branch" : "A new tab in this space, in the session's folder"))
      .child(v_flex().gap(8)
        .child(h_flex().child(d.checkbox(t, "worktree", this.worktree, "New worktree", () => { this.worktree = !this.worktree; this.error = ""; })))
        .when(this.worktree, (el) => el.child(h_flex().child(d.checkbox(t, "move", this.move, "Move this session and its branch", () => { this.move = !this.move; this.error = ""; }))))
        .when(this.worktree && !move, (el) => el.child(d.field(t, "branch"))))
      .child(d.note(t, this.error))
      .child(move ? d.footer(t, "Move", this.busy && "Moving…") : d.footer(t, "Fork", this.busy && "Forking…"));
  }
}
