#!/usr/bin/env python3
"""GitLab, GitHub and Linear inbox for Herdr.

The repos are given as FOLDER, a main checkout as projects.json writes it (~/ allowed); each
source reads the projects their remotes point at, never the whole account.

GitLab, one row per merge request (or other to-do target) of the repos' GitLab projects,
from two sources:
- GitLab's pending to-dos: review requests, mentions, reviews, failed pipelines, conflicts.
- What GitLab makes no to-do for: replies in threads you spoke in, comments and approvals
  on your MRs, and unresolved threads waiting on you, from the discussions of every MR you
  wrote or commented on in the last WINDOW_DAYS days (merged and closed ones included).

Each item says whether its MR is a draft (`draft`); the mod groups those apart.

GitHub, one row per pull request, issue (or the repo's CI, releases…): your unread
notifications in the repos' github.com remotes, as LOGIN (a gh account, or - for gh's
active one). Each notification is one of the row's `todos`.

Linear, one row per issue (or project, document): your unread notifications that are aimed
at you (assignments, mentions, comments and replies, unblocked issues), through the Board's
MCP helper, as each PROFILE's sign-in (a projects.json profile, or - for the one without;
signed in from the Board or Settings). Each notification is one of the row's `todos`; each
row's `account` is its PROFILE.

It prints facts only; what is read is the mod's business (main.js).

    inbox.py fetch FOLDER...                GitLab: JSON {fetched_at, items}, or {error}
    inbox.py done HOST ID...                marks those to-dos done on the GitLab at HOST
    inbox.py github FOLDER LOGIN...         GitHub: JSON {fetched_at, items}, or {error}
    inbox.py github-done LOGIN ID...        marks those notifications done on GitHub
    inbox.py linear PROFILE...              Linear: JSON {fetched_at, items}, or {error}
    inbox.py linear-read PROFILE ID...      marks those notifications read on Linear
"""
import functools
import json
import os
import re
import subprocess
import sys
import tempfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from datetime import timedelta
from datetime import timezone
from pathlib import Path


CACHE_DIR = Path.home() / ".cache/herdr-inbox"
CACHE_VERSION = 2
WINDOW_DAYS = 14
BOTS = re.compile(r"^(dev-agent-flare|service_account_.+|(group|project)_\d+_bot_.+)$")
# Remote URLs gh and glab may be pointed at: the patterns of mods/status-hub/reviews.js.
GITHUB_REMOTE = re.compile(
    r"(?:https?://github\.com/|git@github\.com:|ssh://git@github\.com/)([\w.-]+/[\w.-]+?)(?:\.git)?/?",
    re.ASCII,
)
GITLAB_REMOTE = re.compile(
    r"(?:https?://([\w.-]+)/|git@([\w.-]+):|ssh://git@([\w.-]+)(?::\d+)?/)((?:[\w.-]+/)+[\w.-]+?)(?:\.git)?/?",
    re.ASCII,
)
GITHUB_LOGIN = re.compile(r"[A-Za-z0-9-]+")
# Where a GitHub notification's row links: its thread's own page, else a page of the repo,
# with the ref the row shows.
GITHUB_PAGES = {"PullRequest": "pull", "Issue": "issues", "Commit": "commit"}
GITHUB_REPO_PAGES = {
    "Release": ("releases", "release"),
    "CheckSuite": ("actions", "CI"),
    "Discussion": ("discussions", "discussion"),
}
LINEAR_MCP = Path(__file__).resolve().parent.parent / "status-hub/board/linear-mcp.mjs"
# The Linear notifications that get a row: the ones aimed at you, not status changes or updates.
LINEAR_CATEGORIES = {"mentions", "commentsAndReplies"}
LINEAR_TYPES = {"issueAssignedToYou", "issueUnblocked"}
LINEAR_PAGES = 4


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


def git(folder, *args):
    result = subprocess.run(
        ["git", "-C", os.path.expanduser(folder), *args], capture_output=True, text=True
    )
    if result.returncode != 0:
        raise RuntimeError(f"{folder}: {result.stderr.strip() or 'git failed'}")
    return result.stdout


def remote_urls(folder):
    """The URLs of every remote of the repo in `folder`."""
    return [git(folder, "remote", "get-url", name).strip() for name in git(folder, "remote").split()]


def github_repository(url):
    """owner/repo of a github.com remote URL, else None."""
    match = GITHUB_REMOTE.fullmatch(url.strip())
    return match[1] if match else None


def gitlab_project(url):
    """(host, project path) of a remote URL on a host whose name contains "gitlab", else None."""
    match = GITLAB_REMOTE.fullmatch(url.strip())
    if not match:
        return None
    host = (match[1] or match[2] or match[3]).lower()
    return (host, match[4]) if "gitlab" in host else None


def glab(host, path, *flags):
    # --hostname always, so glab never answers for the GitLab of whatever folder it runs in.
    result = subprocess.run(
        ["glab", "api", "--hostname", host, *flags, path],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return result.stdout


def get(host, path):
    return json.loads(glab(host, path))


def pages(host, path):
    """Every element of a paginated list."""
    sep = "&" if "?" in path else "?"
    out = glab(host, f"{path}{sep}per_page=100", "--paginate", "--output", "ndjson")
    return [json.loads(line) for line in out.splitlines() if line.strip()]


def is_human(username, me):
    return username != me and not BOTS.match(username)


def classify(discussions, me, mine, since):
    """What others did on one MR that GitLab makes no to-do for.

    Returns (events, open_threads): events are [kind, who, at] since `since`;
    replies and comments count only while they still want something from you (you
    haven't answered after them and the thread isn't resolved). open_threads counts
    unresolved threads whose last word isn't yours, on your MR or in a thread you
    spoke in.
    """
    mention = re.compile(rf"@{re.escape(me)}(?![\w.-])")
    events, open_threads = [], 0
    for discussion in discussions:
        notes = discussion["notes"]
        resolvable = [n for n in notes if n.get("resolvable")]
        resolved = bool(resolvable) and all(n.get("resolved") for n in resolvable)
        i_spoke = False
        unanswered = []
        for note in notes:
            who, body, at = note["author"]["username"], note["body"], note["created_at"]
            if who == me:
                if not note["system"]:
                    i_spoke = True
                    unanswered = []
                continue
            if not is_human(who, me) or parse_time(at) < since:
                continue
            if note["system"]:
                if mine and body.startswith("approved"):
                    events.append(["approved", who, at])
                elif mine and body.startswith("requested changes"):
                    events.append(["changes requested", who, at])
            elif mention.search(body):
                continue  # a mention is already a GitLab to-do
            elif i_spoke:
                unanswered.append(["reply", who, at])
            elif mine:
                unanswered.append(["comment", who, at])
        if not resolved:
            events += unanswered
        if (
            resolvable
            and not resolved
            and is_human(notes[-1]["author"]["username"], me)
            and (mine or i_spoke)
        ):
            open_threads += 1
    return events, open_threads


def todo_target(todo):
    target = todo.get("target") or {}
    kind = todo["target_type"]
    if kind == "MergeRequest":
        ref = f"!{target.get('iid')}"
    elif kind in ("Issue", "WorkItem", "Epic"):
        ref = f"#{target.get('iid')}"
    elif kind == "Commit":
        ref = (target.get("short_id") or target.get("id") or "")[:8]
    else:
        ref = kind
    return {
        "url": todo_url(todo),
        "ref": ref,
        "project": todo_project(todo),
        "title": target.get("title") or todo.get("body") or "",
        "draft": bool(target.get("draft")),
    }


def todo_url(todo):
    # A mention's to-do links to its note (`#note_123`); group by the MR itself.
    return todo["target_url"].split("#", 1)[0]


def todo_project(todo):
    return (todo.get("project") or {}).get("path_with_namespace", "")


def mr_project(mr):
    return mr["references"]["full"].rsplit("!", 1)[0]


def in_projects(paths, todos, mrs):
    """The to-dos and MRs (by URL) of the GitLab projects `paths` (lowercase)."""
    return (
        [t for t in todos if todo_project(t).lower() in paths],
        {url: mr for url, mr in mrs.items() if mr_project(mr).lower() in paths},
    )


def build_items(mrs, notes, todos, since):
    """One item per URL: its pending to-dos, recent events and open threads."""
    items = {}
    for url, mr in mrs.items():
        found = notes.get(url) or {"events": [], "open_threads": 0}
        events = [e for e in found["events"] if parse_time(e[2]) >= since]
        open_threads = found["open_threads"]
        if mr["state"] != "opened":
            # Once merged or closed, only people talking to you still matters.
            events = [e for e in events if e[0] in ("reply", "comment")]
            open_threads = 0
        if not events and not open_threads:
            continue
        items[url] = {
            "url": url,
            "ref": f"!{mr['iid']}",
            "project": mr_project(mr),
            "title": mr["title"],
            "draft": bool(mr.get("draft")),
            "todos": [],
            "events": [{"kind": k, "who": w, "at": a} for k, w, a in events],
            "open_threads": open_threads,
        }
    for todo in todos:
        item = items.get(todo_url(todo))
        if item is None:
            item = {**todo_target(todo), "todos": [], "events": [], "open_threads": 0}
            items[item["url"]] = item
        item["todos"].append(
            {
                "id": todo["id"],
                "action": todo["action_name"],
                "who": todo["author"]["username"],
                "at": todo["created_at"],
            }
        )
    return list(items.values())


def commented_mrs(host, user_id, since):
    # `after` is a date and exclusive: start a day early.
    after = (since - timedelta(days=1)).date()
    iids = defaultdict(set)
    for event in pages(host, f"users/{user_id}/events?action=commented&after={after}"):
        note = event.get("note") or {}
        if note.get("noteable_type") == "MergeRequest":
            iids[event["project_id"]].add(note["noteable_iid"])
    mrs = []
    for project, wanted in iids.items():
        query = "&".join(f"iids[]={iid}" for iid in sorted(wanted))
        mrs += pages(host, f"projects/{project}/merge_requests?state=all&{query}")
    return mrs


def discussions_of(host, mr):
    return pages(host, f"projects/{mr['project_id']}/merge_requests/{mr['iid']}/discussions")


def cache_file(host):
    return CACHE_DIR / f"notes-{host}.json"


def load_cache(host, me):
    try:
        cache = json.loads(cache_file(host).read_text())
    except (OSError, ValueError):
        return {}
    if cache.get("version") != CACHE_VERSION or cache.get("me") != me:
        return {}
    return cache["mrs"]


def save_cache(host, me, mrs):
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    temporary = cache_file(host).with_suffix(".tmp")
    temporary.write_text(json.dumps({"version": CACHE_VERSION, "me": me, "mrs": mrs}))
    temporary.replace(cache_file(host))


def gitlab_projects(folders):
    """{host: {project path, lowercase}} of the repos' GitLab remotes."""
    projects = defaultdict(set)
    for folder in folders:
        found = [p for p in map(gitlab_project, remote_urls(folder)) if p]
        if not found:
            raise RuntimeError(f"{folder}: no GitLab remote")
        for host, path in found:
            projects[host].add(path.lower())
    return projects


def fetch(folders):
    items = []
    for host, paths in gitlab_projects(folders).items():
        items += fetch_host(host, paths)
    return {"fetched_at": now(), "items": items}


def fetch_host(host, paths):
    """The items of the GitLab projects `paths` (lowercase) on `host`."""
    since = datetime.now(timezone.utc) - timedelta(days=WINDOW_DAYS)
    user = get(host, "user")
    me = user["username"]
    todos = pages(host, "todos?state=pending")
    mrs = {
        mr["web_url"]: mr
        for mr in pages(
            host,
            f"merge_requests?scope=created_by_me&state=all"
            f"&updated_after={since:%Y-%m-%dT%H:%M:%SZ}",
        )
    }
    for mr in commented_mrs(host, user["id"], since):
        mrs.setdefault(mr["web_url"], mr)
    todos, mrs = in_projects(paths, todos, mrs)

    # Discussions are read again only for MRs that changed since the last fetch.
    cache = load_cache(host, me)
    stale = [
        mr for url, mr in mrs.items()
        if cache.get(url, {}).get("updated_at") != mr["updated_at"]
    ]
    with ThreadPoolExecutor(8) as pool:
        found = pool.map(functools.partial(discussions_of, host), stale)
        for mr, discussions in zip(stale, found):
            mine = mr["author"]["username"] == me
            events, open_threads = classify(discussions, me, mine, since)
            cache[mr["web_url"]] = {
                "updated_at": mr["updated_at"],
                "events": events,
                "open_threads": open_threads,
            }
    cache = {url: cache[url] for url in mrs}
    save_cache(host, me, cache)
    return build_items(mrs, cache, todos, since)


def done(host, ids):
    for todo_id in ids:
        glab(host, f"todos/{int(todo_id)}/mark_as_done", "--method", "POST")


def gh_env(login):
    """The environment gh runs in as `login` (-: gh's active account). The token stays off
    command lines."""
    if login == "-":
        return None
    if not GITHUB_LOGIN.fullmatch(login):
        raise RuntimeError(f"not a GitHub login: {login}")
    result = subprocess.run(
        ["gh", "auth", "token", "--hostname", "github.com", "--user", login],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or f"gh isn't logged in as {login}")
    return {**os.environ, "GH_TOKEN": result.stdout.strip()}


def gh(env, path, *flags):
    result = subprocess.run(
        ["gh", "api", "--hostname", "github.com", *flags, path],
        env=env,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return result.stdout


def github_target(notification):
    """(url, ref) of a GitHub notification's row."""
    repo = notification["repository"]["html_url"]
    subject = notification["subject"]
    kind = subject.get("type", "")
    last = (subject.get("url") or "").rsplit("/", 1)[-1]
    if kind in GITHUB_PAGES and last:
        return f"{repo}/{GITHUB_PAGES[kind]}/{last}", last[:8] if kind == "Commit" else f"#{last}"
    if kind in GITHUB_REPO_PAGES:
        page, ref = GITHUB_REPO_PAGES[kind]
        return f"{repo}/{page}", ref
    return repo, kind


def github_items(notifications, login):
    """One item per GitHub page (pull request, issue, the repo's CI…), its notifications newest first."""
    items = {}
    for n in notifications:
        url, ref = github_target(n)
        item = items.get(url)
        if item is None:
            item = {
                "source": "github",
                "account": login,
                "url": url,
                "ref": ref,
                "project": n["repository"]["full_name"],
                "title": n["subject"].get("title") or "",
                "draft": False,
                "todos": [],
                "events": [],
                "open_threads": 0,
            }
            items[url] = item
        item["todos"].append({"id": n["id"], "action": n.get("reason", ""), "at": n["updated_at"]})
    for item in items.values():
        item["todos"].sort(key=lambda t: parse_time(t["at"]), reverse=True)
    return list(items.values())


def fetch_github(pairs):
    """pairs: [(folder, login)]. Unread notifications only: GitHub's default."""
    repos = defaultdict(set)
    for folder, login in pairs:
        found = [r for r in map(github_repository, remote_urls(folder)) if r]
        if not found:
            raise RuntimeError(f"{folder}: no github.com remote")
        repos[login].update(found)
    items = []
    for login, names in repos.items():
        env = gh_env(login)
        for repo in sorted(names):
            out = gh(env, f"repos/{repo}/notifications?per_page=50", "--paginate", "--jq", ".[]")
            notifications = [json.loads(line) for line in out.splitlines() if line.strip()]
            items += github_items(notifications, login)
    return {"fetched_at": now(), "items": items}


def github_done(login, ids):
    env = gh_env(login)
    for thread_id in ids:
        gh(env, f"notifications/threads/{int(thread_id)}", "--method", "DELETE")


def linear(profile, command, *args):
    """One run of the Board's Linear helper as PROFILE's sign-in ("-": the one without a
    profile): its JSON reply, or a RuntimeError."""
    signin = [] if profile == "-" else ["--profile", profile]
    result = subprocess.run(
        ["node", str(LINEAR_MCP), *signin, command, *args], capture_output=True, text=True
    )
    try:
        out = json.loads(result.stdout.strip().splitlines()[-1])
    except (IndexError, ValueError):
        raise RuntimeError(
            result.stderr.strip() or result.stdout.strip() or f"node exited {result.returncode}"
        )
    if not out.get("ok"):
        if out.get("status") == 0:
            who = "" if profile == "-" else f" as {profile}"
            raise RuntimeError(
                f"not signed in{who}: sign in to Linear from the Board or Settings → Projects"
            )
        raise RuntimeError(out.get("error") or "the Linear helper failed")
    return out


def linear_items(notifications, now):
    """One item per Linear issue (or project, document) from the notifications worth a row."""
    items = {}
    for n in notifications:
        if n.get("archivedAt"):
            continue
        if n.get("snoozedUntilAt") and parse_time(n["snoozedUntilAt"]) > now:
            continue
        if n.get("category") not in LINEAR_CATEGORIES and n.get("type") not in LINEAR_TYPES:
            continue
        # A comment's notification links to it (`#comment-…`); group by the issue itself.
        url = n["url"].split("#", 1)[0]
        item = items.get(url)
        if item is None:
            issue = re.search(r"/issue/([A-Z][A-Z0-9]*-\d+)", url)
            page = re.match(r"https://linear\.app/[^/]+/([^/]+)", url)
            item = {
                "source": "linear",
                "url": url,
                "ref": issue[1] if issue else (page[1] if page else n.get("type", "")),
                "project": "Linear",
                "title": n.get("title") or "",
                "draft": False,
                "todos": [],
                "events": [],
                "open_threads": 0,
            }
            items[url] = item
        item["todos"].append(
            {
                "id": n["id"],
                "action": n.get("type", ""),
                "at": n["createdAt"],
                "note": n.get("subtitle") or "",
            }
        )
    for item in items.values():
        item["todos"].sort(key=lambda t: parse_time(t["at"]), reverse=True)
    return list(items.values())


def fetch_linear(profiles):
    items = []
    for profile in profiles:
        notifications = []
        args = {"unreadOnly": True, "limit": 250}
        for _ in range(LINEAR_PAGES):
            page = linear(profile, "call", "get_notifications", json.dumps(args))["value"]
            notifications += page.get("notifications") or []
            if not page.get("hasNextPage") or not page.get("cursor"):
                break
            args["cursor"] = page["cursor"]
        for item in linear_items(notifications, datetime.now(timezone.utc)):
            # Done goes to the sign-in that saw it.
            item["account"] = profile
            items.append(item)
    return {"fetched_at": now(), "items": items}


def linear_read(profile, ids):
    calls = [{"tool": "mark_notification", "args": {"id": i, "read": True}} for i in ids]
    # Through a file the helper reads and deletes: endpoint security kills `node` given an
    # argument over ~1 KB.
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as file:
        json.dump(calls, file)
    for result in linear(profile, "batch", f"@{file.name}")["results"]:
        if not result.get("ok"):
            raise RuntimeError(result.get("error") or "Linear refused to mark it read")


def main():
    command, *args = sys.argv[1:] or [""]
    try:
        if command == "fetch":
            print(json.dumps(fetch(args)))
        elif command == "done" and args:
            done(args[0], args[1:])
            print("{}")
        elif command == "github" and len(args) % 2 == 0:
            print(json.dumps(fetch_github(list(zip(args[0::2], args[1::2])))))
        elif command == "github-done" and args:
            github_done(args[0], args[1:])
            print("{}")
        elif command == "linear" and args:
            print(json.dumps(fetch_linear(args)))
        elif command == "linear-read" and args:
            linear_read(args[0], args[1:])
            print("{}")
        else:
            sys.exit(
                f"usage: {sys.argv[0]} fetch FOLDER... | done HOST ID... | github FOLDER LOGIN..."
                " | github-done LOGIN ID... | linear PROFILE... | linear-read PROFILE ID..."
            )
    except Exception as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
