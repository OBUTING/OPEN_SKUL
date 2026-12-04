require('dotenv').config();
const { Client } = require('pg');
const { resolveSSL } = require('./src/config/db');
const { runMigrations } = require('./scripts/migrate');

async function start() {
  // Runs pending migrations automatically before accepting traffic, so a fresh deploy (or a
  // colleague's fresh clone) never starts against a stale schema. Idempotent and safe to run on
  // every boot — already-applied migrations are skipped. Set AUTO_MIGRATE=false to disable (e.g.
  // to run migrations as a separate Render "Pre-Deploy Command" instead).
  if (process.env.AUTO_MIGRATE !== 'false') {
    const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: resolveSSL() });
    await client.connect();
    try {
      await runMigrations(client);
    } finally {
      await client.end();
    }
  }

  const app = require('./src/app');
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`School API listening on port ${PORT} (${process.env.APP_ENV || 'development'})`);
  });
}

start().catch(err => {
  console.error('Failed to start server:', err.message);
  process.exit(1);
});
