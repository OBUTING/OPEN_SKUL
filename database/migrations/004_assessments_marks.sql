-- 004_assessments_marks.sql
-- README ref: Section 5 (Marks/Assessment Management, Automatic Calculations, Results Approval
-- Workflow), Section 6 (Academic Management)

CREATE TABLE assessments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id     INTEGER NOT NULL REFERENCES classes(id),
  subject_id   INTEGER NOT NULL REFERENCES subjects(id),
  term_id      INTEGER NOT NULL REFERENCES terms(id),
  name         VARCHAR(100) NOT NULL,        -- e.g. 'Mid-term, Term 2'
  max_marks    NUMERIC(6,2) NOT NULL DEFAULT 100,
  created_by   UUID NOT NULL REFERENCES users(id),
  status       VARCHAR(20) NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','submitted','approved','rejected')),
  submitted_at TIMESTAMPTZ,
  reviewed_by  UUID REFERENCES users(id),
  reviewed_at  TIMESTAMPTZ,
  review_comment TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (class_id, subject_id, term_id, name)
);

CREATE INDEX idx_assessments_class ON assessments(class_id);
CREATE INDEX idx_assessments_status ON assessments(status);

-- Marks are only ever readable by parents once the parent assessment's status = 'approved'.
-- Percentage and grade are computed by the application (utils/grading.js) at write time,
-- not trusted from the client, and recomputed if max_marks or the grading scale changes.
CREATE TABLE marks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id UUID NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  student_id    UUID NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  marks_obtained NUMERIC(6,2) NOT NULL,
  percentage     NUMERIC(5,2) NOT NULL,
  grade          VARCHAR(5),
  teacher_comment TEXT,
  entered_by     UUID NOT NULL REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (assessment_id, student_id),
  CHECK (marks_obtained >= 0)
);

CREATE INDEX idx_marks_assessment ON marks(assessment_id);
CREATE INDEX idx_marks_student ON marks(student_id);

-- Simple key/value settings store — used for the configurable grading scale (README section 5
-- explicitly requires this NOT be hard-coded) and other school-wide settings.
CREATE TABLE school_settings (
  key        VARCHAR(60) PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_by UUID REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
