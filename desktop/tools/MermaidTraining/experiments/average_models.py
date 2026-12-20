"""Averages the weights of models trained the same way with different seeds (a "model soup").

    python experiments/average_models.py --out desktop/out/mermaid-0.8b-soup/merged desktop/out/mermaid-0.8b-jaen4/merged desktop/out/mermaid-0.8b-jaen4-s2/merged

Each run starts from the same base and learns a small change (LoRA, merged), so the
average lies between them. One run's answers move by about ±0.3 per case when it is
trained again (README.md); the average keeps what the runs agree on. The output is a
merged folder like train.py's, for export.py.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

import torch
from safetensors import safe_open
from safetensors.torch import save_file


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("models", nargs="+", help="merged folders (train.py's <out>/merged)")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    if len(args.models) < 2:
        raise SystemExit("Give two or more models.")

    folders = [Path(m) for m in args.models]
    total: dict[str, torch.Tensor] = {}
    dtypes: dict[str, torch.dtype] = {}
    for folder in folders:
        with safe_open(folder / "model.safetensors", "pt") as f:
            keys = set(f.keys())
            if total and keys != set(total):
                raise SystemExit(f"{folder} has different weights from {folders[0]}.")
            for k in keys:
                t = f.get_tensor(k)
                dtypes.setdefault(k, t.dtype)
                total[k] = total[k] + t.float() if k in total else t.float()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for f in folders[0].iterdir():
        if f.is_file() and not f.name.startswith("model.safetensors"):
            shutil.copy2(f, out / f.name)
    save_file({k: (v / len(folders)).to(dtypes[k]) for k, v in total.items()}, out / "model.safetensors", metadata={"format": "pt"})
    # export.py reads <merged>/../log.json for text-to-mermaid.json.
    (out.parent / "log.json").write_text(json.dumps({"average_of": [str(f) for f in folders]}, indent=2), encoding="utf-8")
    print(f"Averaged {len(folders)} models into {out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
