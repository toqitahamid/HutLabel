# Candidate review

A research pipeline proposes boxes ("candidates"); a second annotator reviews
them here and gives each one a verdict. Candidates live in their own tables and
never touch `huts` or `/api/export`, so the hut ground truth is unaffected.

Verdicts are **shared**, like hut labels: one annotator reviews, and every
signed-in user sees each candidate's verdict (and corrected box) and the
"reviewed N / M" counts, whoever made them. Each save still writes the saving
user's own `candidate_reviews` row; when more than one person has judged a
candidate, the app shows the most recent verdict, and `/api/candidates-export`
(admin-only) returns every row. Clearing a verdict (Backspace) removes only your
own row, so another reviewer's verdict on that candidate reappears. The
pipeline's score is never sent to the browser, hut editing is off in review
mode, and `L` hides the existing labels for a pass made without them (each
verdict records which way that was set, as `labels_visible`).

One known limit: `GET /api/orthos` returns a per-ortho `hut_count` to every
signed-in user, and review mode does not change that route. So the counts are
hidden in the UI, not in the network response — review mode is *voluntary*
blindness for a trusted reviewer, not an access control. The hut boxes
themselves are not fetched at all while reviewing.

**Existing labels are never changed or removed by this feature.** No candidate
code path writes to `huts` or `orthos`, migration 004 does not touch them, and
every hut mutation (create, resize, confidence, delete, undo, redo) refuses
while review mode is on. `src/no-hut-writes.test.ts` and `src/keymap.test.ts`
enforce both halves. There is deliberately no "accept candidate as hut" action:
promoting confirmed candidates into labels is a separate, owner-approved step.

1. Apply `scripts/migrations/004-candidates.sql` — test it on a Neon branch
   first, then apply to the default branch. It runs in one transaction, creates
   `candidates` and `candidate_reviews`, and carries a commented-out rollback
   block.
2. Load a batch:
   ```
   DATABASE_URL=... node scripts/import-candidates.mjs batch.json --dry-run
   DATABASE_URL=... node scripts/import-candidates.mjs batch.json
   ```
   `--dry-run` validates every row (ortho exists, box fits inside it) and prints
   per-ortho counts without inserting. Re-running a real import is a no-op:
   `(batch, ortho_id, rank)` is unique. The file format is the fixed contract
   with the research repo:
   ```json
   { "batch": "run-name",
     "created_at": "2026-09-17T00:00:00Z",
     "coordinate_system": "pixels at native resolution; origin top-left; box = [x, y, w, h]",
     "candidates": [ { "ortho_id": "demo-site-a", "rank": 1,
                       "x": 100, "y": 200, "w": 180, "h": 180, "score": 7.3 } ] }
   ```
3. A **Review candidates** button appears in the titlebar for any ortho that has
   candidates, for every signed-in user. Keys in review mode:

   | Key | Action |
   | --- | --- |
   | `Y` / `N` / `U` | hut / not hut / unsure |
   | `⌫` | clear my verdict |
   | `J` / `K` (or `]` / `[`) | next / previous candidate |
   | `←` / `→` | previous / next ortho, as usual |

   After a verdict the map flies to the next candidate you haven't judged, and
   the rail counts "reviewed 7 / 10". Leaving review mode restores normal
   labeling exactly.
4. `GET /api/candidates-export` (admin) returns every candidate with every
   reviewer's verdict, keyed by `(batch, ortho_id, rank)` for the pipeline to
   join back on.

For local dev without Clerk or Neon, drop a file in the same format at
`public/tiles/candidates.dev.json`; the in-memory backend picks it up and keeps
verdicts for the session.
