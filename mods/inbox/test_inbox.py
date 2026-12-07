import json
import os
import subprocess
import unittest
from datetime import datetime
from datetime import timezone
from unittest import mock

import inbox


ME = "me"
SINCE = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)
OLD = "2026-11-19T09:00:00.000Z"
T1 = "2026-11-20T10:00:00.000Z"
T2 = "2026-11-20T11:00:00.000Z"
T3 = "2026-11-20T12:00:00.000Z"
T4 = "2026-11-20T13:00:00.000Z"


def note(who, at, body="hello", system=False, resolvable=False, resolved=False):
    return {
        "author": {"username": who},
        "body": body,
        "created_at": at,
        "system": system,
        "resolvable": resolvable,
        "resolved": resolved,
    }


def thread(*notes, resolved=False):
    return {
        "notes": [
            {**n, "resolvable": not n["system"], "resolved": resolved} for n in notes
        ]
    }


def event(who, at, body):
    return {"notes": [note(who, at, body, system=True)]}


def classify(*discussions, mine):
    return inbox.classify(list(discussions), ME, mine, SINCE)


class ClassifyTest(unittest.TestCase):
    def test_replies_on_someone_elses_merge_request(self):
        events, open_threads = classify(
            thread(note("rytis", T1), note(ME, T2), note("nikola", T3)),
            thread(note("rytis", T1)),
            thread(note(ME, T1), note("rytis", T2), resolved=True),
            mine=False,
        )
        self.assertEqual(events, [["reply", "nikola", T3]])
        self.assertEqual(open_threads, 1)

    def test_answered_or_resolved_threads_want_nothing(self):
        events, open_threads = classify(
            thread(note(ME, T1), note("nikola", T2), note(ME, T3)),
            thread(note(ME, T1), note("nikola", T2), note(ME, T3), note("rytis", T4)),
            thread(note(ME, T1), note("nikola", T2), resolved=True),
            mine=False,
        )
        self.assertEqual(events, [["reply", "rytis", T4]])
        self.assertEqual(open_threads, 1)

    def test_activity_on_my_merge_request(self):
        events, open_threads = classify(
            thread(note("fred", T1)),
            thread(note("dev-agent-flare", T1)),
            thread(note("project_42_bot_abc", T1)),
            thread(note("jordan", T2), resolved=True),
            thread(note(ME, T1), note("rytis", T2)),
            thread(note("rytis", T2), note(ME, T3)),
            event("fred", T3, "approved this merge request"),
            event("fred", T4, "requested changes"),
            event("fred", T4, "added 1 commit"),
            mine=True,
        )
        self.assertEqual(
            events,
            [
                ["comment", "fred", T1],
                ["reply", "rytis", T2],
                ["approved", "fred", T3],
                ["changes requested", "fred", T4],
            ],
        )
        self.assertEqual(open_threads, 2)

    def test_mentions_are_left_to_gitlab_todos(self):
        events, _ = classify(
            thread(note(ME, T1), note("nikola", T2, f"@{ME} done")),
            thread(note(ME, T1), note("nikola", T3, f"cc @{ME}.bot")),
            mine=False,
        )
        self.assertEqual(events, [["reply", "nikola", T3]])

    def test_notes_before_the_window_are_dropped(self):
        events, open_threads = classify(
            thread(note(ME, OLD), note("nikola", OLD)), mine=False
        )
        self.assertEqual(events, [])
        self.assertEqual(open_threads, 1)


def merge_request(iid, state="opened"):
    return {
        "iid": iid,
        "state": state,
        "title": f"MR {iid}",
        "references": {"full": f"group/repo!{iid}"},
    }


def todo(todo_id, url, action="review_requested", kind="MergeRequest", target=None):
    return {
        "id": todo_id,
        "action_name": action,
        "author": {"username": "benoit"},
        "created_at": T4,
        "target_type": kind,
        "target_url": url,
        "target": target or {"iid": 7, "title": "Their MR"},
        "project": {"path_with_namespace": "group/repo"},
    }


class BuildItemsTest(unittest.TestCase):
    def test_to_dos_and_notes_merge_by_url_drafts_flagged(self):
        mrs = {
            "u1": merge_request(1),
            "u2": merge_request(2),
            "u3": merge_request(3),
            "u4": merge_request(4, state="merged"),
            "u5": merge_request(5, state="merged"),
            "u6": {**merge_request(6), "draft": True},
        }
        notes = {
            "u1": {"events": [["reply", "nikola", T2], ["reply", "rytis", OLD]], "open_threads": 0},
            "u2": {"events": [], "open_threads": 0},
            "u3": {"events": [], "open_threads": 1},
            "u4": {"events": [["approved", "fred", T2], ["comment", "fred", T3]], "open_threads": 1},
            "u5": {"events": [["approved", "fred", T2]], "open_threads": 1},
            "u6": {"events": [["comment", "fred", T3]], "open_threads": 1},
        }
        todos = [
            todo(10, "u1#note_99", action="mentioned"),
            todo(11, "u7"),
            todo(12, "c1", kind="Commit", target={"short_id": "abc12345", "title": "fix"}),
            todo(13, "u8", target={"iid": 8, "title": "Draft: theirs", "draft": True}),
        ]
        items = {i["url"]: i for i in inbox.build_items(mrs, notes, todos, SINCE)}
        self.assertEqual(sorted(items), ["c1", "u1", "u3", "u4", "u6", "u7", "u8"])
        self.assertEqual(
            sorted(url for url, i in items.items() if i["draft"]), ["u6", "u8"]
        )
        self.assertEqual(
            (items["u4"]["events"], items["u4"]["open_threads"]),
            ([{"kind": "comment", "who": "fred", "at": T3}], 0),
        )
        self.assertEqual(
            items["u1"],
            {
                "url": "u1",
                "ref": "!1",
                "project": "group/repo",
                "title": "MR 1",
                "draft": False,
                "todos": [{"id": 10, "action": "mentioned", "who": "benoit", "at": T4}],
                "events": [{"kind": "reply", "who": "nikola", "at": T2}],
                "open_threads": 0,
            },
        )
        self.assertEqual(items["u3"]["open_threads"], 1)
        self.assertEqual(
            (items["u7"]["ref"], items["u7"]["title"], len(items["u7"]["todos"])),
            ("!7", "Their MR", 1),
        )
        self.assertEqual(items["c1"]["ref"], "abc12345")


ISSUE = "https://linear.app/acme/issue/DE-683/slow-endpoint"
PROJECT = "https://linear.app/acme/project/eu-ingestion-d3d98a391903"
NOW = datetime(2026, 11, 21, 0, 0, tzinfo=timezone.utc)


def notification(nid, url, kind, category, at, subtitle="", snoozed=None, archived=None):
    return {
        "id": nid,
        "type": kind,
        "category": category,
        "title": "Slow endpoint",
        "subtitle": subtitle,
        "url": url,
        "createdAt": at,
        "readAt": None,
        "archivedAt": archived,
        "snoozedUntilAt": snoozed,
    }


class LinearItemsTest(unittest.TestCase):
    def test_direct_notifications_grouped_by_page(self):
        items = inbox.linear_items(
            [
                notification("n1", f"{ISSUE}#comment-1", "issueNewComment", "commentsAndReplies", T1, "Ana commented: hi"),
                notification("n2", ISSUE, "issueAssignedToYou", "assignments", T3, "Assigned by Ana"),
                notification("n3", f"{ISSUE}#comment-2", "issueCommentMention", "mentions", T2, "Bo mentioned you"),
                notification("n4", "https://linear.app/acme/issue/PLA-617/keda", "issueUnblocked", "statusChanges", T1),
                notification("n5", "https://linear.app/acme/issue/DE-680/done", "issueStatusChanged", "statusChanges", T1),
                notification("n6", f"{PROJECT}/activity#project-update-1", "projectUpdateCreated", "postsAndUpdates", T1),
                notification("n7", f"{PROJECT}/overview#comment-3", "projectUpdateCommentMention", "mentions", T1),
            ],
            NOW,
        )
        by_ref = {i["ref"]: i for i in items}
        self.assertEqual(sorted(by_ref), ["DE-683", "PLA-617", "project"])
        self.assertEqual(
            by_ref["DE-683"],
            {
                "source": "linear",
                "url": ISSUE,
                "ref": "DE-683",
                "project": "Linear",
                "title": "Slow endpoint",
                "draft": False,
                "todos": [
                    {"id": "n2", "action": "issueAssignedToYou", "at": T3, "note": "Assigned by Ana"},
                    {"id": "n3", "action": "issueCommentMention", "at": T2, "note": "Bo mentioned you"},
                    {"id": "n1", "action": "issueNewComment", "at": T1, "note": "Ana commented: hi"},
                ],
                "events": [],
                "open_threads": 0,
            },
        )
        self.assertEqual(by_ref["project"]["url"], f"{PROJECT}/overview")

    def test_snoozed_and_archived_are_left_out(self):
        items = inbox.linear_items(
            [
                notification("n1", ISSUE, "issueNewComment", "commentsAndReplies", T1, snoozed="2026-11-22T00:00:00Z"),
                notification("n2", ISSUE, "issueNewComment", "commentsAndReplies", T2, archived=T3),
                notification("n3", ISSUE, "issueNewComment", "commentsAndReplies", T3, snoozed="2026-11-20T00:00:00Z"),
            ],
            NOW,
        )
        self.assertEqual([[t["id"] for t in i["todos"]] for i in items], [["n3"]])


def helper_run(replies, calls):
    """A subprocess.run stand-in for the Linear helper: records each argv (with a batch
    file's calls read in place of @file, which it deletes like the helper) and answers
    replies[profile], the profile being --profile's value or "-"."""

    def run(argv, **_):
        argv = list(argv)
        profile = argv[argv.index("--profile") + 1] if "--profile" in argv else "-"
        if argv[-1].startswith("@"):
            path = argv[-1][1:]
            with open(path) as file:
                argv[-1] = json.load(file)
            os.remove(path)
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0, stdout=json.dumps(replies[profile]) + "\n", stderr="")

    return run


class LinearProfilesTest(unittest.TestCase):
    def test_each_profile_fetched_as_its_sign_in_and_rows_tagged(self):
        page = lambda nid: {"ok": True, "value": {"notifications": [
            notification(nid, ISSUE, "issueAssignedToYou", "assignments", T1)], "hasNextPage": False}}
        calls = []
        with mock.patch.object(inbox.subprocess, "run", helper_run({"work": page("w1"), "-": page("d1")}, calls)):
            out = inbox.fetch_linear(["work", "-"])
        self.assertEqual([c[2:4] for c in calls], [["--profile", "work"], ["call", "get_notifications"]])
        self.assertEqual([(i["account"], i["todos"][0]["id"]) for i in out["items"]], [("work", "w1"), ("-", "d1")])

    def test_read_goes_to_the_rows_profile(self):
        calls = []
        reply = {"ok": True, "results": [{"ok": True}, {"ok": True}]}
        with mock.patch.object(inbox.subprocess, "run", helper_run({"work": reply}, calls)):
            inbox.linear_read("work", ["n1", "n2"])
        self.assertEqual(calls[0][2:5], ["--profile", "work", "batch"])
        self.assertEqual([c["args"]["id"] for c in calls[0][5]], ["n1", "n2"])

    def test_not_signed_in_names_the_profile(self):
        calls = []
        refused = {"ok": False, "status": 0, "error": "not signed in to Linear"}
        with mock.patch.object(inbox.subprocess, "run", helper_run({"personal": refused}, calls)):
            with self.assertRaisesRegex(RuntimeError, "not signed in as personal"):
                inbox.fetch_linear(["personal"])


class RemotesTest(unittest.TestCase):
    def test_gitlab_project(self):
        self.assertEqual(
            inbox.gitlab_project("git@gitlab.com:flaresystems/pyro.git\n"),
            ("gitlab.com", "flaresystems/pyro"),
        )
        self.assertEqual(
            inbox.gitlab_project("https://GitLab.example.com/a/b/c"),
            ("gitlab.example.com", "a/b/c"),
        )
        self.assertEqual(
            inbox.gitlab_project("ssh://git@gitlab.com:2222/group/repo.git"),
            ("gitlab.com", "group/repo"),
        )
        self.assertIsNone(inbox.gitlab_project("git@github.com:me/repo.git"))
        self.assertIsNone(inbox.gitlab_project("/some/local/path"))

    def test_github_repository(self):
        self.assertEqual(inbox.github_repository("git@github.com:me/repo.git"), "me/repo")
        self.assertEqual(inbox.github_repository("https://github.com/me/my.repo/"), "me/my.repo")
        self.assertIsNone(inbox.github_repository("git@gitlab.com:me/repo.git"))
        self.assertIsNone(inbox.github_repository("https://github.com/me/repo/extra"))


class InProjectsTest(unittest.TestCase):
    def test_only_the_given_projects_case_ignored(self):
        other = {**merge_request(2), "references": {"full": "group/other!2"}}
        theirs = {**todo(11, "u7"), "project": {"path_with_namespace": "group/other"}}
        todos, mrs = inbox.in_projects(
            {"group/repo"},
            [{**todo(10, "u1"), "project": {"path_with_namespace": "Group/Repo"}}, theirs],
            {"u1": merge_request(1), "u2": other},
        )
        self.assertEqual([t["id"] for t in todos], [10])
        self.assertEqual(sorted(mrs), ["u1"])


REPO = {"full_name": "me/repo", "html_url": "https://github.com/me/repo"}


def github_notification(nid, kind, url, at, reason="subscribed", title="Fix it"):
    return {
        "id": nid,
        "reason": reason,
        "updated_at": at,
        "repository": REPO,
        "subject": {"type": kind, "url": url, "title": title},
    }


class GithubItemsTest(unittest.TestCase):
    def test_one_row_per_page(self):
        api = "https://api.github.com/repos/me/repo"
        items = inbox.github_items(
            [
                github_notification("1", "PullRequest", f"{api}/pulls/12", T2, "review_requested"),
                github_notification("2", "Issue", f"{api}/issues/7", T1, "mention"),
                github_notification("3", "CheckSuite", None, T3, "ci_activity", "CI failed"),
                github_notification("4", "CheckSuite", None, T1, "ci_activity", "CI failed"),
                github_notification("5", "Commit", f"{api}/commits/0123456789abcdef", T1),
                github_notification("6", "Release", f"{api}/releases/99", T1),
            ],
            "me",
        )
        by_url = {i["url"]: i for i in items}
        self.assertEqual(
            {url: i["ref"] for url, i in by_url.items()},
            {
                "https://github.com/me/repo/pull/12": "#12",
                "https://github.com/me/repo/issues/7": "#7",
                "https://github.com/me/repo/actions": "CI",
                "https://github.com/me/repo/commit/0123456789abcdef": "01234567",
                "https://github.com/me/repo/releases": "release",
            },
        )
        self.assertEqual(
            by_url["https://github.com/me/repo/pull/12"],
            {
                "source": "github",
                "account": "me",
                "url": "https://github.com/me/repo/pull/12",
                "ref": "#12",
                "project": "me/repo",
                "title": "Fix it",
                "draft": False,
                "todos": [{"id": "1", "action": "review_requested", "at": T2}],
                "events": [],
                "open_threads": 0,
            },
        )
        self.assertEqual(
            [t["id"] for t in by_url["https://github.com/me/repo/actions"]["todos"]], ["3", "4"]
        )


if __name__ == "__main__":
    unittest.main()
