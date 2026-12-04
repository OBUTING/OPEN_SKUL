// The school's identity (name, motto, contacts) — stored as one JSON row in school_settings so each
// school that runs its own copy of this system can set its own details from the admin portal,
// with no code changes. Resolution order for every field:
//   1. what an admin saved in the portal (school_settings, key = 'school_profile')
//   2. the SCHOOL_* environment variables (handy for a fresh deployment, see .env.example)
//   3. a neutral placeholder, so an unconfigured copy never shows another school's name
const { query } = require('../config/db');
const { SOCIAL_KEYS, normalizeSocial } = require('./social');
const { toWhatsAppNumber } = require('./phone');
const { normalizeColor, deriveTheme } = require('./theme');

const KEY = 'school_profile';
const FIELDS = [
  'name', 'shortName', 'motto', 'locality', 'location', 'address', 'email', 'phone',
  // shown in the public footer
  'facebook', 'instagram', 'x', 'youtube', 'tiktok',
  'whatsapp', 'whatsappLabel', 'whatsapp2', 'whatsapp2Label',
  'primaryColor', // '' means the default green
];

function envDefaults() {
  const name = process.env.SCHOOL_NAME || 'Your School Name';
  return {
    name,
    shortName: process.env.SCHOOL_SHORT_NAME || name,
    motto: process.env.SCHOOL_MOTTO || '',
    locality: process.env.SCHOOL_LOCALITY || '',   // e.g. "Githurai" — used inside sentences
    location: process.env.SCHOOL_LOCATION || '',   // e.g. "Githurai, Nairobi County"
    address: process.env.SCHOOL_ADDRESS || '',
    email: process.env.SCHOOL_EMAIL || '',
    phone: process.env.SCHOOL_PHONE || '',
    // The footer links get the same checks an admin's would, so a typo in the environment can't put a bad link on the site.
    ...Object.fromEntries(SOCIAL_KEYS.map((k) => [k, normalizeSocial(k, process.env[`SCHOOL_${k.toUpperCase()}`]).value || ''])),
    whatsapp: toWhatsAppNumber(process.env.SCHOOL_WHATSAPP) || '',
    whatsappLabel: process.env.SCHOOL_WHATSAPP_LABEL || '',
    whatsapp2: toWhatsAppNumber(process.env.SCHOOL_WHATSAPP2) || '',
    whatsapp2Label: process.env.SCHOOL_WHATSAPP2_LABEL || '',
    primaryColor: normalizeColor(process.env.SCHOOL_PRIMARY_COLOR).value || '',
  };
}

// Only the known fields, only strings — never trust whatever is sitting in the JSON column.
function pickFields(obj) {
  const out = {};
  for (const f of FIELDS) if (obj && typeof obj[f] === 'string') out[f] = obj[f];
  return out;
}

async function getStoredProfile(db = { query }) {
  const { rows } = await db.query(`SELECT value, updated_at FROM school_settings WHERE key = $1`, [KEY]);
  return rows[0] ? { stored: pickFields(rows[0].value), updatedAt: rows[0].updated_at } : { stored: {}, updatedAt: null };
}

async function getSchoolProfile(db = { query }) {
  const { stored } = await getStoredProfile(db);
  const profile = { ...envDefaults(), ...stored };
  // If the admin only set the full name, the short name follows it rather than showing the placeholder.
  if (!stored.shortName && stored.name) profile.shortName = stored.name;
  // Not stored: worked out from primaryColor each time (null means the default colours).
  profile.theme = profile.primaryColor ? deriveTheme(profile.primaryColor) : null;
  return profile;
}

// "Githurai Primary School" -> "Githurai-Primary-School", safe inside a download filename.
function fileSlug(text) {
  return String(text || 'School').trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'School';
}

module.exports = { KEY, FIELDS, getSchoolProfile, getStoredProfile, pickFields, fileSlug };
