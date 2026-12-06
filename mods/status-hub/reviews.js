// Each space's pull request (GitHub, gh) or merge request (GitLab, glab), published
// as shared `status.reviews`. Git runs on the space's machine, gh and glab run here
// with the person's own login.
// The GitHub part is ported from my-spaces' pr-status.js, itself adapted from Better
// Sidebar's git/pr-status.js (github.com/munza/herdr-mods, Copyright 2026 Tawsif Aqib,
// Apache License 2.0). ciState() is from cc-status (github.com/digitaltracer/herdr-plugins, MIT).
import { exec, setShared } from "herdr";
import { githubAccount } from "./board/config.js";

const PR_POLL_MS = 60000;
// Branches never looked up: PRs aren't opened from them.
const SKIPPED = new Set(["main", "master", "(detached)"]);
// Where a command or an agent's turn just ended, looked at again at once (not cached), but not
// more often than this: every command in a shell ends a turn.
const NUDGE_GAP_MS = 10000;
// gh as projects.json's account, never another: its token, set inside sh, stays off command lines.
// $0 is the account, "$@" gh's arguments.
const AS_ACCOUNT = 't=$(gh auth token --hostname github.com --user "$0") || exit; GH_TOKEN=$t exec gh "$@"';
const PR_FIELDS =
  "id,number,title,url,state,isDraft,headRefName,headRepository,updatedAt,statusCheckRollup,reviewDecision,mergeStateStatus,autoMergeRequest";
const PR_LIST_FIELDS = "id,number,headRefName,headRepository";
// GitLab pipeline statuses that haven't started running yet.
const PIPELINE_QUEUED = new Set(["pending", "created", "waiting_for_resource", "preparing", "scheduled"]);
// CI that will finish by itself: running, or queued to run.
const ciUnderway = (ci) => ci === "running" || ci === "queued";

const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "ERROR", "STARTUP_FAILURE"]);
// CheckRun statuses that haven't started; WAITING is a deployment waiting on someone's approval.
const RUN_QUEUED = new Set(["QUEUED", "PENDING", "REQUESTED"]);
function ciState(rollup) {
  if (!rollup?.length) return { ci: "none", failed: [] };
  const failed = [];
  let running = false;
  let queued = false;
  let manual = false;
  for (const c of rollup) {
    const result = (c.conclusion || c.state || "").toUpperCase();
    const status = (c.status || "").toUpperCase();
    if (FAILED.has(result)) failed.push({ name: c.name || c.context || "check", url: c.detailsUrl || c.targetUrl || null });
    else if (c.__typename === "CheckRun") {
      if (status === "IN_PROGRESS") running = true;
      else if (status === "WAITING") manual = true;
      else if (RUN_QUEUED.has(status)) queued = true;
    }
    // A status context says PENDING once its CI took the job; EXPECTED: a required one that never reported.
    else if (result === "PENDING") running = true;
    else if (result === "EXPECTED") queued = true;
  }
  let ci = "pass";
  if (failed.length) ci = "fail";
  else if (running) ci = "running";
  else if (queued) ci = "queued";
  else if (manual) ci = "manual";
  return { ci, failed };
}

// Terminal PR states win over draft/CI flags left over from when it was open.
// `tone` is a theme color name: readers draw it as theme()[tone].
// An open one set to merge by itself shows a clock instead of the PR icon; tone and label stay its state's.
function prAppearance(pr) {
  if (pr.state === "MERGED") return { icon: "merged", tone: "ansi5", label: "Merged" };
  if (pr.state === "CLOSED") return { icon: "closed", tone: "ansi1", label: "Closed" };
  if (pr.isDraft) return { icon: "draft", tone: "dim", label: "Draft" };
  const failed = (pr.statusCheckRollup ?? []).some((check) =>
    ["FAILURE", "ERROR", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(
      String(check.conclusion || check.state || check.status).toUpperCase(),
    ),
  );
  const icon = pr.autoMergeRequest ? "auto-merge" : "pull-request";
  const open = (tone, label, ready = false) => ({ icon, tone, label, ready });
  if (pr.mergeStateStatus === "DIRTY") return open("ansi1", "Conflicts");
  if (failed) return open("ansi1", "Checks failed");
  if (pr.reviewDecision === "CHANGES_REQUESTED") return open("ansi3", "Changes requested");
  // CLEAN is GitHub's own "mergeable now": an empty decision means no review is required.
  if (pr.mergeStateStatus === "CLEAN" && (pr.reviewDecision === "APPROVED" || !pr.reviewDecision))
    return open("ansi2", "Ready to merge", true);
  // Approved and only waiting on checks: green, with the sidebar's CI ring beside it.
  const approved = pr.reviewDecision === "APPROVED" || !pr.reviewDecision;
  const ci = ciState(pr.statusCheckRollup).ci;
  if (pr.mergeStateStatus === "BLOCKED" && approved && ciUnderway(ci))
    return open("ansi2", `Approved, checks ${ci}`);
  if (pr.reviewDecision === "REVIEW_REQUIRED") return open("ansi4", "Needs approval");
  // GitHub computes this lazily: unknown until it has.
  if (pr.mergeStateStatus === "UNKNOWN") return open("dim", "Checking");
  if (pr.mergeStateStatus === "BEHIND") return open("ansi3", "Branch behind");
  if (pr.mergeStateStatus === "BLOCKED") return open("ansi3", "Blocked");
  // UNSTABLE (non-required checks failing) and HAS_HOOKS can still be merged.
  return open("ansi2", "Open");
}

function githubItem(pr) {
  const { ci, failed } = ciState(pr.statusCheckRollup);
  const state = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.isDraft ? "draft" : "open";
  return {
    host: "github", repository: pr.repository, number: pr.number, title: pr.title,
    url: pr.url || `https://github.com/${pr.repository}/pull/${pr.number}`,
    state, ci, failed, autoMerge: state === "open" && Boolean(pr.autoMergeRequest),
    updatedAt: pr.updatedAt ?? null, look: prAppearance(pr),
  };
}

// Labels for GitLab's `detailed_merge_status` values that block a merge.
const MR_BLOCKED = {
  ci_must_pass: "Checks must pass",
  ci_still_running: "Checks running",
  discussions_not_resolved: "Discussions open",
  need_rebase: "Needs rebase",
  conflict: "Conflicts",
  blocked_status: "Blocked by another MR",
  merge_request_blocked: "Blocked by another MR",
  external_status_checks: "Status checks pending",
  jira_association_missing: "Jira issue missing",
  security_policy_violations: "Policy violations",
  commits_status: "Commits blocked",
  title_regex: "Title not allowed",
  locked_paths: "Locked paths",
  locked_lfs_files: "Locked LFS files",
  merge_time: "Merge window closed",
  draft_status: "Draft",
  not_open: "Not open",
  broken_status: "Broken",
};

// The same looks for a merge request, from `glab mr view`.
// `approved`: from GitLab's approvals endpoint, only asked while the MR is waiting on CI.
function mrAppearance(state, ci, mr, approved) {
  if (state === "merged") return { icon: "merged", tone: "ansi5", label: "Merged" };
  if (state === "closed") return { icon: "closed", tone: "ansi1", label: "Closed" };
  if (state === "draft") return { icon: "draft", tone: "dim", label: "Draft" };
  const icon = mr.merge_when_pipeline_succeeds ? "auto-merge" : "pull-request";
  const open = (tone, label, ready = false) => ({ icon, tone, label, ready });
  if (mr.has_conflicts) return open("ansi1", "Conflicts");
  if (ci === "fail") return open("ansi1", "Checks failed");
  if (mr.detailed_merge_status === "requested_changes") return open("ansi3", "Changes requested");
  if (mr.detailed_merge_status === "mergeable") return open("ansi2", "Ready to merge", true);
  if (mr.detailed_merge_status === "not_approved") return open("ansi4", "Needs approval");
  // Approved and only waiting on CI: green, with the sidebar's CI ring beside it.
  if (approved && ciUnderway(ci)) return open("ansi2", `Approved, checks ${ci}`);
  // GitLab re-checks lazily (e.g. after the target branch moves): unknown until it has.
  if (["unchecked", "checking", "preparing", "approvals_syncing"].includes(mr.detailed_merge_status))
    return open("dim", "Checking");
  // Anything else isn't mergeable now: never green.
  return open("ansi3", MR_BLOCKED[mr.detailed_merge_status] ?? "Blocked");
}

function gitlabItem(mr, repository, approved) {
  const state = mr.state === "opened" ? (mr.draft ? "draft" : "open") : mr.state === "merged" ? "merged" : "closed";
  const pipeline = mr.head_pipeline?.status;
  let ci = "none";
  if (pipeline === "success") ci = "pass";
  else if (pipeline === "failed" || pipeline === "canceled") ci = "fail";
  else if (pipeline === "running") ci = "running";
  else if (PIPELINE_QUEUED.has(pipeline)) ci = "queued";
  else if (pipeline === "manual") ci = "manual";
  const failed = ci === "fail" ? [{ name: "pipeline", url: mr.head_pipeline.web_url ?? null }] : [];
  return {
    host: "gitlab", repository, number: mr.iid, title: mr.title, url: mr.web_url,
    state, ci, failed, autoMerge: state === "open" && Boolean(mr.merge_when_pipeline_succeeds),
    updatedAt: mr.updated_at ?? null, look: mrAppearance(state, ci, mr, approved),
  };
}

// Only github.com remotes are supported. Never pass an arbitrary remote URL to gh.
function githubRepository(url) {
  return /^(?:https?:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
    url.trim(),
  )?.[1];
}

// gitlab.com or a host whose name contains "gitlab"; nested groups allowed. Never pass
// an arbitrary remote URL to glab: only { host, path } rebuilt from these parts.
function gitlabRepository(url) {
  const m = /^(?:https?:\/\/([\w.-]+)\/|git@([\w.-]+):|ssh:\/\/git@([\w.-]+)(?::\d+)?\/)((?:[\w.-]+\/)+[\w.-]+?)(?:\.git)?\/?$/.exec(
    url.trim(),
  );
  const host = m && (m[1] || m[2] || m[3]).toLowerCase();
  if (!host || !host.includes("gitlab")) return null;
  return { host, path: m[4] };
}

// One observer for the hub. refresh() runs on the hub's fast timer, so it does
// nothing (no task) unless a checkout is due.
export class ReviewStatus {
  constructor() {
    this.places = new Map(); // Current checkout snapshots, replaced on refresh.
    this.checked = new Map(); // Checkout key -> last attempt time and branch.
    this.entries = new Map(); // Checkout key -> { branch, items, error?, refreshing? }.
    this.cache = new Map(); // CLI argument list -> short-lived response cache.
    this.projectIds = new Map(); // "host/path" -> GitLab project id, for the session.
    this.nudged = new Set(); // Checkout keys to look at again at once, skipping the cache.
    this.published = "";
  }

  // places: [{ key, machine, folder, branch, repo, main }], keyed like status.git. A checkout
  // is looked at once a minute, at once when its branch changes, and soon after a command or an
  // agent's turn ends there (`ended`: their keys), and at once, uncached, when asked (`asked`: their keys).
  refresh(places, ended, asked, cx) {
    this.places = new Map(places.filter((place) => place.folder && place.repo && !SKIPPED.has(place.branch)).map((place) => [place.key, place]));
    for (const key of ended) if (this.places.has(key)) this.nudged.add(key);
    // Forgetting the last look makes it due now, past NUDGE_GAP_MS; nudged skips the cache.
    for (const key of asked) if (this.places.has(key)) {
      this.nudged.add(key);
      this.checked.delete(key);
    }
    for (const key of this.nudged) if (!this.places.has(key)) this.nudged.delete(key);
    let gone = false;
    for (const key of this.entries.keys()) if (!this.places.has(key)) {
      this.entries.delete(key);
      gone = true;
    }
    if (gone) this.publish();
    for (const key of this.checked.keys()) if (!this.places.has(key)) this.checked.delete(key);
    for (const [key, value] of this.cache) if (Date.now() - value.at >= PR_POLL_MS) this.cache.delete(key);
    if (this.busy) return;

    const due = [...this.places].filter(([key, place]) => {
      const last = this.checked.get(key);
      if (!last || last.branch !== place.branch) return true;
      const since = Date.now() - last.at;
      return since >= PR_POLL_MS || (this.nudged.has(key) && since >= NUDGE_GAP_MS);
    });
    if (!due.length) return;
    this.busy = true;
    cx.spawn(async () => {
      try {
        for (const [key, place] of due) {
          if (!this.isCurrent(key, place)) continue;
          const fresh = this.nudged.delete(key);
          this.checked.set(key, { at: Date.now(), branch: place.branch });
          // Shown while gh/glab runs: the branch's last items, or none yet.
          const before = this.entries.get(key);
          this.entries.set(key, { ...(before?.branch === place.branch ? before : { branch: place.branch, items: [] }), refreshing: true });
          this.publish();
          try {
            const items = await this.lookup(place, fresh);
            if (this.isCurrent(key, place)) this.entries.set(key, { branch: place.branch, items });
          } catch (error) {
            if (this.isCurrent(key, place)) {
              const previous = this.entries.get(key);
              // Keep the last good items on a network error, never across a branch switch.
              this.entries.set(key, {
                branch: place.branch,
                items: previous?.branch === place.branch ? previous.items : [],
                error: error.message,
              });
            }
          }
          // Not current any more (a branch switch): the entry it marked isn't refreshing either.
          delete this.entries.get(key)?.refreshing;
          this.publish();
        }
      } finally {
        this.busy = false;
      }
    });
  }

  publish() {
    const text = JSON.stringify(Object.fromEntries(this.entries));
    if (text === this.published) return;
    this.published = text;
    setShared("status.reviews", JSON.parse(text));
  }

  // A lookup may finish after a branch switch or the space closing: publish only if current.
  isCurrent(key, place) {
    return this.places.has(key) && this.places.get(key).branch === place.branch;
  }

  // fresh: skip the cache (a turn just ended there).
  async lookup(place, fresh) {
    const git = (args) => exec("git", ["--no-optional-locks", ...args], { cwd: place.folder, on: place.machine });
    // projects.json's account for the repo, read once a GitHub call needs it.
    let account;
    const gh = async (args) => {
      if (account === undefined) account = await githubAccount(place.main);
      return this.gh(args, account, fresh);
    };
    const head = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (head.code !== 0) {
      if (head.code === 1 || /not a git repository/i.test(head.stderr ?? "")) return [];
      throw new Error("Cannot read checkout branch");
    }
    const branch = head.stdout.trim();
    // An explicit binding (`git config branch.<b>.herdr-pr owner/repo#42`) wins over guessing.
    const association = await git(["config", "--get", `branch.${branch}.herdr-pr`]);
    if (association.code !== 0 && association.code !== 1) throw new Error("Cannot read PR association");
    const binding = /^([\w.-]+\/[\w.-]+)#([1-9][0-9]*)$/.exec(association.stdout?.trim() ?? "");
    if (binding) {
      const pr = await gh(["pr", "view", binding[2], "--repo", binding[1], "--json", PR_FIELDS]);
      return [githubItem({ ...pr, repository: binding[1] })];
    }

    const remotes = await git(["remote"]);
    if (remotes.code !== 0) throw new Error("Cannot read Git remotes");
    const github = new Set();
    const gitlab = new Map(); // "host/path" -> { host, path }
    for (const name of remotes.stdout.trim().split(/\r?\n/).filter(Boolean)) {
      const result = await git(["remote", "get-url", name]);
      if (result.code !== 0) throw new Error("Cannot read Git remote URL");
      const repository = githubRepository(result.stdout);
      if (repository) github.add(repository);
      const lab = gitlabRepository(result.stdout);
      if (lab) gitlab.set(`${lab.host}/${lab.path}`, lab);
    }

    const candidates = [];
    const knownHeads = new Set([...github].map((repo) => repo.toLowerCase()));
    for (const repository of github) {
      // Cheap fields first: full fields on a busy branch like a fork-heavy repo's `main` make GitHub 502.
      const found = await gh([
        "pr", "list", "--repo", repository, "--head", branch, "--state", "all", "--limit", "100", "--json", PR_LIST_FIELDS,
      ]);
      for (const head of found) {
        // Branch names aren't unique across forks: only heads in this checkout's own remotes.
        if (head.headRefName !== branch || !knownHeads.has(head.headRepository?.nameWithOwner?.toLowerCase())) continue;
        const pr = await gh(["pr", "view", String(head.number), "--repo", repository, "--json", PR_FIELDS]);
        candidates.push({ ...githubItem({ ...pr, repository }), id: head.id ?? `${repository}#${head.number}` });
      }
    }
    if (gitlab.size) candidates.push(...await this.mergeRequests([...gitlab.values()], branch, fresh));

    const matches = [...new Map(candidates.map(({ id, ...item }) => [id, item])).values()]
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    // A reused branch shows its current PR, not a historical merged one.
    const open = matches.filter((item) => item.state === "open" || item.state === "draft");
    return open.length ? open : matches.slice(0, 1);
  }

  // The branch's merge requests in the checkout's GitLab remotes, each with its own id.
  async mergeRequests(remotes, branch, fresh) {
    const own = new Set();
    for (const r of remotes) own.add(await this.projectId(r));
    const found = [];
    for (const r of remotes) {
      const repo = `https://${r.host}/${r.path}`;
      const list = await this.glab(["mr", "list", "--source-branch", branch, "--all", "-R", repo, "--output", "json"], fresh);
      for (const mr of list) {
        // Branch names aren't unique across forks: only sources in this checkout's own remotes.
        if (mr.source_branch !== branch || !own.has(mr.source_project_id)) continue;
        const full = mr.state === "opened" ? await this.glab(["mr", "view", String(mr.iid), "-R", repo, "--output", "json"], fresh) : mr;
        found.push({ ...gitlabItem(full, r.path, await this.approvedWhileCi(r, full, fresh)), id: `${r.host}/${r.path}!${mr.iid}` });
      }
    }
    return found;
  }

  // Whether an MR blocked only by its running or queued pipeline is approved; false otherwise, without asking.
  async approvedWhileCi(r, mr, fresh) {
    if (!["ci_still_running", "ci_must_pass"].includes(mr.detailed_merge_status)) return false;
    const pipeline = mr.head_pipeline?.status;
    if (pipeline !== "running" && !PIPELINE_QUEUED.has(pipeline)) return false;
    const approvals = await this.glab(["api", "--hostname", r.host, `projects/${mr.project_id}/merge_requests/${mr.iid}/approvals`], fresh);
    return approvals.approved === true;
  }

  async projectId(r) {
    const key = `${r.host}/${r.path}`;
    if (!this.projectIds.has(key)) {
      const project = await this.glab(["api", "--hostname", r.host, `projects/${encodeURIComponent(r.path)}`]);
      this.projectIds.set(key, project.id);
    }
    return this.projectIds.get(key);
  }

  // account: projects.json's github.account, null for gh's active account.
  gh(args, account, fresh) {
    const run = account ? ["sh", ["-c", AS_ACCOUNT, account, ...args]] : ["gh", args];
    return this.query("gh", run, JSON.stringify(["gh", account, ...args]), "GitHub unavailable; check gh auth login", fresh);
  }

  glab(args, fresh) {
    return this.query("glab", ["glab", args], JSON.stringify(["glab", ...args]), "GitLab unavailable; check glab auth login", fresh);
  }

  async query(cli, [program, args], key, unavailable, fresh) {
    const cached = this.cache.get(key);
    if (!fresh && cached && Date.now() - cached.at < PR_POLL_MS) return cached.data;
    const at = Date.now();
    let result;
    try {
      result = await exec(program, args);
    } catch (error) {
      // exec rejects when the program can't start (or on a timeout, which says so).
      if (/time/i.test(String(error?.message ?? error))) throw error;
      throw new Error(`${cli} not installed`);
    }
    // sh's own "not found", when gh runs through it.
    if (result.code === 127) throw new Error(`${cli} not installed`);
    if (result.code !== 0) throw new Error((result.stderr || unavailable).trim());
    const data = JSON.parse(result.stdout);
    this.cache.set(key, { at, data });
    return data;
  }
}
