-- 017_user_archive.sql
-- "Delete user" keeps everything until an administrator deletes it permanently.
--
-- Marks, attendance, payments, announcements and the audit log all point at the person who entered
-- them, so a user can't simply be erased without losing or breaking those records. Instead a deleted
-- user is ARCHIVED:
--   * users.deleted_at / deleted_by  - the account is closed and hidden from every list, but the row (and
--                                      everything that refers to it) stays exactly where it is
--   * user_archive.snapshot          - a saved copy of who they were and what they were linked to (classes,
--                                      subjects, timetable, children), so they can be restored in one click
--   * users.purged_at                - set when the administrator deletes them permanently; their personal
--                                      details are then erased, and school records they entered remain,
--                                      shown as "Deleted user"
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS purged_at  TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS user_archive (
  user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  snapshot   JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_deleted_at ON users(deleted_at) WHERE deleted_at IS NOT NULL;
