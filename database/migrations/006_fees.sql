-- 006_fees.sql
-- README ref: Section 4 (Fees), Section 6 (Fee Management)
-- Note: this models fees as recorded by finance/admin staff (bank/M-Pesa reconciliation).
-- A live payment gateway is listed under README section 29 "Future Features" and is NOT
-- implemented here — see backend/README.md for what that would require.

CREATE TABLE fee_structures (
  id          SERIAL PRIMARY KEY,
  class_id    INTEGER NOT NULL REFERENCES classes(id),
  term_id     INTEGER NOT NULL REFERENCES terms(id),
  category    VARCHAR(60) NOT NULL,     -- e.g. 'Lunch programme', 'Activity fee'
  amount      NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (class_id, term_id, category)
);

CREATE TABLE fee_payments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id  UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  term_id     INTEGER NOT NULL REFERENCES terms(id),
  amount      NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  paid_on     DATE NOT NULL DEFAULT CURRENT_DATE,
  reference   VARCHAR(80),              -- e.g. M-Pesa code or bank slip number
  method      VARCHAR(30) DEFAULT 'manual',
  recorded_by UUID NOT NULL REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_fee_structures_class_term ON fee_structures(class_id, term_id);
CREATE INDEX idx_fee_payments_student_term ON fee_payments(student_id, term_id);
