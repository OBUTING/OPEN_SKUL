-- 012_identity_fields.sql
-- Adds the identity fields Kenyan school enrollment normally collects: a learner's birth
-- certificate entry number, and a parent/guardian's national ID number (for verification).
-- Both nullable and unconstrained (no uniqueness enforced) — admission_number remains the one
-- strictly-unique student identifier; these are supplementary, and real-world data entry is
-- sometimes incomplete (e.g. a birth certificate not yet issued).

ALTER TABLE students ADD COLUMN birth_certificate_no VARCHAR(30);
ALTER TABLE users ADD COLUMN id_number VARCHAR(20);
