"""Hands + face + upper body landmarks from sign videos (MediaPipe Holistic).

Milestone 2, step 1. Writes NEW files to data_holistic/ and never touches data/,
so the existing hand-only datasets stay as they are.

    python holistic_extract.py videos/znbc_people.mp4 --segments data/znbc_people_captions.csv \\
        --signer znbc_unknown --ignore-box 0,0,0.52,1 --preview

What is kept, per video frame (numbers only, no pictures):
  t          time of the frame in seconds, from the video's own clock
  hands      (2, 21, 3)  left and right hand, 21 points each (x, y, z), NaN when not seen
  pose       (8, 4)      shoulders, elbows, wrists, hips (x, y, z, visibility)
  hand_status (2,)       0 not seen, 1 kept (checked against the arm), 2 kept unchecked
                         (no body found), 3 rejected as not the signer's (see below)
  face       (F, 3)      lips, eyes, eyebrows and nose only (F = len(FACE_POINTS)), not the
                         full 468-point mesh. Saved in a SEPARATE file,
                         data_holistic/face_private/<name>_face.npz, readable by the owner
                         only, so hand/body data can be shared without any face data.
All parts come from the same frame in one Holistic call, so they share one timestamp.

Hands that are not the signer's
  Inset photos and cartoons (ZNBC pictures, Signs of Love drawings) can contain hands.
  Two guards:
  1. --ignore-box x0,y0,x1,y1 (fractions of the picture, can be repeated) is painted grey
     before tracking, so MediaPipe never sees the inset. The picture itself is not saved.
  2. A hand is kept only if its wrist is near the signer's own arm: within --arm-limit
     shoulder widths of the pose wrist on that side (or of the elbow, if the wrist is hidden).
     Rejected hands are set to NaN and counted in the summary.

Privacy: no frames, crops or face images are written. --preview draws the tracked points
on a few frames for checking, and is off by default; delete the preview picture after checking.
"""
import argparse
import csv
import os
import sys

import cv2
import numpy as np
import mediapipe as mp

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(ROOT, "data_holistic")
FACE_DIR = os.path.join(OUT_DIR, "face_private")

POSE_POINTS = [11, 12, 13, 14, 15, 16, 23, 24]  # shoulders, elbows, wrists, hips
_fm = mp.solutions.face_mesh_connections
FACE_POINTS = sorted({i for group in (_fm.FACEMESH_LIPS, _fm.FACEMESH_LEFT_EYE, _fm.FACEMESH_RIGHT_EYE,
                                      _fm.FACEMESH_LEFT_EYEBROW, _fm.FACEMESH_RIGHT_EYEBROW)
                      for edge in group for i in edge} | {1, 4})  # + nose tip


def read_segments(path):
    """label,start,end[,speed] rows from caption_segments.py; '#' rows are left out."""
    segs = []
    with open(path, newline="", encoding="utf-8") as f:
        for row in csv.reader(f):
            if not row or row[0].startswith("#") or row[0].strip().lower() == "label":
                continue
            speed = float(row[3]) if len(row) > 3 and row[3].strip() else 1.0
            segs.append((row[0].strip(), float(row[1]), float(row[2]), speed))
    return segs


def to_array(lms, idx=None, vis=False):
    if lms is None:
        return None
    pts = lms.landmark if idx is None else [lms.landmark[i] for i in idx]
    return np.array([[p.x, p.y, p.z] + ([p.visibility] if vis else []) for p in pts], np.float32)


def signer_hand(hand, pose, side, aspect, limit):
    """True if this hand's wrist is near the signer's wrist (or elbow) on the same side.
    Only called when a body was found."""
    sh = np.linalg.norm((pose[0, :2] - pose[1, :2]) * (aspect, 1)) or 1e-3
    wrist, elbow = (pose[4], pose[2]) if side == 0 else (pose[5], pose[3])  # 0 = left
    anchor = wrist if wrist[3] > 0.3 else elbow
    return np.linalg.norm((hand[0, :2] - anchor[:2]) * (aspect, 1)) / sh <= limit


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("video")
    ap.add_argument("--segments", required=True, help="caption CSV: label,start,end[,speed]")
    ap.add_argument("--signer", required=True, help="signer ID, e.g. sol_m1, znbc_unknown, P01")
    ap.add_argument("--ignore-box", action="append", default=[], help="x0,y0,x1,y1 to hide before tracking")
    ap.add_argument("--arm-limit", type=float, default=0.9, help="max wrist distance, in shoulder widths")
    ap.add_argument("--start", type=float, default=None, help="only process from this time (s), for tests")
    ap.add_argument("--end", type=float, default=None, help="only process up to this time (s), for tests")
    ap.add_argument("--name", help="output name (default: video file name)")
    ap.add_argument("--preview", action="store_true", help="save one checking picture per sign")
    args = ap.parse_args()

    name = args.name or os.path.splitext(os.path.basename(args.video))[0]
    segs = read_segments(args.segments)
    boxes = [tuple(float(v) for v in b.split(",")) for b in args.ignore_box]
    cap = cv2.VideoCapture(args.video)
    if not cap.isOpened():
        sys.exit(f"Can't open {args.video}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    lo = args.start if args.start is not None else min(s for _, s, _, _ in segs) - 0.5
    hi = args.end if args.end is not None else max(e for _, _, e, _ in segs) + 0.5
    cap.set(cv2.CAP_PROP_POS_MSEC, max(lo - 1.0, 0) * 1000)  # 1 s run-in so tracking settles

    holistic = mp.solutions.holistic.Holistic(static_image_mode=False, model_complexity=1,
                                              smooth_landmarks=True, refine_face_landmarks=False)
    T, H, P, F, OK, L, S = [], [], [], [], [], [], []  # OK holds hand_status
    rejected = seen = 0
    previews = {}
    while True:
        ok, fr = cap.read()
        if not ok:
            break
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
        if t > hi:
            break
        h, w = fr.shape[:2]
        for x0, y0, x1, y1 in boxes:
            fr[int(y0 * h):int(y1 * h), int(x0 * w):int(x1 * w)] = 127
        rgb = cv2.cvtColor(fr, cv2.COLOR_BGR2RGB)
        rgb.flags.writeable = False
        r = holistic.process(rgb)
        if t < lo:
            continue
        pose = to_array(r.pose_landmarks, POSE_POINTS, vis=True)
        hands = [to_array(r.left_hand_landmarks), to_array(r.right_hand_landmarks)]
        keep = [True, True]
        status = [0, 0]
        for side in (0, 1):
            if hands[side] is not None:
                seen += 1
                if pose is None:
                    status[side] = 2
                elif signer_hand(hands[side], pose, side, w / h, args.arm_limit):
                    status[side] = 1
                else:
                    keep[side] = False
                    status[side] = 3
                    rejected += 1
        hand_arr = np.full((2, 21, 3), np.nan, np.float32)
        for side in (0, 1):
            if hands[side] is not None and keep[side]:
                hand_arr[side] = hands[side]
        face = to_array(r.face_landmarks, FACE_POINTS)
        label, seg_id, speed = "", -1, 1.0
        for k, (lab, s, e, sp) in enumerate(segs):
            if s <= t <= e:
                label, seg_id, speed = lab, k, sp
                break
        T.append(t * 1.0); H.append(hand_arr); OK.append(status)
        P.append(pose if pose is not None else np.full((len(POSE_POINTS), 4), np.nan, np.float32))
        F.append(face if face is not None else np.full((len(FACE_POINTS), 3), np.nan, np.float32))
        L.append(label); S.append(seg_id)
        if args.preview and seg_id >= 0 and seg_id not in previews:
            mid = (segs[seg_id][1] + segs[seg_id][2]) / 2
            if t >= mid:
                vis = fr.copy()
                mp.solutions.drawing_utils.draw_landmarks(vis, r.pose_landmarks, mp.solutions.holistic.POSE_CONNECTIONS)
                for side in (0, 1):
                    lm = r.left_hand_landmarks if side == 0 else r.right_hand_landmarks
                    if lm is not None:
                        colour = (0, 255, 0) if keep[side] else (0, 0, 255)
                        spec = mp.solutions.drawing_utils.DrawingSpec(color=colour, thickness=2, circle_radius=2)
                        mp.solutions.drawing_utils.draw_landmarks(vis, lm, mp.solutions.holistic.HAND_CONNECTIONS, spec, spec)
                if r.face_landmarks is not None:
                    for i in FACE_POINTS:
                        p = r.face_landmarks.landmark[i]
                        cv2.circle(vis, (int(p.x * w), int(p.y * h)), 1, (255, 255, 0), -1)
                cv2.putText(vis, segs[seg_id][0], (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2)
                previews[seg_id] = cv2.resize(vis, (320, int(h * 320 / w)))
    cap.release()
    holistic.close()

    os.makedirs(OUT_DIR, exist_ok=True)
    out = os.path.join(OUT_DIR, f"{name}.npz")
    np.savez_compressed(out, t=np.array(T, np.float64), hands=np.array(H),
                        hand_status=np.array(OK, np.int8),
                        pose=np.array(P), label=np.array(L), seg=np.array(S),
                        speed=np.array([s[3] for s in segs], np.float32),
                        seg_labels=np.array([s[0] for s in segs]), signer=np.array(args.signer),
                        src=np.array(name), pose_points=np.array(POSE_POINTS),
                        fps=np.array(fps))
    os.makedirs(FACE_DIR, exist_ok=True)
    os.chmod(FACE_DIR, 0o700)
    face_out = os.path.join(FACE_DIR, f"{name}_face.npz")
    np.savez_compressed(face_out, t=np.array(T, np.float64), face=np.array(F),
                        face_points=np.array(FACE_POINTS), src=np.array(name))
    os.chmod(face_out, 0o600)
    H = np.array(H)
    in_sign = np.array(S) >= 0
    print(f"{len(T)} frames ({in_sign.sum()} inside signs) -> {os.path.relpath(out, ROOT)}"
          f" (+ face -> {os.path.relpath(face_out, ROOT)}, owner-only)")
    print(f"hands seen {seen}, rejected as not the signer's {rejected}")
    if in_sign.any():
        both = (~np.isnan(H[in_sign, :, 0, 0])).all(axis=1).mean()
        any_ = (~np.isnan(H[in_sign, :, 0, 0])).any(axis=1).mean()
        face_ok = (~np.isnan(np.array(F)[in_sign, 0, 0])).mean()
        print(f"inside signs: a hand in {any_:.0%} of frames, both hands {both:.0%}, face {face_ok:.0%}")
    if args.preview and previews:
        tiles = [previews[k] for k in sorted(previews)]
        cols = min(4, len(tiles))
        tiles += [np.zeros_like(tiles[0])] * (-len(tiles) % cols)
        grid = np.vstack([np.hstack(tiles[i:i + cols]) for i in range(0, len(tiles), cols)])
        pic = os.path.join(OUT_DIR, f"{name}_preview.jpg")
        cv2.imwrite(pic, grid)
        print(f"check picture -> {os.path.relpath(pic, ROOT)} (green hand = kept, red = rejected)")


if __name__ == "__main__":
    main()
