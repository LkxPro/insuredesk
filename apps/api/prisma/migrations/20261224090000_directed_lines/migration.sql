BEGIN;
ALTER TABLE call_loss_lines ADD COLUMN IF NOT EXISTS "directedSite" text;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
      WHERE conrelid = 'call_loss_lines'::regclass AND conname = 'call_loss_lines_directed_site_check'
  ) THEN
    ALTER TABLE call_loss_lines ADD CONSTRAINT call_loss_lines_directed_site_check
      CHECK ("directedSite" IS NULL OR "directedSite" IN ('shenghua','chunke'));
  END IF;
END $$;
COMMIT;
