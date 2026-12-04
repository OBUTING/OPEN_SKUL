// Sends email through the school's own mail account (SMTP). Nothing is sent unless SMTP_HOST is set;
// callers check isEmailEnabled() first and fall back to handing the message over by hand.
//
//   SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (true for port 465), SMTP_USER, SMTP_PASS, MAIL_FROM
const nodemailer = require('nodemailer');
const AppError = require('../utils/AppError');
const { getSchoolProfile } = require('./schoolProfile');

let forced = null;          // tests plug a fake transport in here
let cached = null;
let cachedKey = '';

const smtpConfigured = () => !!String(process.env.SMTP_HOST || '').trim();
const isEmailEnabled = () => !!forced || smtpConfigured();

function transport() {
  if (forced) return forced;
  const port = Number(process.env.SMTP_PORT) || 587;
  const key = [process.env.SMTP_HOST, port, process.env.SMTP_SECURE, process.env.SMTP_USER, process.env.SMTP_PASS].join('|');
  if (!cached || key !== cachedKey) {
    cached = nodemailer.createTransport({
      host: process.env.SMTP_HOST.trim(),
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined,
      // an administrator is waiting for the answer, so fail in seconds rather than minutes
      connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    });
    cachedKey = key;
  }
  return cached;
}

async function fromAddress() {
  if (process.env.MAIL_FROM) return process.env.MAIL_FROM;
  const user = process.env.SMTP_USER || '';
  if (user.includes('@')) return { name: (await getSchoolProfile()).name, address: user };
  return undefined; // the mail server will have to supply one
}

// A short reason an administrator can act on. Never includes passwords or server replies.
function describeMailError(err) {
  const code = err && err.code;
  if (code === 'EAUTH') return 'the mail server rejected the email account login (check SMTP_USER and SMTP_PASS)';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'EDNS', 'ENOTFOUND'].includes(code)) {
    return 'the mail server could not be reached (check SMTP_HOST, SMTP_PORT and the internet connection)';
  }
  if (code === 'EENVELOPE') return 'the email address was not accepted';
  if (err && Number(err.responseCode) >= 500) return 'the mail server refused the message';
  return 'the mail server reported a problem';
}

async function sendMail({ to, subject, text, html }) {
  const from = await fromAddress();
  try {
    await transport().sendMail({ from, to, subject, text, html });
  } catch (err) {
    console.error('[mail] sending failed:', err && err.code ? err.code : '', err && err.message ? err.message : '');
    const failure = new AppError(`The email could not be sent: ${describeMailError(err)}.`, 502, 'EMAIL_FAILED');
    failure.expose = true; // the message is safe and useful to show: it contains no passwords or server details
    throw failure;
  }
}

// tests only
function setTransportForTests(t) { forced = t; }

module.exports = { isEmailEnabled, sendMail, describeMailError, setTransportForTests };
