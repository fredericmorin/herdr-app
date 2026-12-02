// The skills column of our prompt dialogs (claude-new's first message, issue-board's description): the
// Claude Code skills a session there can run, with a fuzzy search field on top. Clicking one, or Enter in
// the search (its first match), adds "/<name> " at the prompt's cursor. A mod can't import another's
// files, so each of those mods has this same file. Change claude-new's, then copy it over the other:
//   cp mods/claude-new/skills.js mods/issue-board/
//
// The skills are this computer's: <config dir>/skills/*/SKILL.md (projects.json's board.claudeConfig for
// the folder's repo, via claude-new/config-dir.mjs, else ~/.claude: what claude.sh starts Claude with) and
// <repo>/.claude/skills/*/SKILL.md. Plugin and built-in skills aren't listed.
//
// Use: new Skills(cx, dialog, into) in init, after dialog.text(into, …) for the prompt field; then
// load(folder, on, cx); draw render(t) beside the fields (its height follows theirs).
import { div } from "gpui-kit";
import { v_flex, InputState } from "gpui-base";
import { exec, home, appHome, readTextFile } from "herdr";
import * as fs from "fs/promises";

const WIDTH = 200;

// A one-line field of a SKILL.md's frontmatter, without quotes; undefined when absent.
function frontmatter(text, key) {
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
  const line = front.split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
  return line?.slice(key.length + 1).trim().replace(/^["']|["']$/g, "");
}

// The names of the skills in dir (one folder each, with a SKILL.md); none when dir is missing.
async function skillsIn(dir) {
  let entries;
  try { entries = await fs.readdir(dir); } catch { return []; }
  const names = [];
  for (const entry of entries) {
    let text = null;
    try { text = await readTextFile(`${dir}/${entry}/SKILL.md`); } catch {}
    if (!text || frontmatter(text, "user-invocable") === "false") continue;
    names.push(frontmatter(text, "name") || entry);
  }
  return names;
}

// The names matching query, best first: those containing it, by where it starts; then those with its
// letters in order, by how many letters lie between them. Case and spaces don't count.
export function match(names, query) {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return names;
  const scored = [];
  for (const name of names) {
    const n = name.toLowerCase();
    const at = n.indexOf(q);
    if (at >= 0) {
      scored.push([at, name]);
      continue;
    }
    let last = -1;
    let gaps = 0;
    let found = true;
    for (const ch of q) {
      const i = n.indexOf(ch, last + 1);
      if (i < 0) { found = false; break; }
      gaps += i - last - 1;
      last = i;
    }
    if (found) scored.push([1000 + gaps, name]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).map((s) => s[1]);
}

export class Skills {
  // into: the dialog's multi-line prompt field, by name. changed(cx): runs after a skill is added to it.
  constructor(cx, dialog, into, { changed } = {}) {
    this.dialog = dialog;
    this.into = into;
    this.changed = changed;
    this.names = null; // null while reading
    this.empty = "";   // why there are none: an error, or another machine
    this.search = InputState.new({ placeholder: "Search skills" });
    // Enter reaches this twice (see dialog.js): adding clears the search, so the second does nothing.
    dialog.text("skills", this.search, { enter: (cx) => {
      const first = match(this.names ?? [], this.search.value())[0];
      if (this.search.value().trim() && first) this.add(first, cx);
    } });
    this.search.on("change", (_e, cx) => cx.notify());
  }

  // The skills a session in folder can run; on: the space's machine (another one's aren't listed).
  load(folder, on, cx) {
    if (on) {
      this.names = [];
      this.empty = "Skills on other machines aren't listed.";
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const dirs = [];
        let config = null;
        if (folder) {
          const r = await exec("node", [`${appHome()}/mods/claude-new/config-dir.mjs`, folder]);
          if (r.code !== 0) throw new Error(r.stderr.trim() || `config-dir.mjs exited ${r.code}`);
          config = r.stdout.trim() || null;
          // Outside git, or a folder that's gone (exec rejects): no project skills, the personal ones still count.
          let top = null;
          try { top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder }); } catch {}
          if (top?.code === 0 && top.stdout.trim()) dirs.push(`${top.stdout.trim()}/.claude/skills`);
        }
        dirs.unshift(`${config ?? `${home()}/.claude`}/skills`);
        const all = new Set();
        for (const dir of dirs) for (const name of await skillsIn(dir)) all.add(name);
        this.names = [...all].sort((a, b) => a.localeCompare(b));
        if (!this.names.length) this.empty = "No skills found.";
      } catch (error) {
        this.names = [];
        this.empty = `Couldn't read the skills: ${error?.message ?? error}`;
      }
      cx.notify();
    });
  }

  // "/<name> " at the prompt's cursor (or over its selection), then the keyboard back to the prompt.
  add(name, cx) {
    const state = this.dialog.fields[this.into].state;
    const value = state.value();
    const { start, end } = state.selected_range(); // UTF-16 offsets, as JS string indices are
    const before = value.slice(0, start);
    const after = value.slice(end);
    const text = `${before && !/\s$/.test(before) ? " " : ""}/${name}${/^\s/.test(after) ? "" : " "}`;
    state.set_value(before + text + after);
    const at = before.length + text.length;
    state.set_selected_range({ start: at, end: at });
    this.search.set_value("");
    this.dialog.focusAt(this.into, cx);
    this.changed?.(cx);
  }

  render(t) {
    const query = this.search.value().trim();
    const shown = match(this.names ?? [], query);
    const line = this.names === null ? "Reading skills…" : !this.names.length ? this.empty : !shown.length ? "No match." : null;
    // Absolute inside: the list scrolls in the height the fields beside it take, never adding to it.
    return div().w(WIDTH).flex_shrink_0().relative()
      .child(v_flex().absolute().inset_0().gap(6)
        .child(this.dialog.field(t, "skills"))
        .child(v_flex().id("skills-list").flex_1().min_h(0).overflow_y_scrollbar()
          .when(Boolean(line), (el) => el.child(div().px(8).py(4).text_size(11).text_color(t.dim).child(line)))
          .children(shown.map((name, i) => div().id(`skill-${name}`).px(8).py(3).rounded(6).truncate()
            .text_size(12.5).cursor_pointer().when(Boolean(query) && i === 0, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.add(name, cx)).child(`/${name}`)))));
  }
}
