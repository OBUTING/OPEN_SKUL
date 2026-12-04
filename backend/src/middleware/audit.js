// README section 2 & 7: "Maintain an audit trail of important administrative actions" /
// "Log important administrative actions". Called explicitly from controllers at the point an
// action succeeds (not blindly on every request), so entries stay meaningful.
const { query } = require('../config/db');

async function logAction(req, { action, entityType, entityId, details }) {
  await query(
    `INSERT INTO audit_logs (actor_id, actor_role, action, entity_type, entity_id, details, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      req.user?.id || null,
      req.user?.role || null,
      action,
      entityType || null,
      entityId ? String(entityId) : null,
      details ? JSON.stringify(details) : null,
      req.ip,
    ]
  );
}

module.exports = { logAction };
