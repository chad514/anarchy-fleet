# Regenerate work order PDFs after Fiesel renumbering

Local / throwaway databases only. Never point this at the live Supabase project `tzwmnqymsfveqyjsnblm`. The script refuses that project ref and refuses a non-local `PGURL`.

`supabase/fleet_69_fiesel_wo_numbers.sql` changes work order numbers and rewrites PDF **path references**. It does **not** rewrite PDF bytes and does **not** touch live storage.

After that migration, run this script on a local copy to regenerate each completed work order PDF with the new number (`invoice-WO-####.pdf` or `invoice-FG-####.pdf`), update `work_orders.file_paths` and `maintenance_logs.file_paths`, and leave the old invoice file unreferenced.

Dry-run is the default.

```bash
# preview old leftover names and the new path
PGURL='postgresql://postgres@localhost:54329/fleet?host=/tmp' \
FAKE_STORAGE_DIR=/tmp/fake-storage \
node scripts/renumber-wo-pdfs.js

# write local files and update references
PGURL='postgresql://postgres@localhost:54329/fleet?host=/tmp' \
FAKE_STORAGE_DIR=/tmp/fake-storage \
node scripts/renumber-wo-pdfs.js --apply
```

Preview the number mapping first with `supabase/fleet_69_wo_renumber_dry_run.sql` (read only).
