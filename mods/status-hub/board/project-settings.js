// projects.json's settings for a repo, through its layers: the project's own, else its profile's
// ("profile": "work" picks "profiles": { "work": { … } }), else the top level's (Defaults), else BUILT_IN.
// Each setting comes from the nearest layer that sets it; "board" is taken whole from one layer.
// Pure, no imports: Herdr's mods and Node (config-dir.mjs, linear-mcp.mjs) both load it.
// The same file in mods/claude-new (this one, the master), mods/status-hub/board, mods/inbox,
// mods/patcher/files/frame/settings and, as mods/worktree/project-settings.js, in
// mods/patcher/patches/project-worktree-settings.patch (a mod can't import another mod's files).
// After a change, from the app home:
//   for d in status-hub/board inbox patcher/files/frame/settings; do cp mods/claude-new/project-settings.js mods/$d/; done
// then rebuild that patch's new-file hunk (mods/patcher/patches/project-worktree-settings.md).

// A profile's name: it names files too (.linear-mcp.<profile>.json).
export const PROFILE_NAME = /^[a-z0-9][a-z0-9-]*$/;

// Every setting, by path, and what it is when no layer sets it. null: nothing here; the reader has
// its own fallback (Herdr's worktree root, $CLAUDE_CONFIG_DIR, gh's active account) or none.
export const BUILT_IN = {
  "worktrees.directory": null,
  "worktrees.setup": null,
  "worktrees.deleteBranch": false,
  "board_start.worktree": true,
  "board_start.plan": true,
  "new_session.worktree": true,
  "new_session.plan": false,
  "claude.configDir": null,
  "git.email": null,
  "github.account": null,
  "vikunja.url": null,
  "board": null,
  "inbox.gitlab": false,
  "inbox.github": false,
  "inbox.linear": false,
};
// Set by a project only: its value names one repo's folders.
export const PROJECT_ONLY = ["worktrees.directory"];

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

// projects.json allows // and /* */ comments: blank them outside strings, keeping line numbers for errors.
export const uncomment = (text) =>
  text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith('"') ? m : m.replace(/[^\n]/g, " ")));

// A configured path with ~ as home, / separators and no trailing /.
export const absolute = (path, home) => {
  let p = path.replace(/\\/g, "/");
  if (p === "~" || p.startsWith("~/")) p = home.replace(/\\/g, "/").replace(/\/$/, "") + p.slice(1);
  return p.replace(/\/+$/, "");
};

// The token file of Linear's sign-in for a profile, in the app home: one per profile.
export const linearTokenFile = (profile) => (profile ? `.linear-mcp.${profile}.json` : ".linear-mcp.json");

// projects.json's text (null when missing) as an object. Throws "projects.json: …".
export function parseProjects(raw) {
  const text = uncomment(raw ?? "");
  if (!text.trim()) return {};
  let file;
  try { file = JSON.parse(text); } catch (e) { throw new Error(`projects.json: ${e.message}`); }
  if (!isObject(file)) throw new Error("projects.json: it isn't a JSON object");
  for (const k of ["projects", "profiles"]) if (file[k] !== undefined && !isObject(file[k])) throw new Error(`projects.json: ${k} must be an object`);
  return file;
}

// The key projects.json gives the repo whose main checkout is `main` (a full path), else undefined.
export function projectKey(file, main, home) {
  return main ? Object.keys(file.projects ?? {}).find((k) => absolute(k, home) === main) : undefined;
}

// Why value can't be path's ("must be …"), or "" when it can.
export function check(path, value) {
  switch (path) {
    case "worktrees.setup":
      return typeof value === "string" ? "" : "must be a string";
    case "worktrees.directory":
      return typeof value === "string" && /^(~(\/|$)|\/|[A-Za-z]:[\\/])/.test(value.trim()) ? "" : "must be an absolute path or start with ~/";
    case "claude.configDir":
      return typeof value === "string" && value.trim() && !value.includes("\n") ? "" : "must be a folder path";
    case "git.email":
      return typeof value === "string" && /^[^\s@]+@[^\s@]+$/.test(value.trim()) ? "" : "must be an email address";
    case "github.account":
      return typeof value === "string" && /^[A-Za-z0-9-]+$/.test(value) ? "" : "must be a GitHub login";
    case "vikunja.url":
      return typeof value === "string" && /^https?:\/\/[^\s/]+\S*$/.test(value.trim()) ? "" : "must be an http(s) URL";
    case "board":
      return value === false || isObject(value) ? "" : 'must be false or one tracker: { "vikunja": … } or { "linear": … }';
    default:
      return typeof value === "boolean" ? "" : "must be true or false";
  }
}

// A checked value as readers take it: text settings trimmed, the Vikunja URL without a trailing /.
function normal(path, value) {
  if (path === "vikunja.url") return value.trim().replace(/\/+$/, "");
  if (path === "claude.configDir" || path === "git.email" || path === "worktrees.directory") return value.trim();
  return value;
}

// The layers of the repo projects.json keys as `key` (undefined: not listed), nearest first, each
// { kind: "project" | "profile" | "defaults", name, where, settings }. Without a key, `profile` starts
// the chain at that profile (Settings shows a profile's page that way). Throws "projects.json: …"
// on a profile that can't be used: then nothing about the repo is known.
export function layers(file, key, profile) {
  const out = [];
  let name = profile;
  let where = `profile ${profile}`;
  if (key !== undefined && file.projects?.[key] !== undefined) {
    const p = file.projects[key];
    if (!isObject(p)) throw new Error(`projects.json: ${key} must be an object`);
    out.push({ kind: "project", name: key, where: key, settings: p });
    name = p.profile;
    where = key;
    if (name !== undefined && (typeof name !== "string" || !PROFILE_NAME.test(name)))
      throw new Error(`projects.json: ${key}: profile must be a profile's name (a-z, 0-9 and -)`);
  }
  if (name !== undefined) {
    const settings = isObject(file.profiles) ? file.profiles[name] : undefined;
    if (settings === undefined) throw new Error(`projects.json: ${where}: profile "${name}" isn't in profiles`);
    if (!isObject(settings)) throw new Error(`projects.json: profile ${name} must be an object`);
    if (settings.profile !== undefined) throw new Error(`projects.json: profile ${name}: profile is set per project`);
    out.push({ kind: "profile", name, where: `profile ${name}`, settings });
  }
  if (file.profile !== undefined) throw new Error("projects.json: the top level: profile is set per project");
  out.push({ kind: "defaults", name: null, where: "the top level", settings: file });
  return out;
}

// Every setting through the layers: { values, from, errors }. values: nested, as projects.json writes
// them ({ worktrees: { setup }, board, … }). from[path]: the layer it came from, null for BUILT_IN.
// errors[path]: "projects.json: <where>: <path> must be …"; that setting is then BUILT_IN's.
export function merge(chain) {
  const values = {};
  const from = {};
  const errors = {};
  for (const [path, builtIn] of Object.entries(BUILT_IN)) {
    const [group, name] = path.split(".");
    let value = builtIn;
    from[path] = null;
    for (const layer of chain) {
      const g = layer.settings[group];
      if (g === undefined) continue;
      if (name !== undefined && !isObject(g)) {
        errors[path] = `projects.json: ${layer.where}: ${group} must be an object`;
        break;
      }
      const v = name === undefined ? g : g[name];
      if (v === undefined) continue;
      const why = layer.kind !== "project" && PROJECT_ONLY.includes(path) ? "is set per project" : check(path, v);
      if (why) errors[path] = `projects.json: ${layer.where}: ${path} ${why}`;
      else {
        value = normal(path, v);
        from[path] = layer;
      }
      break;
    }
    if (name === undefined) values[group] = value;
    else (values[group] ??= {})[name] = value;
  }
  return { values, from, errors };
}

// The repo's settings: { key, profile, values, from, errors } (profile: its name, null without one).
// Throws like layers().
export function resolve(file, key) {
  const chain = layers(file, key);
  return { key, profile: chain.find((l) => l.kind === "profile")?.name ?? null, ...merge(chain) };
}

// r.values, or throws the error of the first of paths that has one: a reader fails only on what it reads.
export function use(r, paths) {
  for (const p of paths) if (r.errors[p]) throw new Error(r.errors[p]);
  return r.values;
}
