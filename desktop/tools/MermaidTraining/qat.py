"""Trains a model again so that it keeps its answers after the int4 conversion (quantization-aware training).

    python qat.py --model desktop/out/mermaid-0.8b-jaen4/merged --data desktop/out/train-data/claude-v4.jsonl --out desktop/out/mermaid-0.8b-jaen4-qat32 --block 32

export.py turns each weight into 4-bit values with one scale and offset per --block weights
(k_quant, the llama.cpp search for the best scale). Some of the model's choices do not
survive that rounding. Here every weight the builder quantizes is rounded the same way in
the forward pass (k_quant ported from onnxruntime's neural_compressor/weight_only.py), and a
small LoRA learns, through the rounding (straight-through), a change that works once rounded.
The model it starts from, unrounded, is the teacher (--kd-weight), so the answers move toward
what the model gave before the conversion, not toward new ones.

The rounding is the same as the builder's only for the same --block: export with
--options algo_config=k_quant block_size=<block>. <out>/merged is ready for export.py.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import shutil
import sys
import time
from pathlib import Path

import torch
import torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer, get_cosine_schedule_with_warmup

sys.path.insert(0, str(Path(__file__).parent))
from train import HINT, batches, distill_loss, encode  # noqa: E402

# The builder leaves these as plain MatMul (16 outputs), so they are not rounded.
NOT_QUANTIZED = ("in_proj_a", "in_proj_b")


@torch.no_grad()
def k_quant_params(w: torch.Tensor, block: int, bits: int = 4) -> tuple[torch.Tensor, torch.Tensor]:
    """The scale and zero point onnxruntime's quant_tensor_k_quant_cpu picks for each group of block weights."""
    data = w.float().reshape(-1, block)
    maxq = 2 ** bits - 1
    weights = torch.sqrt((data ** 2).sum(1, keepdim=True) / block) + data.abs()
    rmin = data.min(1, keepdim=True).values
    rmax = data.max(1, keepdim=True).values
    span = rmax - rmin
    flat = span == 0
    span = torch.where(flat, torch.ones_like(span), span)
    iscale = torch.where(flat, torch.ones_like(span), maxq / span)
    scale = 1 / iscale
    q = torch.clamp(torch.round(iscale * (data - rmin)), 0, maxq)
    best = (weights * (scale * q + rmin - data) ** 2).sum(1, keepdim=True)
    sum_w = weights.sum(1, keepdim=True)
    sum_x = (weights * data).sum(1, keepdim=True)
    for step in range(20):
        factor = -1 + 0.1 * step + maxq
        # As in numpy, the range uses the offset found so far (rmin changes in the loop).
        span = rmax - rmin
        flat = span == 0
        iscale_new = torch.where(flat, torch.ones_like(span), factor / torch.where(flat, torch.ones_like(span), span))
        q_new = torch.clamp(torch.round(iscale_new * (data - rmin)), 0, maxq)
        wq = weights * q_new
        sum_l = wq.sum(1, keepdim=True)
        sum_l2 = (wq * q_new).sum(1, keepdim=True)
        sum_xl = (wq * data).sum(1, keepdim=True)
        d = sum_w * sum_l2 - sum_l ** 2
        this_scale = (sum_w * sum_xl - sum_x * sum_l) / d
        this_min = (sum_l2 * sum_x - sum_l * sum_xl) / d
        mad = (weights * (this_scale * q_new + this_min - data) ** 2).sum(1, keepdim=True)
        better = mad < best  # NaN (d == 0) compares false, as in numpy
        best = torch.where(better, mad, best)
        scale = torch.where(better, this_scale, scale)
        rmin = torch.where(better, this_min, rmin)
    zero = torch.clamp(torch.round(-rmin / scale), 0, maxq)
    return scale.double(), zero.double()  # numpy rounds data / scale in float64


@torch.no_grad()
def apply_quant(w: torch.Tensor, scale: torch.Tensor, zero: torch.Tensor, bits: int = 4) -> torch.Tensor:
    data = w.double().reshape(scale.shape[0], -1)
    q = torch.clamp(torch.round(data / scale + zero), 0, 2 ** bits - 1)
    return ((q - zero) * scale).float().reshape(w.shape)


def k_quant(w: torch.Tensor, block: int, bits: int = 4) -> torch.Tensor:
    """w rounded as onnxruntime's quant_tensor_k_quant_cpu does (groups along the input), as floats."""
    return apply_quant(w, *k_quant_params(w, block, bits), bits)


class RoundedLinear(torch.nn.Module):
    """A frozen linear layer plus a LoRA change, used through k_quant rounding."""

    def __init__(self, base: torch.nn.Linear, rank: int, block: int):
        super().__init__()
        self.weight = base.weight
        self.weight.requires_grad_(False)
        self.bias = base.bias
        self.block = block
        self.scaling = 2.0  # lora_alpha = 2 * rank, as in train.py
        self.lora_a = torch.nn.Parameter(torch.empty(rank, base.in_features, dtype=torch.float32, device=base.weight.device))
        self.lora_b = torch.nn.Parameter(torch.zeros(base.out_features, rank, dtype=torch.float32, device=base.weight.device))
        torch.nn.init.kaiming_uniform_(self.lora_a, a=math.sqrt(5))

    def merged(self) -> torch.Tensor:
        return self.weight.float() + (self.lora_b @ self.lora_a) * self.scaling

    # The scale search is the slow part; the scales change little from step to step, so
    # main() marks them stale every --search-every steps. The rounding itself is every step.
    stale = True
    params: tuple[torch.Tensor, torch.Tensor] | None = None

    def forward(self, x):
        w = self.merged()
        if self.stale or self.params is None:
            self.params = k_quant_params(w, self.block)
            self.stale = False
        w = w + (apply_quant(w, *self.params) - w).detach()  # straight-through
        return F.linear(x, w.to(x.dtype), self.bias)


class RoundedFrozen(torch.nn.Module):
    """The shared word table / output layer: frozen, so rounded once."""

    def __init__(self, base, block: int):
        super().__init__()
        self.base = base
        self.rounded = k_quant(base.weight.data, block).to(base.weight.dtype)

    def forward(self, x):
        if isinstance(self.base, torch.nn.Embedding):
            return F.embedding(x, self.rounded, self.base.padding_idx)
        return F.linear(x, self.rounded, self.base.bias)


def round_model(model, rank: int, block: int) -> list[RoundedLinear]:
    layers = []
    for name, module in list(model.named_modules()):
        for child_name, child in list(module.named_children()):
            if not isinstance(child, torch.nn.Linear) or child_name in NOT_QUANTIZED:
                continue
            if child_name == "lm_head":
                setattr(module, child_name, RoundedFrozen(child, block))
            else:
                layer = RoundedLinear(child, rank, block)
                setattr(module, child_name, layer)
                layers.append(layer)
    embed = model.get_input_embeddings()
    model.set_input_embeddings(RoundedFrozen(embed, block))
    return layers


def evaluate(model, teacher, items, size, pad_id, device) -> tuple[float, float]:
    """(loss on the data, KL to the teacher) over items."""
    model.eval()
    ce = kl = 0.0
    count = 0
    with torch.no_grad():
        for ids, labels, mask in batches(items, size, pad_id, None):
            ids, labels, mask = ids.to(device), labels.to(device), mask.to(device)
            out = model(input_ids=ids, attention_mask=mask, labels=labels)
            tokens = int((labels[:, 1:] != -100).sum())
            ce += float(out.loss) * tokens
            kl += float(distill_loss(out.logits, teacher(input_ids=ids, attention_mask=mask).logits, labels, 1.0)) * tokens
            count += tokens
    model.train()
    return ce / max(count, 1), kl / max(count, 1)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", required=True, help="a trained merged folder (train.py's <out>/merged)")
    parser.add_argument("--data", nargs="+", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--block", type=int, default=32, help="the block size export.py will use")
    parser.add_argument("--epochs", type=int, default=1)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--rank", type=int, default=16)
    parser.add_argument("--kd-weight", type=float, default=0.5)
    parser.add_argument("--batch", type=int, default=8)
    parser.add_argument("--grad-accum", type=int, default=2)
    parser.add_argument("--max-len", type=int, default=1024)
    parser.add_argument("--hint-rate", type=float, default=0.3)
    parser.add_argument("--val", type=float, default=0.05)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--max-steps", type=int, default=0)
    parser.add_argument("--search-every", type=int, default=10, help="optimizer steps between scale searches")
    args = parser.parse_args()

    rng = random.Random(args.seed)
    torch.manual_seed(args.seed)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    records = []
    for path in args.data:
        records += [json.loads(l) for l in Path(path).read_text(encoding="utf-8").splitlines() if l.strip()]
    records = [r for r in records if r.get("type") in HINT]
    rng.shuffle(records)
    n_val = max(1, int(len(records) * args.val))
    tokenizer = AutoTokenizer.from_pretrained(args.model)
    pad_id = tokenizer.pad_token_id if tokenizer.pad_token_id is not None else tokenizer.eos_token_id
    train = [e for r in records[n_val:] if (e := encode(tokenizer, r, rng.random() < args.hint_rate, args.max_len))]
    val = [e for r in records[:n_val] if (e := encode(tokenizer, r, False, args.max_len))]

    dtype = torch.bfloat16 if args.device == "cuda" else torch.float32
    teacher = AutoModelForCausalLM.from_pretrained(args.model, dtype=dtype).to(args.device).eval()
    for p in teacher.parameters():
        p.requires_grad_(False)
    model = AutoModelForCausalLM.from_pretrained(args.model, dtype=dtype).to(args.device)
    for p in model.parameters():
        p.requires_grad_(False)
    layers = round_model(model, args.rank, args.block)
    model.gradient_checkpointing_enable()
    model.enable_input_require_grads()
    params = [p for l in layers for p in (l.lora_a, l.lora_b)]
    print(f"{len(layers)} layers rounded to int4 (block {args.block}), {sum(p.numel() for p in params):,} weights to learn", file=sys.stderr)

    steps_per_epoch = math.ceil(len(train) / args.batch / args.grad_accum)
    total_steps = steps_per_epoch * args.epochs
    if args.max_steps:
        total_steps = min(total_steps, args.max_steps)
    optimizer = torch.optim.AdamW(params, lr=args.lr, weight_decay=0.0)
    schedule = get_cosine_schedule_with_warmup(optimizer, max(1, total_steps // 20), total_steps)

    log = {"args": vars(args), "train": len(train), "val": len(val), "epochs": []}
    for layer in layers:
        layer.stale = True
    ce, kl = evaluate(model, teacher, val, args.batch, pad_id, args.device)
    log["epochs"].append({"epoch": 0, "val_loss": round(ce, 4), "val_kl": round(kl, 4)})
    print(f"rounded, before training: val loss {ce:.4f}, KL to the unrounded model {kl:.4f}", file=sys.stderr)
    step, started = 0, time.time()
    model.train()
    for epoch in range(1, args.epochs + 1):
        running, seen = 0.0, 0
        for i, (ids, labels, mask) in enumerate(batches(train, args.batch, pad_id, rng)):
            ids, labels, mask = ids.to(args.device), labels.to(args.device), mask.to(args.device)
            out_ = model(input_ids=ids, attention_mask=mask, labels=labels)
            with torch.no_grad():
                teacher_logits = teacher(input_ids=ids, attention_mask=mask).logits
            loss = (1 - args.kd_weight) * out_.loss + args.kd_weight * distill_loss(out_.logits, teacher_logits, labels, 1.0)
            del teacher_logits
            (loss / args.grad_accum).backward()
            running += float(loss.detach())
            seen += 1
            if (i + 1) % args.grad_accum == 0:
                torch.nn.utils.clip_grad_norm_(params, 1.0)
                optimizer.step()
                schedule.step()
                optimizer.zero_grad()
                step += 1
                if step % args.search_every == 0:
                    for layer in layers:
                        layer.stale = True
                if step % 10 == 0:
                    print(f"epoch {epoch} step {step}/{total_steps} loss {running / seen:.4f} "
                          f"({(time.time() - started) / step:.1f}s/step)", file=sys.stderr)
                if step >= total_steps:
                    break
        for layer in layers:
            layer.stale = True
        ce, kl = evaluate(model, teacher, val, args.batch, pad_id, args.device)
        log["epochs"].append({"epoch": epoch, "train_loss": round(running / max(seen, 1), 4), "val_loss": round(ce, 4), "val_kl": round(kl, 4)})
        print(f"epoch {epoch}: val loss {ce:.4f}, KL to the unrounded model {kl:.4f}", file=sys.stderr)
        if step >= total_steps:
            break

    # Save the unrounded weights with the change merged in; export.py rounds them again.
    del teacher
    source = AutoModelForCausalLM.from_pretrained(args.model, dtype=dtype)
    state = source.state_dict()
    names = {id(l): n for n, l in model.named_modules() if isinstance(l, RoundedLinear)}
    with torch.no_grad():
        for layer in layers:
            key = names[id(layer)] + ".weight"
            state[key].copy_(layer.merged().to(state[key].dtype).cpu())
    merged = out / "merged"
    source.save_pretrained(merged, safe_serialization=True)
    for f in Path(args.model).iterdir():
        if f.is_file() and not (merged / f.name).exists():
            shutil.copy2(f, merged / f.name)
    log["seconds"] = round(time.time() - started)
    (out / "log.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved to {merged}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
