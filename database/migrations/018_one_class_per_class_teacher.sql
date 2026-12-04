-- 018_one_class_per_class_teacher.sql
-- A teacher can be the CLASS teacher of one class only (they can still teach subjects in many classes,
-- which is a separate thing: teacher_subjects). A class already has only one class teacher, because
-- classes.class_teacher_id is a single column.
--
-- The application checks this rule and explains it; this index is the safety net underneath it. If the
-- data already breaks the rule (a teacher recorded as class teacher of two classes) the index is NOT
-- created, so the update can never fail, and nothing is changed silently. The portal flags such classes so
-- the head teacher can fix them.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM classes WHERE class_teacher_id IS NOT NULL GROUP BY class_teacher_id HAVING COUNT(*) > 1) THEN
    RAISE NOTICE 'Some teachers are class teacher of more than one class; uniq_class_teacher_one_class was not created. Fix them under Classes & Fees.';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS uniq_class_teacher_one_class ON classes(class_teacher_id) WHERE class_teacher_id IS NOT NULL;
  END IF;
END $$;
