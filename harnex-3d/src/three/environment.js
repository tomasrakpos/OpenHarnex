import {
  BackSide,
  BufferAttribute,
  Color,
  DoubleSide,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  SphereGeometry,
} from 'three';
import { BRAND } from './palette.js';
import { smoothstep } from './utils.js';

/**
 * A procedural photo studio, rendered once into a PMREM cube map.
 *
 * Instead of shipping an HDRI we build one. The flat front faces of the letters
 * only ever "see" a thin band of the environment around the horizon, so the
 * studio is a ring of tall, narrow light bars in the brand colours with dark
 * gaps between them. When the environment rotates (slowly over time, and with
 * the cursor) the bars glide across the liquid metal like light passing over
 * chrome. Bevels catch the overhead softbox and the floor bounce.
 *
 * Direction convention (as seen from the camera, which sits on +z):
 *   azimuth 0 = behind the camera, +90 = right, -90 = left, 180 = behind the letters
 *   elevation > 0 = up
 */
export function createStudioEnvironment(renderer) {
  const studio = new Scene();

  // Dim gradient dome: deep violet at the horizon, near black above, warm below.
  const domeGeo = new SphereGeometry(40, 64, 32);
  const pos = domeGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const zenith = new Color('#04030a');
  const horizon = new Color('#1b1140').multiplyScalar(0.3);
  const nadir = new Color('#2a1208').multiplyScalar(0.7);
  const c = new Color();
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 40;
    if (y >= 0) c.copy(horizon).lerp(zenith, smoothstep(0.0, 0.85, y));
    else c.copy(horizon).lerp(nadir, smoothstep(0.0, 0.7, -y));
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  domeGeo.setAttribute('color', new BufferAttribute(colors, 3));
  studio.add(new Mesh(domeGeo, new MeshBasicMaterial({ vertexColors: true, side: BackSide })));

  const DIST = 12;

  /** Rectangular emitter described by its angular size (degrees) and direction. */
  const emitter = (widthDeg, heightDeg, color, intensity, azimuth, elevation) => {
    const w = 2 * DIST * Math.tan(MathUtils.degToRad(widthDeg) / 2);
    const h = 2 * DIST * Math.tan(MathUtils.degToRad(heightDeg) / 2);
    const mesh = new Mesh(
      new PlaneGeometry(w, h),
      new MeshBasicMaterial({ color: new Color(color).multiplyScalar(intensity), side: DoubleSide }),
    );
    const az = MathUtils.degToRad(azimuth);
    const el = MathUtils.degToRad(elevation);
    mesh.position
      .set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el))
      .multiplyScalar(DIST);
    mesh.lookAt(0, 0, 0);
    studio.add(mesh);
    return mesh;
  };

  const white = new Color('#ffffff');
  const lilac = new Color('#e8deff');

  // Horizon ring of light bars: the main read on the front faces.
  const BAR_H = 46;
  const BAR_EL = 10;
  emitter(1.4, BAR_H, white, 9, 12, BAR_EL); // razor white tube
  emitter(9, BAR_H, BRAND.violet, 3.6, -30, BAR_EL);
  emitter(11, BAR_H, BRAND.orange, 4.2, 42, BAR_EL);
  emitter(5, BAR_H, BRAND.magenta, 3.8, -62, BAR_EL);
  emitter(4, BAR_H, BRAND.cyan, 3, 70, BAR_EL);
  emitter(2.2, BAR_H, lilac, 6, -84, BAR_EL);
  emitter(6, BAR_H, BRAND.amber, 3.2, 98, BAR_EL);
  emitter(3, BAR_H, white, 6.5, -118, BAR_EL);
  emitter(8, BAR_H, BRAND.violet, 3, 128, BAR_EL);
  emitter(1.6, BAR_H, white, 7, 152, BAR_EL);
  emitter(1.6, BAR_H, white, 7, -152, BAR_EL);
  emitter(26, 30, BRAND.indigo, 1.4, 180, 6); // broad glow behind the letters (back faces)

  // Overhead softbox + tubes: lights the top bevels and the upper half of curved parts.
  emitter(70, 40, lilac, 1.7, 0, 78);
  emitter(40, 1.6, white, 5, 0, 52);
  emitter(40, 1.6, BRAND.magenta, 3.5, 0, 36);

  // Floor bounce: warm, so bottom bevels glow like the brand's orange.
  emitter(110, 36, BRAND.orange, 1.0, 0, -66);
  emitter(50, 1.6, BRAND.amber, 3, 0, -34);

  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(studio, 0, 0.1, 100);
  pmrem.dispose();

  studio.traverse((o) => {
    if (o.isMesh) {
      o.geometry.dispose();
      o.material.dispose();
    }
  });

  return target.texture;
}
