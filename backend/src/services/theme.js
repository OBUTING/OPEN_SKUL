// The school's primary colour. The whole site is built from a few colour variables, so one choice
// from the admin recolours the website, the login page and the portal consistently.
//
// The primary colour is used both as a background behind light text (buttons, headers, the footer)
// and as text on the light page, so it has to be dark enough for the light text to stay readable.
// That is checked with the standard WCAG contrast formula, and a colour that is too light is refused
// with a darker suggestion instead of silently producing an unreadable site.

const PAPER = '#fbf7ec';          // the light text/background colour used with the primary colour
const MIN_CONTRAST = 4.5;         // WCAG AA for normal text
const DEFAULT_PRIMARY = '#1f4d3a'; // the original forest green

// Suggested colours for the picker. Every one of them passes the contrast check (see the tests).
const PRESETS = [
  { name: 'Forest green', value: '#1F4D3A' },
  { name: 'Royal blue', value: '#1E40AF' },
  { name: 'Navy', value: '#14284B' },
  { name: 'Teal', value: '#0F5E63' },
  { name: 'Maroon', value: '#7A1F2B' },
  { name: 'Crimson', value: '#9F1239' },
  { name: 'Purple', value: '#4C2A85' },
  { name: 'Brown', value: '#5C3A21' },
  { name: 'Slate', value: '#334155' },
];

function parseHex(input) {
  let s = String(input == null ? '' : input).trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}
const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
const toHex = ({ r, g, b }) => `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('')}`;

function luminance({ r, g, b }) {
  const f = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function contrastRatio(hexA, hexB) {
  const a = luminance(parseHex(hexA)), b = luminance(parseHex(hexB));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
// t = 0 gives colour a, t = 1 gives colour b
const mix = (a, b, t) => ({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });

// The nearest darker shade of a colour that passes the contrast check.
function readableShade(hex) {
  let c = parseHex(hex);
  for (let i = 0; i < 80 && contrastRatio(toHex(c), PAPER) < MIN_CONTRAST; i++) c = { r: c.r * 0.94, g: c.g * 0.94, b: c.b * 0.94 };
  return toHex(c);
}

// Returns { value } (a lower-case #rrggbb, or '' for "use the default") or { error }.
function normalizeColor(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return { value: '' };
  const rgb = parseHex(raw);
  if (!rgb) return { error: 'Colours are written like #1F4D3A: a # followed by six letters or numbers (0 to 9, A to F).' };
  const value = toHex(rgb);
  if (contrastRatio(value, PAPER) < MIN_CONTRAST) {
    return { error: `That colour is too light: the light text on buttons, headers and the footer would be hard to read. Try a darker shade, for example ${readableShade(value).toUpperCase()}.` };
  }
  return { value };
}

// The handful of variables the stylesheet uses, worked out from the chosen colour.
function deriveTheme(hex) {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const white = { r: 255, g: 255, b: 255 }, black = { r: 0, g: 0, b: 0 };
  return {
    forest: toHex(rgb),
    forestDark: toHex(mix(rgb, black, 0.35)),   // header/footer backgrounds, behind the gold text
    forestLight: toHex(mix(rgb, white, 0.2)),   // stripes and soft accents
    paperLine: toHex(mix(rgb, white, 0.84)),    // borders and empty bar tracks, tinted to match
  };
}

function themeCss(hex) {
  const t = deriveTheme(hex);
  if (!t) return '/* default theme */\n';
  return `:root{--forest:${t.forest};--forest-dark:${t.forestDark};--forest-light:${t.forestLight};--paper-line:${t.paperLine};}\n`;
}

module.exports = { PAPER, MIN_CONTRAST, DEFAULT_PRIMARY, PRESETS, parseHex, contrastRatio, readableShade, normalizeColor, deriveTheme, themeCss };
