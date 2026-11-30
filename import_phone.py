"""Turn signs taught on the phone ("Teach a sign" > Export takes) into training data.

    python import_phone.py ~/Downloads/zsl-teach-P01-2026-11-30.json
    python train.py                                              # letters
    python train.py --data data/words --phone-out app/www/zsl_words.json   # words

The phone keeps only hand and shoulder numbers, worked out with the same maths
as zsl/features.py, so its takes can be trained on like webcam recordings.

- Letters-mode takes go to data/phone_<signer>_<date>.npz
- Words-mode takes go to data/words/phone_<signer>_<date>.npz
- Signs you marked "Signed with a movement" are added to labels/phone.txt with
  a '*', so train.py treats them as moving signs.
"""
import argparse
import base64
import json
import os
import re

import numpy as np

from zsl.features import FEATURE_DIM

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = {"letters": os.path.join(ROOT, "data"), "words": os.path.join(ROOT, "data", "words")}


def decode(s, quant):
    q = np.frombuffer(base64.b64decode(s), dtype="<i2")
    return q.astype(np.float32) / quant


def convert(export, data_dirs=OUT, labels_dir=os.path.join(ROOT, "labels")):
    if export.get("kind") != "teach-export":
        raise SystemExit("This isn't a ZSL Translator export (Teach a sign > Export takes).")
    if int(export.get("feature_dim", 0)) != FEATURE_DIM:
        raise SystemExit(f"The phone used {export.get('feature_dim')} numbers per frame but this version uses "
                         f"{FEATURE_DIM}. Update the app or this folder so they match.")
    signer = re.sub(r"[^A-Z0-9]", "", str(export.get("signer", "P01")).upper()) or "P01"
    day = str(export.get("exported", ""))[:10].replace("-", "") or "undated"
    quant = float(export.get("quant", 1000))
    written, moving = [], set()
    for mode, takes in sorted(export.get("modes", {}).items()):
        if mode not in data_dirs or not takes:
            continue
        X, y, seg, pos, ts = [], [], [], [], []
        for k, take in enumerate(takes):
            secs = float(take.get("seconds") or 1.0)
            if take.get("moving") and take["label"] != "_":
                moving.add(take["label"])
            for t, enc in take["frames"]:
                x = decode(enc, quant)
                if x.shape[0] != FEATURE_DIM:
                    continue
                X.append(x); y.append(take["label"]); seg.append(k); pos.append(float(t) / secs); ts.append(float(t))
        if not X:
            continue
        os.makedirs(data_dirs[mode], exist_ok=True)
        name = f"phone_{signer}_{day}"
        path = os.path.join(data_dirs[mode], name + ".npz")
        np.savez_compressed(path, X=np.stack(X).astype(np.float32), y=np.array(y), seg=np.array(seg),
                            pos=np.array(pos, dtype=np.float32), t=np.array(ts, dtype=np.float32),
                            src=np.array(name), backend=np.array("mediapipe-web"))
        written.append((mode, path, len(takes), len(X), sorted(set(y))))
    if moving:
        os.makedirs(labels_dir, exist_ok=True)
        lf = os.path.join(labels_dir, "phone.txt")
        old = []
        if os.path.exists(lf):
            with open(lf, encoding="utf-8") as f:
                old = [ln.strip() for ln in f if ln.strip() and not ln.startswith("#")]
        have = {ln.rstrip("*").strip() for ln in old}
        lines = old + [f"{m}*" for m in sorted(moving) if m not in have]
        with open(lf, "w", encoding="utf-8") as f:
            f.write("# Signs taught on the phone with \"Signed with a movement\" ticked (import_phone.py)\n")
            f.write("\n".join(lines) + "\n")
    return written, sorted(moving)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("export", help="the .json file saved from the phone")
    args = ap.parse_args()
    with open(args.export, encoding="utf-8") as f:
        export = json.load(f)
    written, moving = convert(export)
    if not written:
        raise SystemExit("No takes in that file.")
    for mode, path, takes, frames, labels in written:
        shown = ", ".join("not a sign" if lab == "_" else lab for lab in labels)
        print(f"{mode}: {takes} takes ({frames} frames) of {shown} -> {os.path.relpath(path, ROOT)}")
    if moving:
        print("Moving signs added to labels/phone.txt: " + ", ".join(moving))
    print("Now run: python train.py" + ("  (and for words: python train.py --data data/words "
                                         "--phone-out app/www/zsl_words.json)" if any(w[0] == "words" for w in written) else ""))


if __name__ == "__main__":
    main()
