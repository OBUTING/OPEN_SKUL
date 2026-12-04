-- 002_academic_structure.sql
-- README ref: Section 6 (Class Management), Section 8 (academic_years, terms, classes, subjects)

CREATE TABLE academic_years (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(20) UNIQUE NOT NULL,   -- e.g. '2026'
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE terms (
  id               SERIAL PRIMARY KEY,
  academic_year_id INTEGER NOT NULL REFERENCES academic_years(id) ON DELETE CASCADE,
  name             VARCHAR(20) NOT NULL,   -- e.g. 'Term 1', 'Term 2', 'Term 3'
  start_date       DATE NOT NULL,
  end_date         DATE NOT NULL,
  is_current       BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (academic_year_id, name)
);

CREATE TABLE classes (
  id               SERIAL PRIMARY KEY,
  name             VARCHAR(60) NOT NULL,        -- e.g. 'Grade 5 Green'
  grade_level      VARCHAR(20) NOT NULL,        -- e.g. 'Grade 5', 'PP1'
  academic_year_id INTEGER NOT NULL REFERENCES academic_years(id),
  class_teacher_id UUID REFERENCES users(id),   -- set after teachers table exists (FK added in 003)
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (name, academic_year_id)
);

CREATE TABLE subjects (
  id   SERIAL PRIMARY KEY,
  name VARCHAR(60) UNIQUE NOT NULL,
  code VARCHAR(20) UNIQUE
);

-- Which teacher teaches which subject, in which class (README: teacher_subjects)
CREATE TABLE teacher_subjects (
  id         SERIAL PRIMARY KEY,
  teacher_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id   INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  UNIQUE (teacher_id, class_id, subject_id)
);

CREATE INDEX idx_teacher_subjects_teacher ON teacher_subjects(teacher_id);
CREATE INDEX idx_teacher_subjects_class ON teacher_subjects(class_id);
