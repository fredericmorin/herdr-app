// Tab history: remembers the tabs you leave, across spaces, and `tab-history.back` (ctrl--)
// shows the one before, like VS Code's Go Back. Pressing it again keeps going back. Draws nothing.
// The Board is a tab like any other (its issue-board pane), so it's a place too.

import { View, div } from "gpui-kit";
import { focused, spaces, run, nextCommand, checking } from "herdr";

const LIMIT = 50;

const here = () => focused()?.tab ?? null;

export default class TabHistory extends View {
  init(_props, cx) {
    this.history = []; // tab ids, oldest first
    this.current = here();
    this.target = null; // the tab `back` is going to; changes on the way there aren't recorded
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "back") this.back();
        cx.notify();
      }
    });
  }

  back() {
    const open = new Set(spaces().flatMap((s) => (s.tabs ?? []).map((t) => t.id)));
    while (this.history.length > 0) {
      const tab = this.history.pop();
      if (tab === this.current || !open.has(tab)) continue;
      this.target = tab;
      run("tab.select", { id: tab });
      return;
    }
  }

  // Herdr re-renders on every focus and layout change, so this is where a switch is noticed.
  track() {
    const now = here();
    if (!now || now === this.current) return;
    // Somewhere other than where `back` was going: that trip is over.
    if (this.target && now !== this.target) this.target = null;
    if (this.current && !this.target) {
      this.history.push(this.current);
      if (this.history.length > LIMIT) this.history.shift();
    }
    if (now === this.target) this.target = null;
    this.current = now;
  }

  render() {
    this.track();
    return div();
  }
}
