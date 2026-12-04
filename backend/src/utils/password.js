const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const SALT_ROUNDS = 12;

// `rounds` lets the bulk importer hash hundreds of one-time temporary passwords quickly (they are
// long, random and must be changed at first login); everything else uses the full cost.
function hashPassword(plain, rounds = SALT_ROUNDS) {
  return bcrypt.hash(plain, rounds);
}

function comparePassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

// README section 7: "Strong password requirements". Kept simple and explicit on purpose —
// tune to the school's approved policy before production use.
function isStrongPassword(plain) {
  return typeof plain === 'string'
    && plain.length >= 8
    && /[a-z]/.test(plain)
    && /[A-Z]/.test(plain)
    && /[0-9]/.test(plain);
}

// A random temporary password a person can read off an email or a piece of paper and type in:
// 10 characters with upper case, lower case and a digit, and no look-alikes (0/O, 1/l/I).
// They are forced to replace it at first login.
const TEMP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
function generateTempPassword() {
  for (;;) {
    let p = '';
    for (let i = 0; i < 10; i++) p += TEMP_ALPHABET[crypto.randomInt(TEMP_ALPHABET.length)];
    if (isStrongPassword(p)) return p;
  }
}

module.exports = { hashPassword, comparePassword, isStrongPassword, generateTempPassword };
