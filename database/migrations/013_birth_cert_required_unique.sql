-- 013_birth_cert_required_unique.sql
-- Prevents the same child being registered twice: birth_certificate_no becomes mandatory and
-- unique. The UUID `id` stays the real primary key (every foreign key in marks/attendance/fees/
-- parent_student points at it; swapping it would mean rewriting all of those constraints for no
-- practical gain) — this gives the same guarantee: a mandatory, unique "entry number" per child.
--
-- This must never fail on real data, because a failed migration stops the app booting. Before
-- this migration the column had no rules at all, so existing rows may be blank, padded with
-- spaces, missing, or even shared by two learners. They are tidied first:
--   1. blank / whitespace-only numbers are treated as missing, and stray spaces are trimmed;
--   2. if several learners share one number, the earliest-registered keeps it and the others get
--      'DUPLICATE-<admission number>';
--   3. missing numbers get 'PENDING-<admission number>'.
-- Both placeholders are obviously fake on purpose: an admin should replace them with the real
-- numbers (Students → edit, or PATCH /api/students/:id).

UPDATE students SET birth_certificate_no = NULLIF(btrim(birth_certificate_no), '')
WHERE birth_certificate_no IS NOT NULL;

UPDATE students s
SET birth_certificate_no = LEFT('DUPLICATE-' || s.admission_number, 30)
FROM (
  SELECT id, row_number() OVER (PARTITION BY birth_certificate_no ORDER BY created_at, id) AS rn
  FROM students
  WHERE birth_certificate_no IS NOT NULL
) d
WHERE s.id = d.id AND d.rn > 1;

UPDATE students SET birth_certificate_no = LEFT('PENDING-' || admission_number, 30)
WHERE birth_certificate_no IS NULL;

ALTER TABLE students ALTER COLUMN birth_certificate_no SET NOT NULL;
ALTER TABLE students ADD CONSTRAINT students_birth_certificate_no_key UNIQUE (birth_certificate_no);
