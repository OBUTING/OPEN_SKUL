const { query } = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const { logAction } = require('../middleware/audit');
const { getSchoolProfile } = require('../services/schoolProfile');

// The school's name and contact details, so the public site and the login page can show them
// without any of it being baked into the HTML.
const getPublicSchool = asyncHandler(async (req, res) => {
  res.json({ school: await getSchoolProfile() });
});

const submitAdmissionEnquiry = asyncHandler(async (req, res) => {
  const { guardianName, childName, gradeApplied, phone } = req.body;
  const { rows } = await query(
    `INSERT INTO admission_enquiries (guardian_name, child_name, grade_applied, phone) VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
    [guardianName, childName, gradeApplied, phone]);
  res.status(201).json({ message: 'Thank you — the school office will contact you shortly.', id: rows[0].id });
});

const submitContactMessage = asyncHandler(async (req, res) => {
  const { name, email, message } = req.body;
  const { rows } = await query(`INSERT INTO contact_messages (name, email, message) VALUES ($1,$2,$3) RETURNING id, created_at`, [name, email, message]);
  res.status(201).json({ message: 'Thank you — your message has been sent to the school office.', id: rows[0].id });
});

const getPublicFeeStructure = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT c.grade_level, fs.category, fs.amount, t.name AS term_name
     FROM fee_structures fs JOIN classes c ON c.id = fs.class_id JOIN terms t ON t.id = fs.term_id
     WHERE t.is_current = true ORDER BY c.grade_level, fs.category`);
  res.json({ feeStructure: rows });
});

// Admin-facing views of the two public forms. Until now these were write-only: submissions were
// saved, but nobody at the school could see them.
const listAdmissionEnquiries = asyncHandler(async (req, res) => {
  const { rows } = await query(
    `SELECT e.*, s.full_name AS student_name, s.admission_number AS student_admission_number, c.name AS student_class_name
     FROM admission_enquiries e
     LEFT JOIN students s ON s.id = e.student_id
     LEFT JOIN classes c ON c.id = s.class_id
     ORDER BY e.created_at DESC`);
  res.json({ enquiries: rows });
});
const updateAdmissionEnquiryStatus = asyncHandler(async (req, res) => {
  // "admitted" is only ever set by admitting the applicant (registering them as a learner), and an
  // admitted application is final, so neither can be done by hand here.
  const { rows } = await query(
    `UPDATE admission_enquiries SET status = $1 WHERE id = $2 AND status <> 'admitted' RETURNING *`, [req.body.status, req.params.id]);
  if (!rows[0]) {
    const exists = await query('SELECT 1 FROM admission_enquiries WHERE id = $1', [req.params.id]);
    if (!exists.rows.length) throw new AppError('Enquiry not found.', 404, 'NOT_FOUND');
    throw new AppError('This applicant has already been admitted, so the status can no longer be changed.', 409, 'ALREADY_ADMITTED');
  }
  await logAction(req, { action: 'admission_enquiry.update_status', entityType: 'admission_enquiry', entityId: req.params.id, details: { status: req.body.status } });
  res.json({ enquiry: rows[0] });
});
const listContactMessages = asyncHandler(async (req, res) => {
  const { rows } = await query('SELECT * FROM contact_messages ORDER BY created_at DESC');
  res.json({ messages: rows });
});
const updateContactMessageStatus = asyncHandler(async (req, res) => {
  const { rows } = await query('UPDATE contact_messages SET status = $1 WHERE id = $2 RETURNING *', [req.body.status, req.params.id]);
  if (!rows[0]) throw new AppError('Message not found.', 404, 'NOT_FOUND');
  await logAction(req, { action: 'contact_message.update_status', entityType: 'contact_message', entityId: req.params.id, details: { status: req.body.status } });
  res.json({ message: rows[0] });
});

module.exports = {
  getPublicSchool, submitAdmissionEnquiry, submitContactMessage, getPublicFeeStructure,
  listAdmissionEnquiries, updateAdmissionEnquiryStatus, listContactMessages, updateContactMessageStatus,
};
