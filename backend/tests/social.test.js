// Footer links: the admin can type a link or just a page name; what is stored is always a clean https
// link on the right site, and anything that could be a trap (javascript: links, the wrong site) is refused.
const { normalizeSocial } = require('../src/services/social');
const { toWhatsAppNumber } = require('../src/services/phone');

describe('social links', () => {
  test('a page name (with or without @) becomes the right link for each site', () => {
    expect(normalizeSocial('facebook', 'githuraiprimary').value).toBe('https://www.facebook.com/githuraiprimary');
    expect(normalizeSocial('instagram', '@githurai.primary').value).toBe('https://www.instagram.com/githurai.primary');
    expect(normalizeSocial('x', '@gps_school').value).toBe('https://x.com/gps_school');
    expect(normalizeSocial('youtube', '@githuraiprimary').value).toBe('https://www.youtube.com/@githuraiprimary');
    expect(normalizeSocial('tiktok', 'gps').value).toBe('https://www.tiktok.com/@gps');
  });

  test('a link on the right site is kept, tidied to https, and may leave off the https://', () => {
    expect(normalizeSocial('facebook', 'http://m.facebook.com/githurai#top').value).toBe('https://m.facebook.com/githurai');
    expect(normalizeSocial('x', 'twitter.com/gps_school').value).toBe('https://twitter.com/gps_school');
    expect(normalizeSocial('facebook', 'https://www.facebook.com/profile.php?id=12345').value).toBe('https://www.facebook.com/profile.php?id=12345');
    expect(normalizeSocial('youtube', 'https://youtu.be/abc123').value).toBe('https://youtu.be/abc123');
  });

  test('empty means "hide it"', () => {
    expect(normalizeSocial('facebook', '').value).toBe('');
    expect(normalizeSocial('facebook', '   ').value).toBe('');
    expect(normalizeSocial('facebook', undefined).value).toBe('');
  });

  test('refuses the wrong site, other kinds of link, and nonsense', () => {
    expect(normalizeSocial('facebook', 'https://instagram.com/x').error).toMatch(/facebook\.com/);
    expect(normalizeSocial('facebook', 'https://facebook.com.evil.example/x').error).toBeDefined(); // look-alike address
    expect(normalizeSocial('facebook', 'javascript:alert(1)').error).toBeDefined();
    expect(normalizeSocial('facebook', 'mailto:a@b.co').error).toBeDefined();
    expect(normalizeSocial('facebook', 'https://user:pass@facebook.com/x').error).toBeDefined();
    expect(normalizeSocial('facebook', 'facebook.com').error).toMatch(/page name/);
    expect(normalizeSocial('instagram', 'my school').error).toBeDefined();
    expect(normalizeSocial('tiktok', 'a'.repeat(61)).error).toBeDefined();
  });

  test('WhatsApp numbers, written the way people write them, all become one form', () => {
    for (const typed of ['0712 345 678', '+254 712 345 678', '254712345678', '712345678', '0712-345-678']) {
      expect(toWhatsAppNumber(typed)).toBe('254712345678');
    }
    expect(toWhatsAppNumber('+1 202 555 0143')).toBe('12025550143');
    expect(toWhatsAppNumber('12345')).toBeNull();
    expect(toWhatsAppNumber('')).toBeNull();
  });
});
