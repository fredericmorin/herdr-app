// Each space's issue board, for its Board tab (mods/issue-board): its repo's projects.json
// "board" (./board/config.js), a Vikunja project (./board/tracker-vikunja.js) or one Linear scope
// (./board/tracker-linear.js); a worktree space shows its repo's. Every tracker call is made here.
// Kept for every space with a Board tab and for the focused space; spaces of one repo share one load.
// Publishes shared `status.board` (each space's board key, each board's columns and cards) and
// `status.focused` (the focused space's ticket, found by the label Start puts on a session's terminal),
// and runs what the Board asks through `status.requests`; the edit dialog's answers go to
// `status.replies`. Contract: README.md.
// Start reads the item, then opens claude-new; confirming there writes STARTED, and the card's tracker
// moves it (Vikunja: Plan or Doing; Linear: In Progress, assigned to you if nobody has it).
// A tracker can be signed in several ways (Vikunja: a server and config dir; Linear: one sign-in per
// profile): tracker.account(board or ref) names which, and setup, read-only and pauses go by it.
import { shared, setShared, focused, spaces, panes, agents, terminals, openOverlay } from "herdr";
import { boardEntry } from "./board/config.js";
import { repoOfSpace, placeOf } from "./board/target.js";
import { vikunjaTracker } from "./board/tracker-vikunja.js";
import { linearTracker } from "./board/tracker-linear.js";

const REFRESH = 60_000;
// How long a rate-limited tracker's boards wait before asking again.
const PAUSE = 5 * 60_000;
// claude-new writes { plan, at, ref } here when Start is confirmed; the hub then has ref's tracker move it.
const STARTED = "issue-board.started";
const BOARD = "status.board";
const FOCUSED = "status.focused";
const REQUESTS = "status.requests";
const REPLIES = "status.replies";
// How long a reply waits for its dialog.
const KEEP_REPLY = 60_000;

// A tracker without settings (Linear): no model or effort.
const settingsOf = (tracker, labels) => tracker.settings?.of(labels) ?? { model: "", effort: "" };
// A board not loaded yet.
const UNLOADED = { columns: [], syncedAt: null, loading: false, error: "" };

export class BoardHub {
  constructor(cx) {
    this.trackers = { vikunja: vikunjaTracker(), linear: linearTracker() };
    // space id -> { repo, key, boardError }, each served space as last resolved. repo: its main checkout,
    // null outside git, undefined until status.git has it; key: its board's, null without one;
    // boardError: why projects.json's board for that repo isn't usable.
    this.spaces = new Map();
    this.boards = new Map(); // key -> board, every board resolved this session: a dialog saves to its own
    // key -> { columns, syncedAt, loading, error, again }: each board's last load or action; again: a load
    // asked for while one ran, done once it ends.
    this.loads = new Map();
    this.resolving = 0;      // the latest refresh's number: an older one that ends later doesn't overwrite spaces
    this.setup = {};       // account -> true when it needs a token or a sign-in
    this.readOnly = {};     // account -> true once a write was refused
    this.pausedUntil = {};  // account -> when a rate-limited one may load again
    this.signingIn = false;
    this.watched = null;   // what the last render's watch saw
    this.taking = false;    // a timer is about to take the request queue
    this.published = { board: "", focused: "" };
    // The last confirmed start handled: the current one counts as handled, so an old start never replays.
    this.lastStarted = shared(STARTED)?.at ?? 0;
    cx.timer.every(REFRESH, (cx) => {
      this.refresh(cx);
      pruneReplies();
    });
    pruneReplies();
    this.refresh(cx);
  }

  // Writes status.board when it changed: each served space's { repo, key, boardError }, and each of
  // their boards once, by key.
  publish() {
    const spacesOut = {};
    const boardsOut = {};
    for (const [id, s] of this.spaces) {
      spacesOut[id] = s;
      if (!s.key || s.key in boardsOut) continue;
      const board = this.boards.get(s.key);
      const tracker = this.trackers[board.tracker];
      const account = tracker.account(board);
      const load = this.loads.get(s.key) ?? UNLOADED;
      boardsOut[s.key] = {
        key: s.key,
        title: tracker.titleOf(board),
        openUrl: tracker.openUrl(board),
        tracker: { name: tracker.name, title: tracker.title, noun: tracker.noun, labelKey: tracker.labelKey,
          setup: tracker.setup(board), settings: tracker.settings && { models: tracker.settings.models, efforts: tracker.settings.efforts } },
        columns: load.columns,
        syncedAt: load.syncedAt,
        loading: load.loading,
        error: load.error,
        setup: Boolean(this.setup[account]),
        readOnly: Boolean(this.readOnly[account]),
      };
    }
    const text = JSON.stringify({
      trackers: Object.values(this.trackers).map(t => ({ name: t.name, title: t.title, labelKey: t.labelKey, hint: t.hint, example: t.example })),
      signingIn: this.signingIn,
      spaces: spacesOut,
      boards: boardsOut,
    });
    if (text === this.published.board) return;
    this.published.board = text;
    setShared(BOARD, JSON.parse(text));
  }

  // The spaces the hub keeps a board for: each with a Board tab (an issue-board pane), and the
  // focused one (its ticket, in status.focused).
  served() {
    const spaceOf = new Map(spaces().flatMap(s => (s.tabs ?? []).map(t => [t.id, s.id])));
    const ids = new Set(panes().filter(p => p.mod === "issue-board").map(p => spaceOf.get(p.tab)).filter(Boolean));
    const f = focused()?.space;
    if (f) ids.add(f);
    return ids;
  }

  // A space's board from projects.json: { repo, key, boardError }; remembers the board by its key.
  async resolve(space) {
    let repo = null;
    let board = null;
    let boardError = "";
    try {
      repo = repoOfSpace(space);
      const entry = repo ? await boardEntry(repo, Object.keys(this.trackers)) : null;
      if (entry) {
        try {
          board = { ...this.trackers[entry.tracker].parse(entry.value, repo, entry), claude: entry.claude };
        } catch (e) {
          throw new Error(`projects.json: ${entry.where}: board.${entry.tracker}: ${e.message}`);
        }
      }
    } catch (e) {
      boardError = e.message;
    }
    if (board) this.boards.set(board.key, board);
    return { repo, key: board?.key ?? null, boardError };
  }

  loadOf(key) {
    if (!this.loads.has(key)) this.loads.set(key, { ...UNLOADED });
    return this.loads.get(key);
  }

  // Loads one board's columns, one load at a time per board. A rate-limited tracker keeps its columns and
  // its message until the pause is over.
  async load(key) {
    const board = this.boards.get(key);
    const tracker = this.trackers[board.tracker];
    const account = tracker.account(board);
    if ((this.pausedUntil[account] ?? 0) > Date.now()) return;
    const load = this.loadOf(key);
    if (load.loading) { load.again = true; return; }
    load.loading = true;
    load.error = "";
    this.publish();
    try {
      load.columns = await tracker.load(board);
      this.setup[account] = false;
      load.syncedAt = Date.now();
    } catch (e) {
      this.fail(tracker, board, e, "load the board", false, key);
    }
    load.loading = false;
    this.publish();
    if (load.again) {
      load.again = false;
      this.load(key);
    }
  }

  // Applies what tracker says about error e for `at`'s account (a board or a start's ref): setup,
  // read-only, pause, the message. The message goes on board key, or (a confirmed Start names only its
  // ref) on every board of that account.
  fail(tracker, at, e, what, write = false, key = null) {
    const account = tracker.account(at);
    const p = tracker.problem(e, what, write);
    if (p.setup) this.setup[account] = true;
    if (p.readOnly) this.readOnly[account] = true;
    if (p.pause) this.pausedUntil[account] = Date.now() + PAUSE;
    const keys = key ? [key] : [...this.boards.values()].filter(b => b.tracker === tracker.name && tracker.account(b) === account).map(b => b.key);
    // A tracker that needs setup shows its setup screen instead of a line.
    for (const k of keys) this.loadOf(k).error = p.setup ? "" : p.message;
    this.publish();
  }

  // Resolves every served space and publishes them at once (a new Board tab learns its board without
  // waiting for any load), then loads the boards of the spaces in `only` (null: all of them) and any
  // served board never loaded yet. Each board loads once, however many spaces show it.
  refresh(cx, only = null) {
    const n = ++this.resolving;
    cx.spawn(async () => {
      const resolved = new Map();
      for (const id of this.served()) resolved.set(id, await this.resolve(id));
      if (n === this.resolving) {
        this.spaces = resolved;
        this.publish();
      }
      const keys = new Set();
      for (const [id, s] of resolved) {
        if (s.key && (!only || only.has(id) || !this.loads.has(s.key))) keys.add(s.key);
      }
      for (const key of keys) this.load(key);
    });
  }

  // The board and tracker a request names by key, null for one never resolved here.
  named(key) {
    const board = this.boards.get(key);
    return board ? { board, tracker: this.trackers[board.tracker] } : null;
  }

  move({ key, item, column }, cx) {
    const at = this.named(key);
    if (!at) return;
    cx.spawn(async (cx) => {
      try {
        await at.tracker.move(at.board, item, column);
      } catch (e) {
        this.fail(at.tracker, at.board, e, "move it", true, key);
        return;
      }
      this.refresh(cx);
    });
  }

  start({ key, item, column }, cx) {
    const at = this.named(key);
    if (!at) return;
    cx.spawn(async () => {
      let p;
      try {
        p = await at.tracker.start(at.board, item, column);
      } catch (e) {
        this.fail(at.tracker, at.board, e, "read it", false, key);
        return;
      }
      openOverlay({ mod: "claude-new", kind: "dialog", width: 780, props: { ...p, started: STARTED } });
    });
  }

  // The tracker's browser sign-in (Linear, as the board's profile), then a refresh.
  signIn({ key }, cx) {
    const at = this.named(key);
    if (this.signingIn || !at) return;
    this.signingIn = true;
    this.loadOf(key).error = "";
    this.publish();
    cx.spawn(async (cx) => {
      try {
        await at.tracker.signIn(at.board);
        this.setup[at.tracker.account(at.board)] = false;
      } catch (e) {
        this.loadOf(key).error = `Couldn't sign in to ${at.tracker.title}: ${e.message}`;
      }
      this.signingIn = false;
      this.publish();
      this.refresh(cx);
    });
  }

  // The edit dialog's fresh copy of a task: { title, description, labels, model, effort }.
  read(id, { key, id: task }, cx) {
    const at = this.named(key);
    if (!at) return reply(id, { ok: false, error: "That board isn't loaded." });
    cx.spawn(async () => {
      try {
        const fresh = await at.tracker.read(task, at.board);
        const labels = fresh.labels ?? [];
        reply(id, { ok: true, value: { title: fresh.title ?? "", description: fresh.description ?? "", labels,
          ...settingsOf(at.tracker, labels) } });
      } catch (e) {
        reply(id, { ok: false, error: at.tracker.problem(e, "read it").message });
      }
    });
  }

  // Saves the edit dialog's form: form.id, or a new item in edit.column. On an error after a new item
  // was made, the reply carries its id so a retry edits it.
  save(id, { key, edit, form }, cx) {
    const at = this.named(key);
    if (!at) return reply(id, { ok: false, error: "That board isn't loaded." });
    let made = null;
    cx.spawn(async (cx) => {
      try {
        const full = { ...edit, ...at.tracker.editProps(at.board, edit.column) };
        await at.tracker.save(full, form, (newId) => { made = newId; });
      } catch (e) {
        reply(id, { ok: false, error: at.tracker.problem(e, "save it", true).message, id: made });
        return;
      }
      reply(id, { ok: true });
      this.refresh(cx);
    });
  }

  // Takes the request queue and runs each request.
  take(cx) {
    const queue = shared(REQUESTS) ?? [];
    setShared(REQUESTS, []);
    for (const { id, op, args } of queue) {
      if (op === "board.refresh") this.refresh(cx);
      else if (op === "board.move") this.move(args ?? {}, cx);
      else if (op === "board.start") this.start(args ?? {}, cx);
      else if (op === "board.signIn") this.signIn(args ?? {}, cx);
      else if (op === "task.read") this.read(id, args ?? {}, cx);
      else if (op === "task.save") this.save(id, args ?? {}, cx);
    }
  }

  // A start confirmed in claude-new: its tracker moves the card, once.
  started(cx) {
    const s = shared(STARTED);
    if (!s?.at || s.at <= this.lastStarted) return;
    this.lastStarted = s.at;
    const tracker = this.trackers[s.ref?.tracker];
    if (!tracker) return;
    cx.spawn(async (cx) => {
      try {
        await tracker.started(s.ref, s.plan);
      } catch (e) {
        this.fail(tracker, s.ref, e, "move it", true);
        return;
      }
      this.refresh(cx);
    });
  }

  // Labels ("key=value") of terminals whose agent is working, from the label Start put on them.
  working() {
    const keys = Object.values(this.trackers).map(t => t.labelKey);
    const status = new Map(agents().map(a => [a.address, a.status]));
    const found = new Set();
    for (const term of terminals()) {
      if (status.get(term.address) !== "working") continue;
      for (const key of keys) {
        const value = term.labels?.[key];
        if (value) found.add(`${key}=${value}`);
      }
    }
    return found;
  }

  // status.focused: the focused space's place and its ticket, from the labels on the focused terminal,
  // else on an agent in the focused tab, else in the space. Only cards on the space's board count.
  focusedValue() {
    const f = focused();
    const space = spaces().find(s => s.id === f?.space);
    if (!space) return { where: null, ticket: null };
    const key = this.spaces.get(space.id)?.key;
    const columns = key ? this.loads.get(key)?.columns ?? [] : [];
    const tracker = key ? this.boards.get(key).tracker : null;
    const where = JSON.stringify([space.machine ?? null, placeOf(space, panes())]);
    const keys = Object.values(this.trackers).map(t => t.labelKey);
    const labelsOf = new Map(terminals().map(t => [t.address, t.labels ?? {}]));
    const labelOn = (address) => {
      const labels = labelsOf.get(address) ?? {};
      const key = keys.find(k => labels[k]);
      return key ? `${key}=${labels[key]}` : null;
    };
    const tabs = new Set((space.tabs ?? []).map(t => t.id));
    const inTab = agents().filter(a => a.tab === f.tab);
    const inSpace = agents().filter(a => tabs.has(a.tab));
    const labels = [labelOn(f.terminal), ...inTab.map(a => labelOn(a.address)), ...inSpace.map(a => labelOn(a.address))].filter(Boolean);
    for (const label of labels) {
      for (const column of columns) {
        const card = column.cards.find(c => c.label === label);
        if (card) return { where, ticket: { tracker, ref: card.ref, title: card.title, column: column.title, url: card.url } };
      }
    }
    return { where, ticket: null };
  }

  // Called from the hub's render: render can't set shared state or spawn, so timers run that after it returns.
  render(cx) {
    if (!this.taking && (shared(REQUESTS) ?? []).length > 0) {
      this.taking = true;
      cx.timer.after(0, (cx) => { this.taking = false; this.take(cx); });
    }
    const s = shared(STARTED);
    if (s?.at && s.at > this.lastStarted) cx.timer.after(0, (cx) => this.started(cx));

    // A refresh besides the timer: a card's session that stopped working or ended (it may have moved its
    // card) reloads every board; another space focused reloads its board; a Board tab made or closed, or a
    // served space's repo found or changed (status.git), loads only boards never loaded.
    const space = focused()?.space ?? null;
    const served = [...this.served()].sort();
    // String(): a repo still unknown (undefined) and no repo (null) differ.
    const now = { space, served: JSON.stringify(served.map(id => [id, String(repoOfSpace(id))])), working: this.working() };
    const last = this.watched;
    this.watched = now;
    if (last) {
      const settled = [...last.working].some(label => !now.working.has(label));
      if (settled) cx.timer.after(0, (cx) => this.refresh(cx));
      else if (now.space !== last.space) cx.timer.after(0, (cx) => this.refresh(cx, new Set(space ? [space] : [])));
      else if (now.served !== last.served) cx.timer.after(0, (cx) => this.refresh(cx, new Set()));
    }

    const focusedText = JSON.stringify(this.focusedValue());
    if (focusedText !== this.published.focused) {
      this.published.focused = focusedText;
      cx.timer.after(0, () => setShared(FOCUSED, JSON.parse(focusedText)));
    }
  }
}

// The replies still waiting for their dialog: younger than KEEP_REPLY.
function fresh(now) {
  const all = {};
  for (const [k, v] of Object.entries(shared(REPLIES) ?? {})) if (now - (v.at ?? 0) < KEEP_REPLY) all[k] = v;
  return all;
}

// Answers the edit dialog's request id.
function reply(id, value) {
  const now = Date.now();
  setShared(REPLIES, { ...fresh(now), [id]: { ...value, at: now } });
}

// Drops replies nobody took (their dialog closed or gave up), so they don't stay in shared.json.
function pruneReplies() {
  const kept = fresh(Date.now());
  if (Object.keys(kept).length !== Object.keys(shared(REPLIES) ?? {}).length) setShared(REPLIES, kept);
}
