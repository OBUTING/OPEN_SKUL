-- 003_people.sql
-- README ref: Section 4 (Parent Portal / Child Profile), Section 6 (Student Management), Section 8

CREATE TABLE students (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admission_number VARCHAR(30) UNIQUE NOT NULL,
  full_name        VARCHAR(150) NOT NULL,
  date_of_birth    DATE,                          -- shown only where necessary, per README
  gender           VARCHAR(10),
  class_id         INTEGER REFERENCES classes(id),
  house_team       VARCHAR(40),
  status           VARCHAR(20) NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active','transferred','archived')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_students_class ON students(class_id);
CREATE INDEX idx_students_status ON students(status);

-- A parent/guardian IS a user with role='parent'; this table stores relationship metadata only.
CREATE TABLE parent_student (
  id              SERIAL PRIMARY KEY,
  parent_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id      UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  relationship    VARCHAR(30) NOT NULL DEFAULT 'guardian', -- mother/father/guardian
  is_primary      BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (parent_id, student_id)
);

CREATE INDEX idx_parent_student_parent ON parent_student(parent_id);
CREATE INDEX idx_parent_student_student ON parent_student(student_id);
