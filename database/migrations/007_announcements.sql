-- 007_announcements.sql
-- README ref: Section 4 (Communication), Section 5 (Teacher Communication, Class Activities),
-- Section 6 (Announcement Management), Section 3 (News & Events)
--
-- Design note: announcements, school/class activities, and news-&-events all share the same
-- shape (title, body, audience, optional date/venue), so they're modelled as one table with a
-- `type` column rather than three near-duplicate tables. `class_id = NULL` means school-wide.

CREATE TABLE announcements (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type         VARCHAR(20) NOT NULL DEFAULT 'announcement'
                 CHECK (type IN ('announcement','event','activity')),
  title        VARCHAR(150) NOT NULL,
  body         TEXT NOT NULL,
  class_id     INTEGER REFERENCES classes(id),   -- NULL = school-wide / public
  event_date   DATE,
  venue        VARCHAR(150),
  is_public    BOOLEAN NOT NULL DEFAULT false,    -- visible on the public website (News & Events)
  published_by UUID NOT NULL REFERENCES users(id),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at  TIMESTAMPTZ
);

CREATE INDEX idx_announcements_class ON announcements(class_id);
CREATE INDEX idx_announcements_public ON announcements(is_public) WHERE is_public = true;
CREATE INDEX idx_announcements_type ON announcements(type);
