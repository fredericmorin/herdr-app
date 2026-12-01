#!/usr/bin/env python3
"""GitLab inbox for Herdr.

Two sources, one row per merge request (or other to-do target):
- GitLab's pending to-dos: review requests, mentions, reviews, failed pipelines, conflicts.
- What GitLab makes no to-do for: replies in threads you spoke in, comments and approvals
  on your MRs, and unresolved threads waiting on you, from the discussions of every MR you
  wrote or commented on in the last WINDOW_DAYS days (merged and closed ones included).

Draft MRs are left out, yours included, until they're marked ready.

It prints facts only; what is read is the mod's business (main.js).

    inbox.py [fetch]     JSON {me, fetched_at, items}, or {error}
    inbox.py done ID...  marks those to-dos done on GitLab
"""
import functools
import json
import os
import re
import subprocess
import sys
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from datetime import timedelta
from datetime import timezone
from pathlib import Path


CACHE_FILE = Path.home() / ".cache/herdr-inbox/notes.json"
CACHE_VERSION = 2
WINDOW_DAYS = 14
BOTS = re.compile(r"^(dev-agent-flare|service_account_.+|(group|project)_\d+_bot_.+)$")


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


@functools.cache
def host():
    # Explicit, so glab never answers for the GitLab of whatever folder it runs in.
    if os.environ.get("GITLAB_HOST"):
        return os.environ["GITLAB_HOST"]
    result = subprocess.run(
        ["glab", "config", "get", "-g", "host"], capture_output=True, text=True
    )
    return result.stdout.strip() or "gitlab.com"


def glab(path, *flags):
    result = subprocess.run(
        ["glab", "api", "--hostname", host(), *flags, path],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return result.stdout


def get(path):
    return json.loads(glab(path))


def pages(path):
    """Every element of a paginated list."""
    sep = "&" if "?" in path else "?"
    out = glab(f"{path}{sep}per_page=100", "--paginate", "--output", "ndjson")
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
        "project": (todo.get("project") or {}).get("path_with_namespace", ""),
        "title": target.get("title") or todo.get("body") or "",
    }


def todo_url(todo):
    # A mention's to-do links to its note (`#note_123`); group by the MR itself.
    return todo["target_url"].split("#", 1)[0]


def build_items(mrs, notes, todos, since):
    """One item per URL: its pending to-dos, recent events and open threads."""
    items = {}
    for url, mr in mrs.items():
        if mr.get("draft"):
            continue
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
            "project": mr["references"]["full"].rsplit("!", 1)[0],
            "title": mr["title"],
            "todos": [],
            "events": [{"kind": k, "who": w, "at": a} for k, w, a in events],
            "open_threads": open_threads,
        }
    for todo in todos:
        if (todo.get("target") or {}).get("draft"):
            continue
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


def commented_mrs(user_id, since):
    # `after` is a date and exclusive: start a day early.
    after = (since - timedelta(days=1)).date()
    iids = defaultdict(set)
    for event in pages(f"users/{user_id}/events?action=commented&after={after}"):
        note = event.get("note") or {}
        if note.get("noteable_type") == "MergeRequest":
            iids[event["project_id"]].add(note["noteable_iid"])
    mrs = []
    for project, wanted in iids.items():
        query = "&".join(f"iids[]={iid}" for iid in sorted(wanted))
        mrs += pages(f"projects/{project}/merge_requests?state=all&{query}")
    return mrs


def discussions_of(mr):
    return pages(f"projects/{mr['project_id']}/merge_requests/{mr['iid']}/discussions")


def load_cache(me):
    try:
        cache = json.loads(CACHE_FILE.read_text())
    except (OSError, ValueError):
        return {}
    if cache.get("version") != CACHE_VERSION or cache.get("me") != me:
        return {}
    return cache["mrs"]


def save_cache(me, mrs):
    CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
    temporary = CACHE_FILE.with_suffix(".tmp")
    temporary.write_text(json.dumps({"version": CACHE_VERSION, "me": me, "mrs": mrs}))
    temporary.replace(CACHE_FILE)


def fetch():
    since = datetime.now(timezone.utc) - timedelta(days=WINDOW_DAYS)
    user = get("user")
    me = user["username"]
    todos = pages("todos?state=pending")
    mrs = {
        mr["web_url"]: mr
        for mr in pages(
            f"merge_requests?scope=created_by_me&state=all"
            f"&updated_after={since:%Y-%m-%dT%H:%M:%SZ}"
        )
    }
    for mr in commented_mrs(user["id"], since):
        mrs.setdefault(mr["web_url"], mr)

    # Discussions are read again only for MRs that changed since the last fetch.
    cache = load_cache(me)
    stale = [
        mr for url, mr in mrs.items()
        if cache.get(url, {}).get("updated_at") != mr["updated_at"]
    ]
    with ThreadPoolExecutor(8) as pool:
        for mr, discussions in zip(stale, pool.map(discussions_of, stale)):
            mine = mr["author"]["username"] == me
            events, open_threads = classify(discussions, me, mine, since)
            cache[mr["web_url"]] = {
                "updated_at": mr["updated_at"],
                "events": events,
                "open_threads": open_threads,
            }
    cache = {url: cache[url] for url in mrs}
    save_cache(me, cache)
    return {
        "me": me,
        "fetched_at": now(),
        "items": build_items(mrs, cache, todos, since),
    }


def done(ids):
    for todo_id in ids:
        glab(f"todos/{int(todo_id)}/mark_as_done", "--method", "POST")


def main():
    command, *args = sys.argv[1:] or ["fetch"]
    try:
        if command == "fetch":
            print(json.dumps(fetch()))
        elif command == "done":
            done(args)
            print("{}")
        else:
            sys.exit(f"usage: {sys.argv[0]} [fetch | done ID...]")
    except Exception as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(1)


if __name__ == "__main__":
    main()
