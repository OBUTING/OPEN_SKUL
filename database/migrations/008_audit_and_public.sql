-- 008_audit_and_public.sql
-- README ref: Section 2 (audit trail), Section 6/7 (Log important administrative actions),
-- Section 3 (Admissions application form, Contact form)

CREATE TABLE audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    UUID REFERENCES users(id),
  actor_role  VARCHAR(40),
  action      VARCHAR(80) NOT NULL,       -- e.g. 'marks.approve', 'fee_payment.create'
  entity_type VARCHAR(60),
  entity_id   VARCHAR(80),
  details     JSONB,
  ip_address  VARCHAR(45),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_actor ON audit_logs(actor_id);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);

-- Public "Admissions" enquiry form (README section 3)
CREATE TABLE admission_enquiries (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guardian_name   VARCHAR(150) NOT NULL,
  child_name      VARCHAR(150) NOT NULL,
  grade_applied   VARCHAR(20) NOT NULL,
  phone           VARCHAR(30) NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','closed')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Public "Contact Us" form (README section 3)
CREATE TABLE contact_messages (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       VARCHAR(150) NOT NULL,
  email      VARCHAR(180) NOT NULL,
  message    TEXT NOT NULL,
  status     VARCHAR(20) NOT NULL DEFAULT 'new' CHECK (status IN ('new','read','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
