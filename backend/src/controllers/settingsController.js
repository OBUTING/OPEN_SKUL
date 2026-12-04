const { query, withTransaction } = require('../config/db');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const { CBC_GRADING_SCALE, validateScale } = require('../utils/grading');
const { regradeAllMarks } = require('../services/gradingScale');
const { KEY: PROFILE_KEY, getSchoolProfile, getStoredProfile, pickFields } = require('../services/schoolProfile');
const { SOCIAL_KEYS, normalizeSocial } = require('../services/social');
const { toWhatsAppNumber } = require('../services/phone');
const { normalizeColor, PRESETS } = require('../services/theme');

const getGradingScale = asyncHandler(async (req, res) => {
  const { rows } = await query(`SELECT value, updated_at FROM school_settings WHERE key = 'grading_scale'`);
  res.json({
    scale: rows[0] ? rows[0].value : CBC_GRADING_SCALE,
    isPlaceholder: !rows[0],
    updatedAt: rows[0]?.updated_at || null,
  });
});

const updateGradingScale = asyncHandler(async (req, res) => {
  const { scale } = req.body;
  const problem = validateScale(scale);
  if (problem) throw new AppError(problem, 422, 'INVALID_SCALE');

  // Save the scale and regrade every stored mark together, so a failure can't leave old marks
  // graded against a scale that no longer exists.
  const { saved, regraded } = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO school_settings (key, value, updated_by, updated_at)
       VALUES ('grading_scale', $1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING value, updated_at`,
      [JSON.stringify(scale), req.user.id]
    );
    return { saved: rows[0], regraded: await regradeAllMarks(client, scale) };
  });

  await logAction(req, { action: 'settings.grading_scale.update', entityType: 'school_settings', entityId: 'grading_scale', details: { scale, marksRegraded: regraded } });
  res.json({ scale: saved.value, updatedAt: saved.updated_at, marksRegraded: regraded });
});

// The school's name, motto and contact details (shown on the public site, the portal, PDFs and
// downloads). Any admin can edit them; the public site reads them through GET /api/public/school.
const getSchool = asyncHandler(async (req, res) => {
  const { stored, updatedAt } = await getStoredProfile();
  // `school` is what the site actually shows (saved values, else defaults); `stored` is only what an
  // admin has saved, so the form can tell a short name that was left blank from one that was typed.
  res.json({ school: await getSchoolProfile(), stored, updatedAt, colorPresets: PRESETS });
});

const updateSchool = asyncHandler(async (req, res) => {
  // Merge into what is already saved, so a partial update never wipes the other fields.
  const { stored } = await getStoredProfile();
  const sent = pickFields(req.body);

  // Social links: accept a link or just a page name, store a clean https link (or '' to hide it).
  for (const key of SOCIAL_KEYS) {
    if (!(key in sent)) continue;
    const result = normalizeSocial(key, sent[key]);
    if (result.error) throw new AppError(result.error, 422, 'INVALID_PROFILE');
    sent[key] = result.value;
  }
  // Primary colour: a readable #rrggbb, or '' for the default green.
  if ('primaryColor' in sent) {
    const result = normalizeColor(sent.primaryColor);
    if (result.error) throw new AppError(result.error, 422, 'INVALID_PROFILE');
    sent.primaryColor = result.value;
  }
  // WhatsApp numbers: stored as digits with the country code (254712345678); shown nicely on the site.
  for (const key of ['whatsapp', 'whatsapp2']) {
    if (!(key in sent) || !sent[key]) continue;
    const digits = toWhatsAppNumber(sent[key]);
    if (!digits) {
      throw new AppError('That WhatsApp number does not look right. Use a Kenyan number like 0712 345 678, or an international one starting with +.', 422, 'INVALID_PROFILE');
    }
    sent[key] = digits;
  }

  const next = { ...stored, ...sent };
  const { rows } = await query(
    `INSERT INTO school_settings (key, value, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING updated_at`,
    [PROFILE_KEY, JSON.stringify(next), req.user.id]
  );
  await logAction(req, { action: 'settings.school_profile.update', entityType: 'school_settings', entityId: PROFILE_KEY, details: { name: next.name } });
  res.json({ school: await getSchoolProfile(), stored: next, updatedAt: rows[0].updated_at });
});

module.exports = { getGradingScale, updateGradingScale, getSchool, updateSchool };
