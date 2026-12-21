---
name: pdf-review
description: Read, process, reply to, and create bidirectional margin annotations on local PDF papers (and linked LaTeX sources via SyncTeX) using paper-review.
---

# Paper Review (Bidirectional PDF + LaTeX Annotations)

Annotations for any `<paper>.pdf` are stored in the sidecar file `<paper>.review.json` next to the PDF so LaTeX recompilation never destroys comments, and the open UI hot-reloads via SSE whenever `.review.json` or `.pdf` changes.

Replace `<PAPER_REVIEW_DIR>` below with your local clone path of `paper-review`.

## CLI Tool (Always prefer CLI over hand-editing JSON)

```bash
# List open comments (or --status all / --json)
node "<PAPER_REVIEW_DIR>/review-cli.mjs" list "<pdfPath>" --status open

# Reply to a comment and mark resolved
node "<PAPER_REVIEW_DIR>/review-cli.mjs" reply "<pdfPath>" <commentId> --body "Updated..." --resolve --author ai

# Add an AI review comment (prefer BOTH --tex AND --page + --quote for best anchoring)
node "<PAPER_REVIEW_DIR>/review-cli.mjs" add "<pdfPath>" --author ai --tag issue --page 2 --tex "main.tex:142" --quote "exact short phrase from PDF" --body "Issue description and suggestion"

# Reopen / resolve / delete
node "<PAPER_REVIEW_DIR>/review-cli.mjs" status "<pdfPath>" <commentId> open|resolved
node "<PAPER_REVIEW_DIR>/review-cli.mjs" delete "<pdfPath>" <commentId>
```

Valid `--tag` values: `rewrite`, `issue`, `cut`, `check`, `layout`, `praise`.

## Workflow 1: Handle User Comments (User -> AI)

1. Run `list "<pdfPath>" --status open --json`.
2. For each open comment (including user replies on AI comments):
   - If `tex.file` and `tex.line` exist, read around that line in the `.tex` file directly.
   - Otherwise search `quote` in the `.tex` files in the PDF's directory.
   - Apply the requested edit carefully.
3. If `.tex` files were edited, recompile the PDF **with SyncTeX enabled** (`pdflatex -synctex=1` / `xelatex -synctex=1`) so the viewer hot-reloads the updated PDF.
4. For every handled comment, call `review-cli.mjs reply "<pdfPath>" <id> --body "<summary of change>" --resolve --author ai`.
   - If a comment needs user confirmation first, reply **without** `--resolve`.

## Workflow 2: Leave AI Review Comments on a Paper (AI -> User)

1. Read the paper's `.tex` source (or PDF text) carefully.
2. Focus on high-value, actionable issues (logical gaps, unsupported claims, table/text number mismatches, notation inconsistencies, over-claiming, layout/citation issues).
3. Add each comment with `review-cli.mjs add --author ai --tag ...`:
   - Whenever `.synctex.gz` exists, pass `--tex "<relative.tex>:<line>"`.
   - Also pass `--page <N>` and `--quote "<4-12 words verbatim from rendered PDF>"` whenever possible for exact sentence highlighting.
