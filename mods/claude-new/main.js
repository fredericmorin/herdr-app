// Starts a fresh Claude Code session with a prompt as its first message (`mod.open claude-new`),
// either in a new worktree space of the focused terminal's repo (on a new branch from origin's
// default branch, made by the worktree dialog so the project's setup runs; same as the herdr-new
// Claude skill) or in a new tab of the focused space, in the focused terminal's folder.
// Props { space, folder } (New worktree in the space menu and the + menu) target that space instead of the focused one;
// { folder } alone (the Board, when the repo's main checkout has no space) targets that folder: a worktree of it,
// or without one a new space there.
// Props { message } fill in the first message (the issue board's Start).
// The Plan mode checkbox starts Claude with `--permission-mode plan`; props { plan } tick or untick it,
// and props { worktree } the New worktree box (the Board's Fix CI: false, the session's own checkout).
// Plan mode also adds PLAN_ASK to a non-empty message; the dialog shows it under the message box.
// Without those props, New worktree and Plan mode start from projects.json's defaults for the
// target's repo (`board_start` for a Board start, i.e. props { ref }; `new_session` otherwise), else worktree on and
// plan on for the Board, off otherwise. A box clicked before projects.json is read keeps the click.
// The Model and Effort rows add `--model` / `--effort`; Default adds neither. Props { model, effort } pick them
// (the Board: the ticket's model/ and effort/ labels); a value not in the lists gets a chip of its own.
// Props { started, ref }: on Start (not Cancel), shared state `started` gets { plan, at, ref } so the opener can react.
// Props { label: "k=v" } put that label on the session's terminal (the Board finds a card's session by it).
// The branch is required for a worktree; `claude -p` suggests one from the prompt while it's
// typed (<user>_<words_with_underscores>, user from `whoami`), until the branch is edited by hand.
// Props { branch } fill it instead, as if typed (the Board's Linear Start: the issue's own branch name).
// The skills column on the right (./skills.js) adds "/<skill> " to the message when one is clicked.
// Keys as in every dialog of ours (./dialog.js): Cmd+Enter starts from anywhere, Enter too outside the
// multi-line message and the skills search (there it adds the first match), Tab moves, Space flips a box,
// ←/→ pick a model or effort, Esc cancels.
// Claude starts through ./claude.sh, which gives it the repo's Claude config dir (projects.json's
// board.claudeConfig) as CLAUDE_CONFIG_DIR; the branch naming uses the same dir (./config-dir.mjs).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, TextareaState } from "gpui-base";
import { openOverlay, run, focused, props, closeOverlay, theme, exec, home, checking, setShared, spaces, appHome, readTextFile } from "herdr";
import { Dialog } from "./dialog.js";
import { Skills } from "./skills.js";

// How long typing pauses before the prompt is sent for a branch name.
const DEBOUNCE = 700;
// <core area>_<deliverable>, not the steps: "create new mod but investigate first" -> mods_create_new_mod.
const NAMING = "Name a git branch after the deliverable this task asks for: what will exist or be changed when it is done. " +
  "Shape: <core area>_<deliverable>. The core area is the one word for the part of the system it touches " +
  "(saturn, billing, auth, board...), taken from the task's own words. " +
  "Leave out how the work gets done (investigating, planning, testing, reviewing, asking first). " +
  "After the core area comes the verb of the deliverable (create, add, fix, remove, rename, update...); " +
  "never a verb for a step (investigate, explore, plan, review, check). " +
  "Examples: \"create new mod but investigate first\" -> mods_create_new_mod; " +
  "\"Introduce Saturn engine jitter for hourly job\" -> saturn_add_hourly_job_jitter. " +
  "Reply with only the name: 3 to 6 lowercase words joined by underscores, at most 40 characters, no prefix, no quotes.";

// `claude --model` aliases and `--effort` levels; "" (Default) passes no flag.
const MODELS = ["fable", "opus", "sonnet", "haiku"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const withOwn = (list, value) => (!value || list.includes(value) ? list : [...list, value]);

// Added to the first message when Plan mode is ticked.
const PLAN_ASK = "Before doing this, ask important clarifying questions to understand my goals.";

// projects.json allows // and /* */ comments: blank them outside strings, keeping line numbers for errors.
// Same as the worktree dialog's (a mod can't import another's files).
const uncomment = (text) =>
  text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith('"') ? m : m.replace(/[^\n]/g, " ")));
const absolute = (path, userHome) => (path === "~" ? userHome : path.startsWith("~/") ? `${userHome}${path.slice(1)}` : path);

// The repo's main checkout for a folder, or null outside git.
async function mainCheckout(folder, on) {
  const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  const common = (r.stdout ?? "").trim();
  if (r.code !== 0 || !common) return null;
  return common.endsWith("/.git") ? common.slice(0, -5) : common;
}

// projects.json's `<kind>` ({ worktree?, plan? }) for the repo of folder: the project's own values
// over the top-level ones. Throws "projects.json: …" on an invalid file or value.
async function claudeDefaults(kind, folder, on) {
  const raw = await readTextFile(`${appHome()}/projects.json`);
  if (raw === null) return {};
  let file;
  try { file = JSON.parse(uncomment(raw)) ?? {}; } catch (error) { throw new Error(`projects.json: ${error.message}`); }
  const main = folder ? await mainCheckout(folder, on) : null;
  const userHome = home();
  const key = main ? Object.keys(file.projects ?? {}).find((k) => absolute(k, userHome) === main) : undefined;
  const own = (key && file.projects[key]?.[kind]) || {};
  const top = file[kind] || {};
  const out = {};
  for (const name of ["worktree", "plan"]) {
    for (const [where, value] of [[key, own[name]], [null, top[name]]]) {
      if (value === undefined) continue;
      if (typeof value !== "boolean") throw new Error(`projects.json: ${where ? `${where}: ` : ""}${kind}.${name} must be true or false.`);
      out[name] ??= value;
    }
  }
  return out;
}

// projects.json's board.claudeConfig for folder's repo as a full path (./config-dir.mjs), null without one.
// Throws "projects.json: …" on an invalid file or value.
async function configDir(folder) {
  const r = await exec("node", [`${appHome()}/mods/claude-new/config-dir.mjs`, folder]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `config-dir.mjs exited ${r.code}`);
  return r.stdout.trim() || null;
}

// The model's reply as a slug: its last line, lowercase words joined by "_".
function toSlug(text) {
  const line = text.trim().split("\n").pop() ?? "";
  return line.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40).replace(/^_+|_+$/g, "");
}

export default class ClaudeNew extends View {
  init(_props, cx) {
    // Read now: the dialog takes the keyboard, the target is what was focused before it.
    const p = props();
    this.target = p?.space || p?.folder ? { space: p.space, cwd: p.folder } : focused();
    this.board = Boolean(p?.ref);
    this.worktree = typeof p?.worktree === "boolean" ? p.worktree : true;
    this.plan = typeof p?.plan === "boolean" ? p.plan : this.board;
    this.clicked = { worktree: false, plan: false }; // a box clicked by hand: projects.json no longer moves it
    this.settingsError = "";
    this.on = spaces().find((s) => s.id === this.target?.space)?.machine ?? undefined;
    // projects.json's keys are this computer's paths: another machine's space has no config dir.
    this.claudeDir = checking() || this.on || !this.target?.cwd ? Promise.resolve(null) : configDir(this.target.cwd);
    if (!checking()) cx.spawn(async (cx) => {
      try {
        // An invalid claudeConfig shows here too, before claude.sh refuses it on Start.
        const [d] = await Promise.all([claudeDefaults(this.board ? "board_start" : "new_session", this.target?.cwd, this.on), this.claudeDir]);
        if (d.worktree !== undefined && !this.clicked.worktree && typeof p?.worktree !== "boolean") this.worktree = d.worktree;
        if (d.plan !== undefined && !this.clicked.plan && typeof p?.plan !== "boolean") this.plan = d.plan;
      } catch (error) { this.settingsError = error.message; }
      cx.notify();
    });
    this.model = typeof p?.model === "string" ? p.model : "";
    this.effort = typeof p?.effort === "string" ? p.effort : "";
    this.models = withOwn(MODELS, this.model);
    this.efforts = withOwn(EFFORTS, this.effort);
    this.seq = 0;        // bumped on every prompt change: only the newest naming counts
    this.naming = false; // a claude -p call for the newest prompt is under way
    this.auto = "";      // the branch last filled in from the prompt
    this.typed = false;  // the branch was edited by hand: leave it alone
    this.error = "";
    this.user = "";      // `whoami`, the suggested branch's prefix
    if (!checking()) cx.spawn(async () => {
      try { this.user = (await exec("whoami", [])).stdout.trim(); } catch {}
    });
    this.dialog = new Dialog(cx, { submit: (cx) => this.submit(cx) });
    this.input = TextareaState.new({ placeholder: "First message (optional)", rows: 16 });
    this.input.set_auto_grow(16, 24);
    this.dialog.text("message", this.input, { multiline: true });
    this.input.on("change", (_e, cx) => this.promptChanged(cx));
    this.skills = new Skills(cx, this.dialog, "message", { changed: (cx) => this.promptChanged(cx) });
    if (!checking()) this.skills.load(this.target?.cwd, this.on, cx);
    this.branch = InputState.new({ placeholder: "Branch (required, suggested from the message)" });
    this.dialog.text("branch", this.branch);
    this.branch.on("change", (_e, cx) => {
      const value = this.branch.value().trim();
      // Clearing the field hands it back to the suggestions.
      this.typed = value !== "" && value !== this.auto;
      this.error = "";
      cx.notify();
    });
    // Props { message } (the issue board's Start) fill the first message and suggest a branch from it.
    if (p?.message) {
      this.input.set_value(p.message);
      this.promptChanged(cx);
    }
    this.dialog.start("message", cx);
  }

  promptChanged(cx) {
    const seq = ++this.seq;
    this.naming = false;
    this.pending = false;
    cx.notify();
    if (checking() || this.typed) return;
    cx.timer.after(DEBOUNCE, (cx) => {
      if (seq !== this.seq || this.typed) return;
      const prompt = this.input.value().trim();
      if (!prompt) return;
      this.naming = true;
      cx.notify();
      cx.spawn(async (cx) => {
        let name = "";
        try {
          const dir = await this.claudeDir;
          // User settings stay on: they can hold the auth (apiKeyHelper), and without it claude -p can't sign in.
          const r = await exec("env", [...(dir ? [`CLAUDE_CONFIG_DIR=${dir}`] : []), "claude", "-p", "--model", "haiku", "--tools", "", "--no-session-persistence",
            "--strict-mcp-config", "--setting-sources", "user", "--system-prompt", NAMING, "--", prompt],
            { cwd: home(), timeout: 30_000 });
          const slug = r.code === 0 ? toSlug(r.stdout) : "";
          if (slug) name = this.user ? `${this.user}_${slug}` : slug;
        } catch {}
        if (seq !== this.seq) return;
        this.naming = false;
        if (name && !this.typed) {
          this.auto = name;
          this.branch.set_value(name);
        }
        if (this.pending) {
          this.pending = false;
          this.submit(cx);
        }
        cx.notify();
      });
    });
  }

  submit(cx) {
    let prompt = this.input.value().trim();
    const branch = this.branch.value().trim();
    if (this.worktree && !branch) {
      // A name for this prompt is on its way: start once it's in.
      if (this.naming) { this.pending = true; cx.notify(); return; }
      this.error = "Type a branch name.";
      this.dialog.focusAt("branch", cx);
      return;
    }
    // Enter can reach both the branch field's submit and the dialog's key handler: start once.
    if (this.closed) return;
    this.closed = true;
    const p = props();
    closeOverlay(p.overlay);
    if (p.started) setShared(p.started, { plan: this.plan, at: Date.now(), ref: p.ref });
    // Plan mode asks before planning.
    if (this.plan && prompt) prompt = `${prompt}\n\n${PLAN_ASK}`;
    // `--` keeps a prompt that starts with "-" from being read as an option, so options go before it.
    // Another machine's space has no claude.sh (nor a projects.json of its own): plain claude there.
    const launcher = this.on ? "claude" : `${appHome()}/mods/claude-new/claude.sh`;
    const claude = [launcher, ...(this.plan ? ["--permission-mode", "plan"] : []),
      ...(this.model ? ["--model", this.model] : []), ...(this.effort ? ["--effort", this.effort] : []),
      ...(prompt ? ["--", prompt] : [])];
    // The terminal labels itself (HC_TERMINAL_ID is set in every core terminal), then becomes Claude.
    const argv = p.label
      ? ["sh", "-c", 'hc label "$HC_TERMINAL_ID" "$1" >/dev/null; shift; exec "$@"', "sh", p.label, ...claude]
      : claude;
    if (!this.worktree) {
      if (!this.target?.space && this.target?.cwd) run("space.new", { folder: this.target.cwd, argv });
      else run("tab.new", { space: this.target?.space, folder: this.target?.cwd, argv });
      return;
    }
    const request = { space: this.target?.space, folder: this.target?.cwd, argv, branch, focus: false };
    openOverlay({ mod: "worktree-request", kind: "dialog", width: 340, props: { request } });
  }

  toggleWorktree() {
    this.worktree = !this.worktree;
    this.clicked.worktree = true;
    this.error = "";
  }

  togglePlan() {
    this.plan = !this.plan;
    this.clicked.plan = true;
  }

  render() {
    const t = theme();
    const d = this.dialog;
    const note = !this.worktree ? null
      : this.error ? [this.error, t.blocked]
      : this.naming ? ["Naming the branch from the message…", t.dim]
      : null;
    return d.frame(t, "claude-new")
      .child(d.header(t, "New Claude session"))
      .child(d.detail(t, this.worktree
        ? `A new worktree of ${this.target?.cwd ?? "the focused terminal's repo"}, from origin's default branch`
        : `A new tab in this space, in ${this.target?.cwd ?? "the focused terminal's folder"}`))
      .when(Boolean(this.settingsError), (el) => el.child(div().pb(10).text_size(11).text_color(t.blocked).child(this.settingsError)))
      .child(div().flex().items_stretch().gap(16)
        .child(v_flex().flex_1().min_w(0).gap(8)
          .child(d.field(t, "message"))
          .when(this.plan && this.input.value().trim() !== "",
            (el) => el.child(div().px(10).text_size(11.5).text_color(t.dim).child(`+ ${PLAN_ASK}`)))
          .child(h_flex().gap(12)
            .child(d.checkbox(t, "worktree", this.worktree, "New worktree", () => this.toggleWorktree()))
            .child(d.checkbox(t, "plan", this.plan, "Plan mode", () => this.togglePlan())))
          .child(v_flex().gap(4)
            .child(d.choice(t, "model", "Model", this.models, this.model, (v) => { this.model = v; }))
            .child(d.choice(t, "effort", "Effort", this.efforts, this.effort, (v) => { this.effort = v; })))
          .when(this.worktree, (el) => el.child(d.field(t, "branch", Boolean(this.error)))))
        .child(this.skills.render(t)))
      .child(d.note(t, note?.[0], note?.[1]))
      .child(d.footer(t, "Start", this.pending && "Waiting for branch…"));
  }
}
