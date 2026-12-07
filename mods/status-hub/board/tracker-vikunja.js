// The Board's Vikunja side: a repo's board is one Vikunja project (projects.json: "board": { "vikunja": 16 })
// on the repo's Vikunja server (its "vikunja": { "url": … }), its first kanban view's buckets as columns.
// Same interface as ./tracker-linear.js; ../board.js only sees
// the board { key, tracker, repo, … } (parse), columns { id, title, limit, done, add, todo, capped, cards }
// and cards { id, ref, title, description, done, doneAt, due, urgency, labels, who, url, label, model, effort }.
import { mcp, setting, SETTING, MODELS, EFFORTS, addCommand } from "./vikunja.js";
import { targetOf, ticketMessage } from "./target.js";

// The terminal label Start puts on a card's session: the task id.
const TASK = "vikunja.task";
const named = (title, name) => (title ?? "").trim().toLowerCase() === name;
// New tasks start in To-Do (or another early column), never mid-work.
const NO_ADD = ["plan", "doing", "done"];
const byPosition = (a, b) => a.position - b.position;

export function vikunjaTracker() {
  // at: a board, a start's ref or the edit dialog's props, each with the server's url and claude, the
  // repo's Claude Code config dir (projects.json's claude.configDir; null for the default).
  const call = (at, tool, args) => mcp(at.url, tool, args, at.claude);
  // A tool behind do_action (find_action lists them; this token sees buckets and task moves there).
  const action = (at, name, args) => call(at, "do_action", { action: name, arguments: args });
  const projects = new Map();  // "<url> <project id>" -> { title, view }: its first kanban view
  const projectKey = (board) => `${board.url} ${board.project}`;

  async function project(board) {
    const id = board.project;
    if (!projects.has(projectKey(board))) {
      const p = await call(board, "projects_read", { id, fields: ["id", "title", "views.id", "views.view_kind", "views.position"] });
      const kanban = (p.views ?? []).filter(v => v.view_kind === "kanban").sort(byPosition)[0];
      if (!kanban) throw new Error(`Vikunja project ${id} (${p.title}) has no kanban view.`);
      projects.set(projectKey(board), { title: p.title, view: kanban.id });
    }
    return projects.get(projectKey(board));
  }

  const card = (board, task) => ({
    id: task.id,
    ref: task.identifier || `#${task.index}`,
    title: task.title,
    description: task.description ?? "",
    done: Boolean(task.done),
    doneAt: Date.parse(task.done_at?.startsWith("0001") ? task.updated : task.done_at) || 0,
    // "0001-01-01T00:00:00Z" means no due date.
    due: !task.due_date || task.due_date.startsWith("0001") ? null : task.due_date,
    urgency: task.priority >= 4 ? 2 : task.priority >= 3 ? 1 : 0,
    labels: (task.labels ?? []).map(l => ({ id: l.id, title: l.title, color: `#${(l.hex_color || "888888").replace(/^#/, "").slice(0, 6)}` })),
    who: null,
    url: `${board.url}/tasks/${task.id}`,
    label: `${TASK}=${task.id}`,
    model: setting(task.labels, "model"),
    effort: setting(task.labels, "effort"),
  });

  return {
    name: "vikunja",
    title: "Vikunja",
    noun: "task",
    labelKey: TASK,
    // The board's "no board for this repo" hint.
    hint: "a Vikunja project, by its id (and the server, \"vikunja\": { \"url\": … }, here or in its profile):",
    example: `{ "vikunja": 16 }`,
    // What to do when the board's config dir has no token for its server.
    setup(board) {
      return {
        title: "Vikunja isn't in Claude Code",
        steps: [
          { text: "The Board calls Vikunja's MCP server with the token Claude Code has for it. Create an API token in Vikunja (Settings → API Tokens, read and write access to projects and tasks):", copy: board.url },
          { text: "then add the server to Claude Code, with the token in place of <token>:", copy: addCommand(board.url) },
        ],
      };
    },
    // Which sign-in a board or ref uses: the server and the config dir holding its token.
    account(at) {
      return `vikunja ${at.url} ${at.claude ?? ""}`;
    },
    // The edit dialog's Model and Effort rows: the task's model/ and effort/ labels, which Start
    // hands to claude-new.
    settings: {
      models: MODELS,
      efforts: EFFORTS,
      of: (labels) => ({ model: setting(labels, "model"), effort: setting(labels, "effort") }),
    },

    // A repo's board from its projects.json value (a project id) and entry (its vikunja.url). Throws
    // why it isn't one.
    parse(value, repo, entry) {
      if (!Number.isInteger(value) || value <= 0) throw new Error("vikunja must be a Vikunja project id (a number)");
      if (!entry.url) throw new Error("needs the Vikunja server: \"vikunja\": { \"url\": \"https://…\" } in the project, its profile or the top level");
      return { key: `vikunja:${value}:${repo}`, tracker: "vikunja", project: value, repo, url: entry.url };
    },

    // The project's title comes with the first load.
    titleOf(board) {
      return projects.get(projectKey(board))?.title ?? `Vikunja project ${board.project}`;
    },

    async load(board) {
      const { view } = await project(board);
      // Markdown descriptions: Start hands them to Claude as they are.
      const buckets = await action(board, "project_view_buckets_tasks_list", { project: board.project, view, format: "markdown" });
      return (Array.isArray(buckets) ? buckets : buckets.items ?? []).sort(byPosition).map(b => ({
        id: b.id, title: b.title, limit: b.limit, capped: false,
        done: named(b.title, "done"), add: !NO_ADD.some(n => named(b.title, n)), todo: named(b.title, "to-do"),
        cards: (b.tasks ?? []).map(t => card(board, t)),
      }));
    },

    async move(board, item, column) {
      const { view } = await project(board);
      return action(board, "task_bucket_update", { project: board.project, view, bucket: column.id, task_id: item.id });
    },

    // Reads the task again so the description is current, then gives claude-new's props. Plan mode is
    // unticked when the card is already in Plan (planning done: the next start is the work); otherwise
    // claude-new picks it (projects.json's board_start.plan, else ticked).
    // The session goes to the repo's main checkout and its space.
    async start(board, item, column) {
      const { view } = await project(board);
      let fresh = { ...item, identifier: item.ref };
      try {
        fresh = await call(board, "tasks_read", { task: item.id, format: "markdown",
          fields: ["id", "identifier", "index", "title", "description", "labels.title"] });
      } catch {}  // the card's copy is at most a minute old: good enough to start from
      // model/ and effort/ labels become claude-new's flags, not part of the message.
      const labels = (fresh.labels ?? []).map(l => l.title).filter(t => t && !SETTING.test(t));
      const message = ticketMessage({
        heading: `Vikunja task ${fresh.identifier || `#${fresh.index}`}: ${fresh.title}`,
        description: fresh.description, labels, url: item.url,
        // The session moves its own card from here on (the vikunja-ticket Claude skill reads these ids).
        ticket: `Vikunja ticket: task ${item.id}, project ${board.project}, kanban view ${view}. Keep its card updated as the work progresses (vikunja-ticket skill).`,
      });
      const target = await targetOf(board.repo);
      return { ...target, message, ...(named(column.title, "plan") ? { plan: false } : {}), label: item.label,
        model: setting(fresh.labels, "model"), effort: setting(fresh.labels, "effort"),
        ref: { tracker: "vikunja", task: item.id, project: board.project, view, url: board.url, claude: board.claude } };
    },

    // A start confirmed in claude-new: the card goes to Plan or Doing.
    async started(ref, plan) {
      const title = plan ? "Plan" : "Doing";
      // The ref's own project and view: the space shown can change while the session starts.
      const got = await action(ref, "buckets_list", { project: ref.project, view: ref.view });
      const bucket = (Array.isArray(got) ? got : got.items ?? []).find(b => named(b.title, title.toLowerCase()));
      if (!bucket) throw new Error(`No "${title}" bucket in Vikunja project ${ref.project}'s board.`);
      await action(ref, "task_bucket_update", { project: ref.project, view: ref.view, bucket: bucket.id, task_id: ref.task });
    },

    // The edit dialog's own props: where a new task goes, and the board's server and Claude Code config dir.
    editProps(board) {
      return { project: board.project, url: board.url, claude: board.claude };
    },

    // The edit dialog's fresh copy of a task: { title, description, labels }.
    read(id, board) {
      return call(board, "tasks_read", { task: id, format: "markdown", fields: ["title", "description", "labels.id", "labels.title"] });
    },

    // Saves the edit dialog: task id, or a new task in edit.column (created(id) right after it's made,
    // so a retry after a later error edits it). Model and effort replace the task's model/ and effort/
    // labels, which must already exist in Vikunja (this token can't create labels); labels: the
    // task's as last read.
    async save(edit, { id, labels, title, description, model, effort }, created) {
      const wanted = [["model", model], ["effort", effort]];
      const relabel = wanted.some(([kind, value]) => value !== setting(labels, kind));
      // Labels are looked up first: a missing one stops the save before anything is written.
      const chosen = [];
      for (const [kind, value] of relabel ? wanted : []) {
        if (!value) continue;
        const name = `${kind}/${value}`;
        const found = await call(edit, "labels_list", { q: name, fields: ["id", "title"] });
        const label = (found.items ?? []).find(l => l.title === name);
        if (!label) throw new Error(`No "${name}" label in Vikunja: create it there first.`);
        chosen.push(label);
      }
      if (id) {
        await call(edit, "tasks_update", { task: id, title, description, format: "markdown" });
      } else {
        id = (await call(edit, "tasks_create", { project: edit.project, title, description, bucket_id: edit.column.id, format: "markdown" })).id;
        labels = [];
        created(id);
      }
      if (relabel) {
        const kept = [...labels.filter(l => !SETTING.test(l.title ?? "")), ...chosen].map(l => ({ id: l.id, title: l.title }));
        await action(edit, "task_labels_bulk_replace", { task: id, labels: kept });
      }
    },

    openUrl(board) {
      // Before the first load, the project's default view.
      const view = projects.get(projectKey(board))?.view;
      return `${board.url}/projects/${board.project}${view ? `/${view}` : ""}`;
    },

    // What an error means for the Board: setup (no token), readOnly (a write the token can't do), and a message.
    problem(e, what, write = false) {
      if (e.status === 0) return { setup: true, message: e.message };
      if (write && (e.status === 401 || e.status === 403)) {
        return { readOnly: true, message: "This token can't change tasks: give it write access to tasks in Vikunja." };
      }
      return { message: e.status === undefined ? e.message : `Couldn't ${what}: ${e.message}` };
    },
  };
}
