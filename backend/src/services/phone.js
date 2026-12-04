// "0712 345 678", "+254712345678", "712345678" -> "254712345678" (the digits-only form wa.me links
// need). Returns null if the text is not a usable phone number.
function toWhatsAppNumber(phone) {
  const raw = String(phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('254') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if (/^[17]/.test(digits) && digits.length === 9) return `254${digits}`;
  if (raw.startsWith('+') && digits.length >= 10 && digits.length <= 15) return digits; // another country
  return null;
}

module.exports = { toWhatsAppNumber };
