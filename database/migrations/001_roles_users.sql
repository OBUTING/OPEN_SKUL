-- 001_roles_users.sql
-- README ref: Section 6 (Roles), Section 7 (Authentication/Authorisation), Section 8 (users, roles, permissions)

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE roles (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(40) UNIQUE NOT NULL,     -- e.g. 'super_admin', 'head_teacher'
  description TEXT
);

INSERT INTO roles (name, description) VALUES
  ('super_admin',           'Full system access'),
  ('head_teacher',          'School-wide management and approvals'),
  ('deputy_head_teacher',   'School-wide management and approvals (deputy)'),
  ('teacher',               'Access limited to assigned classes and subjects'),
  ('parent',                'Access limited to linked children only'),
  ('finance_office_staff',  'Fee management only');

-- Reserved for future granular, per-action permission checks (README section 8).
-- Role-level checks in middleware are the primary enforcement mechanism today.
CREATE TABLE permissions (
  id          SERIAL PRIMARY KEY,
  code        VARCHAR(80) UNIQUE NOT NULL,     -- e.g. 'fees.record_payment'
  description TEXT
);

CREATE TABLE role_permissions (
  role_id       INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id       INTEGER NOT NULL REFERENCES roles(id),
  full_name     VARCHAR(150) NOT NULL,
  email         VARCHAR(180) UNIQUE NOT NULL,
  phone         VARCHAR(30),
  password_hash TEXT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  failed_login_attempts SMALLINT NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_users_role ON users(role_id);
CREATE INDEX idx_users_email ON users(email);
