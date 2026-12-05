/**
 * Bakes the outlines of the glyphs we extrude in 3D ("HARNEX") from Syne
 * ExtraBold into the typeface.js JSON layout that `THREE.Font` understands.
 *
 *   npm run bake:glyphs
 *
 * Why bake instead of loading a font at runtime?
 *  - the page ships ~3 KB of outlines instead of a font file + a font parser,
 *  - the first frame never waits for a network round trip,
 *  - kerning pairs for the word are baked too (Syne defines none for HARNEX, so
 *    letters.js lays the word out with plain advances plus its TRACKING constant).
 *
 * Source font: Syne ExtraBold (SIL Open Font License 1.1, Bonjour Monde),
 * installed through `@fontsource/syne`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontFile = path.join(root, 'node_modules/@fontsource/syne/files/syne-latin-800-normal.woff');
const outFile = path.join(root, 'src/three/glyphs.json');
const WORD = 'HARNEX';

const raw = fs.readFileSync(fontFile);
const font = opentype.parse(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
const upm = font.unitsPerEm;

const glyphs = {};
for (const ch of new Set(WORD)) {
  const g = font.charToGlyph(ch);
  if (!g || g.index === 0) throw new Error(`Glyph "${ch}" missing in ${fontFile}`);
  let o = '';
  for (const c of g.path.commands) {
    // typeface.js: m = move, l = line, q = quadratic, b = cubic. Coordinates stay in font units.
    switch (c.type) {
      case 'M': o += `m ${c.x} ${c.y} `; break;
      case 'L': o += `l ${c.x} ${c.y} `; break;
      case 'Q': o += `q ${c.x} ${c.y} ${c.x1} ${c.y1} `; break;
      case 'C': o += `b ${c.x} ${c.y} ${c.x1} ${c.y1} ${c.x2} ${c.y2} `; break;
      case 'Z': break;
      default: throw new Error(`Unexpected path command ${c.type}`);
    }
  }
  glyphs[ch] = { ha: g.advanceWidth, x_min: g.xMin, x_max: g.xMax, o: o.trim() };
}

const kerning = {};
for (let i = 0; i < WORD.length - 1; i++) {
  const pair = WORD[i] + WORD[i + 1];
  const k = font.getKerningValue(font.charToGlyph(WORD[i]), font.charToGlyph(WORD[i + 1]));
  if (k) kerning[pair] = k;
}

// Cap height straight from the OS/2 table (falls back to the H glyph).
const capHeight = font.tables.os2?.sCapHeight || glyphs.H && font.charToGlyph('H').yMax;

const out = {
  familyName: 'Syne ExtraBold',
  resolution: upm,
  capHeight,
  ascender: font.ascender,
  descender: font.descender,
  underlineThickness: font.tables.post?.underlineThickness ?? 0,
  boundingBox: {
    xMin: font.tables.head.xMin,
    xMax: font.tables.head.xMax,
    yMin: font.tables.head.yMin,
    yMax: font.tables.head.yMax,
  },
  kerning,
  glyphs,
};

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(out));
console.log(`baked ${Object.keys(glyphs).join('')} -> ${path.relative(root, outFile)} (${fs.statSync(outFile).size} bytes), upm=${upm}, capHeight=${capHeight}`);
console.log('kerning:', kerning);
for (const [ch, g] of Object.entries(glyphs)) console.log(ch, 'ha', g.ha, 'x', g.x_min, g.x_max, 'cmds', g.o.split(/[mlqb] /).length - 1);
