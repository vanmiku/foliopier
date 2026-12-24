// Public identity. Persisted mydash identifiers remain stable for existing installs.
export const BRAND_NAME = 'FolioPier AI';
export const BRAND_SHORT = 'FolioPier';
export const PRIMARY_COMMAND = 'foliopier';
export const REPOSITORY = 'vanmiku/foliopier';
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`;
export const WEBSITE_URL = 'https://foliopier.com';
// Browser chrome colours, the same values as static/ds.css: the content ground (--fp-ground) for the theme-color meta tag, the
// manifest's theme_color and background_color (the launch screen), and the dark ground for the dark theme-color
export const THEME_COLOR = '#FFFFFF';
export const THEME_COLOR_DARK = '#151516';
export const GROUND_COLOR = '#FFFFFF';
// The mark: a tray with one pearl. The drawings are in docs/brand, and tools/brand-assets.py makes the icons in static/ from them.
// Pages show the PNG: at 24–40 px a browser scales it more smoothly than the SVG with its soft shadows. src comes from assetUrl().
export const logoImage = src => `<img class="logo" src="${src}" width="28" height="28" alt="" decoding="sync">`;
