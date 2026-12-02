import unittest
from datetime import datetime
from datetime import timezone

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


if __name__ == "__main__":
    unittest.main()
