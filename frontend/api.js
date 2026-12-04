const API_BASE = '/api';

/**
 * Wraps fetch() with the conventions the backend expects: JSON body, the auth cookie
 * included automatically (httpOnly — this file never touches the token directly), and
 * errors thrown as JS Errors carrying .status/.code so callers can branch on them.
 */
async function apiRequest(path, options = {}) {
  const res = await fetch(API_BASE + path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  let data = null;
  try { data = await res.json(); } catch (e) { /* empty body, e.g. 204 */ }

  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data?.error?.code;
    err.details = data?.error?.details;
    throw err;
  }
  return data;
}

function fmtMoney(n) {
  return 'KES ' + Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 });
}
function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

// apiRequest() attaches `details` (field-level messages from the backend's Zod validation) when
// present. Without this, every validation error shows the same unhelpful "Validation failed."
// with no indication of which field or why — this turns it into e.g. "password: String must
// contain at least 8 character(s)".
function formatApiError(err) {
  if (err.details && err.details.length) {
    return err.details.map(d => (d.path ? `${d.path}: ${d.message}` : d.message)).join('; ');
  }
  return err.message;
}
