-- 021_messages.sql
-- Staff messaging: the head teacher/deputy/super admin, class teachers and subject teachers writing to each other.
--
--   message_threads  one row per conversation:
--       'direct'  between exactly two staff members (user_a < user_b, so a pair has one thread whoever starts it)
--       'group'   a broadcast channel with a fixed key: 'class_teachers' (every class teacher) or 'all_teachers'.
--                 Who belongs to a channel is worked out from roles and class assignments when it is read, so a
--                 teacher who becomes a class teacher joins the channel by themselves.
--   messages         what was said (plain text, never edited or deleted)
--   message_reads    how far each person has read each thread, which gives the unread counts
--
-- Threads and messages point at users with no "on delete", so a person who has taken part in a conversation can
-- never be erased from under it: a permanent delete anonymises them instead (see userArchive.purgeUser).
CREATE TABLE IF NOT EXISTS message_threads (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       VARCHAR(10) NOT NULL CHECK (kind IN ('direct', 'group')),
  group_key  VARCHAR(30) CHECK (group_key IN ('class_teachers', 'all_teachers')),
  user_a     UUID REFERENCES users(id),
  user_b     UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (kind = 'direct' AND user_a IS NOT NULL AND user_b IS NOT NULL AND user_a < user_b AND group_key IS NULL) OR
    (kind = 'group'  AND group_key IS NOT NULL AND user_a IS NULL AND user_b IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_direct_thread ON message_threads(user_a, user_b) WHERE kind = 'direct';
CREATE UNIQUE INDEX IF NOT EXISTS uniq_group_thread  ON message_threads(group_key)      WHERE kind = 'group';
CREATE INDEX IF NOT EXISTS idx_threads_user_b ON message_threads(user_b) WHERE kind = 'direct';

INSERT INTO message_threads (kind, group_key)
SELECT 'group', k FROM (VALUES ('class_teachers'), ('all_teachers')) AS v(k)
WHERE NOT EXISTS (SELECT 1 FROM message_threads WHERE kind = 'group' AND group_key = v.k);

CREATE TABLE IF NOT EXISTS messages (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id  UUID NOT NULL REFERENCES message_threads(id) ON DELETE CASCADE,
  sender_id  UUID NOT NULL REFERENCES users(id),
  body       TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id, created_at DESC);

CREATE TABLE IF NOT EXISTS message_reads (
  thread_id    UUID NOT NULL REFERENCES message_threads(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, user_id)
);
