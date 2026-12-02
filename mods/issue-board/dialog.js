// The look and keyboard our dialogs share (claude-new, claude-fork, issue-board's edit dialog, the patcher
// window), styled like Herdr's prompt and confirm dialogs. A mod can't import another's files, so each of
// those mods has this same file. Change claude-new's, then copy it over the others:
//   for m in claude-fork issue-board patcher; do cp mods/claude-new/dialog.js mods/$m/; done
//
// Keyboard, the same in every dialog:
// - Esc cancels. Tab / Shift-Tab move through the controls in the order render() draws them.
// - Cmd+Enter submits from anywhere. Enter submits too, except in a multi-line field (a new line there).
// - Space flips the checkbox that has the keyboard; ←/→ move the choice in the choice row that has it.
// Only text fields take the keyboard themselves. For a checkbox or a choice row the dialog keeps it and
// routes the key: GPUI clicks a focused clickable element on Enter, so Enter would flip a box as it submits.
// The accent ring shows which control has the keyboard.
//
// Use: new Dialog(cx, { submit }) in init, text(name, state) for each text field, then start(name, cx).
// render() starts with frame(t, id): every field(), checkbox() and choice() drawn after it is a Tab stop.
import { div } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea } from "gpui-base";
import { props, closeOverlay } from "herdr";

// The window binds Tab to move focus across the whole window, before any on_key_down sees it:
// bindings of our own, in this key context deeper in, come first and keep Tab in the dialog.
const CONTEXT = "ModDialog";

export class Dialog {
  // submit(cx): the primary button, Enter and Cmd+Enter. cancel(cx): Cancel and Esc; closes the dialog by default.
  constructor(cx, { submit, cancel }) {
    this.submit = submit;
    this.cancel = cancel ?? (() => closeOverlay(props().overlay));
    this.handle = cx.focus_handle(); // the dialog's own: holds the keyboard for checkboxes and choice rows
    this.fields = {};                // text fields by name: { state, multiline }
    this.at = null;                  // the control with the keyboard, by name
    this.order = [];                 // the Tab stops as last drawn
    this.keys = {};                  // a checkbox's or choice row's key handler, by name, as last drawn
    this.multiline = false;          // a multi-line field was drawn: Enter adds a line there
    cx.bind_keys([
      { keystroke: "tab", action: "mod_dialog_next", context: CONTEXT },
      { keystroke: "shift-tab", action: "mod_dialog_prev", context: CONTEXT },
      // A text field's own Cmd+Enter would come first (a textarea adds a line): ours is bound inside it too.
      { keystroke: "cmd-enter", action: "mod_dialog_submit", context: CONTEXT },
      { keystroke: "cmd-enter", action: "mod_dialog_submit", context: `${CONTEXT} > Input` },
    ]);
  }

  // A text field (InputState, or TextareaState with multiline), drawn with field(t, name).
  // enter(cx): for a one-line field, what Enter does there in place of submitting (the skills search).
  // Enter can reach both the field's submit and key() below, so enter must be harmless when run twice.
  text(name, state, { multiline = false, enter } = {}) {
    this.fields[name] = { state, multiline, enter };
    state.on("focus", (_e, cx) => { this.at = name; cx.notify(); });
    state.on("blur", (_e, cx) => { if (this.at === name) { this.at = null; cx.notify(); } });
    // Enter in a one-line field; a textarea's Enter adds a line, and Cmd+Enter is the mod_dialog_submit binding.
    if (!multiline) state.on("submit", (_e, cx) => (enter ?? this.submit)(cx));
  }

  // Gives name the keyboard (null: the dialog itself), and again a moment later in case opening the
  // dialog took it, unless Tab or a click has moved it on since.
  start(name, cx) {
    this.focusAt(name);
    cx.timer.after(600, (cx) => { if (this.at === name || this.at === null) this.focusAt(name, cx); });
  }

  focusAt(name, cx) {
    this.at = name;
    const field = this.fields[name];
    if (field) field.state.focus();
    else this.handle.focus();
    cx?.notify();
  }

  move(step, cx) {
    const n = this.order.length;
    if (!n) return;
    const i = this.order.indexOf(this.at);
    this.focusAt(this.order[i < 0 ? (step > 0 ? 0 : n - 1) : (i + step + n) % n], cx);
  }

  key(e, cx) {
    const field = this.fields[this.at];
    if (e.key === "escape") this.cancel(cx);
    else if (e.keystroke === "enter" && !field?.multiline) (field?.enter ?? this.submit)(cx);
    else if (this.keys[this.at]?.(e)) cx.notify();
    else return;
    cx.stop_propagation();
  }

  // The dialog's box. Starts a new list of Tab stops: call it first in render().
  frame(t, id) {
    this.order = [];
    this.keys = {};
    this.multiline = false;
    return v_flex().id(id).track_focus(this.handle).key_context(CONTEXT)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_action("mod_dialog_next", (_e, cx) => this.move(1, cx))
      .on_action("mod_dialog_prev", (_e, cx) => this.move(-1, cx))
      .on_action("mod_dialog_submit", (_e, cx) => this.submit(cx))
      .w_full().p(18).bg(t.popover).text_color(t.foreground);
  }

  header(t, title) {
    return h_flex().items_center()
      .child(div().flex_1().text_size(15).font_semibold().child(title))
      .child(div().text_size(11).text_color(t.dim).child("Esc"));
  }

  // The line under the title: what the dialog will do.
  detail(t, text) {
    return div().pt(6).pb(14).text_size(11.5).text_color(t.dim).child(text);
  }

  // A text field registered with text(): accent while it has the keyboard, blocked while error.
  field(t, name, error = false) {
    const { state, multiline } = this.fields[name];
    this.order.push(name);
    if (multiline) this.multiline = true;
    return (multiline ? Textarea.new(state).py(8) : Input.new(state).h(36))
      .px(10).rounded(9).border_1().border_color(error ? t.blocked : this.at === name ? t.accent : t.input)
      .bg(t.background).text_size(12.8).text_color(t.foreground);
  }

  // A Tab stop the dialog holds the keyboard for: onKey(e) answers whether it took the key.
  // Its ring is drawn in the popover color when off, so it takes the same room either way.
  stop(t, name, onKey) {
    this.order.push(name);
    this.keys[name] = onKey;
    return h_flex().px(4).py(2).rounded(6).border_1().border_color(this.at === name ? t.accent : t.popover);
  }

  // flip(cx) changes the value; the dialog redraws after it.
  checkbox(t, name, on, label, flip) {
    return this.stop(t, name, (e) => {
      if (e.keystroke !== "space") return false;
      flip();
      return true;
    }).id(`dialog-${name}`).gap(8).items_center().cursor_pointer()
      .on_click((_e, cx) => { flip(); this.focusAt(name, cx); })
      .child(h_flex().w(16).h(16).rounded(4).border_1().items_center().justify_center()
        .border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
        .text_size(11).text_color(t.accent_foreground).child(on ? "✓" : ""))
      .child(div().text_size(12.5).child(label));
  }

  // A row of chips with Default ("") first; set(value) picks one.
  choice(t, name, label, values, current, set) {
    const all = ["", ...values];
    return this.stop(t, name, (e) => {
      const step = e.key === "right" ? 1 : e.key === "left" ? -1 : 0;
      if (!step) return false;
      set(all[(all.indexOf(current) + step + all.length) % all.length]);
      return true;
    }).gap(4).items_center()
      .child(div().w(48).text_size(12.5).text_color(t.muted).child(label))
      .children(all.map((v) => h_flex().id(`dialog-${name}-${v || "default"}`).h(24).px(9).items_center().rounded(6)
        .border_1().border_color(v === current ? t.accent : t.input).bg(v === current ? t.accent : t.background)
        .text_size(12).text_color(v === current ? t.accent_foreground : t.foreground).cursor_pointer()
        .on_click((_e, cx) => { set(v); this.focusAt(name, cx); }).child(v || "Default")));
  }

  // One line above the buttons, there even when empty so the dialog doesn't jump: an error, or what's under way.
  note(t, text, color) {
    return div().h(16).pt(4).text_size(11).text_color(color ?? t.blocked).child(text || "");
  }

  button(t, id, text, primary, action) {
    return h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
  }

  // The submit key, Cancel and the primary button (busy: its label while it works).
  footer(t, label, busy) {
    return h_flex().pt(12).gap(8).items_center()
      .child(div().flex_1().text_size(11).text_color(t.dim).child(`${this.multiline ? "⌘↩" : "↩"} to ${label.toLowerCase()}`))
      .child(this.button(t, "dialog-cancel", "Cancel", false, (_e, cx) => this.cancel(cx)))
      .child(this.button(t, "dialog-ok", busy || label, true, (_e, cx) => this.submit(cx)));
  }
}
