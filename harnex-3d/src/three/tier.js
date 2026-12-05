// Picks a rendering budget from the device. `?quality=low|medium|high` overrides.
const TIERS = {
  high:   { name: 'high',   dpr: 2,    particles: 120000, dust: 9000, msaa: 4, bloomScale: 1,    nebulaOctaves: 5 },
  medium: { name: 'medium', dpr: 1.5,  particles: 64000,  dust: 5200, msaa: 2, bloomScale: 0.75, nebulaOctaves: 4 },
  low:    { name: 'low',    dpr: 1,    particles: 26000,  dust: 2600, msaa: 0, bloomScale: 0.5,  nebulaOctaves: 3 },
};

export function detectTier() {
  const params = new URLSearchParams(location.search);
  const forced = params.get('quality');
  if (forced && TIERS[forced]) return { ...TIERS[forced], forced: true };

  const coarse = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;

  let level = coarse ? 'medium' : 'high';
  if (cores <= 4 && mem <= 4) level = coarse ? 'low' : 'medium';
  if (cores <= 2) level = 'low';
  return { ...TIERS[level], forced: false };
}

export function supportsWebGL2() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext(); // free the probe context right away
    return true;
  } catch {
    return false;
  }
}
