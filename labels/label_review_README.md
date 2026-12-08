# How to fill in `label_review.csv`

One row per sign performance extracted in Stage 1 (500 rows). Nothing in this file changes the data.
Labels and times are changed only after the final decision is filled in and approved.

## For each row
- Watch the video at `start_s`-`end_s` (the video name is in `video`).
- Two fluent Deaf ZSL validators fill in their own columns (`v1_...` and `v2_...`) **independently**,
  without seeing each other's answers.
  - `correct_sign_for_label`: yes / no / unsure. Is this the ZSL sign for the English label?
  - `correct_gloss_if_different`: what the sign actually means, if not the label.
  - `variant_or_region`: if this is a regional or alternative form, which one and where it's used.
  - `timing_ok`: does the window hold the whole sign and nothing else? If not, give better times.
- A third validator decides when the two disagree.
- `final_decision`: keep / rename / merge / split / re-time / drop, with the reason and who decided.

## What the other columns mean
- `caption_text_on_screen`: what the video's caption says. `caption_seen_by_eye = no` means it was read by OCR
  and corrected by Claude, but nobody has looked at it yet.
- `proposed_interpretation`: Claude's suggested English meaning. It is a suggestion, not a decision.
- `possible_duplicate_or_ambiguity`: labels that may be the same sign under two names, or the same name for
  different signs.
- `regional_variant_info`: "unknown" unless the video itself says so. Nothing here was invented.
- `window_timing_concerns`: short windows, windows where the hands are missing, and the manual QC findings
  (HOME, PARTY, MOBILE, WOMAN).
- `extraction_quality_flags`: hand/face detection rates and left/right swaps from Stage 1. These describe the
  tracking, not the sign.

## Privacy
Validators watch the original videos. Only the filled-in CSV is kept. No recordings of the validators are made.
