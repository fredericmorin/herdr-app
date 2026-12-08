#!/usr/bin/env python3
"""Helpers for the herdr-upgrade skill: fix mods/patcher's patches after a Herdr upgrade.

  upgrade.py prepare WORK       new/ (Herdr's originals now), old/ (the ones the installed copies came from), status
  upgrade.py fix NAME WORK      fix/NAME/a (new + base + NEEDS) and fix/NAME/b (a + NAME, failed hunks left as .rej)
  upgrade.py mkpatch NAME WORK [--u1]
                                fixed/NAME.patch from fix/NAME; keeps the old patch's sections that still fit;
                                --u1: the sections it writes get one line of context (diff -U1)
  upgrade.py verify WORK        every patch on new/ (fixed/ over patches/): alone, in order, reversed; checks
  upgrade.py installed WORK     the installed copies match verify's build; patcher.error; app errors
  upgrade.py mods               herdr-app check on our own mods; commands and layout ids they name that Herdr lacks

WORK is a scratch folder. Nothing under ~/.config/herdr-app is written.
"""
import filecmp, json, os, re, shutil, subprocess, sys, tempfile

H = os.path.expanduser(os.environ.get("HERDR_APP_HOME") or "~/.config/herdr-app")
P = f"{H}/mods/patcher/patches"
IN_PLACE = f"{H}/mods/patcher/.in-place"
OWN = f"{H}/mods/patcher/files"
# What Herdr writes into a mod folder, and the patcher's own note: never part of a patch.
NOISE = ["GENERATED.md", "jsconfig.json", "*.d.ts"]
# Feature patches made on top of another feature patch, as their .md's "Made on top of" says:
# fix builds their a/ with it, and verify applies it first. Every other one is made on the base alone.
NEEDS = {"remove-locked-worktrees": ["project-worktree-settings"]}


def read(path):
    with open(path, encoding="utf-8", errors="surrogateescape") as f:
        return f.read()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", errors="surrogateescape") as f:
        f.write(text)


def sh(cmd, cwd=None, env=None, timeout=None):
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=timeout)


def out(r):
    return (r.stderr or r.stdout or "").strip()


def die(msg):
    print(msg, file=sys.stderr)
    sys.exit(1)


def config():
    """COPIES, FILES and PATCHES from the patcher's main.js."""
    src = read(f"{H}/mods/patcher/main.js")

    def block(name):
        m = re.search(rf"^const {name} = \[(.*?)\];", src, re.S | re.M)
        if not m:
            die(f"mods/patcher/main.js has no `const {name} = [...]`: update upgrade.py's parser.")
        return m.group(1)

    copies = re.findall(r'\{ from: "([^"]+)", to: "([^"]+)" \}', block("COPIES"))
    files = re.findall(r'"([^"]+)"', block("FILES"))
    patches = re.findall(r'"([^"]+)"', block("PATCHES"))
    if not copies or not patches:
        die("Couldn't read COPIES or PATCHES from mods/patcher/main.js: update upgrade.py's parser.")
    return copies, files, patches


def covered(path):
    """Whether a patch path is in a copy (or an own file, or a checked screen): what the patcher builds."""
    copies, files, _ = config()
    return (any(path == f or path.startswith(f"{f}/") for f, _ in copies) or path in files
            or screen(path) in {screen(f) for f, _ in copies} - {None})


def screen(path):
    """The app screen folder a file is in (frame/settings): the patcher checks screens whole."""
    m = re.match(r"frame/[^/]+(?=/)", path)
    return m.group(0) if m else None


def copy(src, dst):
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    if os.path.isdir(src):
        shutil.copytree(src, dst, symlinks=True, dirs_exist_ok=True)
    else:
        shutil.copy2(src, dst)


def fresh(path):
    shutil.rmtree(path, ignore_errors=True)
    os.makedirs(path)
    return path


def git_apply(tree, patch, *flags):
    # Inside a git repo, git apply skips paths it takes as outside it: stop the search above tree.
    env = {**os.environ, "GIT_CEILING_DIRECTORIES": os.path.dirname(os.path.abspath(tree))}
    return sh(["git", "apply", *flags, patch], cwd=tree, env=env)


def patch_file(work, name):
    """The fixed patch when there is one, else the installed one."""
    fixed = f"{work}/fixed/{name}.patch"
    return fixed if os.path.exists(fixed) else f"{P}/{name}.patch"


def original(frm, to):
    """Herdr's original now, as the patcher picks it (an in-place file keeps Herdr's as .base)."""
    if to != frm:
        return f"{H}/{frm}"
    current, out_file = f"{H}/{frm}", f"{IN_PLACE}/{frm}.out"
    if os.path.exists(out_file) and filecmp.cmp(current, out_file, shallow=False):
        return f"{IN_PLACE}/{frm}.base"
    return current


def installed(frm, to):
    """The copy the patcher last installed."""
    if to != frm:
        return f"{H}/{to}"
    return f"{IN_PLACE}/{frm}.out"


def tree(dst, pick):
    """A tree of every copy at its original path, from pick(from, to), as the patcher builds it."""
    copies, files, _ = config()
    fresh(dst)
    for s in sorted({screen(f) for f, _ in copies} - {None}):
        copy(f"{H}/{s}", f"{dst}/{s}")
    for f in files:
        copy(f"{OWN}/{f}", f"{dst}/{f}")
    missing = []
    for frm, to in copies:
        src = pick(frm, to)
        if os.path.exists(src):
            copy(src, f"{dst}/{frm}")
        else:
            missing.append(src)
    return missing


def differs(a, b):
    if os.path.isdir(a) or os.path.isdir(b):
        cmd = ["diff", "-rq"] + [x for n in NOISE for x in ("-x", n)] + [a, b]
        return sh(cmd).returncode != 0
    if not (os.path.exists(a) and os.path.exists(b)):
        return os.path.exists(a) != os.path.exists(b)
    return not filecmp.cmp(a, b, shallow=False)


def touched(patch):
    return sorted(set(re.findall(r"^\+\+\+ b/(\S+)", read(patch), re.M)))


def errors(r):
    return [l for l in out(r).splitlines() if l.startswith("error:")]


def with_base(work, dst, partial=False, needs=()):
    """dst = new/ + use-patched-copies (+ the feature patches in needs). Returns git apply's result."""
    _, _, patches = config()
    shutil.rmtree(dst, ignore_errors=True)
    shutil.copytree(f"{work}/new", dst, symlinks=True)
    r = git_apply(dst, patch_file(work, patches[0]), *(["--reject"] if partial else []))
    for name in needs:
        if r.returncode == 0:
            r = git_apply(dst, patch_file(work, name))
    if partial:
        for root, _, names in os.walk(dst):
            for n in names:
                if n.endswith(".rej"):
                    os.remove(f"{root}/{n}")
    return r


def last_fixed():
    r = sh(["git", "log", "-1", "--format=%h %s", "--grep=apply again on Herdr"], cwd=H)
    m = re.search(r"on Herdr (\d+(?:\.\d+)+)", r.stdout)
    return (m.group(1), r.stdout.strip()) if m else (None, None)


def version_key(v):
    return tuple(int(x) for x in v.split("."))


def prepare(work):
    copies, _, patches = config()
    base = patches[0]
    os.makedirs(work, exist_ok=True)
    print(sh(["herdr-app", "--version"]).stdout.strip())
    last, commit = last_fixed()
    if last:
        print(f"Patches last fixed for {last}: {commit}")
        notes = f"{H}/update-notes-cache.md"
        if os.path.exists(notes):
            heads = [(i + 1, m.group(1)) for i, l in enumerate(read(notes).splitlines())
                     if (m := re.match(r"## \[(\d+(?:\.\d+)+)\]", l))]
            since = [(n, v) for n, v in heads if version_key(v) > version_key(last)]
            if since:
                end = next((n - 1 for n, v in heads if version_key(v) <= version_key(last)), None)
                print(f"Release notes since then: update-notes-cache.md lines {since[0][0]}-{end or 'end'} "
                      f"({', '.join(v for _, v in since)})")
    if os.path.exists(f"{H}/patcher.error"):
        print("patcher.error is there (the patcher's own report).")

    missing = tree(f"{work}/new", original)
    for m in missing:
        print(f"MISSING original: {m}")

    # The originals the installed copies were built from: the copies with every patch taken back out.
    missing = tree(f"{work}/old", installed)
    for m in missing:
        print(f"MISSING installed copy: {m}")
    bad = []
    for name in reversed(patches):
        r = git_apply(f"{work}/old", f"{P}/{name}.patch", "-R")
        if r.returncode:
            bad.append((name, errors(r)))
    print("\nOriginals Herdr changed since the installed copies were built (old/ vs new/):")
    for frm, _ in copies:
        print(f"  {'CHANGED' if differs(f'{work}/old/{frm}', f'{work}/new/{frm}') else 'same   '} {frm}")
    if bad:
        print("  (old/ is only partly rebuilt: these patches didn't come back out of the installed copies,\n"
              "   probably edited since the last good build; read their old version with git log -p)")
        for name, errs in bad:
            print(f"    {name}: {'; '.join(errs[:2])}")

    print(f"\nPatches on Herdr's new originals:")
    r = with_base(work, f"{work}/base")
    if r.returncode == 0:
        print(f"  ok    {base} (on new/)")
        provisional = ""
    else:
        print(f"  FAIL  {base} (on new/): {'; '.join(errors(r))}")
        with_base(work, f"{work}/base", partial=True)
        provisional = " [base only partly applied: provisional]"
        print("  Fix the base first; the feature patch results below use a partial base.")
    for name in patches[1:]:
        on = f"{work}/base"
        needs = NEEDS.get(name, [])
        if needs:
            # Made on top of other feature patches: check it on the base plus those.
            on = f"{work}/base-needs"
            shutil.rmtree(on, ignore_errors=True)
            shutil.copytree(f"{work}/base", on, symlinks=True)
            for need in needs:
                git_apply(on, patch_file(work, need))
        r = git_apply(on, patch_file(work, name), "--check")
        if needs:
            shutil.rmtree(on)
        if r.returncode == 0:
            print(f"  ok    {name}" + (f" (on {', '.join(needs)} too, as NEEDS says)" if needs else ""))
        else:
            print(f"  FAIL  {name}{provisional}")
            for e in errors(r):
                print(f"          {e}")
    print(f"\nWhat Herdr changed in a file: diff -u {work}/old/<path> {work}/new/<path>")
    print(f"Next, for each FAIL (base first): upgrade.py fix <name> {work}")


def fix(name, work):
    _, _, patches = config()
    if name not in patches:
        die(f"{name} isn't in PATCHES.")
    d = fresh(f"{work}/fix/{name}")
    needs = NEEDS.get(name, [])
    if name == patches[0]:
        shutil.copytree(f"{work}/new", f"{d}/a", symlinks=True)
    else:
        r = with_base(work, f"{d}/a", needs=needs)
        if r.returncode:
            die(f"{patches[0]} {'or ' + ', '.join(needs) + ' ' if needs else ''}doesn't apply to new/: "
                f"fix it first (upgrade.py fix <it> {work}).")
        if needs:
            print(f"a/ = new/ + {patches[0]} + {', '.join(needs)} (NEEDS: {name} is made on top of them).")
    shutil.copytree(f"{d}/a", f"{d}/b", symlinks=True)
    source = patch_file(work, name)
    write(f"{d}/source", source + "\n")
    r = git_apply(f"{d}/b", source, "--reject")
    print(f"Applied {source} to {d}/b with --reject.")
    print("\n".join(l for l in out(r).splitlines() if l.startswith(("error", "Rejected", "Applying", "Hunk"))) or "Every hunk applied.")
    # Files of copies Herdr's originals no longer feed: git apply still creates the patch's new files there.
    gone = [p for p in touched(source) if not covered(p)]
    for p in gone:
        if os.path.exists(f"{d}/b/{p}") and not os.path.exists(f"{d}/a/{p}"):
            os.remove(f"{d}/b/{p}")
    for root, dirs, _ in os.walk(f"{d}/b", topdown=False):
        for n in dirs:
            if not os.listdir(f"{root}/{n}"):
                os.rmdir(f"{root}/{n}")
    if gone:
        print("\nNOT A COPY ANY MORE (not in COPIES): port these parts by hand to the copies that took over:")
        for p in gone:
            print(f"  {p}")
    rejects = sorted(os.path.relpath(f"{root}/{n}", f"{d}/b")
                     for root, _, names in os.walk(f"{d}/b") for n in names if n.endswith(".rej"))
    if not rejects and not gone:
        print("No rejects: mkpatch rewrites only the context.")
    for rej in rejects:
        path = rej[: -len(".rej")]
        changed = differs(f"{work}/old/{path}", f"{work}/new/{path}")
        print(f"\n{d}/b/{rej}")
        print(f"  Herdr {'changed' if changed else 'did not change'} {path}: diff -u {work}/old/{path} {work}/new/{path}")
    print(f"\nRedo each rejected hunk in {d}/b by hand, delete the .rej files, then: upgrade.py mkpatch {name} {work}")


def sections(text):
    """[(path, flags, text)] for each file in a `diff -ru` patch."""
    result = []
    for part in re.split(r"(?m)^(?=diff )", text):
        m = re.match(r"diff (.+?) a/(\S+) b/\S+\n", part)
        if m:
            result.append((m.group(2), m.group(1), part))
    return result


def regenerate(d, flags):
    r = sh(["diff", *flags.split(), "a", "b"], cwd=d)
    if r.returncode > 1:
        die(out(r))
    text = "".join(l for l in r.stdout.splitlines(keepends=True) if not l.startswith(("Only in ", "Binary files ")))
    return {path: part for path, _, part in sections(text)}


def still_fits(d, path, part):
    """Whether the old patch's section for path, alone on a/, still gives b/'s file."""
    with tempfile.TemporaryDirectory() as t:
        if os.path.exists(f"{d}/a/{path}"):
            copy(f"{d}/a/{path}", f"{t}/tree/{path}")
        os.makedirs(f"{t}/tree", exist_ok=True)
        write(f"{t}/section.patch", part)
        if git_apply(f"{t}/tree", f"{t}/section.patch").returncode or not os.path.exists(f"{d}/b/{path}"):
            return False
        return filecmp.cmp(f"{t}/tree/{path}", f"{d}/b/{path}", shallow=False)


def mkpatch(name, work, u1=False):
    d = f"{work}/fix/{name}"
    if not os.path.isdir(f"{d}/b"):
        die(f"Run upgrade.py fix {name} {work} first.")
    left = [os.path.relpath(f"{root}/{n}", d) for root, _, names in os.walk(f"{d}/b")
            for n in names if n.endswith((".rej", ".orig"))]
    if left:
        die("Redo and delete these first:\n  " + "\n  ".join(left))
    old = sections(read(read(f"{d}/source").strip()))
    written = "-ruN -U1" if u1 else "-ruN"
    fresh_parts = {flags: regenerate(d, flags) for flags in {f for _, f, _ in old} | {written}}
    changed = fresh_parts[written]
    stray = [p for p in changed if not covered(p)]
    if stray:
        die("These aren't in any copy (not in COPIES): delete them from b/ first:\n  " + "\n  ".join(stray))
    parts, kept, redone, dropped = [], [], [], []
    for path, flags, part in old:
        if path not in changed:
            dropped.append(path)
        elif still_fits(d, path, part):
            parts.append(part)
            kept.append(path)
        else:
            parts.append(changed[path] if u1 else fresh_parts[flags].get(path) or changed[path])
            redone.append(path)
    added = [p for p in changed if p not in {p for p, _, _ in old}]
    parts += [changed[p] for p in added]
    target = f"{work}/fixed/{name}.patch"
    write(target, "".join(parts))
    for label, paths in (("kept as it was", kept), ("regenerated", redone), ("added", added),
                         ("DROPPED (the fix leaves it as Herdr's)", dropped)):
        for p in paths:
            print(f"  {label}: {p}")
    # The result must turn a/ into b/ exactly.
    with tempfile.TemporaryDirectory() as t:
        shutil.copytree(f"{d}/a", f"{t}/a", symlinks=True)
        r = git_apply(f"{t}/a", target)
        if r.returncode or sh(["diff", "-r", f"{t}/a", f"{d}/b"]).returncode:
            die(f"{target} doesn't turn a/ into b/: {out(r) or 'the results differ'}")
    print(f"Wrote {target}; it turns a/ into b/.")


def verify(work):
    copies, _, patches = config()
    base, features = patches[0], patches[1:]
    ok = True
    build = f"{work}/build"
    shutil.rmtree(build, ignore_errors=True)
    shutil.copytree(f"{work}/new", build, symlinks=True)
    print("In PATCHES order on new/:")
    for name in patches:
        r = git_apply(build, patch_file(work, name))
        tag = " (fixed)" if patch_file(work, name).startswith(work) else ""
        print(f"  {'ok  ' if r.returncode == 0 else 'FAIL'}  {name}{tag}")
        if r.returncode:
            ok = False
            for e in errors(r):
                print(f"          {e}")
    if not ok:
        die("Fix the failing patches first.")

    print("Each feature patch alone on new/ + base (+ its NEEDS):")
    alone = f"{work}/alone"
    with_base(work, alone)
    for name in features:
        tree = alone
        if NEEDS.get(name):
            tree = f"{work}/alone-{name}"
            with_base(work, tree, needs=NEEDS[name])
            print(f"  ({name} on {', '.join(NEEDS[name])} too, as NEEDS says)")
        r = git_apply(tree, patch_file(work, name), "--check")
        if r.returncode:
            ok = False
            print(f"  FAIL  {name}: {'; '.join(errors(r))}")
    print("  each applies alone" if ok else "  some need another feature patch: make them on the base alone, "
          "or, when its .md says it's made on top of another one, add that to NEEDS in upgrade.py")

    # Reversed, except that a patch's NEEDS still go before it.
    order = list(reversed(features))
    for name, needs in NEEDS.items():
        for need in needs:
            if name in order and need in order and order.index(need) > order.index(name):
                order.remove(need)
                order.insert(order.index(name), need)
    rev = f"{work}/build-reversed"
    with_base(work, rev)
    for name in order:
        r = git_apply(rev, patch_file(work, name))
        if r.returncode:
            ok = False
            print(f"  FAIL reversed order at {name}: {'; '.join(errors(r))}")
            break
    else:
        same = sh(["diff", "-rq", build, rev])
        if same.returncode:
            ok = False
            print("Reversed order gives a different result (feature patches share lines):\n" + same.stdout)
        else:
            print("Reversed order gives the same result.")

    print("Checks on the built copies:")
    checked = set()
    for frm, to in copies:
        target = f"{build}/{screen(frm)}" if screen(frm) else f"{build}/{frm}"
        if target in checked:
            continue
        checked.add(target)
        if frm.endswith(".json"):
            try:
                json.loads(read(target))
                print(f"  ok    {frm} (valid JSON)")
            except ValueError as e:
                ok = False
                print(f"  FAIL  {frm}: not valid JSON: {e}")
            continue
        if not (frm.startswith("mods/") or screen(frm)):
            continue
        r = sh(["herdr-app", "check", target], timeout=180)
        name = os.path.relpath(target, build)
        if r.returncode == 0:
            print(f"  ok    herdr-app check {name}")
        elif screen(frm) and fails_like_herdrs(work, frm, to, out(r).replace(target, "")):
            print(f"  ok    herdr-app check {name}: fails exactly like Herdr's own screen "
                  f"({out(r).splitlines()[0]}), as the patcher accepts")
        else:
            ok = False
            print(f"  FAIL  herdr-app check {name}:\n" + "\n".join("          " + l for l in out(r).splitlines()[-15:]))

    changed = [n for n in patches if os.path.exists(f"{work}/fixed/{n}.patch")
               and not filecmp.cmp(f"{work}/fixed/{n}.patch", f"{P}/{n}.patch", shallow=False)]
    print(f"Fixed patches that differ from the installed ones: {', '.join(changed) or 'none'}")
    if not ok:
        sys.exit(1)
    print("All good: install with cp", f"{work}/fixed/*.patch", P + "/")


def fails_like_herdrs(work, frm, to, error):
    """Whether Herdr's own screen, unpatched, fails herdr-app check with the same error (the patcher's rule)."""
    s = screen(frm)
    d = fresh(f"{work}/herdr-screen/{s}")
    copy(f"{H}/{s}", d)
    copy(original(frm, to), f"{work}/herdr-screen/{frm}")
    r = sh(["herdr-app", "check", d], timeout=180)
    return r.returncode != 0 and out(r).replace(d, "") == error


def installed_check(work):
    copies, files, patches = config()
    build = f"{work}/build"
    ok = True
    pending = [n for n in patches if os.path.exists(f"{work}/fixed/{n}.patch")
               and not filecmp.cmp(f"{work}/fixed/{n}.patch", f"{P}/{n}.patch", shallow=False)]
    if pending:
        ok = False
        print(f"Not installed yet: {', '.join(pending)}")
    for frm, to in copies:
        inst = f"{H}/{to}"
        same = not differs(f"{build}/{frm}", inst)
        ok &= same
        print(f"  {'matches' if same else 'DIFFERS'}  {to}")
    for f in files:
        same = not differs(f"{OWN}/{f}", f"{H}/{f}")
        ok &= same
        print(f"  {'matches' if same else 'DIFFERS'}  {f} (own file)")
    if os.path.exists(f"{H}/patcher.error"):
        ok = False
        print("patcher.error:\n" + read(f"{H}/patcher.error")[:2000])
    else:
        print("No patcher.error.")
    ok &= status_errors()
    if not ok:
        print("Not done. The patcher reruns a few seconds after a patch is saved; "
              "`herdr-app do mod.open --name patcher` applies again and shows why.")
        sys.exit(1)


def status_errors():
    r = sh(["herdr-app", "status"])
    try:
        errs = json.loads(r.stdout).get("errors", [])
    except ValueError:
        print(f"herdr-app status: {out(r)}")
        return False
    print("App errors (herdr-app status): " + (json.dumps(errs, indent=1) if errs else "none"))
    return not errs


def own_mods():
    r = sh(["git", "ls-files", "mods"], cwd=H)
    return sorted({l.split("/")[1] for l in r.stdout.splitlines() if l.count("/") >= 2})


def mods():
    ok = True
    names = own_mods()
    print(f"Our own mods (in git): {', '.join(names)}")
    for m in names:
        if not os.path.exists(f"{H}/mods/{m}/main.js") and not os.path.exists(f"{H}/mods/{m}/link.js"):
            continue
        r = sh(["herdr-app", "check", f"{H}/mods/{m}"], timeout=180)
        if r.returncode == 0:
            print(f"  ok    {m}")
        else:
            ok = False
            print(f"  FAIL  {m}:\n" + "\n".join("          " + l for l in out(r).splitlines()[-15:]))
    ok &= status_errors()

    # Commands named in our code and keys that this Herdr doesn't have (a run() typo shows only at run time).
    commands = {c["name"] for c in json.loads(sh(["herdr-app", "commands"]).stdout)}
    mod_names = set(os.listdir(f"{H}/mods"))
    known = lambda c: c in commands or c.split(".")[0] in mod_names
    refs = []
    for m in names:
        for root, _, files in os.walk(f"{H}/mods/{m}"):
            for f in files:
                if f.endswith(".js") and not f.endswith(".d.ts"):
                    for i, line in enumerate(read(f"{root}/{f}").splitlines(), 1):
                        refs += [(c, f"{os.path.relpath(root, H)}/{f}:{i}") for c in re.findall(r'run\("([a-z][\w]*\.[\w.]+)"', line)]
    for p in sorted(os.listdir(P)):
        if p.endswith(".patch"):
            for i, line in enumerate(read(f"{P}/{p}").splitlines(), 1):
                if line.startswith("+"):
                    refs += [(c, f"mods/patcher/patches/{p}:{i}") for c in re.findall(r'run\("([a-z][\w]*\.[\w.]+)"', line)]
    try:
        keys = json.loads(read(f"{H}/keys.json"))
        for section, binds in keys.items():
            for key, action in binds.items():
                c = action.get("command") if isinstance(action, dict) else action.split(":", 1)[0]
                if c and c != "terminal" and not str(action).startswith("send:"):
                    refs.append((c, f"keys.json {section} {key}"))
    except (OSError, ValueError, AttributeError) as e:
        print(f"keys.json: {e}")
    unknown = [(c, where) for c, where in refs if not known(c)]
    print("Commands Herdr doesn't list (herdr-app commands), maybe renamed or removed: " + ("none" if not unknown else ""))
    for c, where in unknown:
        print(f"  {c}  ({where})")

    # Layout node ids our mods address (layout.show/hide/resize/select, find(layout(), …)) that the
    # installed my-main lacks: a layout redesign renames or drops blocks without any error.
    try:
        ids = node_ids(json.loads(read(f"{H}/layouts/my-main.json")))
    except (OSError, ValueError) as e:
        ids = None
        print(f"layouts/my-main.json: {e}")
    if ids is not None:
        missing = []
        for m in names:
            for root, _, files in os.walk(f"{H}/mods/{m}"):
                for f in files:
                    if not f.endswith(".js") or f.endswith(".d.ts"):
                        continue
                    text = read(f"{root}/{f}")
                    consts = dict(re.findall(r'^const ([A-Z][A-Z_]*) = "([^"]+)";', text, re.M))
                    for i, line in enumerate(text.splitlines(), 1):
                        if "layout" not in line:
                            continue
                        named = re.findall(r'\b(?:id|stack|child):\s*("[^"]+"|[A-Z][A-Z_]*\b)', line)
                        named += re.findall(r'find(?:Node)?\(layout\(\),\s*("[^"]+"|[A-Z][A-Z_]*)', line)
                        for n in named:
                            node = n.strip('"') if n.startswith('"') else consts.get(n)
                            if node and node not in ids:
                                missing.append((node, f"{os.path.relpath(root, H)}/{f}:{i}"))
        print("Layout ids our mods name that my-main lacks: " + ("none" if not missing else ""))
        for node, where in missing:
            print(f"  {node}  ({where})")
    if not ok:
        sys.exit(1)


def node_ids(node):
    """Every node id in a layout tree, floating blocks included."""
    found = {node.get("id")} if isinstance(node, dict) else set()
    for child in (node.get("children", []) + node.get("floating", [])) if isinstance(node, dict) else []:
        found |= node_ids(child)
    return found - {None}


def main(argv):
    usage = __doc__
    cmd = argv[1] if len(argv) > 1 else None
    if cmd == "prepare" and len(argv) == 3:
        prepare(os.path.abspath(argv[2]))
    elif cmd == "fix" and len(argv) == 4:
        fix(argv[2], os.path.abspath(argv[3]))
    elif cmd == "mkpatch" and len(argv) in (4, 5) and argv[4:] in ([], ["--u1"]):
        mkpatch(argv[2], os.path.abspath(argv[3]), u1=argv[4:] == ["--u1"])
    elif cmd == "verify" and len(argv) == 3:
        verify(os.path.abspath(argv[2]))
    elif cmd == "installed" and len(argv) == 3:
        installed_check(os.path.abspath(argv[2]))
    elif cmd == "mods" and len(argv) == 2:
        mods()
    else:
        die(usage)


if __name__ == "__main__":
    main(sys.argv)
