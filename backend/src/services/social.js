// Social media links for the school's public footer. The admin may type either a full link or just
// the page name ("@githuraiprimary"); either way a clean https link on the right site is stored, so
// nothing odd (a "javascript:" link, a link to some other site by mistake) can end up in the footer.

const PLATFORMS = {
  facebook:  { label: 'Facebook',    hosts: ['facebook.com', 'fb.com', 'fb.me'], fromHandle: (h) => `https://www.facebook.com/${h}` },
  instagram: { label: 'Instagram',   hosts: ['instagram.com', 'instagr.am'],     fromHandle: (h) => `https://www.instagram.com/${h}` },
  x:         { label: 'X (Twitter)', hosts: ['x.com', 'twitter.com'],            fromHandle: (h) => `https://x.com/${h}` },
  youtube:   { label: 'YouTube',     hosts: ['youtube.com', 'youtu.be'],         fromHandle: (h) => `https://www.youtube.com/@${h}` },
  tiktok:    { label: 'TikTok',      hosts: ['tiktok.com'],                      fromHandle: (h) => `https://www.tiktok.com/@${h}` },
};
const SOCIAL_KEYS = Object.keys(PLATFORMS);

const hostMatches = (hostname, hosts) => {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  return hosts.some((d) => h === d || h.endsWith(`.${d}`));
};

// Returns { value } (the cleaned link, or '' when the box was left empty) or { error }.
function normalizeSocial(platform, input) {
  const p = PLATFORMS[platform];
  if (!p) return { error: 'Unknown social media site.' };
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return { value: '' };

  // A different kind of link (javascript:, mailto:, ftp: ...) is never acceptable.
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^https?:\/\//i.test(raw)) {
    return { error: `${p.label}: please paste a normal web link, or just your page name.` };
  }

  // Something with a slash, a leading www., or one of the site's own domains is a link; the rest is a page name.
  const first = raw.split('/')[0].toLowerCase();
  const isLink = /^https?:\/\//i.test(raw) || raw.includes('/') || first.startsWith('www.') || hostMatches(first, p.hosts);
  if (isLink) {
    let url;
    try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { url = null; }
    if (!url || url.username || url.password) return { error: `${p.label}: that doesn't look like a valid link.` };
    if (!hostMatches(url.hostname, p.hosts)) {
      return { error: `${p.label}: the link must be a ${p.hosts[0]} address. You can also just type your page name, like @yourschool.` };
    }
    if (url.pathname.replace(/\//g, '') === '' && !url.search) {
      return { error: `${p.label}: that link has no page name in it. Add your page name after ${p.hosts[0]}/.` };
    }
    url.protocol = 'https:';
    url.hash = '';
    const out = url.toString();
    if (out.length > 200) return { error: `${p.label}: that link is too long.` };
    return { value: out };
  }

  const handle = raw.replace(/^@/, '');
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(handle)) {
    return { error: `${p.label}: a page name can only use letters, numbers, dots, dashes and underscores. Or paste the full link.` };
  }
  return { value: p.fromHandle(handle) };
}

module.exports = { PLATFORMS, SOCIAL_KEYS, normalizeSocial };
