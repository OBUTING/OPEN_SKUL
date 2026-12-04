// Giving someone a new temporary password. The server makes the password (never the person clicking
// the button), and when email is set up it goes to the account holder's own address, so the
// administrator or teacher who triggered the reset never sees it.
const { withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const { hashPassword, generateTempPassword } = require('../utils/password');
const { getSchoolProfile } = require('./schoolProfile');
const { isEmailEnabled, sendMail } = require('./mailer');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function temporaryPasswordEmail({ schoolName, fullName, temporaryPassword, loginUrl }) {
  const subject = `Your temporary password for ${schoolName}`;
  const text = [
    `Hello ${fullName},`,
    '',
    `A temporary password has been set for your ${schoolName} account:`,
    '',
    `    ${temporaryPassword}`,
    '',
    `Sign in at ${loginUrl} with your email address and this temporary password.`,
    'You will be asked to choose a new password straight away. Keep that one private.',
    '',
    'If you were not expecting this, please tell the school office.',
    '',
    schoolName,
  ].join('\n');
  const html = `<p>Hello ${esc(fullName)},</p>
<p>A temporary password has been set for your ${esc(schoolName)} account:</p>
<p style="font-family:monospace;font-size:20px;letter-spacing:1px;background:#f3f0e6;padding:10px 14px;display:inline-block;border-radius:6px">${esc(temporaryPassword)}</p>
<p>Sign in at <a href="${esc(loginUrl)}">${esc(loginUrl)}</a> with your email address and this temporary password.
You will be asked to choose a new password straight away. Keep that one private.</p>
<p>If you were not expecting this, please tell the school office.</p>
<p>${esc(schoolName)}</p>`;
  return { subject, text, html };
}

/**
 * Sets a new temporary password for `user` ({ id, email, full_name }).
 *  - email set up:  the new password is emailed. If the email can't be sent, nothing is changed
 *                   (so nobody is locked out of their account) and an EMAIL_FAILED error is thrown.
 *  - email not set up: the password is set and handed back once, for the caller to pass on.
 */
async function issueTemporaryPassword(user) {
  const temporaryPassword = generateTempPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const emailing = isEmailEnabled();
  const school = await getSchoolProfile();
  const loginUrl = `${(process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '')}/login.html`;

  await withTransaction(async (client) => {
    const upd = await client.query(
      `UPDATE users SET password_hash = $1, must_change_password = true, failed_login_attempts = 0,
              locked_until = NULL, updated_at = now()
       WHERE id = $2 AND deleted_at IS NULL`,
      [passwordHash, user.id]
    );
    if (!upd.rowCount) throw new AppError('User not found.', 404, 'NOT_FOUND');
    // Sent before the change is committed: if this throws, the old password is left exactly as it was.
    if (emailing) {
      await sendMail({ to: user.email, ...temporaryPasswordEmail({ schoolName: school.name, fullName: user.full_name, temporaryPassword, loginUrl }) });
    }
  });

  return emailing ? { emailed: true, sentTo: user.email } : { emailed: false, temporaryPassword };
}

module.exports = { issueTemporaryPassword, temporaryPasswordEmail };
