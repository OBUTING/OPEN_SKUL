// Creates ONE real head teacher account. No demo data, and no password stored in the code.
// Run from the backend folder with DATABASE_URL, ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD set.
require('dotenv').config();
const { query, pool } = require('../src/config/db');
const { hashPassword, isStrongPassword } = require('../src/utils/password');

async function main() {
  const { ADMIN_NAME: name, ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!name || !email || !password) {
    throw new Error('Set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD first.');
  }
  if (!isStrongPassword(password)) {
    throw new Error('Password needs 8+ characters with upper case, lower case and a number.');
  }
  const result = await query(
    `INSERT INTO users (role_id, full_name, email, password_hash)
     SELECT id, $1, $2, $3 FROM roles WHERE name = 'head_teacher'
     ON CONFLICT (email) DO NOTHING`,
    [name, email.trim(), await hashPassword(password)]
  );
  console.log(result.rowCount ? 'Head teacher account created.' : 'Nothing created: that email already exists.');
}

main()
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => pool.end());