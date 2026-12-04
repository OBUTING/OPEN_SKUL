// Applies every .sql file in database/migrations, in filename order, exactly once.
// Tracks applied migrations in a schema_migrations table so re-running is always safe.
// Exports runMigrations() so server.js can also run this automatically on boot (see the
// AUTO_MIGRATE note in .env.example) — deploying a new version then always has the schema
// it needs without a separate manual step to remember.
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'database', 'migrations');

async function runMigrations(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename    VARCHAR(255) PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const files = fs.readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort();

  const { rows } = await client.query('SELECT filename FROM schema_migrations');
  const applied = new Set(rows.map(r => r.filename));

  let appliedCount = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    console.log(`apply ${file}`);
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
      await client.query('COMMIT');
      appliedCount++;
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }

  if (appliedCount === 0) console.log('Migrations up to date (nothing new to apply).');
  else console.log(`Migrations up to date (${appliedCount} applied).`);
}

// Run standalone (`npm run migrate`) with its own short-lived connection. server.js imports
// runMigrations directly instead of shelling out to this file, so this block only fires on CLI use.
if (require.main === module) {
  require('dotenv').config();
  const { Client } = require('pg');
  const { resolveSSL } = require('../src/config/db');

  (async () => {
    const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: resolveSSL() });
    await client.connect();
    try {
      await runMigrations(client);
    } finally {
      await client.end();
    }
  })().catch(err => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { runMigrations };
