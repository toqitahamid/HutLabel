# HutLabel

A web application for labeling muskrat huts in gigapixel drone orthomosaics of
wetlands. Annotators draw bounding boxes on a tiled map viewer, review boxes
proposed by a detection pipeline, and export the labels as training data for
segmentation models.

![HutLabel annotation interface](docs/screenshot.jpg)

## Features

- **Gigapixel viewing.** Each GeoTIFF orthomosaic is sliced into a WebP tile
  pyramid, so the browser streams only the tiles on screen.
- **Box annotation.** Draw, resize, and delete boxes, mark a box as certain or
  unsure, and undo or redo any edit.
- **Candidate review.** Boxes proposed by a detection pipeline are reviewed
  one by one with keyboard verdicts (hut, not hut, unsure), without changing
  existing labels. See [docs/candidate-review.md](docs/candidate-review.md).
- **Survey organization.** Orthomosaics are grouped by site and visit, with a
  hut count and a done status for each one.
- **Team workflow.** Invite-only sign-in, an admin panel for users, and labels
  shared live across annotators.
- **Export.** JSON exports of labels and review verdicts, ready for a Segment
  Anything (SAM) pipeline that turns boxes into masks.

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | React, TypeScript, Vite, Leaflet |
| API | Vercel serverless functions |
| Auth | Clerk |
| Database | Neon Postgres |
| Tile storage | Cloudflare R2 |
| Tiling | Python (GeoTIFF to WebP pyramid) |

## Getting started

```bash
npm install
npm run dev                  # frontend on :5174, proxies /api to :3999
vercel dev --listen 3999     # API functions, in a second terminal
npm test                     # unit tests (Vitest)
```

Without Clerk keys, the app runs in local mode: labels are kept in memory and
orthomosaics are read from a local manifest. To use the full backend, copy
`.env.example` to `.env.local` and set `VITE_CLERK_PUBLISHABLE_KEY`,
`CLERK_SECRET_KEY`, and `DATABASE_URL`.

## Tiling pipeline

A 277-megapixel GeoTIFF is too large for a browser to open, so each
orthomosaic is cut into 256-pixel tiles before it is served.

```bash
python scripts/tiler.py <src.tif> <out_dir> webp 100     # tile one orthomosaic (lossless WebP)
node scripts/tile-all.mjs                                # tile all orthomosaics in parallel
rclone sync data/tiles/ r2:hutlabel-tiles/               # upload tiles to Cloudflare R2
node scripts/seed-orthos.mjs data/tiles/manifest.json    # register orthomosaics in Postgres
```

In production, set `VITE_TILE_BASE` to the R2 public URL and `VITE_TILE_EXT=webp`.

## Project structure

```
src/
  viewer/       Leaflet map over the tile pyramid
  huts/         annotation model, undo/redo history, side panels
  candidates/   candidate review model and panels
  cloud/        authentication, admin panel, API clients
api/            serverless functions: orthomosaics, huts, candidates, users, export
scripts/        tiling, inventory, candidate import, database migrations
docs/           screenshot and feature documentation
```

## Deployment

The repository is connected to Vercel. Pushing to `main` deploys to
production, and other branches get preview deployments. Environment
variables are set in the Vercel project, not in the repository.

## License

MIT. See [LICENSE](LICENSE).
