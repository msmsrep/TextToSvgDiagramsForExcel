"""Makes training pairs from hand-written long descriptions (data/long/*.txt).

    python expand_pairs.py [--variants 5] [--out desktop/out/train-data/long.jsonl]

Each sentence is written next to the part of the diagram it stands for, so leaving
a sentence out, or changing a name, changes both, and every variant stays right:

    === flowchart
    $who=受付係|総務の担当者
    $whoが荷物を受け取ります。 ## a $whoが荷物を受け取る
    ~壊れていれば写真を撮ります。 ## b? 壊れている？ はい>c いいえ>+ ; c 写真を撮る
    最後に棚に置きます。 ## d 棚に置く

A line that starts with ~ can be left out. `$name=a|b` gives the choices for $name
(one choice per variant). The sentences are joined into one paragraph; a `//` line starts
a new one, and lines that start with `- ` or `1. ` stay as a list.

flowchart  id label [label>target ...] ; ...   (`id?` for a decision)
           With no target the step goes on to the next one; `>.` ends there. The
           target + is the first step of the next line kept. Spaces in an edge label: _
sequence   First `C=客 ; S=店` (people and systems), then `C>S text`, `S=>C text` (a reply),
           `alt text`, `else text`, `opt text`, `loop text`, `end`
gantt      `title text`, `[section]`, `id name 2027-04-01 10d`, `id name @a,b 5d` (after a and b;
           @a/b: after a, or b when a is left out; `@` alone: after the task before), `id name @a *` (a milestone)

The first variant is the full text. The others leave out lines and change names.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # also when run with python -I

from app_style import edges, problems as style_problems  # noqa: E402
from make_data import REPO, Validator, eval_trigrams, grounding, has_self_message, jaccard, trigrams  # noqa: E402

SCENARIO = re.compile(r"^=== *(flowchart|sequence|gantt) *\n(.*?)(?=^=== |\Z)", re.S | re.M)
IDS = [chr(65 + i) for i in range(26)] + [f"A{i}" for i in range(1, 40)]


def capital(label: str) -> str:
    """broker -> Broker, for a $name at the start of a label (iPhone and Japanese stay)."""
    return label[0].upper() + label[1:] if re.match(r"[a-z]+\b", label) else label


def ops(line: str) -> list[str]:
    return [o.strip() for o in line.split(" ; ") if o.strip()]


def flowchart(parts: list[str], dropped: set[int]) -> str:
    nodes, first = [], {}  # nodes: (id, decision, label, [(edge label, target)], part)
    redirect = {}
    for p, part in enumerate(parts):
        for op in ops(part):
            m = re.match(r"(\w+)(\?)? (.*)$", op)
            if not m:
                raise ValueError(f"cannot read: {op}")
            name, decision, rest = m.groups()
            targets = []
            while (t := re.search(r"(?:^|\s)(\S*)>(\w+|\+|\.)$", rest)):
                targets.insert(0, (t.group(1).replace("_", " "), t.group(2)))
                rest = rest[:t.start()].rstrip()
            if p in dropped:
                redirect[name] = p
                continue
            if name in {n[0] for n in nodes}:
                raise ValueError(f"id twice: {name}")
            first.setdefault(p, name)
            nodes.append((name, bool(decision), capital(rest), targets, p))

    def after(p: int) -> str | None:
        return next((first[q] for q in range(p + 1, len(parts)) if q in first), None)

    letter = {n[0]: IDS[i] for i, n in enumerate(nodes)}
    shown = set()

    def show(name: str) -> str:
        n = next(n for n in nodes if n[0] == name)
        if name in shown:
            return letter[name]
        shown.add(name)
        return letter[name] + (f'{{"{n[2]}"}}' if n[1] else f'["{n[2]}"]')

    lines = []
    for i, (name, decision, _, targets, p) in enumerate(nodes):
        if not targets:
            if decision:
                raise ValueError(f"decision without targets: {name}")
            targets = [("", nodes[i + 1][0])] if i + 1 < len(nodes) else []
        for label, target in targets:
            if target == ".":
                continue
            if target == "+":
                target = after(p)
            elif target in redirect:
                target = after(redirect[target])
            if target is None:
                if decision:
                    raise ValueError(f"no step after {name}")
                continue
            if target not in letter:
                raise ValueError(f"unknown target: {target}")
            left = show(name)
            lines.append(f"    {left} -->" + (f'|"{label}"|' if label else "") + f" {show(target)}")
    if len(shown) < len(nodes):
        raise ValueError(f"not connected: {[n[2] for n in nodes if n[0] not in shown]}")
    reached = {b for _, _, b in edges("\n".join(["flowchart TD"] + lines))}
    lost = [n[2] for n in nodes[1:] if letter[n[0]] not in reached]
    if lost:
        raise ValueError(f"nothing leads to: {lost}")
    return "\n".join(["flowchart TD"] + lines)


def sequence(parts: list[str], dropped: set[int]) -> str:
    people, body, depth = {}, [], 1
    for p, part in enumerate(parts):
        for op in ops(part):
            if m := re.match(r"(\w+)=(?!>)(.+)$", op):
                people[m.group(1)] = capital(m.group(2))
            elif p in dropped:
                continue
            elif m := re.match(r"(\w+)(=?)>(\w+) (.+)$", op):
                a, reply, b, text = m.groups()
                if a not in people or b not in people:
                    raise ValueError(f"unknown participant: {op}")
                body.append("    " * depth + f"{a}{'-->>' if reply else '->>'}{b}: {text}")
            elif re.match(r"(alt|opt|loop) ", op):
                body.append("    " * depth + op)
                depth += 1
            elif re.match(r"else( |$)", op):
                body.append("    " * (depth - 1) + op)
            elif op == "end":
                depth -= 1
                body.append("    " * depth + op)
            else:
                raise ValueError(f"cannot read: {op}")
    if depth != 1:
        raise ValueError("a block is not closed")
    used = set(re.findall(r"^\s*(\w+)-?->>", "\n".join(body), re.M)) | set(re.findall(r"->>(\w+):", "\n".join(body)))
    declared = [f"    participant {k} as {v}" for k, v in people.items() if k in used]
    return "\n".join(["sequenceDiagram"] + declared + body)


def gantt(parts: list[str], dropped: set[int]) -> str:
    title, body, section, last, tasks = "", [], None, None, set()
    shown = None
    for p, part in enumerate(parts):
        for op in ops(part):
            if op.startswith("title "):
                title = op[6:]
            elif m := re.match(r"\[(.+)\]$", op):
                section = m.group(1)
            elif p in dropped:
                continue
            elif m := re.match(r"(\w+) (.+) (@[\w,/]*|\d{4}-\d\d-\d\d) (\d+d|\d{4}-\d\d-\d\d|\*)$", op):
                name, label, start, end = m.groups()
                if start.startswith("@"):
                    after = [next((t for t in a.split("/") if t in tasks), a) for a in start[1:].split(",")] if len(start) > 1 else [last]
                    if any(a not in tasks for a in after):
                        raise ValueError(f"after an unknown task: {op}")
                    start = "after " + " ".join(after)
                if section and section != shown:
                    body.append(f"    section {section}")
                    shown = section
                body.append(f"    {label} :" + (f"milestone, {name}, {start}, 0d" if end == "*" else f"{name}, {start}, {end}"))
                tasks.add(name)
                last = name
            else:
                raise ValueError(f"cannot read: {op}")
    return "\n".join(["gantt", f"    title {title}", "    dateFormat YYYY-MM-DD"] + body)


def build(kind: str, lines: list[str], dropped: set[int], names: dict[str, str]) -> tuple[str, str]:
    def fill(s: str) -> str:
        for k in sorted(names, key=len, reverse=True):
            s = s.replace("$" + k, names[k])
        return s

    texts, parts = [], []
    for line in lines:
        text, _, part = fill(line).partition("##")
        texts.append(text.strip().lstrip("~").strip())
        parts.append(part.strip())
    english = sum(c.isascii() and c.isalpha() for c in "".join(texts)) > len("".join(texts)) / 2
    out = ""
    for i, t in enumerate(texts):
        if i in dropped or not t:
            continue
        if t == "//":
            out += "\n"
        elif t.startswith("- ") or re.match(r"\d+\. ", t):  # a list, one item per line
            out += ("\n" if out and not out.endswith("\n") else "") + t + "\n"
        else:
            out += (" " if english and out and not out.endswith("\n") else "") + t
    if re.search(r"^1\. ", out, re.M):  # number the kept items again
        n = iter(range(1, 99))
        out = re.sub(r"^\d+\. ", lambda _: f"{next(n)}. ", out, flags=re.M)
    code = {"flowchart": flowchart, "sequence": sequence, "gantt": gantt}[kind](parts, dropped)
    return out.strip(), code


def variants(kind: str, body: str, count: int, rng: random.Random):
    lines, choices = [], {}
    for line in body.strip().split("\n"):
        if m := re.match(r"\$(\w+)=(.+)$", line):
            choices[m.group(1)] = m.group(2).split("|")
        elif line.strip():
            lines.append(line)
    optional = [i for i, l in enumerate(lines) if l.startswith("~")]
    seen = set()
    for n in range(count * 6):
        if len(seen) == count:
            return
        dropped = set() if n == 0 else {i for i in optional if rng.random() < 0.45}
        names = {k: v[0] if n == 0 else rng.choice(v) for k, v in choices.items()}
        text, code = build(kind, lines, dropped, names)
        if text not in seen:
            seen.add(text)
            yield text, code


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--src", default=str(HERE / "data" / "long"))
    parser.add_argument("--out", default=str(REPO / "desktop" / "out" / "train-data" / "long.jsonl"))
    parser.add_argument("--variants", type=int, default=5)
    parser.add_argument("--min-grounding", type=float, default=0.6)
    args = parser.parse_args()

    eval_grams = eval_trigrams()
    kept, bad, scenarios = [], 0, 0
    validator = Validator()
    try:
        for path in sorted(Path(args.src).glob("*.txt")):
            source = path.read_text(encoding="utf-8").replace("\r\n", "\n")
            for n, m in enumerate(SCENARIO.finditer(source), 1):
                scenarios += 1
                kind, name = m.group(1), f"long-{path.stem}-{n:02d}"
                try:
                    pairs = list(variants(kind, m.group(2), args.variants, random.Random(name)))
                except ValueError as e:
                    bad += 1
                    print(f"{name}: {e}", file=sys.stderr)
                    continue
                for v, (text, code) in enumerate(pairs):
                    result = validator.check(code)
                    ground = grounding(text, code)
                    grams = trigrams(text)
                    near = max(jaccard(grams, g) for g in eval_grams)
                    style = style_problems(kind, code, soft=False)
                    problem = (
                        f"invalid: {result.get('message', '')[:200]}" if not result["valid"]
                        else "message to oneself" if has_self_message(code)
                        else f"grounding {ground:.2f}" if ground < args.min_grounding - (0.15 if kind == "sequence" else 0)
                        else f"close to an evaluation case ({near:.2f})" if near >= 0.25
                        else "$ or # left" if re.search(r"[$~]\w|##", text + code)
                        else style[0] if style else None
                    )
                    if problem:
                        bad += 1
                        print(f"{name} variant {v}: {problem}", file=sys.stderr)
                        continue
                    kept.append({"id": f"{name}-{v}", "type": kind, "text": text, "code": code,
                                 "grounding": round(ground, 2), "teacher": "claude"})
    finally:
        validator.close()
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("".join(json.dumps(p, ensure_ascii=False) + "\n" for p in kept), encoding="utf-8")
    counts = {t: sum(p["type"] == t for p in kept) for t in ("flowchart", "sequence", "gantt")}
    print(f"{len(kept)} pairs {counts} from {scenarios} descriptions, {bad} with problems -> {out}", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
