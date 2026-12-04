-- 015_admission_tracking.sql
-- Lets the head teacher / deputy / admins ADMIT an applicant: registering the child as a learner
-- turns the admission application into an "admitted" one and records which learner it became,
-- who admitted them and when. Existing applications are untouched.
--
-- The original status CHECK was created inline (new / contacted / closed), so its name is
-- looked up rather than assumed.

DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'admission_enquiries'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE admission_enquiries DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE admission_enquiries
  ADD CONSTRAINT admission_enquiries_status_check CHECK (status IN ('new','contacted','admitted','closed'));

ALTER TABLE admission_enquiries ADD COLUMN student_id  UUID REFERENCES students(id) ON DELETE SET NULL;
ALTER TABLE admission_enquiries ADD COLUMN admitted_at TIMESTAMPTZ;
ALTER TABLE admission_enquiries ADD COLUMN admitted_by UUID REFERENCES users(id) ON DELETE SET NULL;

-- One application can only ever become one learner.
CREATE UNIQUE INDEX idx_admission_enquiries_student ON admission_enquiries(student_id) WHERE student_id IS NOT NULL;
