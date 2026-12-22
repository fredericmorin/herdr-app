// Status hub: the one place that fetches each space's git facts, its repos' worktrees,
// its PR/MR status and the focused space's issue board, published as shared `status.*`
// keys for other mods to read; the Board asks for tracker actions through `status.requests`
// (contract: README.md). Draws nothing; runs as a floating block.

import { View, div } from "gpui-kit";
import { checking, shared } from "herdr";
import { GitStatus } from "./git.js";
import { FetchStatus } from "./fetch.js";
import { ReviewStatus } from "./reviews.js";
import { BoardHub } from "./board.js";

export default class StatusHub extends View {
  init(_props, cx) {
    if (checking()) return;
    this.git = new GitStatus();
    this.fetches = new FetchStatus();
    this.reviews = new ReviewStatus();
    this.board = new BoardHub(cx);
    this.lastLook = Date.now(); // the last status.look taken
    // Cheap when nothing is due: no git runs, no task (see GitStatus.due, FetchStatus.due).
    cx.timer.every(250, (cx) => {
      this.git.tick(cx);
      this.fetches.tick(this.git, cx);
      this.reviews.refresh(this.git.places(), this.git.takeEnded(), this.takeLook(), cx);
    });
  }

  // A place the sidebar (my-sheet-side) asked to look at now (a click on the already selected row), at most one.
  takeLook() {
    const look = shared("status.look");
    if (!look?.where || !(look.at > this.lastLook)) return [];
    this.lastLook = look.at;
    return [look.where];
  }

  render(cx) {
    this.board?.render(cx);
    return div();
  }

  async close() {
    this.git?.close();
  }
}
