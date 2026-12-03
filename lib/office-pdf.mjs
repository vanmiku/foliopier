import fs from 'node:fs/promises';

const HAN = /\p{Script=Han}/u;
// When there are no CJK fonts, LibreOffice may map CJK text to the
// placeholder glyph in one of its Latin fallback fonts.
const LATIN_FALLBACK = /^(?:[A-Z]{6}\+)?(?:DejaVuSans|DejaVuSerif|LiberationSans|LiberationSerif|LiberationMono|LinuxLibertine)/;
const MAX_PDF_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 8;
const checks = new Map();

async function inspect(file) {
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = getDocument({
    data: new Uint8Array(await fs.readFile(file)),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    maxImageSize: 0,
    verbosity: 0,
  });
  try {
    const pdf = await loading.promise;
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n++) {
      const page = await pdf.getPage(n);
      try {
        const text = await page.getTextContent();
        if (!text.items.some(item => item.str && HAN.test(item.str))) continue;

        // LibreOffice may include the Unicode text in the PDF even when the
        // corresponding font has no glyph to paint. Check the draw operations.
        const { fnArray, argsArray } = await page.getOperatorList();
        let missing = 0;
        let visible = 0;
        let latinFont = false;
        const savedFonts = [];
        for (let i = 0; i < fnArray.length; i++) {
          if (fnArray[i] === OPS.setFont) {
            const name = argsArray[i][0];
            latinFont = page.commonObjs.has(name) && LATIN_FALLBACK.test(page.commonObjs.get(name).name);
          }
          if (fnArray[i] === OPS.save) savedFonts.push(latinFont);
          if (fnArray[i] === OPS.restore) latinFont = savedFonts.pop() ?? false;
          if (fnArray[i] !== OPS.showText) continue;
          for (const glyph of argsArray[i][0]) {
            if (!glyph?.unicode || !HAN.test(glyph.unicode)) continue;
            if (glyph.isInFont === false || latinFont) missing++;
            else if (glyph.isInFont === true) visible++;
          }
        }
        if (missing > 0 && visible === 0) return true;
      } finally {
        page.cleanup();
      }
    }
    return false;
  } finally {
    await loading.destroy();
  }
}

// Only reject a preview when its PDF shows evidence of missing characters.
// Keep this optional on installations where the PDF parser cannot run.
export async function missingChineseGlyphs(file) {
  const st = await fs.stat(file).catch(() => null);
  if (!st?.isFile() || st.size > MAX_PDF_BYTES) return false;
  const identity = st.ino ? `${st.dev}:${st.ino}` : file;
  const key = `${identity}:${st.size}:${st.mtimeMs}`;
  if (!checks.has(key)) {
    if (checks.size >= 96) checks.delete(checks.keys().next().value);
    checks.set(key, inspect(file).catch(() => false));
  }
  return checks.get(key);
}
