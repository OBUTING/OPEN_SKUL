/**
 * School branding. The school's name, motto and contact details are not written into the HTML —
 * they come from the school's own profile (GET /api/public/school, edited by the head teacher
 * under "School Profile" in the portal). Any element can opt in with these attributes:
 *
 *   data-school="name"                  text becomes the field's value ("initials" is also available)
 *   data-school-fallback="the area"     text to use if that field is empty
 *   data-school-href="mailto:{email}"   sets href, with {field} filled in
 *   data-school-show="phone"            element is hidden unless that field has a value
 *   data-school-title="Portal — {name}" on <title>: sets document.title
 *   data-school-connect                 a box holding [data-school-social] and [data-school-whatsapp]; they are
 *                                       filled with the school's social links and WhatsApp numbers, and the box
 *                                       is hidden when the school has set none
 *
 * The last profile is cached in localStorage so repeat visits paint with the right name at once.
 */
(function () {
  const CACHE_KEY = 'school_profile_v1';

  function initialsOf(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || 'S').slice(0, 2)).toUpperCase();
  }

  function fill(template, profile) {
    return template.replace(/\{(\w+)\}/g, (_, key) => profile[key] || '');
  }


  // ---- social links and WhatsApp numbers (the "connect" box in the footer) -------------------
  // Plain strings only, never anything the school typed: these are the icons.
  const SVG = (inner) => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">${inner}</svg>`;
  const STROKE = 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"';
  const SOCIAL = [
    { key: 'facebook', label: 'Facebook', icon: SVG('<path fill="currentColor" d="M13.5 21v-7.5h2.5l.5-3h-3V8.6c0-.9.3-1.5 1.6-1.5h1.6V4.4c-.3 0-1.2-.2-2.3-.2-2.3 0-3.9 1.4-3.9 4v2.3H7.5v3h2.6V21h3.4z"/>') },
    { key: 'instagram', label: 'Instagram', icon: SVG(`<rect x="3.5" y="3.5" width="17" height="17" rx="5" ${STROKE} stroke-width="2"/><circle cx="12" cy="12" r="4" ${STROKE} stroke-width="2"/><circle cx="17.2" cy="6.8" r="1.2" fill="currentColor"/>`) },
    { key: 'x', label: 'X (Twitter)', icon: SVG(`<path d="M5 4.5l14 15M19 4.5l-14 15" ${STROKE} stroke-width="2.2"/>`) },
    { key: 'youtube', label: 'YouTube', icon: SVG('<rect x="2.5" y="5.5" width="19" height="13" rx="4" fill="currentColor"/><path d="M10 9.2l5.2 2.8-5.2 2.8z" style="fill:var(--connect-cut,#0F2A1E)"/>') },
    { key: 'tiktok', label: 'TikTok', icon: SVG(`<path d="M14 4v10.2a3.4 3.4 0 1 1-3.4-3.4M14 4c.3 2.3 1.9 3.9 4.4 4.1" ${STROKE} stroke-width="2.2"/>`) },
  ];
  const WA_ICON = SVG(`<path d="M12 3.6a8.4 8.4 0 0 0-7.2 12.7L3.6 20.4l4.2-1.1A8.4 8.4 0 1 0 12 3.6z" ${STROKE} stroke-width="1.9"/><path fill="currentColor" d="M9.3 8.3c.3-.3.7-.3.9.1l.7 1.3c.1.3 0 .5-.2.7l-.5.5c.6 1.1 1.5 2 2.7 2.6l.5-.5c.2-.2.5-.3.8-.1l1.3.7c.3.2.4.6.1.9-.7.8-1.7 1-2.9.5-2.1-.9-3.7-2.5-4.5-4.6-.3-.9 0-1.5.6-2.1z"/>`);

  // Only ever link to http(s) addresses, whatever is stored.
  function safeUrl(u) {
    try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch (e) { return null; }
  }
  // "https://www.instagram.com/githurai.primary" -> "@githurai.primary" (or null when the link has no usable name)
  function handleFromUrl(href) {
    try {
      const u = new URL(href);
      if (/(^|\.)(youtu\.be|fb\.me)$/i.test(u.hostname)) return null; // short links carry an id, not a name
      const seg = u.pathname.split('/').filter(Boolean)[0] || '';
      if (/^[A-Za-z0-9._@-]{1,60}$/.test(seg) && !/^(profile\.php|channel|c|user|people|pages|watch|share|p|groups|hashtag|in|company)$/i.test(seg)) {
        return seg.charAt(0) === '@' ? seg : `@${seg}`;
      }
    } catch (e) { /* fall through */ }
    return null;
  }
  // "254712345678" -> "+254 712 345 678"
  function formatWhatsApp(digits) {
    const d = String(digits || '').replace(/\D/g, '');
    const m = /^254(\d{3})(\d{3})(\d{3})$/.exec(d);
    return m ? `+254 ${m[1]} ${m[2]} ${m[3]}` : (d ? `+${d}` : '');
  }
  window.schoolFormatWhatsApp = formatWhatsApp;

  function pill(href, iconHtml, text, extraClass, label) {
    const a = document.createElement('a');
    a.className = `connect-link${extraClass ? ` ${extraClass}` : ''}`;
    a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', label);
    const icon = document.createElement('span'); icon.className = 'connect-icon'; icon.innerHTML = iconHtml;
    a.appendChild(icon);
    a.appendChild(text);
    return a;
  }
  const span = (cls, txt) => { const e = document.createElement('span'); if (cls) e.className = cls; e.textContent = txt; return e; };

  function renderConnect(profile) {
    document.querySelectorAll('[data-school-connect]').forEach(box => {
      const socialBox = box.querySelector('[data-school-social]');
      const waBox = box.querySelector('[data-school-whatsapp]');
      if (socialBox) socialBox.textContent = '';
      if (waBox) waBox.textContent = '';
      let count = 0;

      SOCIAL.forEach(({ key, label, icon }) => {
        const href = safeUrl(profile[key]);
        if (!href || !socialBox) return;
        const handle = handleFromUrl(href);
        socialBox.appendChild(pill(href, icon, span('', handle || label), '', handle ? `${label}: ${handle}` : label));
        count++;
      });

      [[profile.whatsapp, profile.whatsappLabel], [profile.whatsapp2, profile.whatsapp2Label]].forEach(([digits, label]) => {
        const n = String(digits || '');
        if (!/^\d{10,15}$/.test(n) || !waBox) return; // stored numbers are digits only; anything else is ignored
        const text = document.createDocumentFragment();
        text.appendChild(span('', label ? `WhatsApp ${label}` : 'WhatsApp'));
        text.appendChild(span('connect-num', formatWhatsApp(n)));
        const wrapper = document.createElement('span'); wrapper.className = 'connect-text'; wrapper.appendChild(text);
        const href = `https://wa.me/${n}?text=${encodeURIComponent('Hello, I would like to make an enquiry.')}`;
        waBox.appendChild(pill(href, WA_ICON, wrapper, 'wa', `Chat on WhatsApp${label ? ` with ${label}` : ''}: ${formatWhatsApp(n)}`));
        count++;
      });

      box.hidden = count === 0;
    });
  }

  // The school's primary colour. /theme.css already sets these when a page loads; this keeps the page in
  // step straight after an admin saves a new colour, and clears them again if they go back to the default.
  const THEME_VARS = { forest: '--forest', forestDark: '--forest-dark', forestLight: '--forest-light', paperLine: '--paper-line' };
  function applyTheme(theme) {
    const style = document.documentElement.style;
    Object.keys(THEME_VARS).forEach(k => {
      const v = theme && theme[k];
      if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) style.setProperty(THEME_VARS[k], v);
      else style.removeProperty(THEME_VARS[k]);
    });
  }

  function apply(profile) {
    if (!profile || !profile.name) return;
    const values = { ...profile, initials: initialsOf(profile.shortName || profile.name) };

    document.querySelectorAll('[data-school]').forEach(el => {
      el.textContent = values[el.dataset.school] || el.dataset.schoolFallback || '';
    });
    document.querySelectorAll('[data-school-href]').forEach(el => {
      el.setAttribute('href', fill(el.dataset.schoolHref, values));
    });
    document.querySelectorAll('[data-school-show]').forEach(el => {
      el.hidden = !values[el.dataset.schoolShow];
    });
    const title = document.querySelector('title[data-school-title]');
    if (title) document.title = fill(title.dataset.schoolTitle, values);
    renderConnect(profile);
    applyTheme(profile.theme);
  }

  function cached() {
    try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch (e) { return null; }
  }
  function remember(profile) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(profile)); } catch (e) { /* storage blocked — fine */ }
  }

  // The portal calls this after an admin saves, so the page they are on updates immediately.
  window.applySchoolBranding = function (profile) { remember(profile); apply(profile); };

  const start = cached();
  if (start) apply(start);

  fetch('/api/public/school')
    .then(r => (r.ok ? r.json() : null))
    .then(data => { if (data && data.school) window.applySchoolBranding(data.school); })
    .catch(() => { /* offline or server down: the cached/placeholder text stays */ });
})();
