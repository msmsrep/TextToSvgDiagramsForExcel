"""Lists the English words of the hand-written pairs (data/claude) in src/core/words.en.json.

    python -I desktop/tools/MermaidTraining/make_words.py

The app corrects words in a diagram's labels that look like a misspelled word of the text
(MermaidSpelling.cs, src/core/spelling.ts). A word in this list is one the model learned
to write, so it is left alone. Run it again after adding pairs.
"""

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]

words = set()
for path in sorted((Path(__file__).parent / "data" / "claude").glob("*.txt")):
    words |= {w.lower() for w in re.findall(r"[A-Za-z]{4,}", path.read_text(encoding="utf-8"))}
out = REPO / "src" / "core" / "words.en.json"
out.write_text(json.dumps(sorted(words), separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
print(f"{len(words)} words -> {out.relative_to(REPO)}")
