const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { isSchoolWide, isTeachingRole } = require('../middleware/scope');

const ANNOUNCEMENT_FIELDS = `a.id, a.type, a.title, a.body, a.class_id, c.name AS class_name,
  a.event_date, a.venue, a.is_public, a.published_at, u.full_name AS published_by_name`;
const ANNOUNCEMENT_JOINS = `FROM announcements a
  LEFT JOIN classes c ON c.id = a.class_id
  JOIN users u ON u.id = a.published_by`;

// Logged-in view: school-wide items, plus (for parents/teachers) items scoped to their own class(es).
const listAnnouncements = asyncHandler(async (req, res) => {
  let rows;
  if (isSchoolWide(req.user.role)) {
    ({ rows } = await query(
      `SELECT ${ANNOUNCEMENT_FIELDS} ${ANNOUNCEMENT_JOINS}
       WHERE a.archived_at IS NULL ORDER BY a.published_at DESC LIMIT 50`
    ));
  } else if (isTeachingRole(req.user.role)) {
    ({ rows } = await query(
      `SELECT ${ANNOUNCEMENT_FIELDS} ${ANNOUNCEMENT_JOINS}
       WHERE a.archived_at IS NULL AND (a.class_id IS NULL OR a.class_id IN (
         SELECT class_id FROM teacher_subjects WHERE teacher_id = $1
         UNION SELECT id FROM classes WHERE class_teacher_id = $1
       ))
       ORDER BY a.published_at DESC LIMIT 50`,
      [req.user.id]
    ));
  } else if (req.user.role === 'parent') {
    ({ rows } = await query(
      `SELECT ${ANNOUNCEMENT_FIELDS} ${ANNOUNCEMENT_JOINS}
       WHERE a.archived_at IS NULL AND (a.class_id IS NULL OR a.class_id IN (
         SELECT class_id FROM students s JOIN parent_student ps ON ps.student_id = s.id WHERE ps.parent_id = $1
       ))
       ORDER BY a.published_at DESC LIMIT 50`,
      [req.user.id]
    ));
  } else {
    rows = [];
  }
  res.json({ announcements: rows });
});

const createAnnouncement = asyncHandler(async (req, res) => {
  const { type, title, body, classId, eventDate, venue, isPublic } = req.body;

  if (isTeachingRole(req.user.role) && !isSchoolWide(req.user.role) && classId == null) {
    throw new AppError('Teachers must scope announcements to one of their classes.', 403, 'FORBIDDEN');
  }

  const { rows } = await query(
    `INSERT INTO announcements (type, title, body, class_id, event_date, venue, is_public, published_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [type, title, body, classId || null, eventDate || null, venue || null, isSchoolWide(req.user.role) ? !!isPublic : false, req.user.id]
  );

  await logAction(req, { action: 'announcement.create', entityType: 'announcement', entityId: rows[0].id });
  res.status(201).json({ announcement: rows[0] });
});

const archiveAnnouncement = asyncHandler(async (req, res) => {
  const { rowCount } = await query('UPDATE announcements SET archived_at = now() WHERE id = $1', [req.params.id]);
  if (!rowCount) throw new AppError('Announcement not found.', 404, 'NOT_FOUND');
  await logAction(req, { action: 'announcement.archive', entityType: 'announcement', entityId: req.params.id });
  res.json({ message: 'Archived.' });
});

// Unauthenticated — powers the public website's News & Events section.
const listPublicAnnouncements = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT id, type, title, body, event_date, venue, published_at FROM announcements
     WHERE is_public = true AND archived_at IS NULL ORDER BY published_at DESC LIMIT 20`
  );
  res.json({ announcements: rows });
});

module.exports = { listAnnouncements, createAnnouncement, archiveAnnouncement, listPublicAnnouncements };
