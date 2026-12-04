-- 010_senior_teacher_role.sql
-- A senior teacher is a teacher with one extra responsibility: owning the school's timetable
-- (creating/editing slots), which is deliberately kept separate from the head teacher's and
-- deputy head teacher's day-to-day academic administration. In every other respect a senior
-- teacher has exactly the same permissions as a regular teacher (own classes, marks, attendance).

INSERT INTO roles (name, description) VALUES
  ('senior_teacher', 'A teacher who also owns the school timetable; otherwise identical permissions to a teacher')
ON CONFLICT (name) DO NOTHING;
