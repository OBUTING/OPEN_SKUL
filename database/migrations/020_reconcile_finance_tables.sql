-- 020_reconcile_finance_tables.sql
-- Makes sure everything the finance dashboard and the cash book need exists and has the shape the code expects.
-- Every statement is safe to run on a database that already has some or all of it.
--
-- Why this exists: migrations are applied once, by filename. If a file with the same name as one of ours
-- (016_finance_dashboard.sql) was ever swapped for a different one after it had been applied, the objects from
-- ours were never created. This puts them back without touching any data.

ALTER TABLE terms ADD COLUMN IF NOT EXISTS fee_schedule JSONB;

-- If a table called fee_reminders exists but is not the one this version uses, keep it (renamed) and make ours.
DO $$
DECLARE missing TEXT;
BEGIN
  IF to_regclass('public.fee_reminders') IS NOT NULL THEN
    SELECT string_agg(c, ', ') INTO missing
    FROM unnest(ARRAY['id','student_id','term_id','amount','message','channel','sent_by','created_at']) AS c
    WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name = 'fee_reminders' AND column_name = c);
    IF missing IS NOT NULL THEN
      RAISE NOTICE 'fee_reminders lacked columns (%); it was renamed to fee_reminders_previous and a new one created', missing;
      ALTER TABLE fee_reminders RENAME TO fee_reminders_previous;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS fee_reminders (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  term_id    INTEGER NOT NULL REFERENCES terms(id),
  amount     NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  message    TEXT NOT NULL,
  channel    VARCHAR(20) NOT NULL DEFAULT 'portal',
  sent_by    UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fee_reminders_student_term ON fee_reminders(student_id, term_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fee_payments_paid_on ON fee_payments(paid_on);

-- the cash book's own columns on expenses and other_income, in case an earlier step was skipped
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS method    VARCHAR(30);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reference VARCHAR(80);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS paid_to   VARCHAR(120);
