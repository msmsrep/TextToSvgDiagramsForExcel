"""Has a trained model (train.py's <out>/merged) answer many texts at once, on the GPU.

    python answer.py --model desktop/out/<name>/merged --texts <.jsonl or cases .json> ... --out answers.<name>.jsonl

Each line of the output is {id, type, text, code}. Texts already in the output are skipped, so a
stopped run goes on. vote.mjs chooses among the answers of several models.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

sys.path.insert(0, str(Path(__file__).resolve().parent))  # also when run with python -I

from make_data import extract_code  # noqa: E402
from train import conversation  # noqa: E402


def read(path: str) -> list[dict]:
    text = Path(path).read_text(encoding="utf-8")
    return json.loads(text) if path.endswith(".json") else [json.loads(l) for l in text.splitlines() if l.strip()]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", required=True)
    parser.add_argument("--texts", nargs="+", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--batch", type=int, default=24)
    parser.add_argument("--max-new-tokens", type=int, default=768)
    args = parser.parse_args()

    out = Path(args.out)
    done = {r["id"] for r in read(args.out)} if out.exists() else set()
    texts = [r for path in args.texts for r in read(path) if r["id"] not in done]

    tokenizer = AutoTokenizer.from_pretrained(args.model)
    tokenizer.padding_side = "left"
    model = AutoModelForCausalLM.from_pretrained(args.model, dtype=torch.bfloat16).to("cuda").eval()
    end = tokenizer.convert_tokens_to_ids("<|im_end|>")

    # Texts of about the same length go together: less padding, and answers that end together.
    texts.sort(key=lambda r: len(r["text"]))
    started = time.time()
    with out.open("a", encoding="utf-8") as f:
        for start in range(0, len(texts), args.batch):
            chunk = texts[start:start + args.batch]
            prompts = [tokenizer.apply_chat_template(conversation(r["text"], None), tokenize=False,
                                                     add_generation_prompt=True, enable_thinking=False) for r in chunk]
            batch = tokenizer(prompts, return_tensors="pt", padding=True, add_special_tokens=False).to("cuda")
            with torch.inference_mode():
                answers = model.generate(**batch, max_new_tokens=args.max_new_tokens, do_sample=False,
                                         eos_token_id=end, pad_token_id=end)
            for r, ids in zip(chunk, answers):
                code = extract_code(tokenizer.decode(ids[batch["input_ids"].shape[1]:], skip_special_tokens=True))
                f.write(json.dumps({"id": r["id"], "type": r["type"], "text": r["text"], "code": code}, ensure_ascii=False) + "\n")
            f.flush()
            print(f"{min(start + args.batch, len(texts))}/{len(texts)} ({time.time() - started:.0f}s)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
