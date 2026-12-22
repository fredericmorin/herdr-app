// Fetches origin for each open space's repo in the background, so git.js's ahead/behind
// counts are against what's on the server now. Published as shared `status.fetch`.
// Also pulls a checkout when the sidebar asks for it (shared `status.pull`).

import { exec, machines, notify, setShared, shared, window } from "herdr";

const EVERY = 5 * 60000;
const RETRY = 60000; // after a failed one (the network isn't up yet after a sleep)
const AT_ONCE = 3;
const TIMEOUT = 120000;
// Saved credentials work, but nothing may stop to ask for a login (as git-graph's FETCH).
const NO_PROMPT = ["GCM_INTERACTIVE=0", "GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS="];
// The person's own FETCH_HEAD stays theirs.
const FETCH = [...NO_PROMPT, "git", "fetch", "--quiet", "--no-write-fetch-head", "origin"];
// --no-rebase: with pull.rebase set, git refuses on any uncommitted change, even in files the pull doesn't touch.
const PULL = [...NO_PROMPT, "git", "pull", "--ff-only", "--no-rebase", "--quiet"];

export class FetchStatus {
  constructor() {
    this.fetched = {}; // repo -> { at?, error? }
    this.tried = {}; // repo -> when its last fetch ended
    this.running = new Set(); // repos being fetched or pulled
    this.pulls = new Map(); // checkout asked to pull, waiting for its repo -> its status.pull
    this.lastPull = Date.now(); // the last status.pull taken
    // A restart or a reload goes on from the fetches still fresh; the others are due now anyway.
    for (const [repo, last] of Object.entries(shared("status.fetch") ?? {})) {
      if (last.error || Date.now() - last.at > EVERY) continue;
      this.fetched[repo] = last;
      this.tried[repo] = last.at;
    }
  }

  // git: the hub's GitStatus.
  tick(git, cx) {
    this.takePull(git, cx);
    if (!window()?.visible) return;
    const ready = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name));
    for (const g of Object.values(git.git)) {
      if (this.running.size >= AT_ONCE) return;
      if (!g || this.running.has(g.repo) || !this.due(g.repo)) continue;
      if (ready.has(JSON.parse(g.repo)[0])) this.fetch(g.repo, git, cx);
    }
  }

  due(repo) {
    const wait = this.fetched[repo]?.error ? RETRY : EVERY;
    return Date.now() - (this.tried[repo] ?? 0) > wait;
  }

  fetch(repo, git, cx) {
    this.running.add(repo);
    cx.spawn(async (cx) => {
      // In the repo's own .git folder: a space's checkout can be gone.
      const [on, cwd] = JSON.parse(repo);
      let error = null;
      try {
        const origin = await exec("git", ["config", "--get", "remote.origin.url"], { cwd, on });
        if (origin.code !== 0) {
          this.finish(repo, null);
          return;
        }
        const r = await exec("env", FETCH, { cwd, on, timeout: TIMEOUT });
        // The first line says why; ssh failures end with git's general advice.
        if (r.code !== 0) error = r.stderr.trim().split("\n")[0] || "git fetch failed";
      } catch (e) {
        error = String(e?.message ?? e);
      }
      this.finish(repo, error ? { ...this.fetched[repo], error } : { at: Date.now() });
      if (!error) this.refresh(repo, git, cx);
    });
  }

  // Every place in the repo: they share its remote branches.
  refresh(repo, git, cx) {
    git.refreshGit(Object.keys(git.git).filter((k) => git.git[k]?.repo === repo), cx);
  }

  // A Cmd-click on the sidebar's ↓N: pulled once, after the repo's running fetch or pull
  // (two at a time in one repo fail on each other's ref locks).
  takePull(git, cx) {
    const ask = shared("status.pull");
    if (ask?.at > this.lastPull) {
      this.lastPull = ask.at;
      this.pulls.set(JSON.stringify([ask.repo, ask.top]), ask);
    }
    for (const [key, { repo, top }] of this.pulls) {
      if (this.running.has(repo)) continue;
      this.pulls.delete(key);
      this.pull(repo, top, git, cx);
    }
  }

  pull(repo, top, git, cx) {
    this.running.add(repo);
    cx.spawn(async (cx) => {
      const [on] = JSON.parse(repo);
      let error = null;
      try {
        const r = await exec("env", PULL, { cwd: top, on, timeout: TIMEOUT });
        const lines = r.stderr.split("\n").filter((l) => !l.startsWith("hint:"));
        if (r.code !== 0) error = lines.join("\n").trim() || "git pull --ff-only failed";
      } catch (e) {
        error = String(e?.message ?? e);
      }
      this.running.delete(repo);
      if (error) notify({ title: `Couldn't pull ${top.split("/").pop()}`, body: error, level: "error" });
      this.refresh(repo, git, cx);
    });
  }

  // entry: what to publish for the repo, null without an origin.
  finish(repo, entry) {
    this.running.delete(repo);
    this.tried[repo] = Date.now();
    if (!entry && !this.fetched[repo]) return;
    if (entry) this.fetched[repo] = entry;
    else delete this.fetched[repo];
    setShared("status.fetch", { ...this.fetched });
  }
}
