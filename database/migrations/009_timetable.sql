-- 009_timetable.sql
-- New feature: weekly timetable so a teacher's dashboard can show their schedule and prompt
-- them with their next class. Monday=1 .. Friday=5 (the school does not run weekend classes).

CREATE TABLE timetable_slots (
  id          SERIAL PRIMARY KEY,
  teacher_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_id    INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  subject_id  INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 5),
  start_time  TIME NOT NULL,
  end_time    TIME NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_time > start_time)
);

CREATE INDEX idx_timetable_teacher ON timetable_slots(teacher_id);
CREATE INDEX idx_timetable_class ON timetable_slots(class_id);
