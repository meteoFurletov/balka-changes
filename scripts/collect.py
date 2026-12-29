"""Print the Balka changes that the app's open chats work on, as JSON.

Reads the desktop app's chat records, the chats' transcripts, and the Git
history of the repositories the chats run in. Writes only its own cache.
"""
import glob
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from collections import Counter

HOME = os.path.expanduser("~")
CHATS = HOME + "/Library/Application Support/Claude/claude-code-sessions/*/*/local_*.json"
TRANSCRIPTS = HOME + "/.claude/projects/*/*.jsonl"
FRESH_SECONDS = 10
# Names of folders never to read, one per line; a line that starts with # is a note
SKIP_FILE = HOME + "/.config/balka-changes/skip.txt"
FOLDER = re.compile(r"changes/([A-Z]+-\d+|\d{3}-[\w-]+)")
TICKET = re.compile(r"\b[A-Z]+-\d+\b")
NUMBER = re.compile(r"(?<![\w-])(\d{3})(?![\w])")
COMMIT = re.compile(
    r"^(?:([A-Z]+-\d+) )?(Accept (?:intent|design|plan|build|test|deploy|maintain|change|reflection)|Deliver|Observe): (.+)$"
)
# The latest stage commit -> the stage the change is in now
STAGE = {
    "Accept intent": "Design",
    "Accept design": "Build",
    "Accept plan": "Build",
    "Accept build": "Deploy",
    "Deliver": "Delivered",
    "Observe": "Observed",
    "Accept reflection": "Complete",
    # Steps that Balka had before 1.0
    "Accept test": "Deploy",
    "Accept deploy": "Delivered",
    "Accept maintain": "Observed",
    "Accept change": "Complete",
}
FINISHED = {"Delivered", "Observed", "Complete"}
STAGES = ["Plan", "Design", "Build", "Test", "Deploy", "Maintain"]
# The stage a chat worked in when it made a stage commit
WORKED = {
    "Accept intent": "Plan", "Accept design": "Design", "Accept plan": "Build",
    "Accept build": "Build", "Accept test": "Test", "Accept deploy": "Deploy",
    "Deliver": "Deploy", "Accept maintain": "Maintain", "Observe": "Maintain",
}
# How many stages, from Plan on, are behind a change that is in this stage
BEHIND = {"Plan": 0, "Design": 1, "Build": 2, "Deploy": 4, "Delivered": 5, "Observed": 6, "Complete": 6}
# A stage commit's subject in a shell command: given to -m, held in a variable,
# or on a line of its own. A subject quoted inside other text is not a commit.
GIT_COMMIT = re.compile(r"\bgit\b[^\n|;&]*\scommit\b")
SUBJECT = r"(?:[A-Z]+-\d+ )?(?:Accept [a-z]+|Deliver|Observe): [^\n]+?"
COMMITTED = re.compile(rf"""(?:-\w*m\s*|\b[A-Z]\w*=)(["'])({SUBJECT})\1|^({SUBJECT})$""", re.M)
STAGE_WORD = re.compile(r"\b(Plan|Design|Build|Test|Deploy|Maintain|[Ii]ntent)\b")


def load(path, default):
    try:
        with open(path, encoding="utf-8") as file:
            return json.load(file)
    except (OSError, ValueError):
        return default


def save(path, value):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        part = f"{path}.{os.getpid()}"
        with open(part, "w", encoding="utf-8") as file:
            json.dump(value, file, ensure_ascii=False)
        os.replace(part, path)
    except OSError:
        pass


def skipped_names():
    try:
        with open(SKIP_FILE, encoding="utf-8") as file:
            lines = [line.strip() for line in file]
    except FileNotFoundError:
        return []
    return [line for line in lines if line and not line.startswith("#")]


def repo_root(folder):
    """The main checkout of the repository that holds a folder, or None."""
    while folder and folder != "/":
        git = folder + "/.git"
        if os.path.isdir(git):
            return folder
        if os.path.isfile(git):
            with open(git, encoding="utf-8") as file:
                target = file.read().strip().removeprefix("gitdir: ")
            return target.split("/.git/worktrees/")[0] if "/.git/worktrees/" in target else None
        folder = os.path.dirname(folder)
    return None


def heading(folder):
    """The title in a change's intent.md."""
    try:
        with open(folder + "/intent.md", encoding="utf-8") as file:
            for line in file:
                if line.startswith("# "):
                    return re.sub(r"^(Intent|Интент)\s*[:—-]\s*", "", line[2:].strip())
    except OSError:
        pass
    return ""


def read_repo(root):
    """Every change in a repository: {id: {title, step, at}}."""
    checkouts = [root]
    for pointer in glob.glob(root + "/.git/worktrees/*/gitdir"):
        with open(pointer, encoding="utf-8") as file:
            checkouts.append(os.path.dirname(file.read().strip()))
    changes = {}
    for checkout in checkouts:
        for folder in glob.glob(checkout + "/changes/*/"):
            name = os.path.basename(folder.rstrip("/"))
            if FOLDER.fullmatch("changes/" + name):
                change = changes.setdefault(name, {"title": "", "step": "", "at": 0, "titles": set()})
                change["title"] = change["title"] or heading(folder)

    log = subprocess.run(
        ["git", "-C", root, "log", "--branches", "--remotes", "--no-renames", "--name-only", "-E",
         "--grep=(Accept [a-z]+|Deliver|Observe): ",
         "--format=%x1e%ct%x1f%s"],
        capture_output=True, text=True, timeout=20, check=False,
    ).stdout
    commits = []
    for record in log.split("\x1e")[1:]:
        head, _, files = record.partition("\n")
        at, _, subject = head.partition("\x1f")
        match = COMMIT.match(subject)
        if match:
            touched = Counter(FOLDER.findall(files)).most_common(1)
            commits.append((int(at), *match.groups(), touched[0][0] if touched else None))
    # A folder may have been renamed or renumbered since a commit, so the title
    # that an intent has today comes first.
    by_heading = {change["title"].casefold(): name for name, change in changes.items() if change["title"]}
    by_title = {title.casefold(): folder for _, _, _, title, folder in commits if folder in changes}
    # Git lists the newest first; reversed and sorted, a tie keeps commit order.
    for at, ticket, step, title, folder in sorted(reversed(commits), key=lambda one: one[0]):
        known = title.casefold()
        names = (ticket, by_heading.get(known), folder, by_title.get(known))
        name = next((one for one in names if one in changes), None)
        if name in changes:
            changes[name]["titles"].add(title.casefold())
            # Accepting a finished change's intent again corrects its text; it
            # does not reopen the change.
            if step == "Accept intent" and STAGE.get(changes[name]["step"]) in FINISHED:
                continue
            changes[name].update(step=step, at=at, title=changes[name]["title"] or title)
    return changes


def read_transcript(path):
    """The change folders in a chat's opening task and in its tool calls, and
    the stage commits it made."""
    first, used, commits = None, Counter(), []
    with open(path, encoding="utf-8", errors="ignore") as file:
        for line in file:
            is_opening = first is None and '"type":"user"' in line
            is_call = '"tool_use"' in line and ("changes/" in line or "commit" in line)
            if not is_opening and not is_call:
                continue
            try:
                row = json.loads(line)
                content = row["message"]["content"]
            except (ValueError, KeyError, TypeError):
                continue
            if is_opening:
                if row.get("isMeta"):
                    continue
                text = content if isinstance(content, str) else " ".join(
                    part.get("text", "") for part in content if isinstance(part, dict))
                if text.strip():
                    first = FOLDER.findall(text)
            elif isinstance(content, list):
                for part in content:
                    if isinstance(part, dict) and part.get("type") == "tool_use":
                        used.update(set(FOLDER.findall(json.dumps(part["input"], ensure_ascii=False))))
                        command = part["input"].get("command")
                        if not isinstance(command, str) or not GIT_COMMIT.search(command):
                            continue
                        for _, given, alone in COMMITTED.findall(command):
                            match = COMMIT.match(given or alone)
                            if match and list(match.groups()) not in commits:
                                commits.append(list(match.groups()))
    return {"first": first or [], "used": dict(used), "commits": commits}


def match_changes(title, seen, own, repos):
    """The changes a chat works on, as (repo, id): by its title, then its
    opening task, then the one folder most of its tool calls name."""
    def known(name):
        if own and name in repos[own]:
            return (own, name)
        homes = [root for root in repos if name in repos[root]]
        return (homes[0], name) if len(homes) == 1 else None

    found = []
    for name in TICKET.findall(title):
        prefix = name.split("-")[0] + "-"
        if own and not known(name) and any(other.startswith(prefix) for other in repos[own]):
            # A ticket whose change has no folder yet: its intent is being written.
            repos[own][name] = {"title": "", "step": "", "at": 0, "titles": set()}
        found.append(known(name))
    if own and not any(found):
        for number in NUMBER.findall(title):
            found += [(own, name) for name in repos[own] if name.startswith(number + "-")]
    found = list(dict.fromkeys(one for one in found if one))
    if found:
        return found
    used = Counter(seen["used"])
    opening = [name for name in dict.fromkeys(seen["first"]) if known(name)]
    if opening:
        return [known(max(opening, key=lambda name: used[name]))]
    if used:
        name, count = used.most_common(1)[0]
        if count >= 5 and count * 2 > sum(used.values()) and known(name):
            return [known(name)]
    return []


def match_commits(seen, own, repos):
    """The stages a chat accepted or delivered: {(repo, id): {stage}}."""
    worked = {}
    for ticket, step, title in seen["commits"]:
        if step not in WORKED:
            continue
        homes = [(root, name) for root in repos for name, change in repos[root].items()
                 if (name == ticket if ticket else title.casefold() in change["titles"])]
        homes = [home for home in homes if home[0] == own] or homes
        if len(homes) == 1:
            worked.setdefault(homes[0], set()).add(WORKED[step])
    return worked


def collect(cache):
    paths = {os.path.basename(path)[:-6]: path for path in glob.glob(TRANSCRIPTS)}
    chats, repos, seen_now = [], {}, {}
    skipped = skipped_names()
    for file in glob.glob(CHATS):
        chat = load(file, None)
        if not chat or chat.get("isArchived") or any(name in chat.get("cwd", "") for name in skipped):
            continue
        root = repo_root(chat.get("cwd", ""))
        if root and not any(name in root for name in skipped) and root not in repos:
            repos[root] = read_repo(root) if os.path.isdir(root + "/balka") else {}
        chats.append((chat, root if root in repos else None))

    board = {}
    for chat, own in chats:
        seen = {"first": [], "used": {}, "commits": []}
        path = paths.get(chat.get("cliSessionId"))
        if path:
            stat = os.stat(path)
            stamp = [stat.st_mtime, stat.st_size]
            held = cache.get(path)
            seen = held["seen"] if held and held["stamp"] == stamp else read_transcript(path)
            seen_now[path] = {"stamp": stamp, "seen": seen}
        summary = chat.get("postTurnSummary") or {}
        worked = match_commits(seen, own, repos)
        named = match_changes(chat.get("title", ""), seen, own, repos)
        for root, name in dict.fromkeys([*named, *worked]):
            change = repos[root][name]
            stages = set(worked.get((root, name), ()))
            word = STAGE_WORD.search(chat.get("title", ""))
            if word and (root, name) in named:
                stages.add("Plan" if word[1].lower() == "intent" else word[1])
            stage = STAGE.get(change["step"], "Plan")
            row = board.setdefault(f"{root}/{name}", {
                "key": f"{os.path.basename(root)}/{name}", "repo": os.path.basename(root),
                "folder": re.sub(rf"^{re.escape(HOME)}/(Projects/)?", "", root),
                "id": name, "title": change["title"], "stage": stage,
                "behind": BEHIND[stage], "isFinished": stage in FINISHED, "chats": [],
            })
            if not stages and stage in STAGES:
                stages.add(stage)  # nothing says otherwise: the stage under way
            row["chats"].append({
                "stages": [one for one in STAGES if one in stages],
                "id": chat["sessionId"],
                "title": chat.get("title", ""), "at": chat.get("lastActivityAt", 0),
                "asksUser": bool(summary.get("asks_user")),
            })
    return list(board.values()), seen_now


def main():
    cache_file = (sys.argv[1] if len(sys.argv) > 1 else "/tmp/balka-changes") + "/cache-2.json"
    with open(__file__, "rb") as file:
        code = hashlib.sha256(file.read()).hexdigest()
    cache = load(cache_file, {})
    if cache.get("code") != code:
        cache = {}  # another version of this script read the chats
    if time.time() - cache.get("at", 0) > FRESH_SECONDS:
        changes, seen = collect(cache.get("seen", {}))
        cache = {"code": code, "at": time.time(), "changes": changes, "seen": seen}
        save(cache_file, cache)
    json.dump({"changes": cache["changes"]}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
