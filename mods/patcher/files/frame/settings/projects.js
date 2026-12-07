// Settings → Projects: edits ~/.config/herdr-app/projects.json, the settings read by the patched
// worktree dialog (worktrees, git), claude-new (board_start, new_session, claude, git), the Board
// (board, vikunja, claude), the status hub's PR badges (github) and the sidebar's GitLab, GitHub and
// Linear inbox (inbox). Each setting comes from a repo's project, else its profile, else Defaults (the
// top level), else built in (./project-settings.js, the same file as mods/claude-new's). One row of
// chips picks Defaults, a profile or a project. mods/patcher installs both files from
// mods/patcher/files/ beside the Settings screen; its settings-projects patch hooks this in. Every
// setting here is also in REFERENCE in mods/patcher/projects.js: keep both in step. Each change is
// written at once (no Save step), like the rest of Settings: the reference block at the top stays as
// it is, and the rest is rewritten as plain JSON (hand comments below it are dropped).

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { appHome, home, exec, focused, spaces, shared, readTextFile, writeTextFile, pickFolder, notify } from "herdr";
import { BUILT_IN, PROFILE_NAME, parseProjects, layers, merge, check, linearTokenFile, absolute as atHome } from "./project-settings.js";

const SPINNER = "mods/workspace-chrome/spinner.svg";
const FOLDER = "frame/settings/folder.svg";
const CLEAR = "#00000000";

// The reference block mods/patcher/projects.js keeps at the top: the same regex as there.
const BLOCK = /^\/\/ ---- Reference\b[^\n]*\n[\s\S]*?^\/\/ ---- End of reference ----[^\n]*/m;
const absolute = (path) => atHome(path, home());
const tilde = (path) => (path === home() ? "~" : path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const lower = (s) => String(s ?? "").trim().toLowerCase();
// "a", "a and b", "a, b and c".
const sentence = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
// The selection's profile name (selected is "profile:<name>"; project keys are paths), else null.
const PROFILE = "profile:";
const profileOf = (sel) => (sel?.startsWith(PROFILE) ? sel.slice(PROFILE.length) : null);
// The selection's project key, else null (Defaults, a profile).
const projectOf = (sel) => (sel && profileOf(sel) === null ? sel : null);

// The yes/no settings, in every scope. Built-in values are BUILT_IN's.
const DELETE_BRANCH = { group: "worktrees", name: "deleteBranch", title: "Delete branch on remove",
  about: "Remove worktree also deletes the worktree's branch (git branch -D)." };
const SESSION_FLAGS = [
  { group: "board_start", name: "worktree", title: "Board Start: new worktree",
    about: "Start a ticket's Claude session in a new worktree." },
  { group: "board_start", name: "plan", title: "Board Start: Plan mode",
    about: "Start a ticket's session in Plan mode. A card already in Plan always starts without it." },
  { group: "new_session", name: "worktree", title: "New session: new worktree",
    about: "Cmd+Shift+N and New worktree start the Claude session in a new worktree." },
  { group: "new_session", name: "plan", title: "New session: Plan mode",
    about: "Cmd+Shift+N and New worktree start the Claude session in Plan mode." },
];
// The sidebar inbox's sources (mods/inbox). Only repos listed as projects count; the inbox shows once
// one of them has a source on.
const INBOX = [
  { group: "inbox", name: "gitlab", title: "GitLab",
    about: "To-dos and MR activity waiting on you in the repo's GitLab project (its remotes). Done marks the to-dos done on GitLab." },
  { group: "inbox", name: "github", title: "GitHub",
    about: "Your unread GitHub notifications in the repo (its github.com remotes), as its GitHub account. Done marks them done on GitHub." },
  { group: "inbox", name: "linear", title: "Linear notifications",
    about: "Your unread Linear assignments, mentions, comments and unblocked issues, from every team, as the repo's profile's Linear sign-in (Accounts). Done marks them read on Linear." },
];
// Groups emptied by an edit are dropped: every group a setting lives in.
const GROUPS = [...new Set(Object.keys(BUILT_IN).map((p) => p.split(".")[0]))];
// A Linear board's scope: the key it sets in "linear": { … }.
const KINDS = [["mine", "My issues"], ["cycle", "Team cycle"], ["project", "Project"], ["view", "View"]];
const TRACKER_NAMES = { vikunja: "Vikunja", linear: "Linear" };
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
// url: the Vikunja server; claude: the Claude Code config dir holding its token, null for the default.
async function vikunja(url, tool, args, claude) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } });
  const script = 'cfg=$(node "$1" "$2" "$4") || exit 3; printf "%s\\n" "$cfg" | ' +
    'curl -sS -m 20 -K - -X POST -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" ' +
    '-H "MCP-Protocol-Version: 2025-06-18" --data "$3" -w "\\n%{http_code}" "$2"';
  const headers = `${appHome()}/mods/status-hub/board/claude-mcp-headers.mjs`;
  const r = await exec("sh", ["-c", script, "sh", headers, `${url}/api/v2/mcp`, body, claude ?? ""]);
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

// One run of the Board's Linear helper (a separate Node process) as a profile's sign-in (null: the one
// without a profile): its reply, or an Error.
async function linearHelper(profile, args, timeout = 60_000) {
  const r = await exec("node", [`${appHome()}/mods/status-hub/board/linear-mcp.mjs`, ...(profile ? ["--profile", profile] : []), ...args], { timeout });
  let out;
  try {
    out = JSON.parse((r.stdout ?? "").trim().split("\n").pop());
  } catch {
    throw new Error((r.stderr || r.stdout || `node exited ${r.code}`).trim().slice(0, 300));
  }
  if (!out.ok) throw new Error(out.status === 0 ? "Not signed in to Linear: sign in under Accounts." : out.error);
  return out;
}

// One Linear MCP tool call as a profile's sign-in.
async function linear(tool, args, profile) {
  return (await linearHelper(profile, ["call", tool, JSON.stringify(args)])).value;
}

// The picker's list name for a Vikunja server and config dir: each may hold another token.
const vikunjaList = (url, dir) => `vikunja:${url}:${dir ?? ""}`;

// Every Vikunja project as "Parent › Child", for the Board's project picker.
async function vikunjaProjects(url, claude) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const r = await vikunja(url, "projects_list", { fields: ["id", "title", "parent_project_id"], page }, claude);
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
// the app's own $CLAUDE_CONFIG_DIR: what claude.sh leaves sessions without a claude.configDir.
async function claudeDirs() {
  const script = 'printf "%s\\n" "${CLAUDE_CONFIG_DIR:-}"; for d in "$HOME"/.claude*/; do ' +
    '{ [ -f "$d/settings.json" ] || [ -d "$d/projects" ]; } && printf "%s\\n" "${d%/}"; done; true';
  const r = await exec("sh", ["-c", script]);
  const [env, ...dirs] = (r.stdout ?? "").split("\n");
  return { env: env.trim() || null, dirs: dirs.map((d) => d.trim()).filter(Boolean) };
}

// Drops empty groups ({}), at the top, in each profile and in each project; an empty profile or
// project stays (it was added).
function prune(file) {
  const scopes = [file, ...[file.profiles, file.projects].flatMap((m) => Object.values(isObject(m) ? m : {}))];
  for (const scope of scopes) {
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
    this.selected = null;   // "" for Defaults, "profile:<name>", else a project key; null until the first read
    this.here = null;       // the focused space's project key, if it has one
    this.repos = null;      // local spaces' repos (main checkouts), for Add project
    this.adding = false;    // Add project is open
    this.addingProfile = false;
    this.removing = false;
    this.draft = null;      // { sel, tracker, linear? }: a board choice that needs a pick before it's written
    this.lists = {};        // pickers' items by name: "loading", { items } or { error }
    this.signingIn = null;  // the Linear status list whose sign-in waits for the browser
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
      email: InputState.new({ placeholder: "you@example.com" }),
      vikunjaUrl: InputState.new({ placeholder: "https://vikunja.example.com" }),
      profileName: InputState.new({ placeholder: "work" }),
    };
    this.inputs.setup.set_auto_grow(2, 8);
    for (const [field, state] of Object.entries(this.inputs)) {
      state.on("change", (_e, cx) => this.typed(field, cx));
      state.on("focus", (_e, cx) => { this.focus = field; cx.notify(); });
      state.on("blur", (_e, cx) => { if (this.focus === field) this.focus = ""; cx.notify(); });
    }
    this.inputs.status.on("submit", (_e, cx) => this.addStatus(cx));
    this.inputs.profileName.on("submit", (_e, cx) => this.addProfile(cx));
    this.reload(cx);
  }

  projects() {
    return isObject(this.file?.projects) ? this.file.projects : {};
  }

  profiles() {
    return isObject(this.file?.profiles) ? this.file.profiles : {};
  }

  keyOf(repo) {
    return Object.keys(this.projects()).find((k) => absolute(k) === repo) ?? null;
  }

  // Whether a selection still names something in the file.
  exists(sel) {
    if (sel === "") return true;
    const name = profileOf(sel);
    return name !== null ? name in this.profiles() : sel in this.projects();
  }

  // The selection's own settings object in the file ({} when missing).
  scopeOf(sel) {
    if (sel === "") return this.file ?? {};
    const name = profileOf(sel);
    const s = name !== null ? this.profiles()[name] : this.projects()[sel];
    return isObject(s) ? s : {};
  }

  // The selection's layers, nearest first, and why its profile can't be used ("" when it can). A
  // broken profile leaves the project's own and Defaults, so its page still shows.
  chainOf(sel) {
    const file = this.file ?? {};
    try {
      return { chain: sel === "" ? layers(file) : profileOf(sel) !== null ? layers(file, undefined, profileOf(sel)) : layers(file, sel), error: "" };
    } catch (e) {
      const own = profileOf(sel) !== null ? { kind: "profile", name: profileOf(sel), where: `profile ${profileOf(sel)}` }
        : { kind: "project", name: sel, where: sel };
      return { chain: [{ ...own, settings: this.scopeOf(sel) }, { kind: "defaults", name: null, where: "the top level", settings: file }],
        error: String(e?.message ?? e) };
    }
  }

  // The selection's settings as readers get them: merge()'s { values, from, errors }.
  resolved(sel) {
    return merge(this.chainOf(sel).chain);
  }

  // What the selection gets when it doesn't set a setting: the layers under its own.
  inherited(sel) {
    return merge(this.chainOf(sel).chain.slice(1));
  }

  // The profile whose Linear sign-in the selection uses: a project's profile, a profile itself,
  // null for Defaults and projects without one.
  signInOf(sel) {
    return this.chainOf(sel).chain.find((l) => l.kind === "profile")?.name ?? null;
  }

  // "From <profile>" or "Default", for where an inherited value comes from.
  static source(from) {
    return from?.kind === "profile" ? `From ${from.name}` : "Default";
  }

  // Reads projects.json again (Settings calls this when the section is picked): hand edits show.
  reload(cx) {
    cx.spawn(async (cx) => {
      await this.load();
      if (this.selected === null) {
        this.here = this.keyOf(await mainCheckout(focused()?.cwd));
        this.selected = this.here ?? "";
      } else if (!this.exists(this.selected)) this.selected = "";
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
      this.file = parseProjects(this.raw);
      this.error = "";
    } catch (e) {
      this.file = null;
      this.error = String(e?.message ?? e);
    }
  }

  // Applies edit(file) and writes projects.json, after the writes already asked for. Like Settings'
  // save(): read, edit, write only if nobody changed it meanwhile (else read again and redo). Then
  // fetches what the new values' pickers list.
  change(edit, cx) {
    const write = this.queue.then(() => this.save(edit));
    this.queue = write.catch(() => {});
    cx.spawn(async (cx) => {
      const failed = await write;
      if (failed) notify({ ...failed, level: "error" });
      this.lookUp(cx);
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

  // The settings object for sel in file: the file itself for Defaults, created for a profile or project.
  static scope(file, sel) {
    if (sel === "") return file;
    const name = profileOf(sel);
    const map = name !== null ? "profiles" : "projects";
    const key = name ?? sel;
    if (!isObject(file[map])) file[map] = {};
    if (!isObject(file[map][key])) file[map][key] = {};
    return file[map][key];
  }

  // Sets group.name in sel's settings (undefined removes it).
  set(sel, group, name, value, cx) {
    this.change((f) => {
      const s = ProjectsSection.scope(f, sel);
      if (!isObject(s[group])) s[group] = {};
      if (value === undefined) delete s[group][name];
      else s[group][name] = value;
    }, cx);
  }

  // Sets sel's board: a tracker's, false (no board), or undefined (inherited).
  setBoard(sel, board, cx) {
    this.draft = null;
    this.change((f) => {
      const s = ProjectsSection.scope(f, sel);
      if (board === undefined) delete s.board;
      else s.board = board;
    }, cx);
  }

  // Sets or removes (undefined) a project's profile.
  setProfile(key, name, cx) {
    this.change((f) => {
      const s = ProjectsSection.scope(f, key);
      if (name === undefined) delete s.profile;
      else s.profile = name;
    }, cx);
  }

  // The text fields show the selected scope's own values.
  fill() {
    const s = this.selected === null ? {} : this.scopeOf(this.selected);
    const w = isObject(s.worktrees) ? s.worktrees : {};
    const lin = this.linearOf(s);
    const put = (field, value) => {
      this.shown[field] = value;
      this.inputs[field].set_value(value);
    };
    put("directory", typeof w.directory === "string" ? w.directory : "");
    put("setup", typeof w.setup === "string" ? w.setup : "");
    put("vikunja", Number.isInteger(s.board?.vikunja) ? String(s.board.vikunja) : "");
    put("team", lin.team ?? "");
    put("url", lin.url ?? "");
    put("title", lin.title ?? "");
    put("status", "");
    put("email", typeof s.git?.email === "string" ? s.git.email : "");
    put("vikunjaUrl", typeof s.vikunja?.url === "string" ? s.vikunja.url : "");
    // Herdr's own folder for the repo (settings.json worktrees.directory), for the Folder row.
    const herdr = this.host.person?.worktrees?.directory ?? "~/.herdr/worktrees";
    this.defaultDir = `${herdr}/${(projectOf(this.selected) ?? "").split("/").pop() || "<repo>"}`;
  }

  // A text field changed: written at once (set_value's own echo is ignored). An email or URL is
  // written once it's valid; empty removes it.
  typed(field, cx) {
    if (this.selected === null || this.file === null || field === "status" || field === "profileName") return;
    const value = this.inputs[field].value();
    if (value === this.shown[field]) return;
    this.shown[field] = value;
    const sel = this.selected;
    const text = value.trim();
    if (field === "directory" || field === "setup") return this.set(sel, "worktrees", field, text || undefined, cx);
    if (field === "email" || field === "vikunjaUrl") {
      const [group, name] = field === "email" ? ["git", "email"] : ["vikunja", "url"];
      if (!text) this.set(sel, group, name, undefined, cx);
      else if (!check(`${group}.${name}`, text)) this.set(sel, group, name, field === "vikunjaUrl" ? text.replace(/\/+$/, "") : text, cx);
      cx.notify();
      return;
    }
    if (field === "vikunja") {
      const id = Number(text);
      if (Number.isInteger(id) && id > 0) this.setBoard(sel, { vikunja: id }, cx);
      return;
    }
    const lin = this.linearOf(this.scopeOf(sel));
    if (field === "team") this.setLinear({ ...lin, team: text || null }, cx);
    else if (field === "url") { if (linearUrl(lin.kind, text)) this.setLinear({ ...lin, url: text }, cx); }
    else if (field === "title") this.setLinear({ ...lin, title: text || null }, cx);
  }

  select(sel, cx) {
    this.selected = sel;
    this.adding = false;
    this.addingProfile = false;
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

  // + profile's name, once it's a new, valid one: an empty profile, selected.
  addProfile(cx) {
    const name = this.inputs.profileName.value().trim();
    if (!PROFILE_NAME.test(name) || name in this.profiles()) return;
    this.change((f) => { ProjectsSection.scope(f, `${PROFILE}${name}`); }, cx);
    this.file.profiles = { ...this.profiles(), [name]: {} };
    this.inputs.profileName.set_value("");
    this.select(`${PROFILE}${name}`, cx);
  }

  // The projects whose profile is name.
  usersOf(name) {
    return Object.entries(this.projects()).filter(([, p]) => p?.profile === name).map(([k]) => k);
  }

  // A scope's own board: "vikunja", "linear", false (none), undefined (not set here: inherited), or
  // "?" (not understood). A draft wins, unless fileOnly.
  trackerOf(s, fileOnly = false) {
    if (!fileOnly && this.draft?.sel === this.selected) return this.draft.tracker;
    const b = s?.board;
    if (b === undefined || b === false) return b;
    const names = isObject(b) ? Object.keys(b) : [];
    if (names.length !== 1) return "?";
    if (names[0] === "vikunja") return Number.isInteger(b.vikunja) && b.vikunja > 0 ? "vikunja" : "?";
    if (names[0] === "linear") return isObject(b.linear) && this.linearOf(s, true).kind ? "linear" : "?";
    return "?";
  }

  // The Linear board as { kind, team, url, title, order, hidden } (null or [] where unset), the draft
  // over the file's.
  linearOf(s, fileOnly = false) {
    const cur = isObject(s?.board?.linear) ? s.board.linear : {};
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
    const d = !fileOnly && this.draft?.sel === this.selected && this.draft.tracker === "linear" ? this.draft.linear : null;
    return d ? { ...base, ...d } : base;
  }

  // Writes a Linear board once it's complete (a cycle needs a team, a project or view its URL);
  // until then it's a draft the pickers fill in.
  setLinear(lin, cx) {
    const sel = this.selected;
    const done = lin.kind === "mine" || (lin.kind === "cycle" && lin.team) || (lin.url && linearUrl(lin.kind, lin.url));
    if (!done) {
      this.draft = { sel, tracker: "linear", linear: lin };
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
    this.setBoard(sel, { linear: value }, cx);
    this.lookUp(cx);
  }

  chooseTracker(tracker, cx) {
    const s = this.scopeOf(this.selected);
    if (tracker === this.trackerOf(s)) return;
    if (tracker === undefined || tracker === false) this.setBoard(this.selected, tracker, cx);
    else if (tracker === "linear") this.setLinear({ kind: "mine", team: null, url: null, title: null, order: [], hidden: [] }, cx);
    else {
      this.draft = { sel: this.selected, tracker };
      this.lookUp(cx);
    }
    cx.notify();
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
    const lin = this.linearOf(this.scopeOf(this.selected));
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

  // The Vikunja server and Claude Code config dir the selection's Board uses: { url, dir }.
  vikunjaOf(sel) {
    const v = this.resolved(sel).values;
    return { url: v.vikunja.url, dir: v.claude.configDir ? absolute(v.claude.configDir) : null };
  }

  // Fetches what the shown pickers list, once per Settings opening.
  lookUp(cx) {
    const sel = this.selected;
    if (sel === null || this.file === null) return;
    const tracker = this.trackerOf(this.scopeOf(sel));
    const profile = this.signInOf(sel);
    const who = profile ?? "-";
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
    fetch(`linear-status:${who}`, async () => ({ signedIn: Boolean((await linearHelper(profile, ["status"])).signedIn) }));
    if (tracker === "vikunja") {
      const { url, dir } = this.vikunjaOf(sel);
      if (url) fetch(vikunjaList(url, dir), () => vikunjaProjects(url, dir));
    }
    if (tracker !== "linear") return;
    fetch(`teams:${who}`, async () => ((await linear("list_teams", { limit: 250 }, profile)).teams ?? [])
      .map((t) => ({ value: t.key, label: t.key, detail: t.name })));
    const { kind, team } = this.linearOf(this.scopeOf(sel));
    const args = team ? { team } : {};
    if (kind === "project")
      fetch(`project:${who}:${team ?? ""}`, async () => ((await linear("list_projects", { limit: 50, ...args }, profile)).projects ?? [])
        .filter((x) => linearUrl("project", x.url)).map((x) => ({ value: x.url, label: x.name })));
    if (kind === "view")
      fetch(`view:${who}:${team ?? ""}`, async () => ((await linear("list_custom_views", { limit: 100, type: "Issue", ...args }, profile)).customViews ?? [])
        .filter((x) => linearUrl("view", x.url)).map((x) => ({ value: x.url, label: x.name })));
  }

  // Linear's browser sign-in for a profile (null: the one without), then its lists are asked again.
  signIn(profile, cx) {
    const who = profile ?? "-";
    this.signingIn = `linear-status:${who}`;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await linearHelper(profile, ["login"], 310_000);
      } catch (e) {
        notify({ title: "Couldn't sign in to Linear", body: String(e?.message ?? e), level: "error" });
      }
      for (const name of Object.keys(this.lists)) {
        if (name === `linear-status:${who}` || name === `teams:${who}` || name.startsWith(`project:${who}:`) || name.startsWith(`view:${who}:`)) delete this.lists[name];
      }
      this.signingIn = null;
      this.lookUp(cx);
      cx.notify();
    });
  }

  // What a scope sets itself, in words, for its header.
  overrides(s) {
    const has = (group, name) => isObject(s?.[group]) && s[group][name] !== undefined;
    const out = [];
    if (has("worktrees", "directory")) out.push("worktree folder");
    if (has("worktrees", "setup")) out.push("setup script");
    if (has("worktrees", "deleteBranch")) out.push("branch deletion");
    if (has("claude", "configDir")) out.push("Claude config folder");
    if (isObject(s?.board_start) && Object.keys(s.board_start).length) out.push("Board Start");
    if (isObject(s?.new_session) && Object.keys(s.new_session).length) out.push("new sessions");
    const tracker = this.trackerOf(s, true);
    if (tracker === "vikunja" || tracker === "linear") out.push(`a ${TRACKER_NAMES[tracker]} board`);
    if (tracker === false) out.push("no board");
    if (tracker === "?") out.push("a board (not understood)");
    if (has("github", "account")) out.push("GitHub account");
    if (has("git", "email")) out.push("git email");
    if (has("vikunja", "url")) out.push("Vikunja server");
    if (isObject(s?.inbox) && Object.keys(s.inbox).length) out.push("inbox sources");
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

  // A small clickable pill: the scope switcher, Add project's repos, the Board's column names.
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

  // Defaults, every profile and + profile, then every project (the focused space's marked) and Add project.
  switcher(t) {
    const keys = Object.keys(this.projects());
    const names = Object.keys(this.profiles());
    const base = (k) => k.split("/").filter(Boolean).pop() || k;
    const label = (k) => (keys.filter((o) => base(o) === base(k)).length > 1 ? k : base(k));
    const open = !this.adding && !this.addingProfile;
    const used = (n) => { const u = this.usersOf(n).length; return u ? `Profile · used by ${u} project${u > 1 ? "s" : ""}` : "Profile · no project uses it"; };
    return h_flex().w_full().flex_wrap().gap(6).pt(6).items_center()
      .child(this.chip(t, "st-pj-p-defaults", "Defaults", { on: this.selected === "" && open,
        tip: "Every repo, unless its profile or project sets its own", onClick: (_e, cx) => this.select("", cx) }))
      .children(names.map((n, i) => this.chip(t, `st-pj-pf-${i}`, n, { on: this.selected === `${PROFILE}${n}` && open,
        tip: used(n), onClick: (_e, cx) => this.select(`${PROFILE}${n}`, cx) })))
      .child(this.chip(t, "st-pj-pf-add", "+ profile", { on: this.addingProfile,
        onClick: (_e, cx) => { this.addingProfile = !this.addingProfile; this.adding = false; this.removing = false; cx.notify(); } }))
      .child(div().w(1).h(20).mx(4).bg(t.border))
      .children(keys.map((k, i) => this.chip(t, `st-pj-p-${i}`, label(k), { on: this.selected === k && open,
        mark: k === this.here, tip: k === this.here ? `${k} · this space` : k, onClick: (_e, cx) => this.select(k, cx) })))
      .child(this.chip(t, "st-pj-add", "+ Add project", { on: this.adding,
        onClick: (_e, cx) => { this.adding = !this.adding; this.addingProfile = false; this.removing = false; cx.notify(); } }));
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

  // + profile: its name, then Add.
  profileAdder(t) {
    const name = this.inputs.profileName.value().trim();
    const why = !name ? "" : !PROFILE_NAME.test(name) ? "Lowercase letters, digits and -, starting with a letter or digit."
      : name in this.profiles() ? `There's already a profile ${name}.` : "";
    return v_flex().w_full().mt(14).px(14).py(12).gap(10).rounded(10).border_1().border_color(t.accent).bg(t.surface)
      .child(div().text_size(13.5).text_color(t.foreground).child("Add a profile"))
      .child(this.note(t, "A preset for several projects, such as work or personal: a project that picks it gets its settings, unless it sets its own. Its name also names its Linear sign-in."))
      .child(h_flex().gap(6).items_center()
        .child(this.input(t, "profileName", 200))
        .child(this.host.button(t, "st-pj-pf-create", "Add", (_e, cx) => this.addProfile(cx)))
        .child(this.host.button(t, "st-pj-pf-cancel", "Cancel", (_e, cx) => { this.addingProfile = false; cx.notify(); })))
      .when(Boolean(why), (el) => el.child(this.note(t, why, t.blocked)));
  }

  // The selection's name, what it sets itself, and Remove; a project's profile picker; or what
  // Defaults are.
  header(t, sel) {
    const box = h_flex().w_full().mt(14).px(14).py(12).gap(12).items_center().rounded(10).border_1()
      .border_color(this.removing ? t.blocked : t.border).bg(t.surface);
    const text = (title, about, badge) => v_flex().flex_1().min_w(0).gap(3)
      .child(h_flex().gap(8).items_center()
        .child(div().min_w(0).truncate().text_size(14.5).font_semibold().text_color(t.foreground).child(title))
        .when(Boolean(badge), (el) => el.child(div().flex_none().px(6).py(1).rounded(5).bg(t.raised).text_size(11).text_color(t.muted).child(badge))))
      .child(div().text_size(12).line_height("17px").text_color(t.dim).child(about));
    const icon = svg(FOLDER).size(16).flex_none().text_color(t.accent);
    if (sel === "")
      return box.child(icon).child(text("Defaults",
        "Every repo uses these unless its profile or project sets its own. A dot marks a value set here; the rest is built in."));
    const own = this.overrides(this.scopeOf(sel));
    const sets = own.length ? `Sets its own ${sentence(own)}. A dot marks each.` : null;
    const name = profileOf(sel);
    if (name !== null) {
      const users = this.usersOf(name);
      if (this.removing)
        return box.child(icon).child(text(name, users.length
          ? `Used by ${sentence(users)}: pick another profile there first.`
          : "Removes the profile from projects.json. No project uses it.", "profile"))
          .child(h_flex().flex_none().gap(6)
            .child(this.host.button(t, "st-pj-rm-cancel", "Cancel", (_e, cx) => { this.removing = false; cx.notify(); }))
            .when(!users.length, (el) => el.child(this.danger(t, "st-pj-rm-confirm", "Remove", (_e, cx) => {
              // Checked again on the file as it is when written: a project may have picked it meanwhile.
              this.change((f) => { if (isObject(f.profiles) && !Object.values(f.projects ?? {}).some((p) => p?.profile === name)) delete f.profiles[name]; }, cx);
              this.select("", cx);
            }))));
      const about = [users.length ? `Used by ${sentence(users)}.` : "No project uses it yet: pick it in a project.", sets ?? "Sets nothing yet: its projects get Defaults."].join(" ");
      return box.child(icon).child(text(name, about, "profile"))
        .child(div().flex_none().child(this.host.button(t, "st-pj-rm", "Remove…", (_e, cx) => { this.removing = true; cx.notify(); })));
    }
    if (this.removing)
      return box.child(icon).child(text(sel, "Removes its settings from projects.json. The repo and its worktrees stay."))
        .child(h_flex().flex_none().gap(6)
          .child(this.host.button(t, "st-pj-rm-cancel", "Cancel", (_e, cx) => { this.removing = false; cx.notify(); }))
          .child(this.danger(t, "st-pj-rm-confirm", "Remove", (_e, cx) => {
            this.change((f) => { if (isObject(f.projects)) delete f.projects[sel]; }, cx);
            this.select("", cx);
          })));
    const p = this.scopeOf(sel);
    const chosen = p.profile;
    const names = Object.keys(this.profiles());
    const options = [[undefined, "None"], ...names.map((n) => [n, n])];
    if (chosen !== undefined && !names.includes(chosen)) options.push([chosen, `${chosen} (missing)`]);
    const { error } = this.chainOf(sel);
    const uses = chosen === undefined ? "No profile: it uses Defaults for what it doesn't set."
      : `Profile ${chosen}: it uses that for what it doesn't set, then Defaults.`;
    return box.child(icon)
      .child(text(sel, `${sets ?? "Sets nothing itself."} ${uses}`, sel === this.here ? "this space" : null)
        .child(h_flex().pt(6).gap(8).items_center()
          .child(div().text_size(12).text_color(t.dim).child("Profile"))
          .child(this.segments(t, "st-pj-profile", options, chosen, (v, cx) => this.setProfile(sel, v, cx))))
        .when(Boolean(error), (el) => el.child(this.note(t, error, t.blocked))))
      .child(div().flex_none().child(this.host.button(t, "st-pj-rm", "Remove…", (_e, cx) => { this.removing = true; cx.notify(); })));
  }

  // A yes/no setting: inherited (from the profile or Defaults), On or Off.
  flag(t, sel, s, f) {
    const own = isObject(s?.[f.group]) ? s[f.group][f.name] : undefined;
    const path = `${f.group}.${f.name}`;
    const inh = this.inherited(sel);
    const label = `${ProjectsSection.source(inh.from[path])} (${inh.values[f.group][f.name] ? "on" : "off"})`;
    const odd = own !== undefined && typeof own !== "boolean";
    return this.item(t, { title: f.title, about: odd ? `${f.about} Not understood: ${JSON.stringify(own)}.` : f.about, set: own !== undefined,
      control: this.segments(t, `st-pj-f-${f.group}-${f.name}`, [[undefined, label], [true, "On"], [false, "Off"]],
        own, (v, cx) => this.set(sel, f.group, f.name, v, cx)) });
  }

  // What an empty text setting means: the inherited value and where it's from, or none.
  emptyMeans(sel, path, show = (v) => v) {
    const inh = this.inherited(sel);
    const [group, name] = path.split(".");
    const value = inh.values[group][name];
    if (value === null || value === undefined || value === "") return "Empty: none.";
    return `Empty: ${inh.from[path]?.kind === "profile" ? `from ${inh.from[path].name}` : "the default"}, ${show(value)}.`;
  }

  // A text setting written as typed once check() takes it: git.email, vikunja.url.
  textSetting(t, sel, s, { path, field, title, about, width }) {
    const [group, name] = path.split(".");
    const own = isObject(s?.[group]) ? s[group][name] : undefined;
    const typed = this.inputs[field].value().trim();
    const why = typed ? check(path, typed) : "";
    return this.item(t, { title, set: own !== undefined, wide: true,
      about: `${about} ${this.emptyMeans(sel, path)}`,
      control: v_flex().w_full().gap(6)
        .child(this.input(t, field, width))
        .when(Boolean(why), (el) => el.child(this.note(t, `Not saved: it ${why}.`, t.blocked))) });
  }

  // The Claude Code config dir (claude.configDir): inherited, a ~/.claude* dir, or any folder.
  claudeConfig(t, sel, s) {
    const own = isObject(s?.claude) ? s.claude.configDir : undefined;
    const odd = own !== undefined && check("claude.configDir", own) !== "";
    const about = "CLAUDE_CONFIG_DIR for every Claude session Herdr starts in the repo (Board Start, Cmd+Shift+N, New worktree, forks, the + menu), and whose Vikunja token the Board uses.";
    const chosen = typeof own === "string" && own.trim() ? tilde(absolute(own.trim())) : own;
    const inh = this.inherited(sel);
    const set = (v, cx) => this.set(sel, "claude", "configDir", v, cx);
    return this.item(t, { title: "Config folder", set: own !== undefined, wide: true,
      about: odd ? `${about} Not understood: ${JSON.stringify(own)}.` : about,
      control: h_flex().w_full().flex_wrap().gap(6).items_center()
        .child(this.listed(t, "claude", ({ env, dirs }) => {
          const fallback = env ?? `${home()}/.claude`;
          const inherited = inh.values.claude.configDir ? absolute(inh.values.claude.configDir) : fallback;
          const label = `${ProjectsSection.source(inh.from["claude.configDir"])} (${tilde(inherited)})`;
          const options = [[undefined, label], ...dirs.filter((d) => d !== inherited).map((d) => [tilde(d), tilde(d)])];
          if (typeof chosen === "string" && !options.some(([v]) => v === chosen)) options.push([chosen, chosen]);
          return this.segments(t, "st-pj-claude", options, chosen, set);
        }))
        .child(this.host.button(t, "st-pj-claude-choose", "Choose…", (_e, cx) => cx.spawn(async (cx) => {
          const folder = await pickFolder({ prompt: "Choose" });
          if (!folder) return;
          set(tilde(folder), cx);
          cx.notify();
        }))) });
  }

  // The gh account for the PR badges and the inbox: inherited or one of gh's logins.
  github(t, sel, s) {
    const own = isObject(s?.github) ? s.github.account : undefined;
    const inh = this.inherited(sel);
    const about = "The account gh uses for the repo's pull request badges and GitHub inbox. No other account is tried.";
    const odd = own !== undefined && typeof own !== "string";
    return this.item(t, { title: "GitHub account", set: own !== undefined, wide: true,
      about: odd ? `${about} Not understood: ${JSON.stringify(own)}.` : about,
      control: this.listed(t, "github", (logins) => {
        const active = logins.find((l) => l.active)?.value;
        const inherited = inh.values.github.account ?? (active ? `active: ${active}` : "gh's active one");
        const options = [[undefined, `${ProjectsSection.source(inh.from["github.account"])} (${inherited})`], ...logins.map((l) => [l.value, l.label])];
        if (typeof own === "string" && !logins.some((l) => l.value === own)) options.push([own, `${own} (not logged in)`]);
        return this.segments(t, "st-pj-gh", options, own, (v, cx) => this.set(sel, "github", "account", v, cx));
      }) });
  }

  // The Linear sign-in the selection uses: its profile's token, signed in or not, and Sign in.
  linearSignIn(t, sel) {
    const profile = this.signInOf(sel);
    const name = `linear-status:${profile ?? "-"}`;
    const whose = profile ? `Profile ${profile}'s` : sel === "" ? "Repos without a profile use their own" : "Without a profile, this repo uses the";
    return this.item(t, { title: "Linear sign-in", wide: true,
      about: `The Board and the inbox read Linear as each profile's own sign-in. ${whose} sign-in, kept in ${tilde(appHome())}/${linearTokenFile(profile)}.`,
      control: this.signingIn === name ? this.waiting(t, "Waiting for the sign-in in the browser…")
        : this.listed(t, name, ({ signedIn }) => h_flex().gap(10).items_center()
          .child(div().text_size(13).text_color(signedIn ? t.foreground : t.dim).child(signedIn ? "Signed in" : "Not signed in"))
          .child(this.host.button(t, "st-pj-linear-login", signedIn ? "Sign in again" : "Sign in", (_e, cx) => this.signIn(profile, cx)))) });
  }

  // Linear's columns: their order inside each type, and the hidden ones.
  columns(t, key, lin) {
    const list = this.columnsOf(lin);
    const taken = new Set(list.map((c) => lower(c.name)));
    const offered = key ? this.boardColumns(key).filter((n) => !taken.has(lower(n))) : [];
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

  board(t, sel, s) {
    const tracker = this.trackerOf(s);
    const key = projectOf(sel);
    const profile = this.signInOf(sel);
    const who = profile ?? "-";
    // Unset on Defaults is no board; elsewhere it's what the layers under this one give.
    let options;
    if (sel === "") options = [[undefined, "None"], ["vikunja", "Vikunja"], ["linear", "Linear"]];
    else {
      const inh = this.inherited(sel);
      const b = inh.values.board;
      const name = isObject(b) ? TRACKER_NAMES[Object.keys(b)[0]] ?? "?" : "none";
      options = [[undefined, `${ProjectsSection.source(inh.from.board)} (${name})`], [false, "None"], ["vikunja", "Vikunja"], ["linear", "Linear"]];
    }
    const shown = sel === "" && tracker === false ? undefined : tracker;
    const own = s?.board;
    const items = [this.item(t, { title: "Tracker", set: this.trackerOf(s, true) !== undefined,
      about: tracker === "?" ? `Not understood: ${JSON.stringify(own)}. Pick one to replace it.`
        : "The Board tab shows the repo's issues from it, in its spaces and their worktrees.",
      control: this.segments(t, "st-pj-tracker", options, shown, (v, cx) => this.chooseTracker(v, cx)) })];
    if (tracker === "vikunja") {
      const id = Number.isInteger(own?.vikunja) ? own.vikunja : null;
      const { url, dir } = this.vikunjaOf(sel);
      const list = url ? vikunjaList(url, dir) : null;
      items.push(this.item(t, { title: "Vikunja project", about: "Its first kanban view's buckets are the Board's columns.", set: id !== null, wide: true,
        control: url ? this.listed(t, list, (projects) => this.pickList(t, "st-pj-vk", projects, id, (v, cx) => this.setBoard(sel, { vikunja: v }, cx)))
          : this.note(t, "Set the Vikunja server's URL under Accounts first.", t.working) }));
      if (!url || this.lists[list]?.error) items.push(this.item(t, { title: "Project id", about: "Type it instead.", control: this.input(t, "vikunja", 120) }));
    }
    if (tracker === "linear") {
      const lin = this.linearOf(s);
      items.push(this.item(t, { title: "Scope", about: "One part of the workspace: never all of it.", wide: true,
        control: this.segments(t, "st-pj-kind", KINDS, lin.kind, (kind, cx) =>
          this.setLinear({ ...lin, kind, url: kind === lin.kind ? lin.url : null }, cx)) }));
      const anyTeam = lin.kind === "cycle" ? [] : [{ value: null, label: lin.kind === "mine" ? "All teams" : "No team" }];
      const teamAbout = lin.kind === "cycle" ? "Its active cycle is the board." : lin.kind === "mine"
        ? "Your issues in this team, or in every team." : "With a team, + on the Board adds issues to it.";
      items.push(this.item(t, { title: "Team", about: teamAbout, set: Boolean(lin.team), wide: true,
        control: this.listed(t, `teams:${who}`, (list) =>
          this.pickList(t, "st-pj-team", [...anyTeam, ...list], lin.team, (team, cx) => this.setLinear({ ...lin, team }, cx))) }));
      if (this.lists[`teams:${who}`]?.error) items.push(this.item(t, { title: "Team key", about: "Type it instead.", control: this.input(t, "team", 120) }));
      if (lin.kind === "project" || lin.kind === "view") {
        const name = `${lin.kind}:${who}:${lin.team ?? ""}`;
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
      if (this.draft?.sel === sel)
        items.push(div().px(14).py(10).child(this.note(t, lin.kind === "cycle" ? "Pick a team to save it." : `Pick a ${lin.kind} to save it.`, t.working)));
    }
    return items;
  }

  render(t, cx) {
    const page = v_flex().w_full()
      .child(this.host.heading(t, "Projects"))
      .child(this.note(t, `Settings for each git repo, kept in ${tilde(appHome())}/projects.json: the project's own, else its profile's, else Defaults. A repo's worktrees use them too.`));
    if (this.raw === undefined) return page.child(this.waiting(t, "Reading projects.json…"));
    if (this.error)
      return page.child(v_flex().mt(14).px(14).py(12).gap(8).rounded(10).border_1().border_color(t.blocked).bg(t.surface)
        .child(this.note(t, this.error, t.blocked))
        .child(this.note(t, "Fix it by hand: nothing is written over it until it reads again."))
        .child(h_flex().child(this.host.button(t, "st-pj-reload", "Read again", (_e, cx) => this.reload(cx)))));
    page.child(this.switcher(t));
    if (this.adding) return page.child(this.adder(t));
    if (this.addingProfile) return page.child(this.profileAdder(t));
    const sel = this.selected;
    if (sel === null) return page;
    const key = projectOf(sel);
    const s = this.scopeOf(sel);
    page.child(this.header(t, sel));
    page.child(this.card(t, "Worktrees", [
      key && this.item(t, { title: "Folder", about: `Where New worktree puts checkouts. Empty: ${this.defaultDir}.`,
        set: isObject(s.worktrees) && s.worktrees.directory !== undefined,
        control: h_flex().gap(6).items_center().child(this.input(t, "directory", 220))
          .child(this.host.button(t, "st-pj-dir", "Choose…", (_e, cx) => cx.spawn(async (cx) => {
            const folder = await pickFolder({ prompt: "Choose" });
            if (!folder) return;
            this.shown.directory = tilde(folder);
            this.inputs.directory.set_value(tilde(folder));
            this.set(sel, "worktrees", "directory", tilde(folder), cx);
          }))) }),
      this.item(t, { title: "Setup script",
        about: `Runs with sh in each new worktree's first terminal, before any agent. ${this.emptyMeans(sel, "worktrees.setup", (v) => `${JSON.stringify(v.split("\n")[0])}${v.includes("\n") ? " …" : ""}`)}`,
        set: isObject(s.worktrees) && s.worktrees.setup !== undefined, wide: true, control: this.input(t, "setup") }),
      this.flag(t, sel, s, DELETE_BRANCH),
    ]));
    page.child(this.card(t, "Claude sessions", [this.claudeConfig(t, sel, s), ...SESSION_FLAGS.map((f) => this.flag(t, sel, s, f))]));
    page.child(this.card(t, "Board", this.board(t, sel, s)));
    page.child(this.card(t, "Accounts", [
      this.github(t, sel, s),
      this.textSetting(t, sel, s, { path: "git.email", field: "email", title: "Git email", width: 280,
        about: "The repo's local git user.email, written when Herdr starts a Claude session there or makes a worktree of it. Never cleared." }),
      this.textSetting(t, sel, s, { path: "vikunja.url", field: "vikunjaUrl", title: "Vikunja server", width: 280,
        about: "Where a Vikunja board's project lives; its token is the Claude config folder's." }),
      this.linearSignIn(t, sel),
    ]));
    page.child(this.card(t, "Inbox", INBOX.map((f) => this.flag(t, sel, s, f))));
    return page.child(div().h(12));
  }
}
