const { query } = require('../config/db');
const { comparePassword, hashPassword, isStrongPassword } = require('../utils/password');
const { signToken } = require('../utils/jwt');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

function cookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE === 'true',
    sameSite: 'lax',
    maxAge: 8 * 60 * 60 * 1000, // 8h, mirrors JWT_EXPIRES_IN default
  };
}

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const { rows } = await query(
    `SELECT u.id, u.full_name, u.email, u.password_hash, u.is_active, u.must_change_password,
            u.failed_login_attempts, u.locked_until, r.name AS role
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.email = $1 AND u.deleted_at IS NULL`,
    [email]
  );
  const user = rows[0];

  // Same generic message whether the email doesn't exist or the password is wrong —
  // avoids confirming which emails are registered (README: "Password security").
  const invalidCredentials = () => new AppError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');

  if (!user) throw invalidCredentials();
  if (!user.is_active) throw new AppError('This account has been disabled. Contact the school office.', 403, 'ACCOUNT_INACTIVE');

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    const minutesLeft = Math.ceil((new Date(user.locked_until) - new Date()) / 60000);
    throw new AppError(`Too many failed attempts. Try again in ${minutesLeft} minute(s).`, 423, 'ACCOUNT_LOCKED');
  }

  const passwordOk = await comparePassword(password, user.password_hash);

  if (!passwordOk) {
    const attempts = user.failed_login_attempts + 1;
    const lockedUntil = attempts >= MAX_FAILED_ATTEMPTS
      ? new Date(Date.now() + LOCKOUT_MINUTES * 60000)
      : null;
    await query(
      'UPDATE users SET failed_login_attempts = $1, locked_until = $2 WHERE id = $3',
      [attempts >= MAX_FAILED_ATTEMPTS ? 0 : attempts, lockedUntil, user.id]
    );
    throw invalidCredentials();
  }

  await query(
    'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = now() WHERE id = $1',
    [user.id]
  );

  const token = signToken({ sub: user.id, role: user.role });
  res.cookie(process.env.COOKIE_NAME || 'gps_token', token, cookieOptions());

  await logAction({ user: { id: user.id, role: user.role }, ip: req.ip }, {
    action: 'auth.login', entityType: 'user', entityId: user.id,
  });

  res.json({
    user: {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      role: user.role,
      mustChangePassword: user.must_change_password,
    },
  });
});

const me = asyncHandler(async (req, res) => {
  res.json({ user: req.user });
});

const logout = asyncHandler(async (req, res) => {
  res.clearCookie(process.env.COOKIE_NAME || 'gps_token', cookieOptions());
  res.json({ message: 'Logged out.' });
});

const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!isStrongPassword(newPassword)) {
    throw new AppError('New password must be at least 8 characters and include upper, lower case letters and a number.', 422, 'WEAK_PASSWORD');
  }
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  const ok = await comparePassword(currentPassword, rows[0].password_hash);
  if (!ok) throw new AppError('Current password is incorrect.', 401, 'INVALID_CREDENTIALS');

  const newHash = await hashPassword(newPassword);
  await query(
    'UPDATE users SET password_hash = $1, must_change_password = false, updated_at = now() WHERE id = $2',
    [newHash, req.user.id]
  );
  await logAction(req, { action: 'auth.change_password', entityType: 'user', entityId: req.user.id });
  res.json({ message: 'Password updated.' });
});

module.exports = { login, me, logout, changePassword };
