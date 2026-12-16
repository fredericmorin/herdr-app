import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, checking, theme, window, notify, setBadge, nextCommand, layout, run, settings, readTextFile, watchFolder, agents } from "herdr";
import { parseProjects, resolve, use } from "./project-settings.js";

// Its block in my-main's sidebar (mods/patcher/patches/sidebar-inbox.patch): hidden while turned off.
const BLOCK = "inbox";
const REFRESH_MS = 120000;
// A GitLab row's host, which its Done goes to.
const hostOf = (url) => /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? "";
// Where rows come from: inbox.py's arguments for each (`args`: its fetch, from the settings;
// `done`: before the ids, for a row's Done), the key its last result is kept under, how long a
// fetch may take, and the glyph that marks its rows (in the brand's color; GitHub's mark is black,
// so it takes the text's). GitLab's first fetch reads every recent MR's discussions; later ones
// only the MRs that changed.
const SOURCES = {
  gitlab: { name: "GitLab", key: "inbox.data", timeout: 300000, icon: "mods/inbox/gitlab.svg", color: "#fc6d26",
    args: (c) => ["fetch", ...c.gitlab], done: (item) => ["done", hostOf(item.url)], doneTip: "Done (also on GitLab)" },
  github: { name: "GitHub", key: "inbox.github", timeout: 60000, icon: "mods/inbox/github.svg", color: null,
    args: (c) => ["github", ...c.github.flat()], done: (item) => ["github-done", item.account], doneTip: "Done (also on GitHub)" },
  linear: { name: "Linear", key: "inbox.linear", timeout: 60000, icon: "mods/inbox/linear.svg", color: "#5e6ad2",
    args: (c) => ["linear", ...c.linear], done: (item) => ["linear-read", item.account ?? "-"], doneTip: "Done (also read on Linear)" },
};
// What projects.json turns on (see setting()): none until it's read.
const NO_SOURCES = { gitlab: [], github: [], linear: [] };
const READ_KEY = "inbox.read";
const OLDER_KEY = "inbox.older-open";
const DRAFTS_KEY = "inbox.drafts-open";
const FOLDED_KEY = "inbox.folded";
const OLDER_MS = 14 * 24 * 60 * 60 * 1000;
const FORGET_MS = 15 * 24 * 60 * 60 * 1000;

const LABELS = {
  review_requested: "review requested",
  mentioned: "mentioned",
  directly_addressed: "mentioned",
  assigned: "assigned",
  review_submitted: "reviewed",
  build_failed: "pipeline failed",
  unmergeable: "can't merge",
  merge_train_removed: "left merge train",
  approval_required: "approval required",
  marked: "to-do",
};
const PLURALS = { comment: "comments", reply: "replies" };
// Why GitHub notified you (a notification's `reason`), as a row's second line says it.
const GITHUB_REASONS = {
  review_requested: "review requested",
  approval_requested: "approval requested",
  mention: "mentioned",
  team_mention: "team mentioned",
  assign: "assigned",
  author: "your thread",
  comment: "thread you're in",
  ci_activity: "CI",
  state_change: "state changed",
  subscribed: "watching",
  manual: "subscribed",
  security_alert: "security alert",
  invitation: "invited",
};

const label = (action) => LABELS[action] ?? action.replaceAll("_", " ");

// Everything on an item that can be new: its GitLab to-dos and the notes GitLab makes none for.
const activity = (item) => [
  ...item.todos.map((t) => ({ kind: label(t.action), who: t.who, at: Date.parse(t.at) })),
  ...item.events.map((e) => ({ kind: e.kind, who: e.who, at: Date.parse(e.at) })),
];

const lastAt = (item) => Math.max(0, ...activity(item).map((a) => a.at));

// Unread rows that count: drafts never do (no badge, header count or toast) until marked ready.
const counted = (item) => item.unread && !item.draft;

const sourceOf = (item) => item.source ?? "gitlab";

// Herdr's agents that wait on you, listed above the other rows: blocked (needs you) first, then
// done (finished while you weren't looking; idle once you look), newest first. Herdr toasts them
// itself, and their status is their read state: looking at one is what clears it.
const WAITING = new Set(["blocked", "done"]);
const waitingAgents = () =>
  agents()
    .filter((a) => WAITING.has(a.status))
    .sort((a, b) => (b.status === "blocked") - (a.status === "blocked") || (b.since ?? 0) - (a.since ?? 0));
const showAgent = (a) => run("pane.focus", { pane: a.pane });

// An agent's icon as the spaces rows draw it (`look` in mods/my-sheet-side/claude-icons.js, from
// the space-row-badges patch): in the theme's blocked color between two "!" while it needs you, in
// its done color once it finished unseen.
function agentIcon(a, t) {
  const glyph = svg(a.program.icon).size(12).flex_none().text_color(t[a.status]);
  if (a.status !== "blocked") return glyph;
  const mark = () => div().flex_none().text_size(11).font_bold().text_color(t.blocked).child("!");
  return h_flex().flex_none().gap(1).items_center().child(mark()).child(glyph).child(mark());
}

function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

function age(ms) {
  if (!ms) return "";
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function parse(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { error: (result.stderr || result.stdout || `exit ${result.code}`).trim() };
  }
}

export default class Inbox extends View {
  init(_props, cx) {
    // Per source (SOURCES): its last result, its last error, whether a fetch is running.
    this.data = Object.fromEntries(Object.entries(SOURCES).map(([source, { key }]) => [source, load(key, null)]));
    this.errors = {};
    this.loading = {};
    this.config = NO_SOURCES;
    // Read state: `seen[url]` is the newest activity you've seen there; anything before
    // `baseline` (the first run) counts as seen. `done[url]`: the row is hidden until
    // something newer happens there.
    this.read = load(READ_KEY, { baseline: Date.now(), seen: {}, done: {} });
    this.read.done ??= {};
    this.latest = null;
    this.badge = undefined;
    this.hovered = null;
    this.groupsOpen = { [OLDER_KEY]: load(OLDER_KEY, false), [DRAFTS_KEY]: load(DRAFTS_KEY, false) };
    this.sectionFolded = load(FOLDED_KEY, false) === true;
    // Unknown until projects.json is read: nothing is shown, fetched or badged before that.
    this.enabled = undefined;
    if (checking()) {
      this.enabled = true;
      return;
    }
    save(READ_KEY, this.read);
    this.script = `${appHome()}/mods/inbox/inbox.py`;
    cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible !== false) this.refresh(cx);
    });
    cx.spawn(async (cx) => {
      const projects = `${appHome()}/projects.json`;
      this.apply(await this.setting(), cx);
      for (;;) {
        const changed = await watchFolder(appHome());
        if (changed.length === 0 || changed.some((p) => p === projects || p === appHome())) {
          this.apply(await this.setting(), cx);
        }
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (!this.enabled) continue;
        if (command === "open") {
          const items = this.items();
          const item = items.find((i) => i.url === this.latest) ?? items.find(counted);
          if (item) await this.open(item, cx);
        } else if (command === "refresh") {
          this.refresh(cx);
        }
      }
    });
  }

  // Each project's "inbox": { "gitlab": true, "github": true, "linear": true } in projects.json, through
  // its layers (./project-settings.js: the project, its profile, the top level), adds that source for
  // its repo (key: the folder as written there); only repos listed under "projects" count. GitLab and
  // GitHub read only the projects its remotes point at, GitHub as the repo's github.account, else gh's
  // active one ("-"). Linear is one account per profile ("-" without one): each that a project turns
  // on is read. All off by default. A file or project that can't be read keeps the last settings.
  async setting() {
    try {
      const file = parseProjects(await readTextFile(`${appHome()}/projects.json`));
      const repos = Object.keys(file.projects ?? {}).map((key) => {
        const r = resolve(file, key);
        return { key, profile: r.profile, values: use(r, ["inbox.gitlab", "inbox.github", "inbox.linear", "github.account"]) };
      });
      const on = (name) => repos.filter((r) => r.values.inbox[name]);
      return {
        gitlab: on("gitlab").map((r) => r.key),
        github: on("github").map((r) => [r.key, r.values.github.account ?? "-"]),
        linear: [...new Set(on("linear").map((r) => r.profile ?? "-"))],
      };
    } catch {
      return this.config;
    }
  }

  // On while any project turns a source on. Off: its block hidden, no calls, no badge or toasts. Any
  // change: shown and fetched at once.
  apply(config, cx) {
    if (this.enabled !== undefined && JSON.stringify(config) === JSON.stringify(this.config)) return;
    this.config = config;
    const enabled = this.sources().length > 0;
    if (enabled !== this.enabled) run(enabled ? "layout.show" : "layout.hide", { id: BLOCK });
    this.enabled = enabled;
    this.syncBadge();
    if (enabled) this.refresh(cx);
    cx.notify();
  }

  // The sources asked and listed: those a project turns on.
  sources() {
    return Object.keys(SOURCES).filter((s) => this.config[s].length > 0);
  }

  // Another copy of this mod may have marked things read: always start from what's stored.
  reload() {
    this.read = load(READ_KEY, this.read);
    this.read.done ??= {};
  }

  fresh(item) {
    const seen = this.read.seen[item.url] ?? this.read.baseline;
    return activity(item).filter((a) => a.at > seen);
  }

  // The rows to show, unread first, then newest.
  items() {
    const waiting = (i) => (i.todos.length > 0 || i.open_threads > 0) && !(this.read.done[i.url] >= i.last);
    return this.sources()
      .flatMap((source) => this.data[source]?.items ?? [])
      .map((item) => ({ ...item, unread: this.fresh(item).length > 0, last: lastAt(item) }))
      .filter((i) => i.unread || waiting(i))
      .sort((a, b) => b.unread - a.unread || b.last - a.last);
  }

  summary(item) {
    // GitHub says why it notified you, not who: the reasons, newest first.
    if (sourceOf(item) === "github") {
      return [...new Set(item.todos.map((t) => GITHUB_REASONS[t.action] ?? t.action.replaceAll("_", " ")))].join(", ");
    }
    // Linear words each notification already ("Ana commented: …", "Assigned by Ana"): the newest one.
    if (sourceOf(item) === "linear") {
      if (item.todos.length === 0) return "";
      const more = item.todos.length - 1;
      return more ? `${item.todos[0].note} (+${more})` : item.todos[0].note;
    }
    const fresh = this.fresh(item);
    const parts = [];
    if (fresh.length > 0) {
      const counts = new Map();
      for (const a of fresh) counts.set(a.kind, (counts.get(a.kind) ?? 0) + 1);
      for (const [kind, n] of counts) parts.push(n === 1 ? kind : `${n} ${PLURALS[kind] ?? kind}`);
    } else {
      for (const kind of new Set(item.todos.map((t) => label(t.action)))) parts.push(kind);
      if (item.open_threads) parts.push(`${item.open_threads} open thread${item.open_threads > 1 ? "s" : ""}`);
    }
    const people = [...new Set((fresh.length > 0 ? fresh : item.todos).map((a) => a.who))].sort();
    return people.length ? `${parts.join(", ")} · ${people.slice(0, 2).join(", ")}` : parts.join(", ");
  }

  refresh(cx) {
    for (const source of this.sources()) this.fetch(source, cx);
  }

  // Each source fetches on its own: a slow or failing one doesn't hold up or wipe the other's rows.
  fetch(source, cx) {
    if (this.loading[source] || !this.script || !this.enabled) return;
    const { key, timeout } = SOURCES[source];
    const args = SOURCES[source].args(this.config);
    this.loading[source] = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = parse(await exec("python3", ["-B", this.script, ...args], { timeout }));
        if (out.error) throw new Error(out.error);
        this.reload();
        if (this.enabled && this.sources().includes(source)) this.announce(source, out);
        this.data[source] = out;
        this.forget();
        this.errors[source] = null;
        save(key, out);
        save(READ_KEY, this.read);
      } catch (e) {
        this.errors[source] = String(e?.message ?? e).split("\n")[0];
      }
      this.loading[source] = false;
      this.syncBadge();
      cx.notify();
      // projects.json changed while it ran: ask again for what it says now.
      if (this.sources().includes(source) && JSON.stringify(SOURCES[source].args(this.config)) !== JSON.stringify(args)) {
        this.fetch(source, cx);
      }
    });
  }

  // Toasts for rows that just turned unread. A source's first fetch only sets the scene.
  announce(source, next) {
    if (!this.data[source]) return;
    const before = new Set(this.items().filter(counted).map((i) => i.url));
    const fresh = next.items
      .filter((i) => !i.draft && this.fresh(i).length > 0 && !before.has(i.url))
      .sort((a, b) => lastAt(b) - lastAt(a));
    if (fresh.length === 0) return;
    this.latest = fresh[0].url;
    // A toast's action can't say which row it's for, so several new rows share one toast.
    const action = { name: "inbox.open" };
    if (fresh.length === 1) {
      const item = fresh[0];
      notify({ title: `${item.ref} ${item.title}`, body: this.summary(item), level: "info", action });
    } else {
      notify({ title: `${fresh.length} new in Inbox`, body: fresh.map((i) => i.ref).join(", "), level: "info", action });
    }
  }

  // Drops read and done marks for rows long gone, so the maps don't grow forever.
  forget() {
    const present = new Set(Object.values(this.data).flatMap((d) => d?.items ?? []).map((i) => i.url));
    for (const marks of [this.read.seen, this.read.done]) {
      for (const [url, at] of Object.entries(marks)) {
        if (!present.has(url) && Date.now() - at > FORGET_MS) delete marks[url];
      }
    }
  }

  markSeen(items, cx) {
    this.reload();
    for (const item of items) this.read.seen[item.url] = lastAt(item) || Date.now();
    if (items.some((i) => i.url === this.latest)) this.latest = null;
    save(READ_KEY, this.read);
    this.syncBadge();
    cx.notify();
  }

  async open(item, cx) {
    await exec("open", [item.url]);
    this.markSeen([item], cx);
  }

  // Read, hidden until something new happens there, and its to-dos done on GitLab (its
  // notifications done on GitHub, read on Linear).
  async markDone(item, cx) {
    this.markSeen([item], cx);
    this.read.done[item.url] = this.read.seen[item.url];
    save(READ_KEY, this.read);
    cx.notify();
    const ids = item.todos.map((t) => String(t.id));
    if (ids.length === 0) return;
    const source = sourceOf(item);
    const { done, key } = SOURCES[source];
    const data = this.data[source];
    const stored = data?.items.find((i) => i.url === item.url);
    if (stored) stored.todos = [];
    save(key, data);
    cx.notify();
    try {
      const out = parse(await exec("python3", ["-B", this.script, ...done(item), ...ids], { timeout: 30000 }));
      if (out.error) throw new Error(out.error);
    } catch (e) {
      if (stored) stored.todos = item.todos;
      save(key, data);
      this.reload();
      delete this.read.done[item.url];
      save(READ_KEY, this.read);
      this.errors[source] = String(e?.message ?? e).split("\n")[0];
      cx.notify();
    }
  }

  syncBadge() {
    const count = this.enabled ? this.items().filter(counted).length + waitingAgents().length : 0;
    const text = count ? String(count) : null;
    if (text === this.badge) return;
    this.badge = text;
    setBadge(text);
  }

  row(t, item) {
    const strong = item.unread;
    const { icon, color } = SOURCES[sourceOf(item)];
    return v_flex()
      .id(`inbox-${item.url}`)
      .px(8)
      .py(5)
      .gap(1)
      .rounded(6)
      .hover((s) => s.bg(t.hover))
      .tooltip(`${item.project} ${item.ref}\n${item.title}`)
      .on_hover((on, cx) => {
        if (on) this.hovered = item.url;
        else if (this.hovered === item.url) this.hovered = null;
        cx.notify();
      })
      .on_click((_e, cx) => cx.spawn(async (cx) => this.open(item, cx)))
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(
            div()
              .size(7)
              .flex_none()
              .rounded(4)
              .when(strong, (el) => el.bg(t.accent))
              .when(!strong, (el) => el.border(1).border_color(t.dim)),
          )
          .child(svg(icon).size(12).flex_none().text_color(color ?? t.muted))
          .child(div().flex_none().text_size(11.5).text_color(strong ? t.muted : t.dim).child(item.ref))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12.5)
              .when(strong, (el) => el.font_semibold())
              .text_color(strong ? t.foreground : t.muted)
              .child(item.title),
          )
          .when(this.hovered === item.url, (el) => el.child(this.doneButton(t, item))),
      )
      .child(
        h_flex()
          .pl(13)
          .gap(6)
          .text_size(11)
          .text_color(t.muted)
          .child(div().flex_1().min_w(0).truncate().child(this.summary(item)))
          .child(div().flex_none().child(age(item.last))),
      );
  }

  // An agent's row: its name as the Agents list picks it (the pane's, a named tab's, else what the
  // program titled its terminal), after its space unless that's the same name (a worktree space's
  // agent); a click shows it.
  agentRow(t, a) {
    const named = a.pane_name || (/^\d+$/.test(a.tab_name) ? "" : a.tab_name);
    const title = named || a.title.replace(/^[^\p{L}\p{N}]+/u, "") || a.program.name;
    return v_flex()
      .id(`inbox-agent-${a.address}`)
      .px(8)
      .py(5)
      .gap(1)
      .rounded(6)
      .hover((s) => s.bg(t.hover))
      .tooltip(`${a.space_name} · ${a.tab_name}\n${a.title}`)
      .on_click(() => showAgent(a))
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().size(7).flex_none().rounded(4).bg(t[a.status]))
          .when(Boolean(a.program.icon), (el) => el.child(agentIcon(a, t)))
          .when(title !== a.space_name, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.muted).child(a.space_name)))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(title)),
      );
  }

  doneButton(t, item) {
    const stop = (_e, cx) => cx.stop_propagation();
    return div()
      .id(`inbox-done-${item.url}`)
      .flex_none()
      .size(18)
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(item.todos.length === 0 ? "Done" : SOURCES[sourceOf(item)].doneTip)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        cx.spawn(async (cx) => this.markDone(item, cx));
      })
      .child(svg("mods/inbox/check.svg").size(13));
  }

  // A group's title row at the end of the list; clicking it opens or folds the group, and `key`
  // remembers which.
  groupHeader(t, key, label) {
    const open = this.groupsOpen[key];
    return h_flex()
      .id(`inbox-group-${key}`)
      .px(8)
      .pt(8)
      .pb(4)
      .gap(5)
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => {
        this.groupsOpen[key] = !open;
        save(key, !open);
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/${open ? "chevron-down" : "chevron-right"}.svg`).size(12))
      .child(label);
  }

  rail(t, items, waiting, count) {
    return v_flex()
      .id("inbox-rail")
      .size_full()
      .bg(t.chrome)
      .items_center()
      .pt(12)
      .gap(4)
      .tooltip(count ? `Inbox: ${count} unread` : "Inbox")
      .on_click((_e, cx) => {
        const item = items.find(counted);
        if (waiting.length > 0) showAgent(waiting[0]);
        else if (item) cx.spawn(async (cx) => this.open(item, cx));
        else this.refresh(cx);
      })
      .child(svg("mods/inbox/inbox.svg").size(16).text_color(count ? t.foreground : t.dim))
      .when(count > 0, (el) =>
        el.child(
          div()
            .px(5)
            .h(16)
            .rounded(8)
            .bg(t.accent)
            .text_color(t.accent_foreground)
            .text_size(10.5)
            .font_bold()
            .flex()
            .items_center()
            .child(String(count)),
        ),
      );
  }

  rows(t, items) {
    const isOlder = (i) => !i.unread && Date.now() - i.last > OLDER_MS;
    const ready = items.filter((i) => !i.draft);
    const rows = ready.filter((i) => !isOlder(i)).map((item) => this.row(t, item));
    // Foldable groups last: read rows quiet for two weeks, then every draft.
    const groups = [
      [OLDER_KEY, "Older", ready.filter(isOlder)],
      [DRAFTS_KEY, "Drafts", items.filter((i) => i.draft)],
    ];
    for (const [key, title, group] of groups) {
      if (group.length === 0) continue;
      rows.push(this.groupHeader(t, key, `${title} (${group.length})`));
      if (this.groupsOpen[key]) rows.push(...group.map((item) => this.row(t, item)));
    }
    return rows;
  }

  // Folds the list away, as the Spaces and Agents lists do (patch collapsible-sidebar-sections):
  // its block shrinks to the header.
  foldSection(cx) {
    this.sectionFolded = !this.sectionFolded;
    save(FOLDED_KEY, this.sectionFolded);
    cx.notify();
  }

  // Sizes the block to the fold: the header's height while folded, the size it had before once
  // unfolded. Checked on every draw: the layout comes back unfolded at start and when it reloads.
  // The rail shows the inbox, folded or not. Returns whether the list is folded away.
  syncSection(collapsed) {
    // The header's height: 6 above the 30 px heading, as the sidebar's Agents list (my-sheet-side).
    const head = 36;
    const fold = this.sectionFolded && !collapsed;
    const node = find(layout(), BLOCK);
    if (!node) return fold;
    if (fold && node.size?.px !== head) {
      this.sectionSize = node.size;
      run("layout.resize", { id: BLOCK, px: head });
    } else if (!fold && this.sectionShrunk) {
      run("layout.resize", { id: BLOCK, ...(this.sectionSize ?? { weight: 1 }) });
    }
    this.sectionShrunk = fold;
    return fold;
  }

  // The line at this list's edge, dragged here instead of by Herdr (`sidebar-lists` isn't resizable):
  // Herdr resizes the two blocks that touch, and a folded one between two lists would take the drag.
  // Trades height with the nearest unfolded list of `others` (unfolded ones are sized by weight).
  // `side`: 1 when the edge is this list's bottom, -1 its top. Null when there's nothing to trade.
  resizeHandle(t, id, others, side) {
    const own = find(layout(), id);
    const other = others.map((o) => find(layout(), o)).find((n) => n && !n.hidden && n.size?.weight);
    if (!own?.size?.weight || !other) return null;
    const handle = div().id("section-resize").absolute().left(0).right(0).h(6).cursor_row_resize()
      .border_color(this.resizing ? t.accent : "#00000000").hover((s) => s.border_color(t.accent));
    return (side === 1 ? handle.bottom(0).border_b(1) : handle.top(0).border_t(1))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        // Weight per pixel: the same for every list sized by weight.
        const unit = own.size.weight / this.sectionHeight;
        this.resizing = { y: e.position.y, unit, own: own.size.weight, total: own.size.weight + other.size.weight, other: other.id };
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => {
        const drag = this.resizing;
        if (!drag) return;
        if (e.pressed_button !== "left") {
          this.resizing = null;
          cx.notify();
          return;
        }
        // No list gets shorter than 90 px, Herdr's own minimum for them.
        const min = 90 * settings().zoom * drag.unit;
        const wanted = drag.own + side * (e.position.y - drag.y) * drag.unit;
        const weight = Math.max(min, Math.min(drag.total - min, wanted));
        run("layout.resize", { id, weight });
        run("layout.resize", { id: drag.other, weight: drag.total - weight });
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (!this.resizing) return;
        this.resizing = null;
        cx.notify();
      });
  }

  // The list's title: clicking it folds the list; the chevron says which way.
  sectionTitle(t, text) {
    return h_flex().id("section-fold").flex_1().min_w(0).h_full().gap(5).items_center().cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => this.foldSection(cx))
      .child(text)
      .child(svg(`mods/workspace-chrome/chevron-${this.sectionFolded ? "right" : "down"}.svg`).size(11).flex_none());
  }

  render(cx) {
    const t = theme();
    if (!this.enabled) return div().size_full().bg(t.chrome);
    this.reload();
    const items = this.items();
    const waiting = waitingAgents();
    const count = items.filter(counted).length + waiting.length;
    // Agents change without a fetch: the badge follows them from here (it only calls setBadge on a change).
    this.syncBadge();
    const collapsed = narrow();
    const hideList = this.syncSection(collapsed);
    if (collapsed) return this.rail(t, items, waiting, count);
    const resize = this.resizeHandle(t, BLOCK, ["agents", "spaces"], -1);
    const sources = this.sources();
    const errors = sources.filter((s) => this.errors[s]);
    const loading = sources.some((s) => !this.data[s] && !this.errors[s]);
    const empty = !loading && items.length === 0 && waiting.length === 0 && errors.length === 0;
    // The oldest of the sources' last fetches.
    const fetched = sources.map((s) => Date.parse(this.data[s]?.fetched_at ?? "")).filter((at) => at > 0);
    const fetchedAt = fetched.length ? Math.min(...fetched) : 0;
    return v_flex()
      .id("inbox-section")
      .relative()
      .on_size_change((size) => {
        this.sectionHeight = size.height;
      })
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .id("inbox-header")
          .px(16)
          .mt(6)
          .h(30)
          .flex_none()
          .items_center()
          .justify_between()
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.markSeen(items, cx);
          })
          .child(
            this.sectionTitle(t, count ? `Inbox (${count})` : "Inbox")
              .text_size(11.5)
              .font_medium()
              .text_color(count ? t.foreground : t.dim),
          )
          .child(
            div()
              .id("inbox-refresh")
              .text_color(t.dim)
              .hover((s) => s.text_color(t.foreground))
              .tooltip(fetchedAt ? `Refreshed ${age(fetchedAt)} ago · right-click header: mark all read` : "Refresh")
              .on_click((_e, cx) => this.refresh(cx))
              .child(
                Object.values(this.loading).some(Boolean)
                  ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900)
                  : svg("mods/inbox/refresh.svg").size(13),
              ),
          ),
      )
      .when(errors.length > 0 && !hideList, (el) =>
        el.children(
          errors.map((s) =>
            div()
              .id(`inbox-error-${s}`)
              .px(16)
              .pb(4)
              .text_size(11)
              .text_color(t.blocked)
              .truncate()
              .tooltip(this.errors[s])
              .on_click((_e, cx) => this.refresh(cx))
              .child(`${SOURCES[s].name}: ${this.errors[s]}`),
          ),
        ),
      )
      .when(empty && !hideList, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("Nothing waiting on you.")))
      .when(loading && !hideList, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("Loading…")))
      .when(!hideList, (el) =>
        el.child(
          v_flex()
            .id("inbox-list")
            .flex_1()
            .min_h(0)
            .px(8)
            .pb(6)
            .overflow_y_scrollbar()
            .children([...waiting.map((a) => this.agentRow(t, a)), ...this.rows(t, items)]),
        ),
      )
      .when(resize !== null, (el) => el.child(resize));
  }
}
