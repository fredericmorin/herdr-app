// The board's edit dialog: a new item in a column (the "+"), or an item's title and description (Edit).
// The board opens issue-board again with props { edit: { key, repo, tracker, noun, column: {id, title},
// task: {id, ref, title, description, labels: [{id, title}], model, effort} | null, settings } }.
// The status hub reads and saves it (./requests.js: task.read, task.save; answers in shared
// `status.replies[id]`) and refreshes the board after a save. Descriptions are Markdown. A tracker with
// settings ({ models, efforts }: Vikunja) adds Model and Effort rows: the task's model/ and effort/ labels,
// which the board's Start hands to claude-new. On an error the dialog stays open with what was typed.
// The skills column on the right (./skills.js, the skills of the repo: the board's main checkout) adds
// "/<skill> " to the description when one is clicked.
// Keys as in every dialog of ours (./dialog.js): Cmd+Enter saves from anywhere, Enter too outside the
// description and the skills search (there it adds the first match), Tab moves, ←/→ pick a model or
// effort, Esc cancels.
import { div } from "gpui-kit";
import { v_flex, InputState, TextareaState } from "gpui-base";
import { props, closeOverlay, theme, checking, shared } from "herdr";
import { request } from "./requests.js";
import { Dialog } from "./dialog.js";
import { Skills } from "./skills.js";

const withOwn = (list, value) => (!value || list.includes(value) ? list : [...list, value]);

export class EditDialog {
  init(_props, cx) {
    const edit = props()?.edit ?? {};
    this.edit = edit;
    this.settings = edit.settings ?? null;
    this.taskId = edit.task?.id ?? null;  // a new item's id once it's made: saving again edits it
    this.labels = edit.task?.labels ?? [];  // the task's labels as last read: a save keeps all but model/effort
    // The model and effort as last read, to tell whether the rows were touched.
    this.read = { model: edit.task?.model ?? "", effort: edit.task?.effort ?? "" };
    ({ model: this.model, effort: this.effort } = this.read);
    this.error = "";
    this.saving = false;
    this.reading = null;  // the pending task.read request's id
    this.saveId = null;   // the pending task.save request's id
    this.dialog = new Dialog(cx, { submit: (cx) => this.save(cx) });
    this.title = InputState.new({ placeholder: "Title" });
    this.description = TextareaState.new({ placeholder: "Description (Markdown, optional)", rows: 6 });
    this.description.set_auto_grow(6, 18);
    if (edit.task) {
      this.title.set_value(edit.task.title ?? "");
      this.description.set_value(edit.task.description ?? "");
    }
    this.dialog.text("title", this.title);
    this.dialog.text("description", this.description, { multiline: true });
    const changed = (_e, cx) => { this.error = ""; cx.notify(); };
    this.title.on("change", changed);
    this.description.on("change", changed);
    this.skills = new Skills(cx, this.dialog, "description");
    if (!checking()) this.skills.load(edit.repo, null, cx);
    this.dialog.start("title", cx);
    if (edit.task && !checking()) this.reading = request("task.read", { key: edit.key, id: edit.task.id });
  }

  // The card's copy can be a minute old: the hub reads the task again (task.read), and only fields that
  // still hold the card's copy are replaced. Compares the values themselves, so it doesn't depend on when
  // change events fire. A failed read keeps the card's copy.
  applyRead(r) {
    const task = this.edit.task;
    if (!r.ok) return;
    const fresh = r.value;
    const rowsUntouched = this.model === this.read.model && this.effort === this.read.effort;
    this.labels = fresh.labels ?? [];
    this.read = { model: fresh.model ?? "", effort: fresh.effort ?? "" };
    if (rowsUntouched) ({ model: this.model, effort: this.effort } = this.read);
    const untouched = this.title.value() === (task.title ?? "") && this.description.value() === (task.description ?? "");
    if (untouched) {
      this.title.set_value(fresh.title ?? "");
      this.description.set_value(fresh.description ?? "");
    }
  }

  save(cx) {
    if (this.saving) return;
    const title = this.title.value().trim();
    if (!title) {
      this.error = "Type a title.";
      this.dialog.focusAt("title", cx);
      return;
    }
    const form = { id: this.taskId, labels: this.labels, title, description: this.description.value(),
      model: this.model, effort: this.effort };
    this.saving = true;
    this.error = "";
    const { key, column } = this.edit;
    this.saveId = request("task.save", { key, edit: { column }, form });
    cx.notify();
  }

  // The hub's answer to task.save: close, or show the error and keep what was typed. A new item made
  // before the error is edited by the next save, so a retry can't make a second one.
  applySave(r) {
    if (r.ok) {
      closeOverlay(props().overlay);
      return;
    }
    this.saving = false;
    this.error = r.error ?? "Couldn't save it.";
    if (r.id && !this.taskId) {
      this.taskId = r.id;
      this.labels = [];
      this.read = { model: "", effort: "" };
    }
  }

  // Replies come through shared state, which re-renders this copy: take ours, once. Unknown ids are
  // other dialogs'; the hub prunes them. Applied by a timer: render can't change inputs or close itself.
  takeReplies(cx) {
    const replies = shared("status.replies") ?? {};
    if (this.reading && replies[this.reading]) {
      const r = replies[this.reading];
      this.reading = null;
      cx.timer.after(0, (cx) => { this.applyRead(r); cx.notify(); });
    }
    if (this.saveId && replies[this.saveId]) {
      const r = replies[this.saveId];
      this.saveId = null;
      cx.timer.after(0, (cx) => { this.applySave(r); cx.notify(); });
    }
  }

  render(cx) {
    this.takeReplies(cx);
    const t = theme();
    const d = this.dialog;
    const { task, column } = this.edit;
    const noun = this.edit.noun ?? "item";
    const settings = this.settings;
    return d.frame(t, "issue-board-edit")
      .child(d.header(t, `${this.taskId ? "Edit" : "New"} ${noun}`))
      .child(d.detail(t, this.taskId ? `Editing ${task?.ref ?? `${noun} ${this.taskId}`}` : `New ${noun} in ${column?.title ?? "this column"}`))
      .child(div().flex().items_stretch().gap(16)
        .child(v_flex().flex_1().min_w(0).gap(8)
          .child(d.field(t, "title"))
          .child(d.field(t, "description"))
          .when(Boolean(settings), (el) => el.child(v_flex().gap(4)
            .child(d.choice(t, "model", "Model", withOwn(settings.models, this.model), this.model, (v) => { this.model = v; this.error = ""; }))
            .child(d.choice(t, "effort", "Effort", withOwn(settings.efforts, this.effort), this.effort, (v) => { this.effort = v; this.error = ""; })))))
        .child(this.skills.render(t)))
      .child(d.note(t, this.error))
      .child(d.footer(t, "Save", this.saving && "Saving…"));
  }
}
