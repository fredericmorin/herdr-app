// The Board's Linear side, through Linear's MCP server (./linear.js). Same interface as ./tracker-vikunja.js.
// A repo's board is one Linear scope, from its projects.json "board": { "linear": { … } }, one of:
//   { "team": "API", "mine": true }   { "team": "API", "cycle": true }   ("mine" without team: every team)
//   { "project": "https://linear.app/acme/project/payments-1a2b3c4d5e6f" }   { "view": "<view URL>", "title": "Bugs" }
// Built for a big workspace: a board is one server-side scope (never the workspace), only the shown one
// loads, each state type is one list_issues call capped at LIMIT (a full one marks its columns
// capped: "50+" and a "More in Linear" row), and all of a refresh's calls share one helper run.
// Columns are the workflow states of the teams involved, merged by name, in Linear's type order.
// Linear's MCP gives states no position, so "order": ["Open", "Watching", …] orders them inside a type.
// "hidden": ["Triage", …] are Linear's hidden columns: listed by name, still Move targets.
// Each projects.json profile signs in to Linear on its own: a board, its refs and its edits carry the
// repo's profile (null without one), and every call goes as that sign-in.
import { appHome } from "herdr";
import { linear, linearBatch, linearLogin, LinearError } from "./linear.js";
import { targetOf, ticketMessage } from "./target.js";
import { linearTokenFile } from "./project-settings.js";

// The terminal label Start puts on an issue's session: its identifier (ENG-123).
const ISSUE = "linear.issue";
const LIMIT = 50;
const OPEN = ["triage", "backlog", "unstarted", "started"];
const RANK = { triage: 0, backlog: 1, unstarted: 2, started: 3, completed: 4, canceled: 5, duplicate: 6 };
// Types whose columns list their most recently closed cards first.
const CLOSED = ["completed", "canceled", "duplicate"];
const KINDS = ["mine", "cycle", "project", "view"];
// list_issues' fields for cards: no description (lists cut it short; Start and Edit read the issue).
const FIELDS = ["id", "uuid", "title", "priority", "url", "updatedAt", "completedAt", "dueDate",
  "status", "statusType", "labels", "assignee", "assigneeId", "teamId"];
// How long a team's current cycle is trusted before asking again.
const CYCLE_TTL = 60 * 60_000;

// A linear.app project or view URL's 12-hex slug id, and the words before it ("payments" from payments-1a2b3c4d5e6f).
function slugOf(kind, url) {
  const m = String(url ?? "").match(new RegExp(`linear\\.app/[^/]+/${kind}/(?:([^/?#]*)-)?([0-9a-f]{12})(?:[/?#]|$)`, "i"));
  return m ? { id: m[2].toLowerCase(), words: (m[1] ?? "").replace(/-/g, " ") } : null;
}

// A repo's board from its projects.json value, as its profile (from the entry config.js gives). Throws
// why it isn't one.
function parse(entry, repo, { profile }) {
  const bad = (why) => { throw new Error(why); };
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) bad("linear must be an object: { \"team\": \"API\", \"mine\": true }");
  const kinds = KINDS.filter(k => entry?.[k] !== undefined && entry[k] !== false);
  if (kinds.length !== 1) bad("give exactly one of mine, cycle, project, view");
  const kind = kinds[0];
  const team = entry.team ?? null;
  if ((kind === "mine" || kind === "cycle") && entry[kind] !== true) bad(`${kind} must be true`);
  if (kind === "cycle" && !team) bad("cycle needs team");
  if (team !== null && typeof team !== "string") bad("team must be a team key or name");
  const names = (field) => {
    const list = entry[field] ?? [];
    if (!Array.isArray(list) || !list.every(n => typeof n === "string")) bad(`${field} must be a list of status names`);
    return list.map(lower);
  };
  const order = names("order");
  const hidden = names("hidden");
  const slug = kind === "project" || kind === "view" ? slugOf(kind, entry[kind]) : null;
  if ((kind === "project" || kind === "view") && !slug) bad(`${kind} must be a linear.app ${kind} URL`);
  const title = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim()
    : kind === "mine" ? (team ? `${team} · mine` : "My issues")
    : kind === "cycle" ? `${team} · cycle`
    : slug.words || `${kind} ${slug.id}`;
  return { key: `linear:${repo}:${kind}:${team ?? ""}:${slug?.id ?? ""}`, tracker: "linear", title, repo, kind, team,
    slug: slug?.id ?? null, link: slug ? entry[kind] : null, order, hidden, profile };
}

// A list tool's items ({issues, hasNextPage, cursor}, or a plain array) and whether more are left.
function page(value) {
  const items = Array.isArray(value) ? value : value?.issues ?? [];
  return { items, more: Boolean(value?.hasNextPage) };
}

// list_issue_statuses gives no order inside a type: keep its own, with review states last among the
// started ones, so a team's "first started" state is In Progress, not In Review.
const ordered = (list) => (Array.isArray(list) ? list : []).map((s, i) => ({ id: s.id, name: s.name, type: s.type,
  position: i + (s.type === "started" && /review/i.test(s.name) ? 1000 : 0) }));

const lower = (s) => String(s ?? "").trim().toLowerCase();
const nameOf = (x) => (typeof x === "string" ? x : x?.name ?? x?.displayName ?? null);

// Sorts states by a board's order (lowercased names), then by position; names not in it go after.
function byOrder(order = []) {
  const at = (s) => { const i = order.indexOf(lower(s.name)); return i < 0 ? order.length : i; };
  return (a, b) => at(a) - at(b) || a.position - b.position;
}

export function linearTracker() {
  // Per sign-in: one profile's workspace may not be another's.
  const statuses = new Map();  // "<profile> <team>" (team as asked: key or id) -> [{ id, name, type, position }]
  const cycles = new Map();    // "<profile> <team>" -> { id, at }: its current cycle, null without one
  const orgs = new Map();      // profile -> the workspace's URL key, from any issue's URL
  const teamKey = (profile, team) => `${profile ?? ""} ${team}`;

  // A result's value, or throws its error.
  const value = (r) => {
    if (!r.ok) throw new LinearError(r.status, r.error);
    return r.value;
  };

  // The teams' workflow states, from the cache or one batch.
  async function statesOf(profile, teams) {
    const missing = [...new Set(teams.filter(t => t && !statuses.has(teamKey(profile, t))))];
    if (missing.length) {
      const got = await linearBatch(missing.map(team => ({ tool: "list_issue_statuses", args: { team } })), profile);
      missing.forEach((team, i) => statuses.set(teamKey(profile, team), ordered(value(got[i]))));
    }
    return teams.flatMap(t => statuses.get(teamKey(profile, t)) ?? []);
  }

  // list_issues' scope arguments for a board. Projects and views go by their URL (list_issues takes a
  // project's slug and a view's URL); a cycle board asks for its team's current cycle once an hour.
  async function scope(board) {
    if (board.kind === "mine") return { assignee: "me", ...(board.team ? { team: board.team } : {}) };
    if (board.kind === "project") return { project: board.slug };
    if (board.kind === "view") return { customView: board.link };
    const slot = teamKey(board.profile, board.team);
    const known = cycles.get(slot);
    if (!known || known.at + CYCLE_TTL < Date.now()) {
      const current = page(await linear("list_cycles", { teamId: board.team, type: "current" }, board.profile)).items[0];
      cycles.set(slot, { id: current?.id ?? null, at: Date.now() });
    }
    const id = cycles.get(slot).id;
    if (!id) throw new Error(`${board.team} has no active cycle.`);
    return { team: board.team, cycle: id };
  }

  const card = (board, m) => {
    // Linear's MCP calls the identifier (END-4) id, and the id uuid.
    const ref = m.id;
    const type = m.statusType ?? null;
    const priority = m.priority?.value ?? 0;
    if (!orgs.get(board.profile)) orgs.set(board.profile, String(m.url ?? "").match(/linear\.app\/([^/]+)\//)?.[1] ?? null);
    return {
      id: m.uuid,
      ref,
      title: m.title,
      description: m.description ?? "",
      done: type === "completed",
      doneAt: Date.parse(m.completedAt ?? m.updatedAt) || 0,
      due: m.dueDate || null,
      // Linear: 1 urgent, 2 high, 3 medium, 4 low, 0 none.
      urgency: priority === 1 ? 2 : priority === 2 ? 1 : 0,
      labels: (m.labels ?? []).map(l => ({ title: nameOf(l), color: l?.color ?? "#888888" })).filter(l => l.title),
      // Whose it is, where a board shows more than yours.
      who: board.kind === "mine" ? null : nameOf(m.assignee),
      url: m.url,
      label: `${ISSUE}=${ref}`,
      // The team as list_issue_statuses takes it: its id, else the identifier's key (ENG).
      team: m.teamId ?? String(ref).split("-")[0],
      teamKey: String(ref).split("-")[0],
      state: m.status ?? null,
      type,
      assigned: Boolean(m.assigneeId ?? m.assignee),
    };
  };

  // The state of item's team that column stands for: same name, else the first of the same type.
  async function stateFor(board, item, column) {
    const states = await statesOf(board.profile, [item.team]);
    return states.find(s => lower(s.name) === column.id)
      ?? states.filter(s => s.type === column.type).sort(byOrder(board.order))[0] ?? null;
  }

  return {
    name: "linear",
    title: "Linear",
    noun: "issue",
    labelKey: ISSUE,
    // The board's "no board for this repo" hint.
    hint: "one Linear scope: \"mine\": true (with or without a team), \"cycle\": true with a team, or a \"project\" or \"view\" URL:",
    example: `{ "linear": { "team": "ENG", "mine": true } }`,
    // What to do when the board's profile isn't signed in.
    setup(board) {
      return {
        title: board.profile ? `Not signed in to Linear as ${board.profile}` : "Not signed in to Linear",
        steps: [{ text: "The Board reads Linear through Linear's MCP server. Sign in once in the browser; the token stays in:",
          copy: `${appHome()}/${linearTokenFile(board.profile)}` }],
        signIn: "Sign in to Linear",
      };
    },
    // Which sign-in a board or ref uses: its profile's.
    account(at) {
      return `linear ${at.profile ?? ""}`;
    },
    // No Model or Effort rows in the edit dialog: they're picked in claude-new.
    settings: null,

    parse,

    titleOf(board) {
      return board.title;
    },

    async load(board) {
      const args = await scope(board);
      const types = [...OPEN, ...CLOSED];
      const got = await linearBatch([
        ...types.map(state => ({ tool: "list_issues", args: { ...args, state, limit: LIMIT, orderBy: "updatedAt", fields: FIELDS } })),
        // The board's own team's states, even with no issues in some of them.
        ...(board.team && !statuses.has(teamKey(board.profile, board.team)) ? [{ tool: "list_issue_statuses", args: { team: board.team } }] : []),
      ], board.profile);
      if (got.length > types.length) {
        statuses.set(teamKey(board.profile, board.team), ordered(value(got[types.length])));
      }
      const cards = [];
      const capped = new Set();
      types.forEach((type, i) => {
        const { items, more } = page(value(got[i]));
        if (more) capped.add(type);
        for (const m of items) cards.push(card(board, m));
      });
      const unique = [...new Map(cards.map(c => [c.id, c])).values()];
      const states = await statesOf(board.profile, [board.team, ...unique.map(c => c.team)]);
      // One column per state name, in type order, then the board's order.
      const columns = new Map();
      const inType = byOrder(board.order);
      for (const s of [...states].sort((a, b) => (RANK[a.type] ?? 9) - (RANK[b.type] ?? 9) || inType(a, b))) {
        if (RANK[s.type] === undefined || columns.has(lower(s.name))) continue;
        columns.set(lower(s.name), { id: lower(s.name), title: s.name, type: s.type, limit: 0, capped: capped.has(s.type),
          done: CLOSED.includes(s.type), add: Boolean(board.team) && s.type !== "started" && !CLOSED.includes(s.type),
          todo: false, hidden: board.hidden.includes(lower(s.name)), cards: [] });
      }
      for (const c of unique) columns.get(lower(c.state))?.cards.push(c);
      const list = [...columns.values()];
      const todo = list.find(c => c.type === "unstarted");
      if (todo) todo.todo = true;
      return list;
    },

    async move(board, item, column) {
      const state = await stateFor(board, item, column);
      if (!state) throw new Error(`${item.ref}'s team has no state like ${column.title}.`);
      await linear("save_issue", { id: item.id, state: state.id }, board.profile);
    },

    // Reads the issue again so the description is current, then gives claude-new's props: the board's repo;
    // the branch is suggested from the message (not Linear's own name), model and effort are picked in the dialog.
    async start(board, item) {
      let fresh = item;
      try { fresh = { ...item, ...card(board, await linear("get_issue", { id: item.id }, board.profile)) }; } catch {}  // the card's copy will do
      const message = ticketMessage({
        heading: `Linear issue ${item.ref}: ${fresh.title}`,
        description: fresh.description, labels: fresh.labels.map(l => l.title), url: item.url,
        // The session moves its own issue from here on (the linear-ticket Claude skill reads this line).
        ticket: `Linear ticket: issue ${item.ref}, team ${item.teamKey}. Keep its status updated as the work progresses (linear-ticket skill).`,
      });
      const target = await targetOf(board.repo);
      return { ...target, message, label: item.label,
        ref: { tracker: "linear", issue: item.id, identifier: item.ref, team: item.team, assigned: fresh.assigned, order: board.order,
          profile: board.profile } };
    },

    // A start confirmed in claude-new, Plan mode or not: the team's first started state (In Progress),
    // and you as assignee if nobody has it.
    async started(ref) {
      const started = (await statesOf(ref.profile, [ref.team])).filter(s => s.type === "started").sort(byOrder(ref.order))[0];
      if (!started) throw new Error(`${ref.identifier}'s team has no started state.`);
      await linear("save_issue", { id: ref.issue, state: started.id, ...(ref.assigned ? {} : { assignee: "me" }) }, ref.profile);
    },

    // The edit dialog's own props: save_issue's fields for a new issue in column (the board's team, that
    // state), and whose sign-in saves it.
    editProps(board, column) {
      const slot = teamKey(board.profile, board.team);
      const state = (statuses.get(slot) ?? []).find(s => lower(s.name) === column.id);
      return { profile: board.profile, create: { team: board.team, ...(state ? { state: state.id } : {}),
        ...(board.kind === "mine" ? { assignee: "me" } : {}),
        ...(board.kind === "cycle" && cycles.get(slot)?.id ? { cycle: cycles.get(slot).id } : {}),
        ...(board.kind === "project" ? { project: board.slug } : {}) } };
    },

    // The edit dialog's fresh copy of an issue: { title, description, labels } (labels unused: no settings).
    async read(id, board) {
      const m = await linear("get_issue", { id }, board.profile);
      return { title: m.title, description: m.description ?? "", labels: [] };
    },

    // Saves the edit dialog: issue id, or a new one with edit.create's fields (created(id) right after
    // it's made, so a retry after an error edits it).
    async save(edit, { id, title, description }, created) {
      if (id) {
        await linear("save_issue", { id, title, description }, edit.profile);
        return;
      }
      const made = await linear("save_issue", { ...edit.create, title, description }, edit.profile);
      created(made?.id);
    },

    openUrl(board) {
      if (board.link) return board.link;
      // The workspace's URL key comes from a loaded issue; before one, linear.app opens the last workspace.
      const org = orgs.get(board.profile);
      if (!org) return "https://linear.app";
      return board.kind === "cycle" ? `https://linear.app/${org}/team/${board.team}/active` : `https://linear.app/${org}/my-issues/assigned`;
    },

    // Opens the browser for the board's profile's Linear sign-in and waits for it.
    signIn(board) {
      return linearLogin(board.profile);
    },

    problem(e, what) {
      if (e.status === 0 || e.status === 401) return { setup: true, message: "Not signed in to Linear: sign in from the Board." };
      if (e.status === 429) return { pause: true, message: "Linear is rate-limiting: wait a few minutes." };
      return { message: e.status === undefined ? e.message : `Couldn't ${what}: ${e.message}` };
    },
  };
}
