-- 019_cash_book.sql
-- A complete record of the money going into and out of the school's account.
--
--   money IN   fee_payments (already recorded)  +  other_income (new: capitation, donations, hire of facilities...)
--   money OUT  expenses (already recorded; now also says HOW it was paid and TO WHOM)
--
-- The "cash book" is simply all of these read together, in date order, with a running balance. Records are
-- never edited or deleted, only added, so the book can always be trusted and every entry traced to the person
-- who recorded it. (The opening balance lives in school_settings, key 'opening_balance'.)

-- A database that was set up with the "School account" version of this feature (migration 017_school_account.sql)
-- already has an other_income table that is the same apart from one column name. Keep its rows: rename the
-- column to match, instead of creating a second table.
DO $$
BEGIN
  IF to_regclass('public.other_income') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'other_income' AND column_name = 'income_date')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'other_income' AND column_name = 'received_on') THEN
    ALTER TABLE other_income RENAME COLUMN income_date TO received_on;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS other_income (
  id            SERIAL PRIMARY KEY,
  category      VARCHAR(60) NOT NULL,            -- Government capitation, Donation, Hire of facilities, ...
  description   TEXT,
  amount        NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  received_on   DATE NOT NULL DEFAULT CURRENT_DATE,
  method        VARCHAR(30),                     -- mpesa | bank | cash | other
  reference     VARCHAR(80),                     -- M-Pesa code, bank slip, cheque number
  received_from VARCHAR(120),                    -- who paid it in
  term_id       INTEGER REFERENCES terms(id),
  recorded_by   UUID NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_other_income_date ON other_income(received_on DESC);
CREATE INDEX IF NOT EXISTS idx_other_income_term ON other_income(term_id);

-- Expenses now say how they were paid and to whom (older rows stay as they were, with these left empty).
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS method    VARCHAR(30);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS reference VARCHAR(80);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS paid_to   VARCHAR(120);

-- The same version called the "paid to" column payee. Copy those names across (the old column is left in place).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'payee') THEN
    UPDATE expenses SET paid_to = payee WHERE paid_to IS NULL AND payee IS NOT NULL;
  END IF;
END $$;
