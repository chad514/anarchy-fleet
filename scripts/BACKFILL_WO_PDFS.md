# Backfill Anarchy work order PDFs

One-off script for **local / throwaway** databases only. It does **not** run on deploy, and it must **never** be pointed at the live Supabase project `tzwmnqymsfveqyjsnblm`.

When the office completes a work order, the app now files an Anarchy work order PDF at `logs/<log id>/invoice-WO-####.pdf` on the history entry. Older completed work orders may be missing that PDF. This script generates it and links it the same way.

## What it does

- Reads completed `work_orders` from local Postgres
- Builds the same Anarchy **WORK ORDER** PDF the app makes (company, logo, address, GST, WO number, unit, dates, odometer, done by, items, notes, parts and labour when entered)
- Outside-shop jobs name the shop and list attached shop invoice files
- Writes the PDF under `FAKE_STORAGE_DIR/safety-files/` (default `/tmp/fake-storage`)
- Replaces any older `invoice-WO-*` path on `maintenance_logs.file_paths` and keeps other attachments (the shop invoice stays its own file)

Dry-run is the default. Nothing is written until you pass `--apply`.

## How to run (local only)

1. Start a local throwaway Postgres with `supabase/schema.sql` applied, or use the test harness database. Do **not** use the live project URL or keys.
2. From the repo root:

```bash
# preview
PGURL='postgresql://postgres@localhost:54329/fleet?host=/tmp' \
FAKE_STORAGE_DIR=/tmp/fake-storage \
node scripts/backfill-wo-pdfs.js

# write PDFs and link them
PGURL='postgresql://postgres@localhost:54329/fleet?host=/tmp' \
FAKE_STORAGE_DIR=/tmp/fake-storage \
node scripts/backfill-wo-pdfs.js --apply
```

The script refuses to run if `PGURL`, `SUPABASE_URL`, or `DATABASE_URL` contains the live project ref, or if `PGURL` is not a local database.

Drivers still cannot open these PDFs. The files live under `logs/`, which stays office-only.
