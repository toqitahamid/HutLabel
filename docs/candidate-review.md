# Candidate review

Candidate review lets an annotator check boxes proposed by a detection
pipeline ("candidates") and give each one a verdict: hut, not hut, or unsure.
Candidates are stored in their own tables, so reviewing them never changes the
existing hut labels.

## How it works

- A **Review candidates** button appears for any orthomosaic that has
  candidates.
- After each verdict, the map moves to the next unreviewed candidate.
- The reviewer can resize or move a candidate box, and the corrected box is
  saved with the verdict.
- Existing labels are shown dashed and cannot be edited in review mode. Press
  `L` to show or hide them. Each verdict records whether they were visible.
- Candidates that overlap an existing label are hidden from the queue. Press
  `H` to show them.
- The pipeline's confidence score is never sent to the browser.
- Verdicts are shared across users. If several people review one candidate,
  the most recent verdict is shown, and the export keeps all of them.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Y` / `N` / `U` | Hut / not hut / unsure |
| `Backspace` | Clear your verdict |
| `J` / `K` (or `]` / `[`) | Next / previous candidate |
| `←` / `→` | Previous / next orthomosaic |
| `L` | Show or hide existing labels |
| `H` | Show or hide candidates on existing labels |

## Setup

1. **Apply the migrations** in `scripts/migrations/` (004 to 006). Test them
   on a Neon branch before the default branch.
2. **Import a batch** of candidates. Run with `--dry-run` first to validate
   every box without writing anything. Re-running an import is safe, because
   each `(batch, ortho_id, rank)` is unique.

   ```bash
   DATABASE_URL=... node scripts/import-candidates.mjs batch.json --dry-run
   DATABASE_URL=... node scripts/import-candidates.mjs batch.json
   ```

3. **Export the results** with `GET /api/candidates-export` (admin only). It
   returns every candidate with every reviewer's verdict, keyed by
   `(batch, ortho_id, rank)`.

## Batch format

Boxes are in pixels at native resolution, with the origin at the top left.

```json
{
  "batch": "run-name",
  "created_at": "2026-09-17T00:00:00Z",
  "coordinate_system": "pixels at native resolution; origin top-left; box = [x, y, w, h]",
  "candidates": [
    { "ortho_id": "demo-site-a", "rank": 1, "x": 100, "y": 200, "w": 180, "h": 180, "score": 7.3 }
  ]
}
```

## Notes

- **Labels are protected.** No candidate code path writes to the `huts` or
  `orthos` tables, and every hut edit is blocked in review mode. The tests in
  `src/no-hut-writes.test.ts` and `src/keymap.test.ts` enforce this. Turning
  confirmed candidates into labels is a separate step.
- **Hut counts are hidden only in the interface.** `GET /api/orthos` still
  returns each orthomosaic's hut count, so review mode is a convenience for a
  trusted reviewer, not an access control.
- **Local development.** Without Clerk or Neon, place a batch file at
  `public/tiles/candidates.dev.json`. Verdicts are kept in memory for the
  session.
