"""Keeps the voted pairs (vote.mjs) that are good enough to learn from.

    python keep_voted.py desktop/out/answers/voted.jsonl desktop/out/train-data/voted.jsonl [--min 0.8]

Dropped: the models disagree (agreement below --min), another diagram type than the text was
written for, not written the way the app asks for (app_style.py), or a text close to an
evaluation case.
"""

from __future__ import annotations

import argparse
import collections
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # also when run with python -I

from app_style import problems, tidy  # noqa: E402
from make_data import eval_trigrams, jaccard, trigrams  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("voted")
    parser.add_argument("out")
    parser.add_argument("--min", type=float, default=0.8)
    args = parser.parse_args()

    evals = eval_trigrams()
    kept, reasons = [], collections.Counter()
    for line in Path(args.voted).read_text(encoding="utf-8").splitlines():
        r = json.loads(line)
        r["code"] = tidy(r["type"], r["code"])
        grams = trigrams(r["text"])
        if r["agreement"] < args.min:
            reasons["disagreement"] += 1
        elif not r["id"].startswith(r["type"]):  # make_data.py's ids start with the type asked for
            reasons["other type"] += 1
        elif found := problems(r["type"], r["code"], soft=False):
            reasons["app style: " + found[0].split(":")[0]] += 1
        elif max((jaccard(grams, g) for g in evals), default=0) >= 0.4:
            reasons["close to an evaluation case"] += 1
        else:
            kept.append(r)
    Path(args.out).write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in kept), encoding="utf-8")
    print(f"{len(kept)} kept {dict(collections.Counter(r['type'] for r in kept))}")
    for reason, n in reasons.most_common():
        print(f"  dropped: {reason} {n}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
