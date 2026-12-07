// Claude context: what a new Claude Code session in a space loads, in that space's Context tab (a tab whose pane
// is this mod, opened by the tab bar's Context button through `keybind.context`). Three sections, each a list
// grouped by blast radius, widest first (managed, user, parent folders, the project in git, the project only
// you see), beside a viewer/editor of the selected file:
// - Base: every file that goes, or may go, into a new session's context (./context.mjs finds them), and each
//   blast radius's tokens at start (its files and its skills' share of the skill listing) and on demand;
// - Memory: the project's memories by category, and whether MEMORY.md (the index) links each one;
// - Skills: the skills a session there can run, by where they come from (yours, claude.ai's, built in, each
//   plugin, the project's), with what each adds to the skill listing, their runs from the transcripts
//   (./usage.mjs), each settings level's on/off (user, project, local, managed) and the effective one, and a
//   switch: Claude Code's skillOverrides, written to the level picked above the list: .claude/settings.local.json
//   (only you, here; the default), .claude/settings.json (everyone with the repo) or the user settings (you, in
//   every project). Each source group has a switch too: all its skills; for a plugin, the plugin
//   (enabledPlugins: Claude Code turns plugin skills on or off only with their plugin); for claude.ai's skills,
//   their sync (syncClaudeAiSkills false in the user settings: every project). A family turned off that way lists
//   its skills greyed out.
// Saving goes to the real file behind a symlink, and only if it hasn't changed on disk since it was opened.
// cmd-s (`claude-context.save`, keys.json's mod:claude-context) saves the open file.
// Props { space }: the Context tab's space. Its folder and repo come from the status hub (status.git).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { props, theme, settings, shared, spaces, panes, focused, exec, appHome, home, readTextFile, writeTextFile,
  nextCommand, checking, window } from "herdr";

const HERE = "mods/claude-context";
const LIST = 580;
// Blast radius, widest first: who a file or skill reaches.
const GROUPS = [
  { id: "managed", title: "Managed", who: "everyone on this computer" },
  { id: "user", title: "User", who: "you, in every project" },
  { id: "parent", title: "Parent folders", who: "you, in every project under them" },
  { id: "shared", title: "Project · in git", who: "everyone with the repo" },
  { id: "mine", title: "Project · only you", who: "you, here (git-ignored or outside git)" },
];
const TYPES = ["feedback", "project", "user", "reference"];
// skillOverrides values, mildest first; Claude reads managed, local, project, then user settings: the first set wins.
const RANK = { on: 0, "name-only": 1, "user-invocable-only": 2, off: 3 };
const ORDER = ["managed", "local", "project", "user"];
const FILE = { managed: "managed settings", local: "settings.local.json", project: "settings.json", user: "user settings" };
// What turns a skill off with its whole family, over its own switch: its plugin (not true in enabledPlugins), or
// claude.ai's sync (syncClaudeAiSkills false). [what, the settings source or "unset"], or null.
const familyOff = (s) => (s.pluginOff ? ["plugin", s.pluginOff] : s.syncOff ? ["claude.ai sync", s.syncOff] : null);
// Where a family is off: a plugin that no settings file names is off ("unset").
const offIn = (source) => (source === "unset" ? "off: no settings file turns it on" : `off in ${FILE[source]}`);
// Where skills come from, in list order inside a blast radius; plugins (keyed name@marketplace) go before project.
const SOURCES = ["user", "claude.ai", "built in", "plugin", "project", "settings only"];
const sourceRank = (key) => (SOURCES.includes(key) ? SOURCES.indexOf(key) : SOURCES.indexOf("plugin"));
// The skills of one blast radius, by where they come from: [{ key, skills }].
function bySource(skills) {
  const keys = [...new Set(skills.map((s) => s.source))].sort((a, b) => sourceRank(a) - sourceRank(b) || a.localeCompare(b));
  return keys.map((key) => ({ key, skills: skills.filter((s) => s.source === key) }));
}
// MEMORY.md: what of it loads at start.
const INDEX_LINES = 200;
const INDEX_BYTES = 25000;

const tilde = (path) => (path && path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path);
const inside = (path, dir) => Boolean(path && dir) && (path === dir || path.startsWith(`${dir}/`));
const dirname = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const tokens = (bytes) => {
  const n = Math.round(bytes / 4);
  return n < 1000 ? `≈${n} tok` : `≈${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k tok`;
};
function ago(ms) {
  const min = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (min < 60) return `${min}m ago`;
  if (min < 60 * 24) return `${Math.floor(min / 60)}h ago`;
  return `${Math.floor(min / 60 / 24)}d ago`;
}
// "Dec 2 14:03", by hand: the runtime ignores toLocaleString's options.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function when(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Where a space is now: its first terminal's live folder, else where it was made. Its key in the status hub's
// status.git. Same as the hub's place() (a mod can't import another's files).
function placeOf(space, ps) {
  const tabs = new Set((space.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}

// The names a skill's skillOverrides entry can have, in the order Claude reads them: its full name, then a
// claude.ai skill's bare name.
const names = (skill) => (skill.name === skill.bare ? [skill.name] : [skill.name, skill.bare]);
const known = (v) => (typeof v === "string" && v in RANK ? v : undefined);

// A skill's value in one settings file's skillOverrides: its full name's, else its bare name's. undefined when
// neither is set.
function valueIn(overrides, skill) {
  return names(skill).map((key) => known(overrides?.[key])).find(Boolean);
}

// A skill's on/off as Claude takes it from the settings files' skillOverrides (levels: { managed, local, project,
// user }): { value, source } (source null: nobody set it, so on). Its full name set in any file wins over its bare
// name, each read in ORDER; managed settings' bare name still wins when it's stricter, unless they name the skill in
// full. A plugin's skills don't read skillOverrides: only their plugin turns them off.
function resolve(skill, levels) {
  if (skill.plugin) return { value: "on", source: null };
  let found = null;
  for (const key of names(skill)) {
    const source = ORDER.find((s) => known(levels[s]?.[key]));
    if (source) {
      found = { value: levels[source][key], source };
      break;
    }
  }
  const managed = skill.name !== skill.bare && !known(levels.managed?.[skill.name]) ? known(levels.managed?.[skill.bare]) : undefined;
  if (managed && (!found || RANK[managed] > RANK[found.value])) found = { value: managed, source: "managed" };
  return found ?? { value: "on", source: null };
}

export default class ClaudeContext extends View {
  init(_props, cx) {
    // A Context tab shows its own space; a copy without one follows the focused space.
    this.space = props()?.space ?? null;
    this.section = "base";
    this.key = null;          // the folder, top and main checkout the data is for
    this.where = null;        // { place, top, main, checkouts }
    this.data = null;         // ./context.mjs's answer
    this.error = null;
    this.loading = false;
    this.again = false;       // load again when the running load ends
    this.usage = null;       // skill name -> runs, newest first
    this.usageFor = null;     // the config dir the runs were read from
    this.usageError = null;
    this.usageLoading = false;
    this.selected = { base: null, memory: null, skills: null }; // a path, or a skill's name
    this.skillTab = "file";   // the selected skill's SKILL.md, or its runs
    this.docs = new Map();    // path -> { state, loaded (null: not on disk), real, error, stale }
    this.opening = new Set(); // paths whose editor is being made
    this.target = "local";    // where the switches write: "user", "project" or "local" settings
    this.notice = null;       // why the last on/off didn't change anything
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        if (await nextCommand() === "save" && this.mine()) await this.save(cx);
        cx.notify();
      }
    });
    // Claude writes memories and settings while sessions run: look again while this tab is on screen.
    cx.timer.every(20000, (cx) => { if (this.shown()) this.load(cx); });
  }

  async close() {
    for (const doc of this.docs.values()) doc.state.release();
  }

  spaceInfo() {
    return spaces().find((s) => s.id === (this.space ?? focused()?.space)) ?? null;
  }

  // Keys go to every shown copy: only the focused space's takes them.
  mine() {
    return !this.space || this.space === focused()?.space;
  }

  // This copy's tab is the one on screen.
  shown() {
    const space = this.spaceInfo();
    const tab = space?.active ? space.tabs.find((c) => c.active) : null;
    return Boolean(window()?.visible && tab && panes().some((p) => p.tab === tab.id && p.mod === "claude-context"));
  }

  // The space's folder, checkout and every checkout of its repo, from the status hub; or why there's none.
  locate() {
    const space = this.spaceInfo();
    if (!space) return { message: "This tab's space is gone." };
    if (space.machine) return { message: "Claude context isn't shown for spaces on other machines." };
    const place = placeOf(space, panes());
    const git = shared("status.git")?.[JSON.stringify([null, place])];
    if (git === undefined) return { waiting: "Looking at this space…" };
    if (!git) return { place, top: null, main: null, checkouts: [place] };
    const common = JSON.parse(git.repo)[1];
    const main = common.endsWith("/.git") ? common.slice(0, -5) : common;
    const worktrees = (shared("status.worktrees")?.[git.repo] ?? []).map((w) => w.path);
    return { place, top: git.top, main, checkouts: [...new Set([git.top, main, ...worktrees])] };
  }

  // Reads the context again (./context.mjs), then the open files that changed on disk.
  load(cx) {
    if (checking() || !this.where) return;
    // A load already running read the files before this call's change (a save, a switch): read them once more after.
    if (this.loading) {
      this.again = true;
      return;
    }
    const { place, top, main } = this.where;
    const key = this.key;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [`${appHome()}/${HERE}/context.mjs`, place, top ?? "", main ?? ""], { timeout: 60000 });
        if (key !== this.key) return;
        if (r.code !== 0) throw new Error(r.stderr.trim() || `context.mjs exited ${r.code}`);
        this.data = JSON.parse(r.stdout);
        this.error = null;
        await this.syncDocs();
        this.open(cx);
        if (this.usageFor !== this.data.config) this.loadUsage(cx);
      } catch (error) {
        if (key === this.key) this.error = `Couldn't read the context: ${error?.message ?? error}`;
      } finally {
        this.loading = false;
        if (this.again) {
          this.again = false;
          this.load(cx);
        }
        cx.notify();
      }
    });
  }

  // Every skill run in the config dir's transcripts (./usage.mjs), by skill name.
  loadUsage(cx) {
    const config = this.data?.config;
    if (!config || this.usageLoading) return;
    this.usageFor = config;
    this.usageLoading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [`${appHome()}/${HERE}/usage.mjs`, config], { timeout: 120000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || `usage.mjs exited ${r.code}`);
        const byName = new Map();
        for (const run of JSON.parse(r.stdout).runs) {
          if (!byName.has(run.name)) byName.set(run.name, []);
          byName.get(run.name).push(run);
        }
        if (this.usageFor === config) {
          this.usage = byName;
          this.usageError = null;
        }
      } catch (error) {
        this.usageError = `Couldn't read the skill runs: ${error?.message ?? error}`;
      } finally {
        this.usageLoading = false;
        cx.notify();
      }
    });
  }

  refresh(cx) {
    this.usageFor = null;
    this.load(cx);
  }

  // Open files that changed on disk: reloaded when untouched here, marked stale when edited here.
  async syncDocs() {
    for (const doc of this.docs.values()) {
      let text = null;
      try { text = await readTextFile(doc.real); } catch { continue; }
      if (text === doc.loaded) {
        doc.stale = false;
        continue;
      }
      if (this.dirty(doc)) doc.stale = true;
      else {
        doc.state.set_value(text ?? "");
        doc.loaded = text;
        doc.stale = false;
      }
    }
  }

  dirty(doc) {
    return doc.state.value() !== (doc.loaded ?? "");
  }

  // Makes the selected file's editor the first time it's shown (`real`: where its symlink leads). Herdr makes
  // editor states only outside render: a click, or a task (after a load, for a file selected before it).
  open(cx) {
    const file = this.current();
    if (!file?.path || this.docs.has(file.path) || this.opening.has(file.path)) return;
    this.opening.add(file.path);
    cx.spawn(async (cx) => {
      let text = null;
      let error = null;
      try { text = await readTextFile(file.real); } catch (e) { error = `Couldn't read it: ${e?.message ?? e}`; }
      const t = theme();
      const state = EditorState.new({ language: file.lang === "text" ? "txt" : file.lang, value: text ?? "",
        soft_wrap: file.lang === "markdown", font_family: settings().font_family,
        syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1,
          constant: t.ansi6, heading: t.ansi4, link: t.ansi6 } });
      state.on("change", (_e, cx) => cx.notify());
      this.docs.set(file.path, { state, loaded: error ? undefined : text, real: file.real, error, stale: false });
      this.opening.delete(file.path);
      cx.notify();
    });
  }

  // The selected file of the shown section: { path, real, lang, title, note, exists }.
  current() {
    const d = this.data;
    const sel = this.selected[this.section];
    if (!d || !sel) return null;
    if (this.section === "base") {
      const f = d.files.find((x) => x.path === sel);
      return f && { path: f.path, real: f.real, lang: f.lang, title: f.kind, note: f.note };
    }
    if (this.section === "memory") {
      if (sel === "index") {
        const f = d.files.find((x) => x.kind === "Memory index");
        return f && { path: f.path, real: f.real, lang: "markdown", title: "Memory index", note: f.note };
      }
      const m = d.memories.find((x) => x.path === sel);
      return m && { path: m.path, real: m.real, lang: "markdown", title: m.type, note: m.description };
    }
    // A built-in skill has no file (path null): its runs only.
    const s = d.skills.find((x) => x.name === sel);
    return s && { path: s.path, real: s.real, lang: "markdown", title: `/${s.name}`, note: s.path ? null : s.description };
  }

  async save(cx) {
    const file = this.current();
    const doc = file && this.docs.get(file.path);
    if (!doc || doc.loaded === undefined || !this.dirty(doc)) return;
    const text = doc.state.value();
    try {
      if (doc.loaded === null) await exec("mkdir", ["-p", dirname(doc.real)]);
      await writeTextFile(doc.real, text, doc.loaded);
      doc.loaded = text;
      doc.error = null;
      doc.stale = false;
    } catch (error) {
      doc.error = `Not saved: ${error?.message ?? error}. Revert loads the file as it is on disk.`;
    }
    this.load(cx);
    cx.notify();
  }

  revert(cx) {
    const file = this.current();
    const doc = file && this.docs.get(file.path);
    if (!doc) return;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(doc.real);
        doc.loaded = text;
        doc.state.set_value(text ?? "");
        doc.error = null;
        doc.stale = false;
      } catch (error) {
        doc.error = `Couldn't read it: ${error?.message ?? error}`;
      }
      cx.notify();
    });
  }

  // A skill's on/off as Claude takes it: { value, source } (source null: nobody set it, so on).
  effective(skill) {
    return resolve(skill, Object.fromEntries(ORDER.map((s) => [s, this.data.settings[s]?.overrides])));
  }

  // What a skill adds to the skill listing Claude gets at the start of a session, in characters: its entry as the
  // last session here got it, else "- name: description"; the name alone when name-only; nothing when it's off,
  // hidden from Claude (user-invocable-only, disable-model-invocation) or its plugin is off.
  listedChars(skill) {
    const { value } = this.effective(skill);
    if (value === "off" || value === "user-invocable-only" || familyOff(skill) || !skill.modelInvocable) return 0;
    if (value === "name-only" || skill.source === "settings only") return skill.name.length + 3;
    return (skill.listed ?? `- ${skill.name}: ${skill.description}`).length + 1;
  }

  // What a skill that's turned off (off, user-invocable-only, or its plugin or claude.ai sync off) would add to the
  // listing if it were on: what it saves. Nothing for one that's listed, or never listed (disable-model-invocation).
  offChars(skill) {
    if (this.listedChars(skill) > 0 || !skill.modelInvocable) return 0;
    if (this.effective(skill).value === "name-only" && !familyOff(skill)) return 0;
    if (skill.source === "settings only") return skill.name.length + 3;
    return (skill.listed ?? `- ${skill.name}: ${skill.description}`).length + 1;
  }

  // Turns a skill off, or back on, at the level picked above the list (this.target: user, project or local settings).
  toggle(skill, cx) {
    const family = familyOff(skill);
    if (family) {
      this.notice = `${family[0] === "plugin" ? `The ${skill.plugin} plugin` : "claude.ai sync"} is ${offIn(family[1])}: turn it on first (its group's switch).`;
      return;
    }
    if (skill.plugin) {
      this.notice = `Claude Code turns a plugin's skills on or off only with the plugin: the ${skill.plugin} switch, above its skills.`;
      return;
    }
    this.setSkills([skill], this.effective(skill).value === "off" ? "on" : "off", cx);
  }

  // Sets skills on or off ("on" | "off") at the target level: skillOverrides in that settings file, under the
  // skill's full name, in one write. An entry that only repeats what the files read after it say is left out, so
  // turning a skill back on removes its entry. A skill a file read before the target decides is left as it is, and
  // said when it decides otherwise. Plugin skills have no entry: their plugin's switch turns them on or off.
  setSkills(skills, want, cx) {
    const settings = this.data.settings;
    const target = this.target;
    const at = ORDER.indexOf(target);
    const levels = Object.fromEntries(ORDER.map((s) => [s, settings[s].overrides ?? {}]));
    const changes = [];
    const blocked = [];
    for (const skill of skills.filter((s) => !familyOff(s) && !s.plugin)) {
      const own = { ...levels[target] };
      for (const key of names(skill)) delete own[key];
      const result = resolve(skill, { ...levels, [target]: { ...own, [skill.name]: want } });
      if (result.source !== target) {
        if (result.value !== want) blocked.push([skill, result.source, result.value]);
        continue;
      }
      const after = resolve(skill, Object.fromEntries(ORDER.slice(at + 1).map((s) => [s, levels[s]]))).value;
      changes.push([skill, want === after ? null : want]);
    }
    this.notice = blocked.length === 1
      ? `${FILE[blocked[0][1]]} sets /${blocked[0][0].name} to "${blocked[0][2]}" and wins over ${FILE[target]}: change it there.`
      : blocked.length > 1
        ? `${blocked.length} skills are set in ${[...new Set(blocked.map(([, s]) => FILE[s]))].join(" and ")}, which wins over ${FILE[target]}: change them there.`
        : null;
    if (!changes.length) return;
    this.writeSettings(target, (obj) => {
      const overrides = { ...(obj.skillOverrides ?? {}) };
      for (const [skill, value] of changes) {
        delete overrides[skill.name];
        delete overrides[skill.bare];
        if (value) overrides[skill.name] = value;
      }
      if (Object.keys(overrides).length) obj.skillOverrides = overrides;
      else delete obj.skillOverrides;
    }, cx);
  }

  // Turns a plugin (name@marketplace) on or off at the target level: enabledPlugins in that settings file,
  // read like skillOverrides (managed, local, project, then user). Only true is on: no entry anywhere is off.
  setPlugin(key, on, cx) {
    const settings = this.data.settings;
    const target = this.target;
    const at = ORDER.indexOf(target);
    const before = ORDER.slice(0, at).find((s) => settings[s].plugins?.[key] !== undefined);
    if (before) {
      const says = settings[before].plugins[key] === true;
      this.notice = says === on ? null
        : `${FILE[before]} turns the ${key} plugin ${says ? "on" : "off"} and wins over ${FILE[target]}: change it there.`;
      return;
    }
    const after = ORDER.slice(at + 1).map((s) => settings[s].plugins?.[key]).find((v) => v !== undefined) === true;
    this.notice = null;
    this.writeSettings(target, (obj) => {
      const plugins = { ...(obj.enabledPlugins ?? {}) };
      delete plugins[key];
      if (on !== after) plugins[key] = on;
      if (Object.keys(plugins).length) obj.enabledPlugins = plugins;
      else delete obj.enabledPlugins;
    }, cx);
  }

  // Turns claude.ai's skills off, or back on, as a family: syncClaudeAiSkills false in the user settings (every
  // project on this computer; Claude Code then moves them to skills/.trash at its next start, and downloads them
  // again once it's back on). Only false counts, so back on removes the key. Managed or local settings that say
  // false still win, and are said.
  setSync(on, cx) {
    const settings = this.data.settings;
    const other = on ? ["managed", "local"].find((s) => settings[s].sync === false) : null;
    this.notice = other ? `${FILE[other]} also turns claude.ai skills off${other === "local" ? " here" : ""}: change it there too.`
      : on ? null : "claude.ai skills are off for every project on this computer. Claude Code moves them to skills/.trash at its next start, and downloads them again once sync is back on.";
    this.writeSettings("user", (obj) => {
      if (on) delete obj.syncClaudeAiSkills;
      else obj.syncClaudeAiSkills = false;
    }, cx);
  }

  // Changes one settings file (user, local or project) with change(obj), only if it hasn't changed since it was
  // read, then reads the context again. A change that changes nothing writes nothing (no empty file made). It
  // writes the real file behind a symlink (user settings are often a dotfiles link), so the link stays.
  writeSettings(target, change, cx) {
    const path = this.data.settings[target].real ?? this.data.settings[target].path;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(path);
        const obj = text === null ? {} : JSON.parse(text);
        const was = JSON.stringify(obj);
        change(obj);
        if (JSON.stringify(obj) === was) return;
        if (text === null) await exec("mkdir", ["-p", dirname(path)]);
        await writeTextFile(path, `${JSON.stringify(obj, null, 2)}\n`, text);
      } catch (error) {
        this.notice = `Couldn't write ${tilde(path)}: ${error?.message ?? error}`;
      }
      this.load(cx);
      cx.notify();
    });
  }

  // A skill's runs: under its name, and under its bare name for a plugin or claude.ai skill.
  runsOf(skill) {
    const runs = [...(this.usage?.get(skill.name) ?? [])];
    if (skill.bare !== skill.name) runs.push(...(this.usage?.get(skill.bare) ?? []));
    return runs.sort((a, b) => b.at - a.at);
  }

  render(cx) {
    const t = theme();
    const where = this.locate();
    if (where.place) {
      const key = JSON.stringify([where.place, where.top, where.main]);
      this.where = where;
      if (key !== this.key) {
        this.key = key;
        this.data = null;
        this.error = null;
        this.load(cx);
      }
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action, { on = false, disabled = false } = {}) => div().id(id).h(22).px(8).flex().flex_none()
      .items_center().rounded(5).text_size(11.5).border_1().border_color(on ? t.accent : t.border)
      .bg(on ? t.selected : t.background).text_color(disabled ? t.dim : on ? t.foreground : t.muted)
      .when(!disabled, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", stop).on_click((e, cx) => { cx.stop_propagation(); if (!disabled) action(e, cx); }).child(label);
    const chip = (text, color) => div().flex_none().px(5).h(17).flex().items_center().rounded(4).text_size(10.5)
      .bg(t.raised).text_color(color).child(text);
    const spinner = () => svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.dim).spin(900);
    const notice = (text, color = t.dim) => div().px(14).py(10).text_size(12.5).text_color(color).child(text);

    const d = this.data;
    const header = h_flex().flex_none().gap(8).px(12).py(10).items_center().border_b(1).border_color(t.border)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Claude context"))
      .when(Boolean(where.place), (el) => el.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim)
        .child(`${tilde(where.top ?? where.place)}${d ? ` · config ${tilde(d.config)}` : ""}`)))
      .child(div().flex_1())
      .when(this.loading || this.usageLoading, (el) => el.child(spinner()))
      .child(button("refresh", "↻", (_e, cx) => this.refresh(cx)));

    if (where.message || where.waiting || (!d && !this.error)) {
      const body = where.message ? notice(where.message)
        : h_flex().p(14).gap(8).items_center().text_size(12.5).text_color(t.muted).child(spinner())
          .child(where.waiting ?? "Reading the context…");
      return v_flex().id("claude-context").size_full().min_h(0).bg(t.canvas).text_color(t.foreground).child(header).child(body);
    }
    if (!d) {
      return v_flex().id("claude-context").size_full().min_h(0).bg(t.canvas).text_color(t.foreground).child(header)
        .child(notice(this.error, t.blocked));
    }

    // Section tabs, with each one's count.
    const sections = [["base", "Base", d.files.length], ["memory", "Memory", d.memories.length], ["skills", "Skills", d.skills.length]];
    const tabs = h_flex().flex_none().gap(4).px(12).py(8).items_center().border_b(1).border_color(t.border)
      .children(sections.map(([id, label, n]) => h_flex().id(`section-${id}`).h(26).px(10).gap(6).items_center().rounded(6)
        .text_size(12.5).bg(this.section === id ? t.selected : t.canvas)
        .text_color(this.section === id ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.section = id; this.notice = null; cx.notify(); })
        .child(label).child(div().text_size(11).text_color(t.dim).child(String(n)))));

    // A group's header: its blast radius (a dot of its own color, uppercase, a rule under it), and a figure on
    // the right. Memory's categories have no radius, so no dot.
    const RADIUS = { managed: t.ansi1, user: t.ansi5, parent: t.ansi3, shared: t.ansi4, mine: t.ansi2 };
    const groupHead = (g, right) => h_flex().flex_none().gap(6).px(8).pt(18).pb(6).mb(4).items_center()
      .border_b(1).border_color(t.border)
      .when(Boolean(RADIUS[g.id]), (el) => el.child(div().size(8).flex_none().rounded(4).bg(RADIUS[g.id])))
      .child(div().flex_none().text_size(11).font_bold().text_color(t.foreground).child(g.title.toUpperCase()))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(g.who))
      .when(Boolean(right), (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child(right)));
    // Unselected rows take the color of what they're on: the list, or a skill group's card.
    const row = (id, selected, onClick) => v_flex().id(id).flex_none().px(8).py(5).gap(2).rounded(6).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected)).hover((s) => s.bg(selected ? t.selected : t.hover)).on_click(onClick);
    const select = (path) => (_e, cx) => { this.selected[this.section] = path; this.notice = null; this.open(cx); cx.notify(); };
    const dirtyMark = (path) => (this.docs.has(path) && this.dirty(this.docs.get(path)) ? "● " : "");
    // A path as the list shows it: from the checkout when it's in there.
    const shortPath = (path) => (inside(path, d.top ?? d.folder) ? path.slice((d.top ?? d.folder).length + 1) : tilde(path));
    const memoryLoad = (f) => (f.kind === "Memory index" ? Math.min(f.bytes, INDEX_BYTES) : f.bytes);

    let list;
    let top = null;
    if (this.section === "base") {
      // Each blast radius's files and skills: what they put into a session at start, and what may come later.
      const startOf = (files) => files.filter((f) => f.load === "start" && f.exists).reduce((n, f) => n + memoryLoad(f), 0);
      const demandOf = (files) => files.filter((f) => f.load === "demand" && f.exists).reduce((n, f) => n + f.bytes, 0);
      const listedOf = (skills) => skills.reduce((n, s) => n + this.listedChars(s), 0);
      const offOf = (skills) => skills.reduce((n, s) => n + this.offChars(s), 0);
      const startFiles = d.files.filter((f) => f.load === "start" && f.exists);
      const demandFiles = d.files.filter((f) => f.load === "demand" && f.exists);
      const listed = d.skills.filter((s) => this.listedChars(s) > 0);
      const off = d.skills.filter((s) => this.offChars(s) > 0);
      const fileTotal = startOf(d.files);
      const skillTotal = listedOf(d.skills);
      // One tile per figure: the number (≈ tokens, chars / 4), what it is, and what's in it.
      const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
      const tile = (value, label, sub, color = t.foreground) => v_flex().flex_none().w(124).px(10).py(6).gap(1).rounded(6)
        .bg(t.background).border_1().border_color(t.border)
        .child(div().text_size(15).font_semibold().text_color(color).child(tokens(value).replace(" tok", "")))
        .child(div().text_size(11).text_color(t.muted).child(label))
        .child(div().text_size(10.5).text_color(t.dim).child(sub));
      const op = (text) => div().flex_none().text_size(13).text_color(t.dim).child(text);
      top = v_flex().px(8).pb(4).gap(4)
        .child(h_flex().flex_wrap().gap(6).items_center()
          .child(tile(fileTotal + skillTotal, "at start", "every session", t.accent))
          .child(op("="))
          .child(tile(fileTotal, "files", `${count(startFiles.length, "file")} loaded`))
          .child(op("+"))
          .child(tile(skillTotal, "skill listing", count(listed.length, "skill"))))
        .child(h_flex().flex_wrap().gap(6).items_center()
          .child(tile(demandOf(d.files), "on demand", `${count(demandFiles.length, "file")}, when used`))
          .child(tile(offOf(d.skills), "turned off", `${count(off.length, "skill")} not loaded`, off.length ? t.working : t.foreground)));
      list = GROUPS.flatMap((g) => {
        const files = d.files.filter((f) => f.group === g.id);
        const skills = d.skills.filter((s) => s.group === g.id);
        const listedSkills = skills.filter((s) => this.listedChars(s) > 0);
        if (!files.length && !skills.length) return [];
        const start = startOf(files) + listedOf(skills);
        const demand = demandOf(files);
        const figure = [start ? `${tokens(start)} at start` : "", demand ? `${tokens(demand)} on demand` : ""].filter(Boolean).join(" · ");
        // The skills this blast radius adds to the listing: their names and descriptions, at start.
        const skillRow = skills.length ? [row(`listing-${g.id}`, false, (_e, cx) => { this.section = "skills"; cx.notify(); })
          .child(h_flex().gap(6).items_center()
            .child(chip("Skills", t.accent))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(`${listedSkills.length} of ${skills.length} skills listed`))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(tokens(listedOf(skills))))
            .when(offOf(skills) > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.working)
              .child(`${tokens(offOf(skills))} off`)))
          ).child(div().pl(2).truncate().text_size(11).text_color(t.dim).child("names and descriptions, in the skill listing: see Skills"))] : [];
        return [groupHead(g, figure), ...files.map((f) => row(`file-${f.path}`, this.selected.base === f.path, select(f.path))
          .child(h_flex().gap(6).items_center()
            .child(chip(f.kind, f.load === "config" ? t.ansi3 : f.load === "demand" ? t.ansi6 : t.accent))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(f.exists ? t.foreground : t.dim)
              .child(`${dirtyMark(f.path)}${shortPath(f.path)}`))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(!f.exists ? "not there · Save makes it"
              : f.load === "config" ? "settings" : f.load === "demand" ? `on demand · ${tokens(f.bytes)}` : tokens(memoryLoad(f)))))
          .when(Boolean(f.note), (el) => el.child(div().pl(2).truncate().text_size(11).text_color(t.dim).child(f.note)))), ...skillRow];
      });
    } else if (this.section === "memory") {
      const index = d.files.find((f) => f.kind === "Memory index");
      const over = index && (index.lines > INDEX_LINES || index.bytes > INDEX_BYTES);
      const unindexed = d.memories.filter((m) => !m.indexed).length;
      top = v_flex().px(8).pb(2).gap(2).text_size(11.5).text_color(t.muted)
        .child(`Only you, in this project and its worktrees · ${tilde(d.memoryDir)}`)
        .when(unindexed > 0, (el) => el.child(div().text_color(t.working).child(`${unindexed} not linked from MEMORY.md: Claude doesn't see them at start`)));
      const indexRow = index
        ? row("memory-index", this.selected.memory === "index", select("index"))
          .child(h_flex().gap(6).items_center().child(chip("index", t.accent))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(`${dirtyMark(index.path)}MEMORY.md`))
            .child(div().text_size(11).text_color(over ? t.blocked : t.dim)
              .child(`${index.lines}/${INDEX_LINES} lines · ${tokens(Math.min(index.bytes, INDEX_BYTES))}`)))
          .when(over, (el) => el.child(div().text_size(11).text_color(t.blocked).child("Over the limit: the rest doesn't load at start")))
        : div().px(8).py(5).text_size(12).text_color(t.dim).child("No MEMORY.md yet");
      const types = [...TYPES, ...new Set(d.memories.map((m) => m.type).filter((x) => !TYPES.includes(x)))];
      list = [indexRow, ...types.flatMap((type) => {
        const ms = d.memories.filter((m) => m.type === type);
        if (!ms.length) return [];
        return [groupHead({ title: type[0].toUpperCase() + type.slice(1), who: "" }, String(ms.length)),
          ...ms.map((m) => row(`memory-${m.path}`, this.selected.memory === m.path, select(m.path))
            .child(h_flex().gap(6).items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(`${dirtyMark(m.path)}${m.name}`))
              .when(!m.indexed, (el) => el.child(chip("not in index", t.working)))
              .when(Boolean(m.mtime), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(m.mtime)))))
            .when(Boolean(m.description), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(m.description))))];
      })];
    } else {
      const here = (run) => this.where.checkouts.some((c) => inside(run.cwd, c));
      const targetFile = d.settings[this.target];
      const radius = (s) => GROUPS.find((g) => g.id === d.settings[s].group)?.who ?? "";
      const listed = d.skills.filter((s) => this.listedChars(s) > 0);
      top = v_flex().px(8).pb(2).gap(6)
        .child(v_flex().gap(2).text_size(11.5).text_color(t.muted)
          .child(`${tokens(listed.reduce((n, s) => n + this.listedChars(s), 0))} of skill listing at the start of a session: ${listed.length} of ${d.skills.length} skills`)
          .when(Boolean(d.listing), (el) => el.child(div().text_size(11).text_color(t.dim)
            .child(`The last session here (${when(d.listing.at)}) got ${tokens(d.listing.chars)} for ${d.listing.count} skills`))))
        // The levels the switches can write, named and ordered as the columns: user, project, local.
        .child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.muted).child("On/off goes to")
          .children(["user", "project", "local"].map((level) => button(`target-${level}`, level,
            (_e, cx) => { this.target = level; this.notice = null; cx.notify(); }, { on: this.target === level }))))
        // Highlighted when it reaches more than you here: every project (user), or everyone with the repo (project).
        .child(div().text_size(11).text_color(targetFile.group === "shared" || targetFile.group === "user" ? t.working : t.dim)
          .child(`${shortPath(targetFile.path)} reaches ${radius(this.target)}`))
        .when(Boolean(this.notice), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(this.notice)))
        .when(Boolean(this.usageError), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(this.usageError)));
      // A plugin turned off in a settings file can't be turned on here: its switch is greyed out.
      const toggle = (id, on, action, disabled) => h_flex().id(id).w(28).h(16).flex_none().p(2).rounded(8)
        .bg(disabled ? t.raised : on ? t.accent : t.border).when(on, (el) => el.justify_end())
        .when(!disabled, (el) => el.cursor_pointer())
        .on_mouse_down("left", stop).on_click((e, cx) => { cx.stop_propagation(); if (!disabled) action(e, cx); })
        .child(div().size(12).rounded(6).bg(disabled ? t.border : t.background));
      // claude.ai sync off: the first of managed, local and user settings that says false (project settings aren't read).
      const syncOff = ["managed", "local", "user"].find((l) => d.settings[l].sync === false) ?? null;
      const sourceTitle = (key, skills) => key === "user" ? ["User skills", `${tilde(d.config)}/skills`]
        : key === "claude.ai" ? ["claude.ai skills", syncOff ? `sync off in ${FILE[syncOff]}`
          : "synced from your account · its switch: every project (user settings)"]
        : key === "built in" ? ["Built into Claude Code", "no file"]
        : key === "project" ? ["Project skills", ".claude/skills"]
        : key === "settings only" ? ["Only in settings", "skillOverrides names with no skill found"]
        : [`Plugin ${key}`, `${skills[0].scope.replace("plugin · ", "")} install${skills[0].pluginOff ? ` · ${offIn(skills[0].pluginOff)}` : ""}`];
      // A group's switch: a plugin's turns the plugin on or off (enabledPlugins); claude.ai's turns its sync on or
      // off (syncClaudeAiSkills, user settings); any other's turns all its skills off, or back on once they're
      // all off (skillOverrides).
      const sourceHead = (g, key, skills) => {
        const [title, sub] = sourceTitle(key, skills);
        const on = skills.filter((s) => this.listedChars(s) > 0);
        const plugin = skills[0]?.plugin;
        const anyOn = skills.some((s) => this.effective(s).value !== "off");
        const family = key === "claude.ai" ? syncOff : skills[0] && familyOff(skills[0]);
        const control = plugin
          ? ["plugin", toggle(`plugin-${g.id}-${key}`, !skills[0].pluginOff, (_e, cx) => this.setPlugin(plugin, Boolean(skills[0].pluginOff), cx))]
          : key === "claude.ai"
            ? ["sync", toggle(`sync-${g.id}`, !syncOff, (_e, cx) => this.setSync(Boolean(syncOff), cx))]
            : ["all", toggle(`group-${g.id}-${key}`, anyOn, (_e, cx) => this.setSkills(skills, anyOn ? "off" : "on", cx))];
        return h_flex().flex_none().gap(6).px(10).py(6).items_center().bg(t.raised).border_b(1).border_color(t.border)
          .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child(title))
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(family ? t.working : t.dim).child(sub))
          .child(div().flex_none().text_size(11).text_color(t.dim)
            .child(`${on.length}/${skills.length} listed · ${tokens(on.reduce((n, s) => n + this.listedChars(s), 0))}`))
          .child(div().flex_none().w(34).text_right().text_size(10.5).text_color(t.dim).child(control[0]))
          .child(control[1]);
      };
      // Each settings level's value, lowest priority first (managed only when there are managed settings), then the
      // effective one: what Claude does once they're all read in order. The level that decides is outlined.
      const LEVELS = ["user", "project", "local", ...(d.settings.managed.exists ? ["managed"] : [])];
      const SHORT = { on: "on", off: "off", "name-only": "name", "user-invocable-only": "/ only", "n/a": "n/a" };
      const cell = (value, { decides = false, bold = false } = {}) => div().w(44).flex_none().h(18).flex().items_center()
        .justify_center().rounded(4).text_size(10.5).when(decides, (el) => el.border_1().border_color(t.accent))
        .when(bold, (el) => el.font_bold().bg(t.raised))
        .text_color(!value || value === "n/a" ? t.dim : value === "off" ? t.working : value === "on" ? t.ansi2 : t.ansi3)
        .child(value ? SHORT[value] : "·");
      const levelCells = (values, decides, effective) => [...LEVELS.map((l) => cell(values[l], { decides: decides === l })),
        div().w(10).flex_none().text_size(10.5).text_color(t.dim).child("→"), cell(effective, { bold: true })];
      // The columns' names, once per card, over the cells (the tokens and switch columns stay empty).
      const columns = () => h_flex().flex_none().gap(6).px(12).pt(4).items_center().text_size(10).text_color(t.dim)
        .child(div().flex_1())
        .children(LEVELS.map((l) => div().w(44).flex_none().text_center().child(l)))
        .child(div().w(10).flex_none())
        .child(div().w(44).flex_none().text_center().child("effective"))
        .child(div().w(62).flex_none())
        .child(div().w(28).flex_none());
      // A plugin's or claude.ai's own row, over its skills: enabledPlugins, or syncClaudeAiSkills (not read from
      // project settings, so n/a there), at each level.
      const familyRow = (key, skills) => {
        const plugin = skills[0]?.plugin;
        if (!plugin && key !== "claude.ai") return null;
        const values = {};
        for (const l of LEVELS) {
          if (plugin) {
            const v = d.settings[l].plugins?.[plugin];
            values[l] = v === undefined ? undefined : v === true ? "on" : "off";
          } else values[l] = l === "project" ? "n/a" : d.settings[l].sync === false ? "off" : undefined;
        }
        const decides = plugin ? ORDER.find((l) => d.settings[l].plugins?.[plugin] !== undefined) : syncOff;
        const off = Boolean(plugin ? skills[0].pluginOff : syncOff);
        return h_flex().flex_none().gap(6).px(12).py(4).items_center().border_b(1).border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted)
            .child(plugin ? "the plugin (enabledPlugins)" : "claude.ai sync (syncClaudeAiSkills)"))
          .children(levelCells(values, decides, off ? "off" : "on"))
          .child(div().w(62).flex_none())
          .child(div().w(28).flex_none());
      };
      const skillRow = (s) => {
        const runs = this.runsOf(s);
        const eff = this.effective(s);
        const family = familyOff(s);
        const off = eff.value === "off" || Boolean(family);
        const chars = this.listedChars(s);
        const usage = this.usage ? `${runs.length} run${runs.length === 1 ? "" : "s"}${runs.length ? ` · ${runs.filter(here).length} here · ${ago(runs[0].at)}` : ""}` : "";
        // A plugin's skills don't read skillOverrides: n/a at every level.
        const values = Object.fromEntries(LEVELS.map((l) => [l, s.plugin ? "n/a" : valueIn(d.settings[l].overrides, s)]));
        return row(`skill-${s.name}`, this.selected.skills === s.name, select(s.name))
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(off ? t.dim : t.foreground)
              .when(off, (el) => el.line_through()).child(`${dirtyMark(s.path)}/${s.name}`))
            // Off with its family: the family's row above says where; the effective cell says off.
            .children(levelCells(values, family ? null : eff.source, family ? "off" : eff.value))
            .child(div().w(62).flex_none().text_right().text_size(11).text_color(t.dim).child(chars ? tokens(chars) : "not listed"))
            .child(toggle(`toggle-${s.name}`, !off, (_e, cx) => this.toggle(s, cx), Boolean(family))))
          .child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(s.description))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(usage))
            .when(Boolean(family), (el) => el.child(div().flex_none().text_size(11).text_color(t.working).child(`${family[0]} off`))));
      };
      list = GROUPS.flatMap((g) => {
        const skills = d.skills.filter((s) => s.group === g.id);
        // The claude.ai card is always under User, even with no claude.ai skill on disk: its switch turns sync back on.
        let sources = bySource(skills);
        if (g.id === "user" && !sources.some((x) => x.key === "claude.ai")) {
          sources = [...sources, { key: "claude.ai", skills: [] }].sort((a, b) => sourceRank(a.key) - sourceRank(b.key));
        }
        if (!sources.length) return [];
        const on = skills.filter((s) => this.listedChars(s) > 0);
        return [groupHead(g, `${on.length}/${skills.length} listed · ${tokens(on.reduce((n, s) => n + this.listedChars(s), 0))}`),
          // Each source (yours, claude.ai's, built in, a plugin, the project's) is a card: its title bar, its skills.
          ...sources.map(({ key, skills }) => v_flex().id(`card-${g.id}-${key}`).flex_none().mb(10).rounded(8)
            .border_1().border_color(t.border).bg(t.background).overflow_hidden()
            .child(sourceHead(g, key, skills))
            .child(columns())
            .children([familyRow(key, skills)].filter(Boolean))
            .child(v_flex().p(4).gap(2).children(skills.map(skillRow))
              .when(!skills.length, (el) => el.child(div().px(8).py(5).text_size(11.5).text_color(t.dim)
                .child(syncOff ? "None on this computer: with sync off, Claude Code moved them to skills/.trash. Turning sync back on downloads them again."
                  : "None synced from your account yet.")))))];
      });
    }

    // The detail: the selected file's editor (and a skill's runs).
    const file = this.current();
    let detail;
    if (!file) {
      detail = notice("Select a file to see it here.");
    } else {
      // A built-in skill has no file: no editor, only its runs.
      const hasFile = Boolean(file.path);
      const doc = (hasFile && this.docs.get(file.path)) || { loaded: undefined, error: null, stale: false };
      const dirty = doc.loaded !== undefined && this.dirty(doc);
      const skill = this.section === "skills" ? d.skills.find((s) => s.name === this.selected.skills) : null;
      const runs = skill ? this.runsOf(skill) : [];
      const chars = skill ? this.listedChars(skill) : 0;
      const where = !hasFile ? (skill?.source === "built in" ? "built into Claude Code: no file"
        : skill?.source === "claude.ai" ? "not on this computer: claude.ai sync is off, or it hasn't synced yet" : "no skill file found")
        : file.real !== file.path ? `${tilde(file.path)} → ${tilde(file.real)}` : tilde(file.path);
      const head = v_flex().flex_none().gap(4).px(12).py(8).border_b(1).border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(12.5).font_semibold().child(file.title))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(where))
          .when(Boolean(skill) && hasFile, (el) => el
            .child(button("skill-file", "SKILL.md", (_e, cx) => { this.skillTab = "file"; cx.notify(); }, { on: this.skillTab === "file" }))
            .child(button("skill-runs", `Runs ${this.usage ? runs.length : "…"}`, (_e, cx) => { this.skillTab = "runs"; cx.notify(); }, { on: this.skillTab === "runs" })))
          .when(hasFile, (el) => el
            .child(button("revert", "Revert", (_e, cx) => this.revert(cx), { disabled: !dirty && !doc.stale && !doc.error }))
            .child(button("save", "Save", (_e, cx) => this.save(cx), { on: dirty, disabled: !dirty }))))
        .when(Boolean(skill), (el) => el.child(div().text_size(11).text_color(t.dim)
          .child(chars ? `${tokens(chars)} in the skill listing at the start of a session` : "Not in the skill listing: Claude doesn't see it at start")))
        .when(Boolean(file.note), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(file.note)))
        .when(doc.stale, (el) => el.child(div().text_size(11.5).text_color(t.working).child("Changed on disk since you started editing: Save won't overwrite it, Revert loads it.")))
        .when(Boolean(doc.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(doc.error)));
      const runList = () => v_flex().id("runs").flex_1().min_h(0).p(8).gap(2).overflow_y_scrollbar()
        .when(!runs.length, (el) => el.child(notice(this.usage ? "No runs in this config's transcripts." : "Reading the transcripts…")))
        .children(runs.slice(0, 500).map((run, i) => v_flex().id(`run-${i}`).flex_none().px(6).py(4).gap(1).rounded(5)
          .hover((s) => s.bg(t.hover))
          .child(h_flex().gap(8).items_center().text_size(12)
            .child(div().flex_none().w(110).text_color(t.muted).child(when(run.at)))
            .child(chip(run.by === "you" ? "you" : "Claude", run.by === "you" ? t.accent : t.ansi5))
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(tilde(run.cwd) ?? ""))
            .when(Boolean(run.branch), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(run.branch))))
          .when(Boolean(run.args), (el) => el.child(div().pl(118).truncate().text_size(11).text_color(t.dim).child(run.args)))));
      const font = settings();
      detail = v_flex().size_full().min_h(0).child(head)
        .child(skill && (this.skillTab === "runs" || !hasFile) ? runList()
          : doc.loaded === undefined ? notice(doc.error ? "" : "Reading…")
          : Editor.new(doc.state).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0));
    }

    return v_flex().id("claude-context").size_full().min_h(0).bg(t.canvas).text_color(t.foreground)
      .child(header)
      .when(Boolean(this.error), (el) => el.child(notice(this.error, t.blocked)))
      .child(tabs)
      .child(h_flex().flex_1().min_h(0)
        .child(v_flex().w(LIST).flex_none().h_full().min_h(0).border_r(1).border_color(t.border)
          .child(div().flex_none().pt(8).child(top ?? div()))
          .child(v_flex().id(`list-${this.section}`).flex_1().min_h(0).px(6).pb(10).overflow_y_scrollbar().children(list)))
        .child(div().flex_1().min_w(0).h_full().bg(t.background).child(detail)));
  }
}
