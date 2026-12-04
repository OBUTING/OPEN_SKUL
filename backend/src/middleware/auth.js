const { verifyToken } = require('../utils/jwt');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { query } = require('../config/db');

/**
 * Reads the JWT from the httpOnly cookie (never from localStorage/JS-readable storage — see
 * frontend notes), verifies it, and re-checks the user is still active on every request so a
 * disabled account is locked out immediately rather than only at next login (README section 6:
 * "Disable accounts").
 */
const authenticate = asyncHandler(async (req, res, next) => {
  const cookieName = process.env.COOKIE_NAME || 'gps_token';
  const token = req.cookies[cookieName];

  if (!token) throw new AppError('You must be logged in to access this resource.', 401, 'UNAUTHENTICATED');

  let payload;
  try {
    payload = verifyToken(token);
  } catch (err) {
    throw new AppError('Your session has expired. Please log in again.', 401, 'INVALID_TOKEN');
  }

  const { rows } = await query(
    `SELECT u.id, u.full_name, u.email, u.is_active, r.name AS role
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.id = $1`,
    [payload.sub]
  );
  const user = rows[0];
  if (!user || !user.is_active) {
    throw new AppError('This account is no longer active.', 401, 'ACCOUNT_INACTIVE');
  }

  req.user = user; // { id, full_name, email, role }
  next();
});

/**
 * Restricts a route to a fixed set of roles.
 * Usage: router.get('/', authenticate, authorize('super_admin', 'head_teacher'), handler)
 */
function authorize(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return next(new AppError('Unauthenticated.', 401, 'UNAUTHENTICATED'));
    if (!allowedRoles.includes(req.user.role)) {
      return next(new AppError('You do not have permission to perform this action.', 403, 'FORBIDDEN'));
    }
    next();
  };
}

module.exports = { authenticate, authorize };
