-- 014_cbc_grading_scale.sql
-- Switches the school to Kenya's CBC 8-level grading scale (KNEC):
--   EE1 90-100 (8 pts) · EE2 75-89 (7) · ME1 58-74 (6) · ME2 41-57 (5)
--   AE1 31-40 (4) · AE2 21-30 (3) · BE1 11-20 (2) · BE2 0-10 (1)
-- (EE = Exceeding, ME = Meeting, AE = Approaching, BE = Below Expectations.)
--
-- The scale lives in school_settings as JSON, so an admin can still change it later
-- (PUT /api/settings/grading-scale). This migration replaces the old A-E placeholder scale, but
-- leaves a scale alone if it already contains an EE1 band (i.e. someone already set up CBC).
-- Marks already on file are then regraded, because each mark stores the grade it earned.
-- Keep the JSON below identical to CBC_GRADING_SCALE in backend/src/utils/grading.js
-- (a unit test checks they match).

INSERT INTO school_settings (key, value, updated_at)
VALUES ('grading_scale', '[{"min":90,"max":100,"grade":"EE1","points":8,"label":"Exceptional"},{"min":75,"max":89,"grade":"EE2","points":7,"label":"Very Good"},{"min":58,"max":74,"grade":"ME1","points":6,"label":"Good"},{"min":41,"max":57,"grade":"ME2","points":5,"label":"Fair"},{"min":31,"max":40,"grade":"AE1","points":4,"label":"Needs Improvement"},{"min":21,"max":30,"grade":"AE2","points":3,"label":"Below Average"},{"min":11,"max":20,"grade":"BE1","points":2,"label":"Well Below Average"},{"min":0,"max":10,"grade":"BE2","points":1,"label":"Minimal"}]'::jsonb, now())
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
WHERE NOT (school_settings.value @> '[{"grade":"EE1"}]'::jsonb);

-- A mark gets the band with the highest "min" it reaches (same rule as calcGrade in grading.js).
UPDATE marks m
SET grade = (
  SELECT b->>'grade'
  FROM jsonb_array_elements((SELECT value FROM school_settings WHERE key = 'grading_scale')) AS b
  WHERE (b->>'min')::numeric <= m.percentage
  ORDER BY (b->>'min')::numeric DESC
  LIMIT 1
)
WHERE m.percentage BETWEEN 0 AND 100;
