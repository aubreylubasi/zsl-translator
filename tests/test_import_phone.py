"""Run: python tests/test_import_phone.py
Checks that takes exported from the phone become training data train.py can load."""
import base64
import json
import os
import sys
import tempfile

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from import_phone import convert  # noqa: E402
from zsl.features import FEATURE_DIM  # noqa: E402


def enc(x):
    return base64.b64encode(np.round(np.asarray(x) * 1000).astype("<i2").tobytes()).decode()


def take(label, n, moving=False, seed=0):
    rng = np.random.default_rng(seed)
    frames = [[k / 15, enc(rng.normal(0, 1, FEATURE_DIM))] for k in range(n)]
    return {"label": label, "at": 0, "seconds": n / 15, "moving": moving, "frames": frames}


def main():
    export = {"app": "zsl-translator", "kind": "teach-export", "version": 1, "signer": "p07",
              "feature_dim": FEATURE_DIM, "quant": 1000, "exported": "2026-11-30T12:00:00Z",
              "modes": {"letters": [take("M", 30), take("MUM", 30, seed=1)],
                        "words": [take("WAVE", 37, moving=True, seed=2), take("_", 45, seed=3)]}}
    with tempfile.TemporaryDirectory() as tmp:
        dirs = {"letters": os.path.join(tmp, "data"), "words": os.path.join(tmp, "data", "words")}
        written, moving = convert(export, dirs, os.path.join(tmp, "labels"))
        assert moving == ["WAVE"], moving
        assert len(written) == 2
        d = np.load(os.path.join(tmp, "data", "phone_P07_20261130.npz"))
        assert d["X"].shape == (60, FEATURE_DIM) and d["X"].dtype == np.float32
        assert list(np.unique(d["y"])) == ["M", "MUM"]
        assert list(np.unique(d["seg"])) == [0, 1]
        assert 0 <= d["pos"].min() and d["pos"].max() < 1
        rng = np.random.default_rng(0)
        assert np.abs(d["X"][0] - rng.normal(0, 1, FEATURE_DIM)).max() <= 5e-4
        w = np.load(os.path.join(tmp, "data", "words", "phone_P07_20261130.npz"))
        assert w["X"].shape == (82, FEATURE_DIM)
        with open(os.path.join(tmp, "labels", "phone.txt")) as f:
            assert "WAVE*" in f.read()
        # again: no duplicate lines in labels/phone.txt
        convert(export, dirs, os.path.join(tmp, "labels"))
        with open(os.path.join(tmp, "labels", "phone.txt")) as f:
            assert f.read().count("WAVE*") == 1
    # the file the JavaScript test wrote, if it ran first
    js = os.path.join(tempfile.gettempdir(), "zsl_teach_export_test.json")
    if os.path.exists(js):
        with tempfile.TemporaryDirectory() as tmp:
            with open(js) as f:
                written, _ = convert(json.load(f), {"letters": tmp, "words": os.path.join(tmp, "w")}, tmp)
            assert {w[0] for w in written} == {"letters", "words"}
            print("phone export from the JavaScript test imported:", [(w[0], w[3]) for w in written])
    print("all import tests passed")


if __name__ == "__main__":
    main()
