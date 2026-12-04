// The school's primary colour: any colour an admin picks must leave the site readable, and a bad choice
// is refused with a useful message instead of quietly producing a site nobody can read.
const theme = require('../src/services/theme');

describe('primary colour', () => {
  test('the default green and every suggested colour are readable with the light text used on them', () => {
    expect(theme.contrastRatio(theme.DEFAULT_PRIMARY, theme.PAPER)).toBeGreaterThanOrEqual(theme.MIN_CONTRAST);
    for (const preset of theme.PRESETS) {
      expect(theme.normalizeColor(preset.value).error).toBeUndefined();
      // the gold text used on the darker header/footer shade must stay readable too
      const dark = theme.deriveTheme(preset.value).forestDark;
      expect(theme.contrastRatio('#F2B705', dark)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('colours are accepted in the forms people type them, and stored one way', () => {
    expect(theme.normalizeColor('#1E40AF').value).toBe('#1e40af');
    expect(theme.normalizeColor('1e40af').value).toBe('#1e40af');
    expect(theme.normalizeColor('  #1E40AF ').value).toBe('#1e40af');
    expect(theme.normalizeColor('#014').value).toBe('#001144'); // short form
    expect(theme.normalizeColor('').value).toBe('');            // empty = the default
    expect(theme.normalizeColor(undefined).value).toBe('');
  });

  test('something that is not a colour is refused', () => {
    for (const bad of ['blue', '#12345', '#gggggg', 'rgb(1,2,3)', '#1e40af; background:red', 'url(x)']) {
      expect(theme.normalizeColor(bad).error).toMatch(/#1F4D3A/);
    }
  });

  test('a colour too light for the light text is refused, with a darker suggestion that really works', () => {
    for (const light of ['#FFD54F', '#ffffff', '#a0c4ff', '#00ff00']) {
      const r = theme.normalizeColor(light);
      expect(r.error).toMatch(/too light/);
      const suggested = /(#[0-9A-F]{6})\./.exec(r.error)[1];
      expect(theme.normalizeColor(suggested).error).toBeUndefined();
      expect(theme.contrastRatio(suggested, theme.PAPER)).toBeGreaterThanOrEqual(theme.MIN_CONTRAST);
    }
  });

  test('the theme is worked out from the colour: darker header shade, lighter tint, tinted borders', () => {
    const t = theme.deriveTheme('#1e40af');
    expect(t.forest).toBe('#1e40af');
    expect(theme.contrastRatio(t.forestDark, '#ffffff')).toBeGreaterThan(theme.contrastRatio(t.forest, '#ffffff'));
    expect(theme.contrastRatio(t.forestLight, '#ffffff')).toBeLessThan(theme.contrastRatio(t.forest, '#ffffff'));
    expect(theme.contrastRatio(t.paperLine, '#ffffff')).toBeLessThan(1.5); // still a pale tint, close to white like the original border colour
    expect(theme.deriveTheme('')).toBeNull();
    expect(theme.themeCss('')).toMatch(/default theme/);
    expect(theme.themeCss('#1e40af')).toBe(':root{--forest:#1e40af;--forest-dark:#142a72;--forest-light:#4b66bf;--paper-line:#dbe0f2;}\n');
  });
});
