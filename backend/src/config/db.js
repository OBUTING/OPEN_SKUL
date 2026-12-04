const { Pool } = require('pg');

// Hosted Postgres (Neon, Render, Railway, Supabase, ...) needs SSL; a typical local install
// doesn't use it at all — and critically, Render's own internal database URLs don't include
// `sslmode=require` in the string even though they work fine with SSL, so checking for that
// substring alone isn't reliable. Default to SSL unless the host is clearly localhost; DB_SSL
// overrides this explicitly either way if a specific setup needs it.
function resolveSSL() {
  if (process.env.DB_SSL === 'true') return { rejectUnauthorized: false };
  if (process.env.DB_SSL === 'false') return false;
  const isLocal = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || '');
  return isLocal ? false : { rejectUnauthorized: false };
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: resolveSSL(),
});

pool.on('error', (err) => {
  // A backend/idle client crashed — log it but don't take the whole process down.
  console.error('Unexpected error on idle database client', err);
});

/**
 * Run a parameterized query. Always use $1, $2... placeholders — never string-concatenate
 * user input into SQL (this is the project's primary SQL-injection defence, README section 7).
 */
function query(text, params) {
  return pool.query(text, params);
}

/**
 * Run a callback inside a transaction. Callback receives a client; use client.query(...) inside it.
 */
async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction, resolveSSL };
