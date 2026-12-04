-- 011_expenses.sql
-- "Money out" — school expenditure (supplies, utilities, maintenance, salaries, etc.), tracked
-- alongside fee_payments ("money in") so finance staff can see a real picture, not just fees
-- collected. term_id is optional since not every expense cleanly maps to one term (e.g. an
-- annual payment), but is used when present to scope a term's money-in-vs-out summary.

CREATE TABLE expenses (
  id           SERIAL PRIMARY KEY,
  category     VARCHAR(60) NOT NULL,
  description  TEXT,
  amount       NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  term_id      INTEGER REFERENCES terms(id),
  recorded_by  UUID NOT NULL REFERENCES users(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_expenses_term ON expenses(term_id);
CREATE INDEX idx_expenses_date ON expenses(expense_date DESC);
