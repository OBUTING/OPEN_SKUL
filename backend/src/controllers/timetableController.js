const { query } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');

const SLOT_FIELDS = `ts.id, ts.day_of_week, ts.start_time, ts.end_time,
  ts.teacher_id, u.full_name AS teacher_name,
  ts.class_id, c.name AS class_name,
  ts.subject_id, sub.name AS subject_name`;
const SLOT_JOINS = `FROM timetable_slots ts
  JOIN users u ON u.id = ts.teacher_id
  JOIN classes c ON c.id = ts.class_id
  JOIN subjects sub ON sub.id = ts.subject_id`;

const createSlot = asyncHandler(async (req, res) => {
  const { teacherId, classId, subjectId, dayOfWeek, startTime, endTime } = req.body;

  const assigned = await query(
    'SELECT 1 FROM teacher_subjects WHERE teacher_id = $1 AND class_id = $2 AND subject_id = $3',
    [teacherId, classId, subjectId]
  );
  if (!assigned.rows.length) {
    throw new AppError('That teacher is not assigned to this class/subject yet — assign them first under Classes.', 422, 'NOT_ASSIGNED');
  }

  const { rows } = await query(
    `INSERT INTO timetable_slots (teacher_id, class_id, subject_id, day_of_week, start_time, end_time)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [teacherId, classId, subjectId, dayOfWeek, startTime, endTime]
  );

  await logAction(req, { action: 'timetable.create', entityType: 'timetable_slot', entityId: rows[0].id });
  res.status(201).json({ id: rows[0].id });
});

const listAll = asyncHandler(async (req, res) => {
  const { rows } = await query(`SELECT ${SLOT_FIELDS} ${SLOT_JOINS} ORDER BY ts.day_of_week, ts.start_time`);
  res.json({ slots: rows });
});

const listMine = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT ${SLOT_FIELDS} ${SLOT_JOINS} WHERE ts.teacher_id = $1 ORDER BY ts.day_of_week, ts.start_time`,
    [req.user.id]
  );
  res.json({ slots: rows });
});

const deleteSlot = asyncHandler(async (req, res) => {
  const { rowCount } = await query('DELETE FROM timetable_slots WHERE id = $1', [req.params.id]);
  if (!rowCount) throw new AppError('Slot not found.', 404, 'NOT_FOUND');
  await logAction(req, { action: 'timetable.delete', entityType: 'timetable_slot', entityId: req.params.id });
  res.json({ message: 'Removed.' });
});

module.exports = { createSlot, listAll, listMine, deleteSlot };
