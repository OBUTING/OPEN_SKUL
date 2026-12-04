const { query } = require('../config/db');
const { hashPassword, isStrongPassword } = require('../utils/password');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { issueTemporaryPassword } = require('../services/accountSecurity');
const archive = require('../services/userArchive');

const listUsers = asyncHandler(async (req, res) => {
  const { role } = req.query;
  const params = [];
  let where = 'WHERE u.deleted_at IS NULL';
  if (role) {
    params.push(role);
    where += ' AND r.name = $1';
  }
  const { rows } = await query(
    `SELECT u.id, u.full_name, u.email, u.phone, u.is_active, u.last_login_at, r.name AS role
     FROM users u JOIN roles r ON r.id = u.role_id
     ${where}
     ORDER BY u.created_at DESC`,
    params
  );
  res.json({ users: rows });
});

const createUser = asyncHandler(async (req, res) => {
  const { fullName, email, phone, role, password } = req.body;

  if (!isStrongPassword(password)) {
    throw new AppError('Password must be at least 8 characters and include upper, lower case letters and a number.', 422, 'WEAK_PASSWORD');
  }

  const { rows: roleRows } = await query('SELECT id FROM roles WHERE name = $1', [role]);
  if (!roleRows[0]) throw new AppError('Unknown role.', 422, 'INVALID_ROLE');

  const existing = await query('SELECT deleted_at FROM users WHERE email = $1', [email]);
  if (existing.rows.length) {
    throw new AppError(existing.rows[0].deleted_at
      ? 'This email belongs to a deleted user. Restore them from Deleted Users, or delete them permanently there first to free the email.'
      : 'A user with this email already exists.', 409, 'DUPLICATE_EMAIL');
  }

  const passwordHash = await hashPassword(password);
  const { rows } = await query(
    `INSERT INTO users (role_id, full_name, email, phone, password_hash, must_change_password)
     VALUES ($1, $2, $3, $4, $5, true)
     RETURNING id, full_name, email, phone, is_active`,
    [roleRows[0].id, fullName, email, phone || null, passwordHash]
  );

  await logAction(req, { action: 'user.create', entityType: 'user', entityId: rows[0].id, details: { role } });
  res.status(201).json({ user: { ...rows[0], role } });
});

const updateUser = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { fullName, phone, isActive } = req.body;

  const { rows } = await query(
    `UPDATE users SET
       full_name = COALESCE($1, full_name),
       phone = COALESCE($2, phone),
       is_active = COALESCE($3, is_active),
       updated_at = now()
     WHERE id = $4 AND deleted_at IS NULL
     RETURNING id, full_name, email, phone, is_active`,
    [fullName ?? null, phone ?? null, isActive ?? null, id]
  );
  if (!rows[0]) throw new AppError('User not found.', 404, 'NOT_FOUND');

  await logAction(req, { action: 'user.update', entityType: 'user', entityId: id, details: req.body });
  res.json({ user: rows[0] });
});

// The server picks a temporary password and, when email is set up, sends it to the person's own address
// (the administrator never sees it). If email isn't set up yet it is handed back once instead.
const resetPassword = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { rows } = await query('SELECT id, email, full_name FROM users WHERE id = $1 AND deleted_at IS NULL', [id]);
  if (!rows[0]) throw new AppError('User not found.', 404, 'NOT_FOUND');

  const result = await issueTemporaryPassword(rows[0]);
  await logAction(req, { action: 'user.reset_password', entityType: 'user', entityId: id, details: { emailed: result.emailed } });

  if (result.emailed) {
    return res.json({ emailed: true, sentTo: result.sentTo, message: `A temporary password has been emailed to ${result.sentTo}. They will be asked to choose their own at next login.` });
  }
  res.json({
    emailed: false,
    temporaryPassword: result.temporaryPassword,
    message: 'Email is not set up on this system yet, so the temporary password could not be emailed. Give it to them yourself. It will not be shown again.',
  });
});

// "Delete" archives the person: the account is closed at once, but their details and the records they
// entered stay safely in Deleted Users until an administrator deletes them permanently.
const deleteUser = asyncHandler(async (req, res) => {
  const snapshot = await archive.archiveUser({ userId: req.params.id, actorId: req.user.id });
  await logAction(req, { action: 'user.delete', entityType: 'user', entityId: req.params.id, details: { role: snapshot.profile.role } });
  res.json({
    message: `${snapshot.profile.full_name} has been deleted. Their details and records are kept in Deleted Users until you delete them permanently.`,
  });
});

const listDeletedUsers = asyncHandler(async (req, res) => {
  res.json({ users: await archive.listArchive() });
});

const exportDeletedUser = asyncHandler(async (req, res) => {
  const data = await archive.exportArchived(req.params.id);
  const safe = String(data.profile.full_name).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'user';
  res.set('Content-Disposition', `attachment; filename="deleted-user-${safe}.json"`);
  res.json(data);
});

const restoreDeletedUser = asyncHandler(async (req, res) => {
  const { profile, classesNotRestored } = await archive.restoreUser({ userId: req.params.id });
  await logAction(req, { action: 'user.restore', entityType: 'user', entityId: req.params.id, details: { role: profile.role } });
  res.json({
    message: `${profile.full_name} has been restored${profile.is_active === false ? ' (their account is still disabled, as it was before)' : ''}.` +
      (classesNotRestored ? ` Their class-teacher role for ${classesNotRestored} class${classesNotRestored === 1 ? '' : 'es'} was not restored, because the class already has another class teacher (a teacher can be class teacher of one class only).` : ''),
  });
});

// Irreversible, so the request must say so explicitly (the portal makes the administrator type DELETE first).
const purgeDeletedUser = asyncHandler(async (req, res) => {
  if (!req.body || req.body.confirm !== 'DELETE') {
    throw new AppError('To delete permanently, confirm by sending confirm: "DELETE".', 400, 'CONFIRMATION_REQUIRED');
  }
  const { method } = await archive.purgeUser({ userId: req.params.id });
  // No name or email in the audit entry: the point of this action is that the person's details are gone.
  await logAction(req, { action: 'user.purge', entityType: 'user', entityId: req.params.id, details: { method } });
  res.json({ message: 'Permanently deleted. Their personal details are erased; school records they entered remain, shown as "Deleted user".' });
});

module.exports = { listUsers, createUser, updateUser, resetPassword, deleteUser, listDeletedUsers, exportDeletedUser, restoreDeletedUser, purgeDeletedUser };
