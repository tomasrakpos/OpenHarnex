import { BufferAttribute, Color, Group, Mesh, Vector3 } from 'three';
import { Font } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import glyphData from './glyphs.json';
import { createGlyphMaterial } from './glyph-material.js';
import { clamp } from './utils.js';

export const WORD = 'HARNEX';

/** Extrusion recipe (units: 1 = font em; cap height is 0.65). */
const EXTRUDE = {
  size: 1,
  depth: 0.4,
  curveSegments: 18,
  bevelEnabled: true,
  bevelThickness: 0.045,
  bevelSize: 0.032,
  bevelOffset: 0,
  bevelSegments: 7,
};
const TRACKING = 0.05;

// Tint of the metal along the word (reflections are multiplied by this).
const TINT = [
  new Color('#e6deff'),
  new Color('#fbe6f6'),
  new Color('#ffeedd'),
];
const tintAt = (t, out) => {
  const x = clamp(t) * (TINT.length - 1);
  const i = Math.min(Math.floor(x), TINT.length - 2);
  return out.copy(TINT[i]).lerp(TINT[i + 1], x - i);
};

/**
 * `toCreasedNormals` averages cap vertices with the first bevel ring, tilting the
 * "flat" caps by a few degrees. On a mirror-like metal that is a visible smear
 * (worst on the long thin cap triangles of the R). Caps are planar by definition,
 * so lock their normals to exactly +/-z.
 */
function lockCapNormals(geometry) {
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const n = new Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    n.subVectors(c, b).cross(a.sub(b)).normalize();
    if (Math.abs(n.z) > 0.9995) {
      const z = Math.sign(n.z);
      for (let k = 0; k < 3; k++) nor.setXYZ(i + k, 0, 0, z);
    }
  }
  nor.needsUpdate = true;
}

/**
 * Builds one extruded mesh per letter. Each geometry is centred on its own
 * origin so letters can rotate/scale around their middle; `home` holds the
 * position of that origin inside the assembled wordmark.
 */
export function createLetters(sharedUniforms) {
  const font = new Font(glyphData);
  const scale = EXTRUDE.size / glyphData.resolution;
  const group = new Group();
  const letters = [];
  const tmp = new Color();

  let pen = 0;
  for (let i = 0; i < WORD.length; i++) {
    const ch = WORD[i];
    const glyph = glyphData.glyphs[ch];

    // TextGeometry reads the font from its parameter object; without it, it silently builds a default box.
    const geometry = new TextGeometry(ch, { font, ...EXTRUDE });
    toCreasedNormals(geometry, 0.62);
    lockCapNormals(geometry);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox.clone();
    const center = box.getCenter(new Vector3());
    geometry.translate(-center.x, -center.y, -center.z);

    // vertex colours: a continuous gradient across the whole word
    const width = box.max.x - box.min.x;
    const pos = geometry.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    for (let v = 0; v < pos.count; v++) {
      const t = (i + clamp(pos.getX(v) / width + 0.5)) / WORD.length;
      tintAt(t, tmp);
      colors[v * 3] = tmp.r;
      colors[v * 3 + 1] = tmp.g;
      colors[v * 3 + 2] = tmp.b;
    }
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const material = createGlyphMaterial(sharedUniforms, i * 0.37);
    const mesh = new Mesh(geometry, material);
    mesh.name = `letter-${ch}`;
    mesh.userData.index = i;
    group.add(mesh);

    letters.push({
      index: i,
      char: ch,
      mesh,
      material,
      geometry,
      width,
      height: box.max.y - box.min.y,
      depth: box.max.z - box.min.z,
      advance: glyph.ha * scale,
      // x of the glyph's centre when the pen starts at 0 (y is re-centred below)
      penX: pen + center.x,
      left: pen + box.min.x,
      right: pen + box.max.x,
    });
    pen += glyph.ha * scale + TRACKING;
  }

  const rowOf = (from, to) => {
    const slice = letters.slice(from, to);
    const mid = (slice[0].left + slice[slice.length - 1].right) / 2;
    return slice.map((l) => l.penX - mid);
  };

  /** Home positions for the assembled wordmark. `stacked` = two rows (portrait screens). */
  const layout = (stacked) => {
    const homes = [];
    if (!stacked) {
      rowOf(0, letters.length).forEach((x) => homes.push(new Vector3(x, 0, 0)));
    } else {
      const gap = 0.62;
      rowOf(0, 3).forEach((x) => homes.push(new Vector3(x, gap, 0)));
      rowOf(3, 6).forEach((x) => homes.push(new Vector3(x, -gap, 0)));
    }
    return homes;
  };

  const rowWidth = letters[letters.length - 1].right - letters[0].left;
  const stackWidth = Math.max(
    letters[2].right - letters[0].left,
    letters[5].right - letters[3].left,
  );

  return { group, letters, layout, rowWidth, stackWidth, capHeight: glyphData.capHeight * scale };
}

