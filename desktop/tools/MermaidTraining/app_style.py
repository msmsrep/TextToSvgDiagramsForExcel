"""Whether code is written the way the app asks for: the lines MermaidGrammar.cs allows,
and a few things the grammar cannot see.

    python app_style.py <pairs.jsonl> ...      prints the share of pairs with problems and examples

The app holds the tuned model to MermaidGrammar, so a pair the grammar would not allow
teaches the model something it cannot write. filter_pairs.py --strict drops such pairs.
"""

from __future__ import annotations

import collections
import json
import re
import sys
from pathlib import Path

# The same lines as MermaidGrammar.cs (keep the two together).
ID = r"[A-Za-z][A-Za-z0-9_]*"
LABEL = r'[^"\n]+'
SHAPE = rf'(?:\["{LABEL}"\]|\{{"{LABEL}"\}}|\(\["{LABEL}"\]\)|\(\("{LABEL}"\)\)|\[\("{LABEL}"\)\])'
NODE = rf"{ID}{SHAPE}?"
EDGE = rf'(?: --> | -->\|"{LABEL}"\| | -\.-> | ==> )'
FLOW_LINE = re.compile(rf"^    {NODE}(?:{EDGE}{NODE})*$")

TEXT = r"[^\n;#]+"
ARROW = r"(?:-->>|->>|--x|-x|--\)|-\))"
SEQ_LINE = re.compile(
    rf"^(?: {{4}})+(?:(?:participant|actor) {ID} as {TEXT}|{ID}{ARROW}{ID}: {TEXT}"
    rf"|(?:alt|opt|loop|par|and|critical|break) {TEXT}|end|else(?: {TEXT})?"
    rf"|Note (?:over {ID}(?:,{ID})?|right of {ID}|left of {ID}): {TEXT})$"
)

GANTT_SETTING = re.compile(r"^    (?:section [^\n;#]+|axisFormat [^\n]+|excludes [^\n]+)$")
DAY = r"[0-9]{4}-[0-9]{2}-[0-9]{2}(?: [0-9]{2}:[0-9]{2})?"
GANTT_TASK = re.compile(
    r"^    (?!(?:title|dateFormat|axisFormat|excludes|includes|section|todayMarker|tickInterval|weekday))"
    r"[^:\n]{0,39}[^: \n] :((crit|milestone|done|active), )*([a-z][a-z0-9_]*, )?"
    rf"({DAY}|after [a-z][a-z0-9_]*( [a-z][a-z0-9_]*)*), ([0-9]+[dwhm]|{DAY})$"
)

EDGE_PARTS = re.compile(rf'({ID})(?:{SHAPE})?(?= -->| -\.->| ==>)|(?: --> | -->\|"({LABEL})"\| | -\.-> | ==> )({ID})')
DECISION = re.compile(rf'({ID})\{{"')
MESSAGE = re.compile(rf"^\s*({ID})({ARROW})({ID}):")


def grammar_problems(kind: str, code: str) -> list[str]:
    lines = code.split("\n")
    if kind == "flowchart":
        if lines[0] not in ("flowchart TD", "flowchart LR"):
            return ["header"]
        return [f"line: {l.strip()}" for l in lines[1:] if not FLOW_LINE.match(l)]
    if kind == "sequence":
        if lines[0] != "sequenceDiagram":
            return ["header"]
        return [f"line: {l.strip()}" for l in lines[1:] if not SEQ_LINE.match(l)]
    if kind == "gantt":
        body = lines[1:]
        if body and body[0].startswith("    title "):
            body = body[1:]
        if not body or body[0] not in ("    dateFormat YYYY-MM-DD", "    dateFormat YYYY-MM-DD HH:mm"):
            return ["no dateFormat YYYY-MM-DD"]
        return [f"line: {l.strip()}" for l in body[1:] if not (GANTT_SETTING.match(l) or GANTT_TASK.match(l))]
    return ["type"]


def edges(code: str) -> list[tuple[str, str | None, str]]:
    """(from, label, to) for each arrow of a flowchart in the app's way of writing."""
    found = []
    for line in code.split("\n")[1:]:
        parts = re.split(r'( --> | -->\|"[^"\n]+"\| | -\.-> | ==> )', line.strip())
        ids = [re.match(ID, p).group(0) for p in parts[0::2] if re.match(ID, p)]
        arrows = parts[1::2]
        for i, arrow in enumerate(arrows):
            if i + 1 < len(ids):
                label = re.search(r'\|"([^"]+)"\|', arrow)
                found.append((ids[i], label.group(1) if label else None, ids[i + 1]))
    return found


# Signs worth a look that are also right at times: a decision whose other way ends the
# chart ("映らない？" with only "はい"), a reply to someone who did not ask (a notice).
SOFT = ("with one way out", "without a request")


def meaning_problems(kind: str, code: str) -> list[str]:
    """What the grammar allows but the app's diagrams do not do (see SOFT)."""
    problems = []
    if kind == "flowchart":
        out = collections.defaultdict(list)
        for a, label, b in edges(code):
            out[a].append((label, b))
        for d in set(DECISION.findall(code)):
            targets = out.get(d, [])
            if len({b for _, b in targets}) < 2:
                problems.append(f"decision {d} with one way out")
            elif any(label is None for label, _ in targets):
                problems.append(f"decision {d} with an unlabeled way out")
            elif len({label for label, _ in targets}) < len(targets):
                problems.append(f"decision {d} with the same label twice")
    if kind == "sequence":
        asked = set()
        for line in code.split("\n"):
            m = MESSAGE.match(line)
            if not m:
                continue
            a, arrow, b = m.groups()
            if arrow == "-->>" and (b, a) not in asked:
                problems.append(f"reply {a}-->>{b} without a request")
            asked.add((a, b))
    if kind == "gantt":
        tasks = [l for l in code.split("\n") if GANTT_TASK.match(l)]
        sections = [l[len("    section "):] for l in code.split("\n") if l.startswith("    section ")]
        names = [l.split(" :")[0].strip() for l in tasks]
        if len(tasks) >= 3 and len(sections) >= len(tasks):
            problems.append("a section for each task")
        if sum(s in names for s in sections) >= 2:
            problems.append("sections named after their tasks")
    return problems


def tidy(kind: str, code: str) -> str:
    """Differences in spacing only, as the 4B teacher writes them."""
    return re.sub(r"dateFormat\s+YYYY-MM-DD", "dateFormat YYYY-MM-DD", code) if kind == "gantt" else code


def problems(kind: str, code: str, soft: bool = True) -> list[str]:
    """What is wrong with the code; without soft, only what is surely wrong."""
    found = grammar_problems(kind, code) or meaning_problems(kind, code)
    return found if soft else [p for p in found if not p.endswith(SOFT)]


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    for path in sys.argv[1:]:
        rows = [json.loads(l) for l in Path(path).read_text(encoding="utf-8").splitlines() if l.strip()]
        bad = collections.Counter()
        reasons = collections.Counter()
        examples = {}
        for r in rows:
            p = problems(r["type"], r["code"])
            if p:
                bad[r["type"]] += 1
                key = (r["type"], re.sub(r"(line|decision|reply)[: ].*", r"\1", p[0]))
                reasons[key] += 1
                examples.setdefault(key, p[0])
        total = collections.Counter(r["type"] for r in rows)
        print(f"{path}: {sum(bad.values())} of {len(rows)} with problems", {k: f"{bad[k]}/{total[k]}" for k in total})
        for key, n in reasons.most_common():
            print(f"  {key[0]} {key[1]}: {n}  e.g. {examples[key][:100]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
