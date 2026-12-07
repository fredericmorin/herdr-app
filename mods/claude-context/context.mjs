// What a new Claude Code session in a folder loads, or may load, as JSON on stdout, for ./main.js:
//   node context.mjs <folder> [<checkout top> <main checkout>]
// (top and main come from the status hub; without them the folder isn't in git.)
// - files: instruction files (CLAUDE.md, CLAUDE.local.md, AGENTS.md, rules, their @imports, nested ones),
//   the memory index, settings files, .mcp.json, the output style, agents and commands;
// - memories: the project's memory files with their frontmatter;
// - skills: the user's, claude.ai's (synced), the project's and enabled plugins';
// - settings: each settings file's skillOverrides, for the per-project on/off.
// Every file and skill has a group, its blast radius: managed (everyone on this computer), user (you, every
// project), parent (you, every project under that folder), shared (in the repo: everyone who has it), mine
// (only you: git-ignored, or outside git). `load`: start (loaded at start), demand (when Claude works there,
// or only listed by its description), config (not prompt text, but it changes the session).
// The config dir is the one claude-new/claude.sh starts Claude with: projects.json's board.claudeConfig
// (claude-new/config-dir.mjs), else $CLAUDE_CONFIG_DIR, else ~/.claude.
import { readFileSync, readdirSync, statSync, realpathSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, platform } from "node:os";
import { dirname, join, resolve, relative, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";

const [folderArg, topArg, mainArg] = process.argv.slice(2);
const folder = resolve(folderArg || process.cwd());
const top = topArg ? resolve(topArg) : null;
const main = mainArg ? resolve(mainArg) : top;
const HOME = homedir();
const here = dirname(fileURLToPath(import.meta.url));

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function configDir() {
  const r = run(process.execPath, [join(here, "../claude-new/config-dir.mjs"), folder]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "config-dir.mjs failed");
  return r.stdout.trim() || process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude");
}

const stat = (path) => { try { return statSync(path); } catch { return null; } };
const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } };
const real = (path) => { try { return realpathSync(path); } catch { return path; } };
const json = (path) => { const t = read(path); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };
const inside = (path, dir) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
const tilde = (path) => (inside(path, HOME) ? `~${path.slice(HOME.length)}` : path);

// The *.md files under dir, subfolders included, sorted.
function markdownUnder(dir, depth = 0) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, e.name);
    if (e.isDirectory() || (e.isSymbolicLink() && stat(path)?.isDirectory())) {
      if (depth < 6) out.push(...markdownUnder(path, depth + 1));
    } else if (e.name.endsWith(".md")) out.push(path);
  }
  return out;
}

// A YAML frontmatter's top-level and one-level-nested scalars ("metadata:\n  type: x" gives type), enough
// for SKILL.md and memory files: quoted, plain and folded (>, |) values.
function frontmatter(text) {
  const block = text?.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
  const out = {};
  if (!block) return out;
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*([A-Za-z_-]+):\s*(.*)$/);
    if (!m) continue;
    const [, key, raw] = m;
    let value = raw.trim();
    if (value === ">" || value === "|" || value === ">-" || value === "|-") {
      const parts = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      value = parts.join(value.startsWith(">") ? " " : "\n");
    } else if (value.startsWith("'") && value.endsWith("'") && value.length > 1) {
      value = value.slice(1, -1).replace(/''/g, "'");
    } else if (value.startsWith('"') && value.endsWith('"') && value.length > 1) {
      try { value = JSON.parse(value); } catch { value = value.slice(1, -1); }
    }
    // A nested key doesn't replace a top-level one of the same name.
    if (!(key in out) || !/^\s/.test(lines[i])) out[key] = value;
  }
  return out;
}

const config = configDir();
const settingsPaths = {
  managed: platform() === "darwin" ? "/Library/Application Support/ClaudeCode/managed-settings.json" : "/etc/claude-code/managed-settings.json",
  user: join(config, "settings.json"),
  project: join(top ?? folder, ".claude", "settings.json"),
  local: join(top ?? folder, ".claude", "settings.local.json"),
};
const settingsData = Object.fromEntries(Object.entries(settingsPaths).map(([k, p]) => [k, json(p) ?? {}]));
// A setting as Claude reads it: managed, then local, then project, then user (the first one set wins).
const setting = (key, sources = ["managed", "local", "project", "user"]) =>
  sources.map((s) => settingsData[s][key]).find((v) => v !== undefined);

// Which of these paths in the checkout git ignores: they reach only you, the rest everyone with the repo.
// A tracked file is never ignored, even under an ignore rule (no --no-index).
const ignoredCache = new Map();
function ignoredIn(paths) {
  const ask = [...new Set(paths.filter((p) => top && inside(p, top) && !ignoredCache.has(p)))];
  if (ask.length) {
    const r = run("git", ["-C", top, "check-ignore", "--stdin", "-z"], { input: ask.join("\0") + "\0" });
    const ignored = new Set(r.stdout.split("\0").filter(Boolean).map((p) => resolve(top, p)));
    for (const p of ask) ignoredCache.set(p, ignored.has(p));
  }
}
// The blast radius of a file in the project (top, or the folder outside git) or above it.
function projectGroup(path) {
  if (!top) return inside(path, folder) ? "mine" : "parent";
  if (!inside(path, top)) return "parent";
  ignoredIn([path]);
  return ignoredCache.get(path) ? "mine" : "shared";
}

const files = [];
const seen = new Set();
// One row: kept if the file exists (or can be made: create), once per real file.
function add(group, kind, path, { load = "start", note = null, create = false } = {}) {
  const s = stat(path);
  if (!s?.isFile() && !create) return null;
  const r = s ? real(path) : path;
  if (seen.has(r)) return null;
  seen.add(r);
  const text = s ? read(path) : null;
  const entry = { group, kind, path, real: r, exists: Boolean(s), bytes: s?.size ?? 0, lines: text ? text.split("\n").length : 0,
    mtime: s?.mtimeMs ?? null, load, note, lang: path.endsWith(".json") ? "json" : path.endsWith(".md") ? "markdown" : "text" };
  files.push(entry);
  return entry;
}

// @path imports in an instruction file (outside code), resolved from its folder; up to 5 levels deep.
function addImports(entry, depth = 1) {
  if (!entry?.exists || depth > 5) return;
  const text = (read(entry.path) ?? "").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  for (const m of text.matchAll(/(?:^|\s)@((?:~\/|\.{1,2}\/|\/)?[^\s`'"()<>]+)/g)) {
    const ref = m[1].replace(/[.,;:]+$/, "");
    const path = ref.startsWith("~/") ? join(HOME, ref.slice(2)) : resolve(dirname(entry.real), ref);
    const child = add(entry.group, "Import", path, { load: entry.load, note: `imported by ${tilde(entry.path)}` });
    addImports(child, depth + 1);
  }
}

// A rule with `paths:` loads only when Claude works on matching files.
const ruleLoad = (path, load) => (frontmatter(read(path)).paths !== undefined ? "demand" : load);

// Managed (policy) instructions.
const managedDir = dirname(settingsPaths.managed);
addImports(add("managed", "CLAUDE.md", join(managedDir, "CLAUDE.md")));
add("managed", "Settings", settingsPaths.managed, { load: "config" });

// The user's: every project.
addImports(add("user", "CLAUDE.md", join(config, "CLAUDE.md"), { create: true }));
for (const p of markdownUnder(join(config, "rules"))) addImports(add("user", "Rule", p, { load: ruleLoad(p, "start") }));

// Instruction files from the root down to the folder: parent folders, then the project.
const dirs = [];
for (let d = folder; ; d = dirname(d)) {
  dirs.unshift(d);
  if (dirname(d) === d) break;
}
const projectRoot = top ?? folder;
const candidates = [];
for (const d of dirs) {
  candidates.push(join(d, "CLAUDE.md"), join(d, ".claude", "CLAUDE.md"), join(d, "CLAUDE.local.md"), join(d, "AGENTS.md"), join(d, ".claude", "AGENTS.md"));
}
ignoredIn([...candidates, join(projectRoot, "CLAUDE.md")]);
for (const d of dirs) {
  const atRoot = d === projectRoot;
  for (const [kind, path] of [["CLAUDE.md", join(d, "CLAUDE.md")], ["CLAUDE.md", join(d, ".claude", "CLAUDE.md")],
    ["CLAUDE.local.md", join(d, "CLAUDE.local.md")], ["AGENTS.md", join(d, "AGENTS.md")], ["AGENTS.md", join(d, ".claude", "AGENTS.md")]]) {
    // The project's own CLAUDE.md is listed while missing, so it can be made here.
    const create = atRoot && path === join(d, "CLAUDE.md");
    // Claude Code's AGENTS.md mode decides when one loads; a session here without a CLAUDE.md didn't load it
    // at start, so it isn't counted there.
    const agents = kind === "AGENTS.md";
    const note = agents ? "may load, per Claude Code's AGENTS.md mode; not counted at start" : null;
    addImports(add(projectGroup(path), kind, path, { create, note, load: agents ? "demand" : "start" }));
  }
  const rules = markdownUnder(join(d, ".claude", "rules"));
  ignoredIn(rules);
  for (const p of rules) addImports(add(projectGroup(p), "Rule", p, { load: ruleLoad(p, "start") }));
}

// Nested instruction files below the folder: loaded when Claude works there.
if (top) {
  const r = run("git", ["-C", top, "ls-files", "-z", "-co", "--exclude-standard", "--",
    ":(glob)**/CLAUDE.md", ":(glob)**/CLAUDE.local.md", ":(glob)**/AGENTS.md"]);
  const nested = r.stdout.split("\0").filter(Boolean).map((p) => resolve(top, p))
    .filter((p) => inside(dirname(p), folder) && dirname(p) !== folder && !dirname(p).endsWith(`${sep}.claude`)).slice(0, 300);
  ignoredIn(nested);
  for (const p of nested) {
    addImports(add(projectGroup(p), `Nested ${basename(p)}`, p, { load: "demand", note: `when Claude works in ${relative(folder, dirname(p))}/` }));
  }
}

// The project's memory: only you, every checkout of the repo.
const sanitize = (path) => path.replace(/[^a-zA-Z0-9]/g, "-");
const customMemory = setting("autoMemoryDirectory", ["managed", "local", "user"]);
const memoryDir = typeof customMemory === "string" && customMemory
  ? resolve(customMemory.replace(/^~(?=\/|$)/, HOME))
  : join(config, "projects", sanitize(main ?? folder), "memory");
const indexPath = join(memoryDir, "MEMORY.md");
add("mine", "Memory index", indexPath, { note: "its first 200 lines (25 KB) load at start" });

// Settings and MCP servers: not prompt text, but they change the session (hooks, output style, plugins…).
add("user", "Settings", settingsPaths.user, { load: "config" });
ignoredIn([settingsPaths.project, settingsPaths.local, join(projectRoot, ".mcp.json")]);
add(projectGroup(settingsPaths.project), "Settings", settingsPaths.project, { load: "config" });
add(projectGroup(settingsPaths.local), "Settings", settingsPaths.local, { load: "config" });
add(projectGroup(join(projectRoot, ".mcp.json")), "MCP servers", join(projectRoot, ".mcp.json"), { load: "config", note: "servers' instructions and tools load at start" });

// The output style the settings pick, when it's a file (built-in styles have none).
const style = setting("outputStyle");
if (typeof style === "string") {
  for (const [group, dir] of [["project", join(projectRoot, ".claude", "output-styles")], ["user", join(config, "output-styles")]]) {
    const hit = markdownUnder(dir).find((p) => (frontmatter(read(p)).name || basename(p, ".md")) === style);
    if (hit) {
      add(group === "user" ? "user" : projectGroup(hit), "Output style", hit, { note: `outputStyle "${style}"` });
      break;
    }
  }
}

// Subagents and custom commands: their names and descriptions are listed to Claude.
for (const [kind, sub] of [["Agent", "agents"], ["Command", "commands"]]) {
  for (const p of markdownUnder(join(config, sub))) add("user", kind, p, { load: "demand" });
  const project = markdownUnder(join(projectRoot, ".claude", sub));
  ignoredIn(project);
  for (const p of project) add(projectGroup(p), kind, p, { load: "demand" });
}

// Memories.
const index = read(indexPath) ?? "";
let memoryFiles = [];
try { memoryFiles = readdirSync(memoryDir).filter((f) => f.endsWith(".md") && f !== "MEMORY.md").sort(); } catch {}
const memories = memoryFiles.map((file) => {
  const path = join(memoryDir, file);
  const fm = frontmatter(read(path));
  const s = stat(path);
  return { file, path, real: real(path), name: fm.name || basename(file, ".md"), description: fm.description || "",
    type: fm.type || "other", bytes: s?.size ?? 0, mtime: s?.mtimeMs ?? null,
    indexed: index.includes(`(${file})`) || index.includes(`](${file}`) };
});

// The skill listing Claude got at the start of the latest session here (this checkout's transcripts, else the
// main checkout's): { at, session, chars, entries: { name: its "- name: description" text } }, or null.
function lastListing() {
  for (const dir of [...new Set([projectRoot, main].filter(Boolean))].map((p) => join(config, "projects", sanitize(p)))) {
    let transcripts = [];
    try { transcripts = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)); } catch {}
    transcripts.sort((a, b) => (stat(b)?.mtimeMs ?? 0) - (stat(a)?.mtimeMs ?? 0));
    for (const file of transcripts.slice(0, 10)) {
      const lines = run("rg", ["--no-filename", "-M", "4000000", '"type":"skill_listing"', file]).stdout.split("\n");
      for (const line of lines.reverse()) {
        let d;
        try { d = JSON.parse(line); } catch { continue; }
        const a = d.attachment;
        if (d.type !== "attachment" || a?.type !== "skill_listing" || !a.isInitial || !Array.isArray(a.names)) continue;
        // One "- name…" entry per name, in order; a description can run over several lines.
        const starts = [];
        let from = 0;
        for (const name of a.names) {
          const at = a.content.startsWith(`- ${name}`) && from === 0 ? 0 : a.content.indexOf(`\n- ${name}`, from);
          if (at < 0) break;
          starts.push([name, at === 0 ? 0 : at + 1]);
          from = at + 1;
        }
        const entries = Object.fromEntries(starts.map(([name, at], i) => [name, a.content.slice(at, starts[i + 1]?.[1] ?? a.content.length).trimEnd()]));
        return { at: Date.parse(d.timestamp), session: d.sessionId, chars: a.content.length, entries };
      }
    }
  }
  return null;
}
const listing = lastListing();

// Skills. An installed plugin that isn't on still lists its skills, with pluginOff: the settings file that turns it
// off, or "unset" when no settings file names it. Likewise claude.ai's skills with syncOff, when syncClaudeAiSkills
// is false (only false counts; read from managed, user and local settings, not project settings).
const skills = [];
const syncOff = ["managed", "local", "user"].find((s) => settingsData[s].syncClaudeAiSkills === false) ?? null;
function addSkills(dir, { group, scope, source, prefix = "", plugin = null, pluginOff = null, syncOff = null }) {
  let entries;
  try { entries = readdirSync(dir).sort(); } catch { return; }
  const found = entries.map((e) => join(dir, e, "SKILL.md")).filter((p) => stat(p)?.isFile());
  if (!group) ignoredIn(found);
  for (const path of found) {
    const fm = frontmatter(read(path));
    const bare = fm.name || basename(dirname(path));
    const name = prefix + bare;
    skills.push({ name, bare, description: fm.description || "", scope, source, plugin, pluginOff, syncOff, path, real: real(path),
      group: group ?? projectGroup(path), bytes: stat(path)?.size ?? 0, listed: listing?.entries[name] ?? null,
      userInvocable: fm["user-invocable"] !== "false", modelInvocable: fm["disable-model-invocation"] !== "true" });
  }
}
addSkills(join(config, "skills"), { group: "user", scope: "user", source: "user" });
let synced = [];
try { synced = readdirSync(join(config, "skills", "synced")).filter((d) => !d.startsWith(".")); } catch {}
for (const d of synced) {
  addSkills(join(config, "skills", "synced", d), { group: "user", scope: "claude.ai", source: "claude.ai", prefix: "anthropic-skills:", syncOff });
}
addSkills(join(projectRoot, ".claude", "skills"), { scope: "project", source: "project" });
// Plugins installed for you (user), for this repo (project, its settings) or for you in this repo (local).
const installed = json(join(config, "plugins", "installed_plugins.json"))?.plugins ?? {};
const projects = new Set([folder, top, main].filter(Boolean));
for (const [key, entries] of Object.entries(installed)) {
  // On only when the settings file that decides says true, as Claude Code takes it (`claude plugin list`): installing
  // writes true, and an installed plugin with no entry, or a list of versions, is off.
  const decides = ["managed", "local", "project", "user"].find((s) => settingsData[s].enabledPlugins?.[key] !== undefined);
  const pluginOff = !decides ? "unset" : settingsData[decides].enabledPlugins[key] === true ? null : decides;
  const name = key.split("@")[0];
  for (const e of entries ?? []) {
    if (e.scope !== "user" && !projects.has(e.projectPath)) continue;
    const group = e.scope === "user" ? "user" : e.scope === "local" ? "mine" : "shared";
    addSkills(join(e.installPath, "skills"), { group, scope: `plugin · ${e.scope}`, source: key, prefix: `${name}:`, plugin: key, pluginOff });
  }
}
// Skills with no file here: built into Claude Code (in the last session's listing), or only named by a
// skillOverrides entry (a built-in skill turned off, or one from elsewhere).
const known = new Set(skills.flatMap((s) => [s.name, s.bare]));
const noFile = (name, { source, group, listed = null, description, syncOff = null }) => {
  known.add(name);
  skills.push({ name, bare: name, description, scope: source, source, plugin: null, pluginOff: null, syncOff, path: null,
    real: null, group, bytes: 0, listed, userInvocable: true, modelInvocable: true });
};
// A listed claude.ai skill (anthropic-skills:…) with no file is still claude.ai's: sync turned off moves them to
// skills/.trash at Claude Code's next start, and they come back with sync.
for (const [name, text] of Object.entries(listing?.entries ?? {})) {
  if (known.has(name)) continue;
  const description = text.replace(/^- [^:]*:\s*/, "").split("\n")[0];
  if (name.startsWith("anthropic-skills:")) noFile(name, { source: "claude.ai", group: "user", listed: text, description, syncOff });
  else noFile(name, { source: "built in", group: "user", listed: text, description });
}
// Under the blast radius of the settings file that names it.
for (const s of ["managed", "local", "project", "user"]) {
  const group = s === "managed" || s === "user" ? s : projectGroup(settingsPaths[s]);
  for (const name of Object.keys(settingsData[s].skillOverrides ?? {}).sort()) {
    if (!known.has(name)) {
      noFile(name, { source: "settings only", group,
        description: `Named only in ${tilde(settingsPaths[s])}: built into Claude Code, or a skill from elsewhere` });
    }
  }
}

const settings = Object.fromEntries(Object.entries(settingsPaths).map(([k, p]) => [k, {
  // real: where a symlinked settings file (a dotfiles link) really is: writes go there, so the link stays.
  path: p, real: real(p), exists: Boolean(stat(p)), overrides: settingsData[k].skillOverrides ?? {},
  plugins: settingsData[k].enabledPlugins ?? {}, sync: settingsData[k].syncClaudeAiSkills ?? null,
  group: k === "managed" ? "managed" : k === "user" ? "user" : projectGroup(p) }]));

process.stdout.write(JSON.stringify({ folder, top, main, config, memoryDir, files, memories, skills, settings,
  listing: listing && { at: listing.at, session: listing.session, chars: listing.chars, count: Object.keys(listing.entries).length } }));
