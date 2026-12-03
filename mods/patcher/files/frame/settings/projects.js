// Settings → Projects: edits ~/.config/herdr-app/projects.json, the per-project settings read by the
// patched worktree dialog (worktrees), claude-new (board_start, new_session, board.claudeConfig), the
// Board (board), the status hub's PR badges (github) and the sidebar's GitLab, GitHub and Linear inbox
// (inbox, per project only). mods/patcher installs it from mods/patcher/files/ beside the Settings screen; its
// settings-projects patch hooks it in. Every setting here is also in REFERENCE in mods/patcher/projects.js:
// keep both in step. Each change is written at once (no Save step), like the rest of Settings: the
// reference block at the top stays as it is, and the rest is rewritten as plain JSON (hand comments
// below it are dropped).

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { appHome, home, exec, focused, spaces, shared, readTextFile, writeTextFile, pickFolder, notify } from "herdr";

// The Board's Vikunja server (its default in mods/issue-board/main.js).
const VIKUNJA = "https://todo.endor.one";
const SPINNER = "mods/workspace-chrome/spinner.svg";
const FOLDER = "frame/settings/folder.svg";
const CLEAR = "#00000000";

// projects.json allows // and /* */ comments: blank them outside strings. Same as claude-new's
// (a mod can't import another's files).
const uncomment = (text) =>
  text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith('"') ? m : m.replace(/[^\n]/g, " ")));
// The reference block mods/patcher/projects.js keeps at the top: the same regex as there.
const BLOCK = /^\/\/ ---- Reference\b[^\n]*\n[\s\S]*?^\/\/ ---- End of reference ----[^\n]*/m;
const absolute = (path) => (path === "~" ? home() : path.startsWith("~/") ? `${home()}${path.slice(1)}` : path);
const tilde = (path) => (path === home() ? "~" : path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const lower = (s) => String(s ?? "").trim().toLowerCase();
// "a", "a and b", "a, b and c".
const sentence = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

// The yes/no settings, at the top level (defaults) and in each project. `builtIn`: what the reader
// does when neither sets it.
const DELETE_BRANCH = { group: "worktrees", name: "deleteBranch", title: "Delete branch on remove",
  about: "Remove worktree also deletes the worktree's branch (git branch -D).", builtIn: false };
const SESSION_FLAGS = [
  { group: "board_start", name: "worktree", title: "Board Start: new worktree",
    about: "Start a ticket's Claude session in a new worktree.", builtIn: true },
  { group: "board_start", name: "plan", title: "Board Start: Plan mode",
    about: "Start a ticket's session in Plan mode. A card already in Plan always starts without it.", builtIn: true },
  { group: "new_session", name: "worktree", title: "New session: new worktree",
    about: "Cmd+Shift+N and New worktree start the Claude session in a new worktree.", builtIn: true },
  { group: "new_session", name: "plan", title: "New session: Plan mode",
    about: "Cmd+Shift+N and New worktree start the Claude session in Plan mode.", builtIn: false },
];
// The sidebar inbox's sources, read by mods/inbox from each project only, so they're shown on project
// pages alone. The inbox shows once any project turns one on.
const INBOX = [
  { group: "inbox", name: "gitlab", title: "GitLab",
    about: "To-dos and MR activity waiting on you in this repo's GitLab project (its remotes). Done marks the to-dos done on GitLab.", builtIn: false },
  { group: "inbox", name: "github", title: "GitHub",
    about: "Your unread GitHub notifications in this repo (its github.com remotes), as the GitHub card's account. Done marks them done on GitHub.", builtIn: false },
  { group: "inbox", name: "linear", title: "Linear notifications",
    about: "Your unread Linear assignments, mentions, comments and unblocked issues, from every team (sign in from the Board). On in any project turns it on. Done marks them read on Linear.", builtIn: false },
];
const GROUPS = ["worktrees", "board_start", "new_session", "board", "github", "inbox"];
const TRACKERS = [[null, "None"], ["vikunja", "Vikunja"], ["linear", "Linear"]];
// A Linear board's scope: the key it sets in "linear": { … }.
const KINDS = [["mine", "My issues"], ["cycle", "Team cycle"], ["project", "Project"], ["view", "View"]];
const linearUrl = (kind, url) =>
  new RegExp(`linear\\.app/[^/]+/${kind}/(?:[^/?#]*-)?[0-9a-f]{12}(?:[/?#]|$)`, "i").test(String(url ?? ""));

// The repo's main checkout for a folder on this computer, or null outside git.
async function mainCheckout(folder) {
  if (!folder) return null;
  try {
    const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: absolute(folder) });
    const common = (r.stdout ?? "").trim();
    if (r.code !== 0 || !common) return null;
    return common.endsWith("/.git") ? common.slice(0, -5) : common;
  } catch {
    return null;
  }
}

// One Vikunja MCP tools/call, as the Board makes it (mods/status-hub/board/vikunja.js): curl, with the
// headers of the server added to Claude Code for that URL on stdin, never on a command line.
// claude: the board's claudeConfig dir, null for the default.
async function vikunja(tool, args, claude) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } });
  const script = 'cfg=$(node "$1" "$2" "$4") || exit 3; printf "%s\\n" "$cfg" | ' +
    'curl -sS -m 20 -K - -X POST -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" ' +
    '-H "MCP-Protocol-Version: 2025-06-18" --data "$3" -w "\\n%{http_code}" "$2"';
  const headers = `${appHome()}/mods/status-hub/board/claude-mcp-headers.mjs`;
  const r = await exec("sh", ["-c", script, "sh", headers, `${VIKUNJA}/api/v2/mcp`, body, claude ?? ""]);
  if (r.code === 3) throw new Error(`${r.stderr.trim()} The Board shows how to add it.`);
  if (r.code !== 0) throw new Error((r.stderr || `curl exited ${r.code}`).trim());
  const cut = r.stdout.lastIndexOf("\n");
  const status = Number(r.stdout.slice(cut + 1));
  const text = r.stdout.slice(0, cut);
  if (status < 200 || status >= 300) throw new Error(`Vikunja answered HTTP ${status}.`);
  const data = text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).pop() ?? text;
  const reply = JSON.parse(data);
  if (reply.error) throw new Error(reply.error.message);
  const out = reply.result?.content?.[0]?.text ?? "";
  if (reply.result?.isError) throw new Error(out);
  return JSON.parse(out);
}

// One Linear MCP tool call through the Board's helper (a separate Node process, signed in from the Board).
async function linear(tool, args) {
  const r = await exec("node", [`${appHome()}/mods/status-hub/board/linear-mcp.mjs`, "call", tool, JSON.stringify(args)], { timeout: 60_000 });
  let out;
  try {
    out = JSON.parse((r.stdout ?? "").trim().split("\n").pop());
  } catch {
    throw new Error((r.stderr || r.stdout || `node exited ${r.code}`).trim().slice(0, 300));
  }
  if (!out.ok) throw new Error(out.status === 0 ? "Not signed in to Linear: sign in from the Board." : out.error);
  return out.value;
}

// The board's claudeConfig as a full path, null without one (the Board's own check: board/config.js).
const claudeOf = (p) => (typeof p?.board?.claudeConfig === "string" && p.board.claudeConfig.trim() ? absolute(p.board.claudeConfig.trim()) : null);
// The project picker's list name: one list per Claude Code config dir, as each may hold another token.
const vikunjaList = (p) => `vikunja:${claudeOf(p) ?? ""}`;

// Every Vikunja project as "Parent › Child", for the Board's project picker.
async function vikunjaProjects(claude) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const r = await vikunja("projects_list", { fields: ["id", "title", "parent_project_id"], page }, claude);
    all.push(...(r.items ?? []).filter((p) => p.id > 0));
    if (page >= (r.total_pages ?? 1)) break;
  }
  const byId = new Map(all.map((p) => [p.id, p]));
  const path = (p) => {
    const names = [];
    for (let q = p, n = 0; q && n < 10; q = byId.get(q.parent_project_id), n++) names.unshift(q.title);
    return names.join(" › ");
  };
  return all.map((p) => ({ value: p.id, label: path(p), detail: `#${p.id}` })).sort((a, b) => a.label.localeCompare(b.label));
}

// gh's logins on github.com, for the GitHub account picker: [{ value, label, active }].
async function ghAccounts() {
  let r;
  try {
    r = await exec("gh", ["auth", "status", "--hostname", "github.com", "--json", "hosts"]);
  } catch {
    throw new Error("gh isn't installed.");
  }
  let hosts;
  try {
    hosts = JSON.parse(r.stdout).hosts?.["github.com"] ?? [];
  } catch {
    throw new Error((r.stderr || `gh exited ${r.code}`).trim());
  }
  if (!hosts.length) throw new Error("gh has no github.com login: run gh auth login.");
  return hosts.map((h) => ({ value: h.login, label: h.login, active: Boolean(h.active) }));
}

// The Claude Code config dirs on this computer (~/.claude*, with a settings.json or projects/), and
// the app's own $CLAUDE_CONFIG_DIR: what claude.sh leaves sessions without a claudeConfig.
async function claudeDirs() {
  const script = 'printf "%s\\n" "${CLAUDE_CONFIG_DIR:-}"; for d in "$HOME"/.claude*/; do ' +
    '{ [ -f "$d/settings.json" ] || [ -d "$d/projects" ]; } && printf "%s\\n" "${d%/}"; done; true';
  const r = await exec("sh", ["-c", script]);
  const [env, ...dirs] = (r.stdout ?? "").split("\n");
  return { env: env.trim() || null, dirs: dirs.map((d) => d.trim()).filter(Boolean) };
}

// Drops empty groups ({}), at the top and in each project; an empty project stays (it was added).
function prune(file) {
  for (const scope of [file, ...Object.values(isObject(file.projects) ? file.projects : {})]) {
    if (!isObject(scope)) continue;
    for (const g of GROUPS) if (isObject(scope[g]) && !Object.keys(scope[g]).length) delete scope[g];
  }
}

export class ProjectsSection {
  // host: the Settings view, for its heading/button helpers and settings.json (`person`).
  constructor(host, cx) {
    this.host = host;
    this.raw = undefined;   // projects.json's text, null when missing, undefined until read
    this.file = null;       // the parsed file, null while unread or broken
    this.error = "";        // why projects.json can't be edited
    this.selected = null;   // "" for the defaults, else a project key; null until the first read
    this.here = null;       // the focused space's project key, if it has one
    this.repos = null;      // local spaces' repos (main checkouts), for Add project
    this.adding = false;
    this.removing = false;
    this.draft = null;      // { key, tracker, linear? }: a board choice that needs a pick before it's written
    this.lists = {};        // pickers' items by name: "loading", { items } or { error }
    this.queue = Promise.resolve(); // writes, in order
    this.focus = "";        // the text field that has the keyboard
    this.shown = {};        // what fill() put in each text field
    this.inputs = {
      directory: InputState.new({ placeholder: "" }),
      setup: TextareaState.new({ placeholder: "None", rows: 2 }),
      vikunja: InputState.new({ placeholder: "Project id" }),
      team: InputState.new({ placeholder: "Team key" }),
      url: InputState.new({ placeholder: "https://linear.app/…" }),
      title: InputState.new({ placeholder: "From the scope" }),
      status: InputState.new({ placeholder: "Status name" }),
    };
    this.inputs.setup.set_auto_grow(2, 8);
    for (const [field, state] of Object.entries(this.inputs)) {
      state.on("change", (_e, cx) => this.typed(field, cx));
      state.on("focus", (_e, cx) => { this.focus = field; cx.notify(); });
      state.on("blur", (_e, cx) => { if (this.focus === field) this.focus = ""; cx.notify(); });
    }
    this.inputs.status.on("submit", (_e, cx) => this.addStatus(cx));
    this.reload(cx);
  }

  projects() {
    return isObject(this.file?.projects) ? this.file.projects : {};
  }

  keyOf(repo) {
    return Object.keys(this.projects()).find((k) => absolute(k) === repo) ?? null;
  }

  // Reads projects.json again (Settings calls this when the section is picked): hand edits show.
  reload(cx) {
    cx.spawn(async (cx) => {
      await this.load();
      if (this.selected === null) {
        this.here = this.keyOf(await mainCheckout(focused()?.cwd));
        this.selected = this.here ?? "";
      } else if (this.selected && !(this.selected in this.projects())) this.selected = "";
      this.fill();
      this.lookUp(cx);
      cx.notify();
      const repos = [];
      for (const s of spaces()) {
        if (s.machine) continue; // projects.json keys are this computer's paths
        const repo = await mainCheckout(s.folder);
        if (repo && !repos.includes(repo)) repos.push(repo);
      }
      this.repos = repos;
      cx.notify();
    });
  }

  async load() {
    this.raw = await readTextFile(`${appHome()}/projects.json`);
    try {
      const body = uncomment(this.raw ?? "").trim();
      const file = body ? JSON.parse(body) : {};
      if (!isObject(file)) throw new Error("it isn't a JSON object.");
      if (file.projects !== undefined && !isObject(file.projects)) throw new Error('"projects" isn\'t an object.');
      this.file = file;
      this.error = "";
    } catch (e) {
      this.file = null;
      this.error = String(e?.message ?? e);
    }
  }

  // Applies edit(file) and writes projects.json, after the writes already asked for. Like Settings'
  // save(): read, edit, write only if nobody changed it meanwhile (else read again and redo).
  change(edit, cx) {
    const write = this.queue.then(() => this.save(edit));
    this.queue = write.catch(() => {});
    cx.spawn(async (cx) => {
      const failed = await write;
      if (failed) notify({ ...failed, level: "error" });
      cx.notify();
    });
  }

  // The toast saying why `edit` wasn't written, or null once it is.
  async save(edit) {
    let error;
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.load();
      if (this.error) return { title: "projects.json has errors: fix it first", body: this.error };
      const next = JSON.parse(JSON.stringify(this.file));
      edit(next);
      prune(next);
      const head = this.raw?.match(BLOCK);
      const text = `${head ? `${this.raw.slice(0, head.index + head[0].length)}\n` : ""}${JSON.stringify(next, null, 2)}\n`;
      if (text === this.raw) return null;
      try {
        await writeTextFile(`${appHome()}/projects.json`, text, this.raw);
        this.raw = text;
        this.file = next;
        return null;
      } catch (e) {
        error = e;
      }
    }
    return { title: "Not saved to projects.json", body: String(error?.message ?? error) };
  }

  // The settings object for key in file: the file itself for the defaults, created for a project.
  static scope(file, key) {
    if (!key) return file;
    if (!isObject(file.projects)) file.projects = {};
    if (!isObject(file.projects[key])) file.projects[key] = {};
    return file.projects[key];
  }

  // Sets group.name in key's settings (undefined removes it).
  set(key, group, name, value, cx) {
    this.change((f) => {
      const s = ProjectsSection.scope(f, key);
      if (!isObject(s[group])) s[group] = {};
      if (value === undefined) delete s[group][name];
      else s[group][name] = value;
    }, cx);
  }

  // Sets the board's tracker (undefined: none). claudeConfig sits beside it in "board": it stays.
  setBoard(key, board, cx) {
    this.draft = null;
    this.change((f) => {
      const s = ProjectsSection.scope(f, key);
      const kept = isObject(s.board) ? s.board.claudeConfig : undefined;
      const next = { ...(board ?? {}) };
      if (kept !== undefined) next.claudeConfig = kept;
      if (Object.keys(next).length) s.board = next;
      else delete s.board;
    }, cx);
  }

  // The text fields show the selected project's values.
  fill() {
    const p = this.selected ? this.projects()[this.selected] ?? {} : {};
    const w = isObject(p.worktrees) ? p.worktrees : {};
    const lin = this.linearOf(p);
    const put = (field, value) => {
      this.shown[field] = value;
      this.inputs[field].set_value(value);
    };
    put("directory", typeof w.directory === "string" ? w.directory : "");
    put("setup", typeof w.setup === "string" ? w.setup : "");
    put("vikunja", Number.isInteger(p.board?.vikunja) ? String(p.board.vikunja) : "");
    put("team", lin.team ?? "");
    put("url", lin.url ?? "");
    put("title", lin.title ?? "");
    put("status", "");
    // Herdr's own folder for the repo (settings.json worktrees.directory), for the Folder row.
    const herdr = this.host.person?.worktrees?.directory ?? "~/.herdr/worktrees";
    this.defaultDir = `${herdr}/${(this.selected ?? "").split("/").pop() || "<repo>"}`;
  }

  // A text field changed: written at once (set_value's own echo is ignored).
  typed(field, cx) {
    if (this.selected === null || this.file === null || field === "status") return;
    const value = this.inputs[field].value();
    if (value === this.shown[field]) return;
    this.shown[field] = value;
    const key = this.selected;
    const text = value.trim();
    if (field === "directory" || field === "setup") return this.set(key, "worktrees", field, text || undefined, cx);
    if (field === "vikunja") {
      const id = Number(text);
      if (Number.isInteger(id) && id > 0) this.setBoard(key, { vikunja: id }, cx);
      return;
    }
    const lin = this.linearOf(this.projects()[key]);
    if (field === "team") this.setLinear({ ...lin, team: text || null }, cx);
    else if (field === "url") { if (linearUrl(lin.kind, text)) this.setLinear({ ...lin, url: text }, cx); }
    else if (field === "title") this.setLinear({ ...lin, title: text || null }, cx);
  }

  select(key, cx) {
    this.selected = key;
    this.adding = false;
    this.removing = false;
    this.draft = null;
    this.fill();
    this.lookUp(cx);
    cx.notify();
  }

  addProject(repo, cx) {
    const key = this.keyOf(repo) ?? tilde(repo);
    this.change((f) => { ProjectsSection.scope(f, key); }, cx);
    if (!(key in this.projects())) this.file.projects = { ...this.projects(), [key]: {} };
    this.select(key, cx);
  }

  // The board's tracker: "vikunja", "linear", null (none), or "?" (not understood). A draft wins,
  // unless fileOnly.
  trackerOf(p, fileOnly = false) {
    if (!fileOnly && this.draft?.key === this.selected) return this.draft.tracker;
    const b = p?.board;
    if (b === undefined) return null;
    const names = isObject(b) ? Object.keys(b).filter((n) => n !== "claudeConfig") : [];
    if (isObject(b) && !names.length) return null; // only claudeConfig: no Board
    if (names.length !== 1) return "?";
    if (names[0] === "vikunja") return Number.isInteger(b.vikunja) && b.vikunja > 0 ? "vikunja" : "?";
    if (names[0] === "linear") return isObject(b.linear) && this.linearOf(p, true).kind ? "linear" : "?";
    return "?";
  }

  // The Linear board as { kind, team, url, title, order, hidden } (null or [] where unset), the draft
  // over the file's.
  linearOf(p, fileOnly = false) {
    const cur = isObject(p?.board?.linear) ? p.board.linear : {};
    const kinds = KINDS.map(([k]) => k).filter((k) => cur[k] !== undefined && cur[k] !== false);
    const kind = kinds.length === 1 ? kinds[0] : null;
    const names = (list) => (Array.isArray(list) ? list.filter((n) => typeof n === "string" && n.trim()) : []);
    const base = {
      kind,
      team: typeof cur.team === "string" ? cur.team : null,
      url: (kind === "project" || kind === "view") && typeof cur[kind] === "string" ? cur[kind] : null,
      title: typeof cur.title === "string" ? cur.title : null,
      order: names(cur.order),
      hidden: names(cur.hidden),
    };
    const d = !fileOnly && this.draft?.key === this.selected && this.draft.tracker === "linear" ? this.draft.linear : null;
    return d ? { ...base, ...d } : base;
  }

  // Writes a Linear board once it's complete (a cycle needs a team, a project or view its URL);
  // until then it's a draft the pickers fill in.
  setLinear(lin, cx) {
    const key = this.selected;
    const done = lin.kind === "mine" || (lin.kind === "cycle" && lin.team) || (lin.url && linearUrl(lin.kind, lin.url));
    if (!done) {
      this.draft = { key, tracker: "linear", linear: lin };
      this.lookUp(cx);
      cx.notify();
      return;
    }
    const value = {};
    if (lin.team) value.team = lin.team;
    value[lin.kind] = lin.kind === "mine" || lin.kind === "cycle" ? true : lin.url;
    if (lin.title) value.title = lin.title;
    if (lin.order?.length) value.order = lin.order;
    if (lin.hidden?.length) value.hidden = lin.hidden;
    this.setBoard(key, { linear: value }, cx);
    this.lookUp(cx);
  }

  chooseTracker(tracker, cx) {
    const p = this.projects()[this.selected];
    if (tracker === this.trackerOf(p)) return;
    if (tracker === null) this.setBoard(this.selected, undefined, cx);
    else if (tracker === "linear") this.setLinear({ kind: "mine", team: null, url: null, title: null, order: [], hidden: [] }, cx);
    else {
      this.draft = { key: this.selected, tracker };
      this.lookUp(cx);
    }
    cx.notify();
  }

  // Sets or removes (undefined) the repo's Claude Code config dir, board.claudeConfig.
  setClaude(key, dir, cx) {
    this.change((f) => {
      const s = ProjectsSection.scope(f, key);
      if (dir === undefined) {
        if (isObject(s.board)) delete s.board.claudeConfig;
        return;
      }
      if (!isObject(s.board)) s.board = {};
      s.board.claudeConfig = dir;
    }, cx);
  }

  // The Linear board's columns, as the order list with the hidden-only names after it:
  // [{ name, hidden }]. Written back as order (all of them) and hidden.
  columnsOf(lin) {
    const names = [...lin.order];
    for (const h of lin.hidden) if (!names.some((n) => lower(n) === lower(h))) names.push(h);
    return names.map((name) => ({ name, hidden: lin.hidden.some((h) => lower(h) === lower(name)) }));
  }

  setColumns(lin, columns, cx) {
    this.setLinear({ ...lin, order: columns.map((c) => c.name), hidden: columns.filter((c) => c.hidden).map((c) => c.name) }, cx);
  }

  addStatus(cx, name) {
    const text = (name ?? this.inputs.status.value()).trim();
    if (!text) return;
    const lin = this.linearOf(this.projects()[this.selected]);
    const columns = this.columnsOf(lin);
    if (!columns.some((c) => lower(c.name) === lower(text))) this.setColumns(lin, [...columns, { name: text, hidden: false }], cx);
    if (name === undefined) this.inputs.status.set_value("");
    cx.notify();
  }

  // The column names the Board shows for this repo now (shared status.board), to add with one click.
  boardColumns(key) {
    const repo = absolute(key);
    const all = shared("status.board") ?? {};
    const keys = new Set(Object.values(all.spaces ?? {}).filter((s) => s?.repo === repo && s.key).map((s) => s.key));
    const names = [];
    for (const k of keys) for (const c of all.boards?.[k]?.columns ?? []) if (c?.title && !names.includes(c.title)) names.push(c.title);
    return names;
  }

  // Fetches what the shown pickers list, once per Settings opening.
  lookUp(cx) {
    const p = this.projects()[this.selected];
    const tracker = this.selected ? this.trackerOf(p) : null;
    const fetch = (name, load) => {
      if (this.lists[name]) return;
      this.lists[name] = "loading";
      cx.spawn(async (cx) => {
        try {
          this.lists[name] = { items: await load() };
        } catch (e) {
          this.lists[name] = { error: String(e?.message ?? e) };
        }
        cx.notify();
      });
    };
    fetch("github", ghAccounts);
    fetch("claude", claudeDirs);
    if (tracker === "vikunja") fetch(vikunjaList(p), () => vikunjaProjects(claudeOf(p)));
    if (tracker !== "linear") return;
    fetch("teams", async () => ((await linear("list_teams", { limit: 250 })).teams ?? [])
      .map((t) => ({ value: t.key, label: t.key, detail: t.name })));
    const { kind, team } = this.linearOf(p);
    const args = team ? { team } : {};
    if (kind === "project")
      fetch(`project:${team ?? ""}`, async () => ((await linear("list_projects", { limit: 50, ...args })).projects ?? [])
        .filter((x) => linearUrl("project", x.url)).map((x) => ({ value: x.url, label: x.name })));
    if (kind === "view")
      fetch(`view:${team ?? ""}`, async () => ((await linear("list_custom_views", { limit: 100, type: "Issue", ...args })).customViews ?? [])
        .filter((x) => linearUrl("view", x.url)).map((x) => ({ value: x.url, label: x.name })));
  }

  // What a project sets itself, in words, for its header.
  overrides(p) {
    const has = (group, name) => isObject(p?.[group]) && p[group][name] !== undefined;
    const out = [];
    if (has("worktrees", "directory")) out.push("worktree folder");
    if (has("worktrees", "setup")) out.push("setup script");
    if (has("worktrees", "deleteBranch")) out.push("branch deletion");
    if (has("board", "claudeConfig")) out.push("Claude config folder");
    if (isObject(p?.board_start) && Object.keys(p.board_start).length) out.push("Board Start");
    if (isObject(p?.new_session) && Object.keys(p.new_session).length) out.push("new sessions");
    const tracker = this.trackerOf(p, true);
    if (tracker === "vikunja" || tracker === "linear") out.push(`a ${tracker === "vikunja" ? "Vikunja" : "Linear"} board`);
    if (tracker === "?") out.push("a board (not understood)");
    if (has("github", "account")) out.push("GitHub account");
    if (isObject(p?.inbox) && Object.keys(p.inbox).length) out.push("inbox sources");
    return out;
  }

  // Pieces -----------------------------------------------------------------

  // One of a few choices, in the look of Settings' Appearance picker. value: the chosen one's key.
  segments(t, id, options, value, pick) {
    return h_flex().flex_wrap().p(2).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background).children(
      options.map(([v, label], i) =>
        div().id(`${id}-${i}`).px(10).py(4).rounded(6).text_size(13).cursor_pointer()
          .when(value === v, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
          .when(value !== v, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
          .on_click((_e, cx) => pick(v, cx))
          .child(label)));
  }

  input(t, field, width) {
    const el = (field === "setup" ? Textarea : Input).new(this.inputs[field]);
    return el.when(width, (e) => e.w(width)).when(!width, (e) => e.w_full()).when(field !== "setup", (e) => e.h(32))
      .px(10).py(field === "setup" ? 6 : 0).rounded(7).border_1().border_color(this.focus === field ? t.accent : t.input)
      .bg(t.background).text_size(13).text_color(t.foreground);
  }

  // A small clickable pill: the project switcher, Add project's repos, the Board's column names.
  chip(t, id, label, { on = false, mark = false, tip = null, onClick }) {
    return h_flex().id(id).gap(6).px(10).py(5).items_center().rounded(8).border_1().cursor_pointer()
      .border_color(on ? t.accent : t.border).bg(on ? t.raised : CLEAR).hover((s) => s.bg(t.hover))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_click(onClick)
      .child(div().text_size(13).text_color(on ? t.foreground : t.muted).child(label))
      .when(mark, (el) => el.child(div().w(6).h(6).rounded(3).bg(t.accent)));
  }

  // A button that removes something.
  danger(t, id, label, onClick) {
    return div().id(id).px(12).py(5).rounded(7).border_1().border_color(t.blocked).cursor_pointer()
      .text_size(13).text_color(t.blocked).hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
  }

  // A small square button with one character: the column editor's ↑ ↓ ×.
  mini(t, id, label, enabled, onClick) {
    return div().id(id).w(24).h(24).flex().items_center().justify_center().rounded(6).text_size(13)
      .when(enabled, (el) => el.cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick))
      .when(!enabled, (el) => el.text_color(t.border))
      .child(label);
  }

  note(t, text, color) {
    return div().text_size(12.5).line_height("18px").text_color(color ?? t.dim).child(text);
  }

  waiting(t, text) {
    return h_flex().py(6).gap(8).items_center()
      .child(svg(SPINNER).size(12).text_color(t.working).spin(900))
      .child(div().text_size(12.5).text_color(t.dim).child(text));
  }

  // A list to pick one item from: items [{ value, label, detail? }].
  pickList(t, id, items, chosen, pick) {
    return v_flex().id(id).w_full().max_h(220).overflow_y_scroll().p(4).gap(1).rounded(7).border_1()
      .border_color(t.border).bg(t.background).children(
        items.map((it, i) => {
          const on = it.value === chosen;
          return h_flex().id(`${id}-${i}`).px(10).py(5).gap(10).items_center().rounded(6).cursor_pointer()
            .bg(on ? t.raised : CLEAR).hover((s) => s.bg(t.hover)).on_click((_e, cx) => pick(it.value, cx))
            .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(on ? t.foreground : t.muted).child(it.label))
            .when(Boolean(it.detail), (el) => el.child(div().text_size(12).text_color(t.dim).child(it.detail)));
        }));
  }

  // A picker's list, or why it isn't there.
  listed(t, name, render) {
    const list = this.lists[name];
    if (!list || list === "loading") return this.waiting(t, "Loading…");
    if (list.error) return this.note(t, list.error, t.blocked);
    return render(list.items);
  }

  // One setting in a card: its title (with a dot when set here) and about, and its control on the
  // right, or under them when `wide`.
  item(t, { title, about, control, set = false, wide = false }) {
    const label = (grow) => v_flex().when(grow, (el) => el.flex_1()).min_w(0).gap(3)
      .child(h_flex().gap(7).items_center()
        .when(set, (el) => el.child(div().w(6).h(6).flex_none().rounded(3).bg(t.accent)))
        .child(div().text_size(13.5).text_color(t.foreground).child(title)))
      .when(Boolean(about), (el) => el.child(div().text_size(12).line_height("17px").text_color(t.dim).child(about)));
    // In an h_flex, a control that isn't w_full keeps its own width instead of stretching.
    if (wide) return v_flex().w_full().px(14).py(11).gap(9).child(label(false)).child(h_flex().w_full().child(control));
    return h_flex().w_full().px(14).py(11).gap(16).items_center().child(label(true)).child(div().flex_none().child(control));
  }

  // A titled group of items in a bordered box.
  card(t, title, items) {
    const rows = items.filter(Boolean);
    return v_flex().w_full().gap(8).pt(20)
      .child(div().px(2).text_size(12).font_semibold().text_color(t.dim).child(title.toUpperCase()))
      .child(v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface)
        .children(rows.map((r, i) => (i ? r.border_t(1).border_color(t.border) : r))));
  }

  // Sections -----------------------------------------------------------------

  // Defaults and every project as chips, the focused space's marked, then Add project.
  switcher(t) {
    const keys = Object.keys(this.projects());
    const base = (k) => k.split("/").filter(Boolean).pop() || k;
    const label = (k) => (keys.filter((o) => base(o) === base(k)).length > 1 ? k : base(k));
    return h_flex().w_full().flex_wrap().gap(6).pt(6)
      .child(this.chip(t, "st-pj-p-defaults", "Defaults", { on: this.selected === "" && !this.adding,
        tip: "Every project, unless it sets its own", onClick: (_e, cx) => this.select("", cx) }))
      .children(keys.map((k, i) => this.chip(t, `st-pj-p-${i}`, label(k), { on: this.selected === k && !this.adding,
        mark: k === this.here, tip: k === this.here ? `${k} · this space` : k, onClick: (_e, cx) => this.select(k, cx) })))
      .child(this.chip(t, "st-pj-add", "+ Add project", { on: this.adding,
        onClick: (_e, cx) => { this.adding = !this.adding; this.removing = false; cx.notify(); } }));
  }

  // Add project: the spaces' repos not listed yet, or any folder.
  adder(t) {
    const listed = new Set(Object.keys(this.projects()).map(absolute));
    const repos = (this.repos ?? []).filter((r) => !listed.has(r));
    return v_flex().w_full().mt(14).px(14).py(12).gap(10).rounded(10).border_1().border_color(t.accent).bg(t.surface)
      .child(div().text_size(13.5).text_color(t.foreground).child("Add a project"))
      .child(this.note(t, "A git repo, by its main checkout: its worktrees use the same settings."))
      .when(this.repos === null, (el) => el.child(this.waiting(t, "Finding your spaces' repos…")))
      .when(this.repos !== null && !repos.length, (el) => el.child(this.note(t, "Every space's repo is already listed.")))
      .when(repos.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6).children(
        repos.map((r, i) => this.chip(t, `st-pj-repo-${i}`, tilde(r), { onClick: (_e, cx) => this.addProject(r, cx) })))))
      .child(h_flex().gap(6)
        .child(this.host.button(t, "st-pj-choose", "Choose folder…", (_e, cx) => cx.spawn(async (cx) => {
          const folder = await pickFolder({ prompt: "Add" });
          if (!folder) return;
          const repo = await mainCheckout(folder);
          if (repo) this.addProject(repo, cx);
          else notify({ title: "Not a git repo", body: tilde(folder), level: "error" });
          cx.notify();
        })))
        .child(this.host.button(t, "st-pj-add-cancel", "Cancel", (_e, cx) => { this.adding = false; cx.notify(); })));
  }

  // The selected project's name, what it sets itself, and Remove; or what Defaults are.
  header(t, key) {
    const box = h_flex().w_full().mt(14).px(14).py(12).gap(12).items_center().rounded(10).border_1()
      .border_color(this.removing ? t.blocked : t.border).bg(t.surface);
    const text = (title, about, badge) => v_flex().flex_1().min_w(0).gap(3)
      .child(h_flex().gap(8).items_center()
        .child(div().min_w(0).truncate().text_size(14.5).font_semibold().text_color(t.foreground).child(title))
        .when(Boolean(badge), (el) => el.child(div().flex_none().px(6).py(1).rounded(5).bg(t.raised).text_size(11).text_color(t.muted).child(badge))))
      .child(div().text_size(12).line_height("17px").text_color(t.dim).child(about));
    const icon = svg(FOLDER).size(16).flex_none().text_color(t.accent);
    if (!key)
      return box.child(icon).child(text("Defaults",
        "Every project uses these unless it sets its own. A dot marks a value set here; the rest is built in."));
    const own = this.overrides(this.projects()[key] ?? {});
    if (this.removing)
      return box.child(icon).child(text(key, "Removes its settings from projects.json. The repo and its worktrees stay."))
        .child(h_flex().flex_none().gap(6)
          .child(this.host.button(t, "st-pj-rm-cancel", "Cancel", (_e, cx) => { this.removing = false; cx.notify(); }))
          .child(this.danger(t, "st-pj-rm-confirm", "Remove", (_e, cx) => {
            this.change((f) => { if (isObject(f.projects)) delete f.projects[key]; }, cx);
            this.select("", cx);
          })));
    return box.child(icon)
      .child(text(key, own.length ? `Sets its own ${sentence(own)}. A dot marks each.` : "Uses the defaults for everything.",
        key === this.here ? "this space" : null))
      .child(div().flex_none().child(this.host.button(t, "st-pj-rm", "Remove…", (_e, cx) => { this.removing = true; cx.notify(); })));
  }

  // A yes/no setting: Default (what's inherited), On or Off.
  flag(t, key, scope, f) {
    const own = isObject(scope?.[f.group]) ? scope[f.group][f.name] : undefined;
    const top = isObject(this.file?.[f.group]) ? this.file[f.group][f.name] : undefined;
    const inherited = key && typeof top === "boolean" ? top : f.builtIn;
    const odd = own !== undefined && typeof own !== "boolean";
    return this.item(t, { title: f.title, about: odd ? `${f.about} Not understood: ${JSON.stringify(own)}.` : f.about, set: own !== undefined,
      control: this.segments(t, `st-pj-f-${f.group}-${f.name}`, [[undefined, `Default (${inherited ? "on" : "off"})`], [true, "On"], [false, "Off"]],
        own, (v, cx) => this.set(key, f.group, f.name, v, cx)) });
  }

  // The repo's Claude Code config dir (board.claudeConfig): Default, a ~/.claude* dir, or any folder.
  claudeConfig(t, key, p) {
    const own = isObject(p?.board) ? p.board.claudeConfig : undefined;
    const odd = own !== undefined && (typeof own !== "string" || !own.trim());
    const about = "CLAUDE_CONFIG_DIR for every Claude session Herdr starts in this repo (Board Start, Cmd+Shift+N, New worktree, forks, the + menu), and whose Vikunja token the Board uses.";
    const chosen = typeof own === "string" && own.trim() ? tilde(absolute(own.trim())) : own;
    return this.item(t, { title: "Config folder", set: own !== undefined, wide: true,
      about: odd ? `${about} Not understood: ${JSON.stringify(own)}.` : about,
      control: h_flex().w_full().flex_wrap().gap(6).items_center()
        .child(this.listed(t, "claude", ({ env, dirs }) => {
          const fallback = env ?? `${home()}/.claude`;
          const options = [[undefined, `Default (${tilde(fallback)})`], ...dirs.filter((d) => d !== fallback).map((d) => [tilde(d), tilde(d)])];
          if (typeof chosen === "string" && !options.some(([v]) => v === chosen)) options.push([chosen, chosen]);
          return this.segments(t, "st-pj-claude", options, chosen, (v, cx) => this.setClaude(key, v, cx));
        }))
        .child(this.host.button(t, "st-pj-claude-choose", "Choose…", (_e, cx) => cx.spawn(async (cx) => {
          const folder = await pickFolder({ prompt: "Choose" });
          if (!folder) return;
          this.setClaude(key, tilde(folder), cx);
          cx.notify();
        }))) });
  }

  // The gh account for the PR badges: Default (inherited) or one of gh's logins.
  github(t, key, scope) {
    const own = isObject(scope?.github) ? scope.github.account : undefined;
    const top = isObject(this.file?.github) ? this.file.github.account : undefined;
    const about = `The account gh uses for ${key ? "this repo's" : "every repo's"} pull request badges. No other account is tried.`;
    const odd = own !== undefined && typeof own !== "string";
    return this.item(t, { title: "Account", set: own !== undefined, wide: true,
      about: odd ? `${about} Not understood: ${JSON.stringify(own)}.` : about,
      control: this.listed(t, "github", (logins) => {
        const active = logins.find((l) => l.active)?.value;
        const inherited = key && typeof top === "string" ? top : active ? `active: ${active}` : "gh's active one";
        const options = [[undefined, `Default (${inherited})`], ...logins.map((l) => [l.value, l.label])];
        if (typeof own === "string" && !logins.some((l) => l.value === own)) options.push([own, `${own} (not logged in)`]);
        return this.segments(t, "st-pj-gh", options, own, (v, cx) => this.set(key, "github", "account", v, cx));
      }) });
  }

  // Linear's columns: their order inside each type, and the hidden ones.
  columns(t, key, lin) {
    const list = this.columnsOf(lin);
    const taken = new Set(list.map((c) => lower(c.name)));
    const offered = this.boardColumns(key).filter((n) => !taken.has(lower(n)));
    const write = (next, cx) => { this.setColumns(lin, next, cx); cx.notify(); };
    const swap = (i, j, cx) => { const next = [...list]; [next[i], next[j]] = [next[j], next[i]]; write(next, cx); };
    const rows = list.map((c, i) =>
      h_flex().id(`st-pj-col-${i}`).w_full().px(8).py(3).gap(6).items_center().rounded(6).hover((s) => s.bg(t.hover))
        .child(div().w(18).flex_none().text_size(12).text_color(t.dim).child(String(i + 1)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(c.hidden ? t.dim : t.foreground).child(c.name))
        .child(div().id(`st-pj-col-${i}-hide`).flex_none().px(8).py(2).rounded(6).border_1().cursor_pointer().text_size(12)
          .border_color(c.hidden ? t.border : CLEAR).bg(c.hidden ? t.raised : CLEAR)
          .text_color(c.hidden ? t.foreground : t.dim).hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => write(list.map((x, k) => (k === i ? { ...x, hidden: !x.hidden } : x)), cx))
          .child(c.hidden ? "Hidden" : "Shown"))
        .child(this.mini(t, `st-pj-col-${i}-up`, "↑", i > 0, (_e, cx) => swap(i, i - 1, cx)))
        .child(this.mini(t, `st-pj-col-${i}-down`, "↓", i < list.length - 1, (_e, cx) => swap(i, i + 1, cx)))
        .child(this.mini(t, `st-pj-col-${i}-rm`, "×", true, (_e, cx) => write(list.filter((_, k) => k !== i), cx))));
    return this.item(t, { title: "Columns", set: lin.order.length > 0 || lin.hidden.length > 0, wide: true,
      about: "Linear gives no order for statuses of one type: these come first, in this order. Hidden ones fold away, as in Linear, and stay Move targets.",
      control: v_flex().w_full().gap(8)
        .when(list.length > 0, (el) => el.child(v_flex().w_full().p(4).gap(1).rounded(7).border_1().border_color(t.border).bg(t.background).children(rows)))
        .child(h_flex().gap(6).items_center()
          .child(this.input(t, "status", 200))
          .child(this.host.button(t, "st-pj-col-add", "Add", (_e, cx) => this.addStatus(cx))))
        .when(offered.length > 0, (el) => el.child(h_flex().w_full().flex_wrap().gap(6).items_center()
          .child(div().text_size(12).text_color(t.dim).child("On the Board:"))
          .children(offered.map((n, i) => this.chip(t, `st-pj-col-offer-${i}`, `+ ${n}`, { onClick: (_e, cx) => this.addStatus(cx, n) }))))) });
  }

  board(t, key, p) {
    const tracker = this.trackerOf(p);
    const items = [this.item(t, { title: "Tracker", set: this.trackerOf(p, true) !== null,
      about: tracker === "?" ? `Not understood: ${JSON.stringify(p.board)}. Pick one to replace it.` : "The Board tab shows this repo's issues from it, in its spaces and their worktrees.",
      control: this.segments(t, "st-pj-tracker", TRACKERS, tracker, (v, cx) => this.chooseTracker(v, cx)) })];
    if (tracker === "vikunja") {
      const id = Number.isInteger(p?.board?.vikunja) ? p.board.vikunja : null;
      items.push(this.item(t, { title: "Vikunja project", about: "Its first kanban view's buckets are the Board's columns.", set: id !== null, wide: true,
        control: this.listed(t, vikunjaList(p), (list) => this.pickList(t, "st-pj-vk", list, id, (v, cx) => this.setBoard(key, { vikunja: v }, cx))) }));
      if (this.lists[vikunjaList(p)]?.error) items.push(this.item(t, { title: "Project id", about: "Type it instead.", control: this.input(t, "vikunja", 120) }));
    }
    if (tracker === "linear") {
      const lin = this.linearOf(p);
      items.push(this.item(t, { title: "Scope", about: "One part of the workspace: never all of it.", wide: true,
        control: this.segments(t, "st-pj-kind", KINDS, lin.kind, (kind, cx) =>
          this.setLinear({ ...lin, kind, url: kind === lin.kind ? lin.url : null }, cx)) }));
      const anyTeam = lin.kind === "cycle" ? [] : [{ value: null, label: lin.kind === "mine" ? "All teams" : "No team" }];
      const teamAbout = lin.kind === "cycle" ? "Its active cycle is the board." : lin.kind === "mine"
        ? "Your issues in this team, or in every team." : "With a team, + on the Board adds issues to it.";
      items.push(this.item(t, { title: "Team", about: teamAbout, set: Boolean(lin.team), wide: true,
        control: this.listed(t, "teams", (list) =>
          this.pickList(t, "st-pj-team", [...anyTeam, ...list], lin.team, (team, cx) => this.setLinear({ ...lin, team }, cx))) }));
      if (this.lists.teams?.error) items.push(this.item(t, { title: "Team key", about: "Type it instead.", control: this.input(t, "team", 120) }));
      if (lin.kind === "project" || lin.kind === "view") {
        const name = `${lin.kind}:${lin.team ?? ""}`;
        const typed = this.inputs.url.value().trim();
        items.push(this.item(t, { title: lin.kind === "project" ? "Project" : "View", about: lin.team ? `In team ${lin.team}.` : "",
          set: Boolean(lin.url), wide: true,
          control: v_flex().w_full().gap(8)
            .child(this.listed(t, name, (list) => list.length
              ? this.pickList(t, `st-pj-${lin.kind}`, list, lin.url, (url, cx) => this.setLinear({ ...lin, url }, cx))
              : this.note(t, `No ${lin.kind}s${lin.team ? ` in ${lin.team}` : ""}: paste one's URL.`)))
            .child(this.input(t, "url"))
            .when(Boolean(typed) && !linearUrl(lin.kind, typed), (el) => el.child(this.note(t, `Not a linear.app ${lin.kind} URL.`, t.blocked))) }));
      }
      items.push(this.item(t, { title: "Title", about: "The Board's name for it.", set: Boolean(lin.title), control: this.input(t, "title", 200) }));
      items.push(this.columns(t, key, lin));
      if (this.draft?.key === key)
        items.push(div().px(14).py(10).child(this.note(t, lin.kind === "cycle" ? "Pick a team to save it." : `Pick a ${lin.kind} to save it.`, t.working)));
    }
    return items;
  }

  render(t, cx) {
    const page = v_flex().w_full()
      .child(this.host.heading(t, "Projects"))
      .child(this.note(t, `Settings for each git repo, kept in ${tilde(appHome())}/projects.json. A repo's worktrees use them too.`));
    if (this.raw === undefined) return page.child(this.waiting(t, "Reading projects.json…"));
    if (this.error)
      return page.child(v_flex().mt(14).px(14).py(12).gap(8).rounded(10).border_1().border_color(t.blocked).bg(t.surface)
        .child(this.note(t, `projects.json has an error: ${this.error}`, t.blocked))
        .child(this.note(t, "Fix it by hand: nothing is written over it until it reads again."))
        .child(h_flex().child(this.host.button(t, "st-pj-reload", "Read again", (_e, cx) => this.reload(cx)))));
    page.child(this.switcher(t));
    if (this.adding) return page.child(this.adder(t));
    const key = this.selected;
    if (key === null) return page;
    const p = key ? this.projects()[key] ?? {} : null;
    const scope = key ? p : this.file;
    page.child(this.header(t, key));
    page.child(this.card(t, "Worktrees", [
      key && this.item(t, { title: "Folder", about: `Where New worktree puts checkouts. Empty: ${this.defaultDir}.`,
        set: isObject(p.worktrees) && p.worktrees.directory !== undefined,
        control: h_flex().gap(6).items_center().child(this.input(t, "directory", 220))
          .child(this.host.button(t, "st-pj-dir", "Choose…", (_e, cx) => cx.spawn(async (cx) => {
            const folder = await pickFolder({ prompt: "Choose" });
            if (!folder) return;
            this.shown.directory = tilde(folder);
            this.inputs.directory.set_value(tilde(folder));
            this.set(key, "worktrees", "directory", tilde(folder), cx);
          }))) }),
      key && this.item(t, { title: "Setup script", about: "Runs with sh in each new worktree's first terminal, before any agent.",
        set: isObject(p.worktrees) && p.worktrees.setup !== undefined, wide: true, control: this.input(t, "setup") }),
      this.flag(t, key, scope, DELETE_BRANCH),
    ]));
    page.child(this.card(t, "Claude sessions", [key && this.claudeConfig(t, key, p), ...SESSION_FLAGS.map((f) => this.flag(t, key, scope, f))]));
    if (key) page.child(this.card(t, "Board", this.board(t, key, p)));
    page.child(this.card(t, "GitHub", [this.github(t, key, scope)]));
    if (key) page.child(this.card(t, "Inbox", INBOX.map((f) => this.flag(t, key, scope, f))));
    return page.child(div().h(12));
  }
}
