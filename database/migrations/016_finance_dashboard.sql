-- 016_finance_dashboard.sql
-- Supports the finance dashboard:
--   * terms.fee_schedule    — when parents are expected to have paid how much of the term's fees,
--                             e.g. [{"dueDate":"2026-05-18","percent":50},{"dueDate":"2026-07-13","percent":100}].
--                             "Percent" is cumulative. NULL means no deadline has been set yet, in which
--                             case nothing counts as overdue (the dashboard says so and offers to set one).
--   * fee_reminders         — a record of each "Send reminder" click, so the parent sees it in the portal
--                             and staff can see who has already been reminded.
--   * an index on paid_on   — "received today / this week" and the weekly chart filter and group on it.

ALTER TABLE terms ADD COLUMN IF NOT EXISTS fee_schedule JSONB;

CREATE TABLE IF NOT EXISTS fee_reminders (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  term_id    INTEGER NOT NULL REFERENCES terms(id),
  amount     NUMERIC(10,2) NOT NULL CHECK (amount > 0),   -- the overdue amount at the time
  message    TEXT NOT NULL,
  channel    VARCHAR(20) NOT NULL DEFAULT 'portal',
  sent_by    UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fee_reminders_student_term ON fee_reminders(student_id, term_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fee_payments_paid_on ON fee_payments(paid_on);
