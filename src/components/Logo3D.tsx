'use client';

import React, { useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment } from '@react-three/drei/core/Environment';
import { Lightformer } from '@react-three/drei/core/Lightformer';
import { OrbitControls } from '@react-three/drei/core/OrbitControls';
import { useFBO } from '@react-three/drei/core/Fbo';
import { EffectComposer, Bloom } from '@react-three/postprocessing';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import * as THREE from 'three';

export interface Logo3DProps {
  /** Enable default continuous rotation (default: true) */
  autoRotate?: boolean;
  /** Speed of continuous rotation (default: 9) */
  autoRotateSpeed?: number;
  /** Intensity of the gentle glow / bloom effect (default: 0.85) */
  glowIntensity?: number;
  /** Internal frosted-glass blur (0.04 = crystal clear, 0.245 = balanced frosted glass) */
  frostiness?: number;
  /** 3D thickness multiplier (default: 1.28) */
  thickness?: number;
  /** Optional scene background color for seamless HDR Bloom compositing */
  backgroundColor?: string;
  /** Allow scroll/pinch zoom (default: false for embedded auth hero) */
  enableZoom?: boolean;
  /** Full-bleed viewport mode for SmokeLogin: positions the 3D logo responsively with zero bounding box or circular mask */
  fullBleedAuthLayout?: boolean;
  /** Smoothly surges 3D glass emissive + HDR bloom until the entire scene washes out into radiant white */
  glowSurge?: boolean;
  /** Pauses the WebGL render loop (e.g. once an opaque cover hides the canvas) */
  paused?: boolean;
  /**
   * Scale of the sculpture inside the canvas (default: 1). Use < 1 when the
   * canvas is larger than the desired icon size so the bloom/glow has room to
   * spread around the sculpture instead of being cut at the canvas edge.
   */
  sculptureScale?: number;
  className?: string;
}

interface CornerPoint {
  x: number;
  y: number;
  r: number;
}

// Balanced, solid 3D glass pillar dimensions
const WING_DEPTH = 0.27;
const WING_BEVEL_THICKNESS = 0.055;
const WING_BEVEL_SIZE = 0.032;
// Flat glass faces sit at +/- WING_FRONT_Z = +/- 0.190 (total depth = 0.380 before thickness multiplier)
const WING_FRONT_Z = WING_DEPTH / 2 + WING_BEVEL_THICKNESS;

/**
 * Builds a smooth THREE.Shape from polygon vertices with circular corner fillets.
 */
function createRoundedPolygonShape(pts: CornerPoint[]): THREE.Shape {
  const shape = new THREE.Shape();
  const n = pts.length;

  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const v1 = new THREE.Vector2(prev.x - curr.x, prev.y - curr.y);
    const v2 = new THREE.Vector2(next.x - curr.x, next.y - curr.y);
    const len1 = v1.length();
    const len2 = v2.length();
    v1.normalize();
    v2.normalize();

    const dot = THREE.MathUtils.clamp(v1.dot(v2), -0.9995, 0.9995);
    const angle = Math.acos(dot);
    const halfAngle = angle / 2;
    const tanHalf = Math.tan(halfAngle);

    const maxTangentDist = Math.min(len1 * 0.46, len2 * 0.46);
    const desiredDist = curr.r / Math.max(tanHalf, 1e-4);
    const tangentDist = Math.min(desiredDist, maxTangentDist);
    const effRadius = tangentDist * tanHalf;

    const pStart = new THREE.Vector2(
      curr.x + v1.x * tangentDist,
      curr.y + v1.y * tangentDist
    );
    const pEnd = new THREE.Vector2(
      curr.x + v2.x * tangentDist,
      curr.y + v2.y * tangentDist
    );

    if (i === 0) {
      shape.moveTo(pStart.x, pStart.y);
    } else {
      shape.lineTo(pStart.x, pStart.y);
    }

    if (effRadius > 1e-4) {
      const bisector = new THREE.Vector2(v1.x + v2.x, v1.y + v2.y).normalize();
      const centerDist = effRadius / Math.max(Math.sin(halfAngle), 1e-4);
      const center = new THREE.Vector2(
        curr.x + bisector.x * centerDist,
        curr.y + bisector.y * centerDist
      );

      const startAngle = Math.atan2(pStart.y - center.y, pStart.x - center.x);
      const endAngle = Math.atan2(pEnd.y - center.y, pEnd.x - center.x);
      const cross = v1.x * v2.y - v1.y * v2.x;
      const clockwise = cross > 0;

      shape.absarc(
        center.x,
        center.y,
        effRadius,
        startAngle,
        endAngle,
        clockwise
      );
    } else {
      shape.lineTo(curr.x, curr.y);
    }
  }

  shape.closePath();
  return shape;
}

// Pixel-verified analytical curves of the H middle bar
function ribbonTopY(x: number): number {
  if (x < -0.14) {
    const t = THREE.MathUtils.clamp((x - -0.97) / 0.83, 0, 1);
    return 0.295 - 0.645 * Math.pow(1 - t, 1.9);
  }
  return 0.295;
}

function ribbonBotY(x: number): number {
  if (x < -0.34) {
    const t = THREE.MathUtils.clamp((x - -0.97) / 0.63, 0, 1);
    return -0.172 - 0.24 * Math.pow(1 - t, 2.3);
  }
  if (x <= 0.22) {
    return -0.172;
  }
  const t = THREE.MathUtils.clamp((x - 0.22) / 0.75, 0, 1);
  return -0.172 + 0.365 * Math.pow(t, 2.12);
}

/**
 * Exact color transition of the H middle bar:
 * Deep violet on Left Wing -> luminous orchid-magenta across center gap -> pure warm orange on Right Wing
 */
function sampleRibbonColor(gx: number, sy: number): THREE.Color {
  const stops = [
    { t: 0.0, c: new THREE.Color('#7a24f7') },
    { t: 0.24, c: new THREE.Color('#9f3dfa') },
    { t: 0.45, c: new THREE.Color('#d94690') },
    { t: 0.63, c: new THREE.Color('#fa5e19') },
    { t: 1.0, c: new THREE.Color('#ff7614') },
  ];

  const out = new THREE.Color();
  for (let k = 0; k < stops.length - 1; k++) {
    if (gx <= stops[k + 1].t || k === stops.length - 2) {
      const localT = THREE.MathUtils.smoothstep(
        gx,
        stops[k].t,
        stops[k + 1].t
      );
      out.lerpColors(stops[k].c, stops[k + 1].c, localT);
      break;
    }
  }

  const verticalPolish = THREE.MathUtils.lerp(0.93, 1.06, (sy + 1) * 0.5);
  out.multiplyScalar(verticalPolish);
  return out;
}

function createSleekGlassRibbonGeometry(): THREE.BufferGeometry {
  const uSteps = 176;
  const vSteps = 52;

  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const xSpan = 0.968;

  function crossSectionProfile(v: number): { sy: number; sz: number } {
    const theta = (v % 1) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const sy =
      (Math.sign(sinT) *
        (Math.pow(Math.abs(sinT) + 0.002, 0.24) - Math.pow(0.002, 0.24))) /
      (1 - Math.pow(0.002, 0.24));
    const sz =
      (Math.sign(cosT) *
        (Math.pow(Math.abs(cosT) + 0.002, 0.2) - Math.pow(0.002, 0.2))) /
      (1 - Math.pow(0.002, 0.2));
    return { sy, sz };
  }

  for (let i = 0; i <= uSteps; i++) {
    const u = i / uSteps;
    const uMapped = 0.5 - 0.5 * Math.cos(u * Math.PI);
    const x = -xSpan + uMapped * (2 * xSpan);
    const absX = Math.abs(x);

    const yTop = ribbonTopY(x);
    const yBot = ribbonBotY(x);
    const yMid = 0.5 * (yTop + yBot);
    const halfH = Math.max(0.032, 0.5 * (yTop - yBot));

    const endTuck = 1 - THREE.MathUtils.smoothstep(absX, 0.938, xSpan);
    const baseZ = THREE.MathUtils.lerp(
      WING_FRONT_Z - 0.012,
      WING_FRONT_Z + 0.022,
      endTuck
    );

    const rightUpperFlush = THREE.MathUtils.smoothstep(x, 0.34, 0.64);
    const gx = THREE.MathUtils.clamp((x + xSpan) / (2 * xSpan), 0, 1);

    for (let j = 0; j <= vSteps; j++) {
      const v = j / vSteps;
      const { sy, sz } = crossSectionProfile(v);

      const py = yMid + sy * halfH;
      const topMerge =
        rightUpperFlush * THREE.MathUtils.smoothstep(sy, -0.05, 0.76);
      const flushZ = THREE.MathUtils.lerp(
        WING_FRONT_Z - 0.012,
        WING_FRONT_Z + 0.002,
        endTuck
      );
      const localZ = THREE.MathUtils.lerp(baseZ, flushZ, topMerge);

      const pz = sz * localZ;

      positions.push(x, py, pz);
      uvs.push(gx, (sy + 1) * 0.5);

      const c = sampleRibbonColor(gx, sy);
      colors.push(c.r, c.g, c.b);
    }
  }

  const ringVerts = vSteps + 1;
  for (let i = 0; i < uSteps; i++) {
    for (let j = 0; j < vSteps; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const leftCenterIdx = positions.length / 3;
  const cLeft = sampleRibbonColor(0, 0);
  positions.push(-xSpan, 0.5 * (ribbonTopY(-xSpan) + ribbonBotY(-xSpan)), 0);
  colors.push(cLeft.r, cLeft.g, cLeft.b);
  uvs.push(0, 0.5);
  for (let j = 0; j < vSteps; j++) {
    indices.push(leftCenterIdx, j + 1, j);
  }

  const rightCenterIdx = positions.length / 3;
  const rightRingOffset = uSteps * ringVerts;
  const cRight = sampleRibbonColor(1, 0);
  positions.push(xSpan, 0.5 * (ribbonTopY(xSpan) + ribbonBotY(xSpan)), 0);
  colors.push(cRight.r, cRight.g, cRight.b);
  uvs.push(1, 0.5);
  for (let j = 0; j < vSteps; j++) {
    indices.push(rightCenterIdx, rightRingOffset + j, rightRingOffset + j + 1);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(positions, 3)
  );
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

function createGlassWingGeometry(
  pts: CornerPoint[],
  side: 'left' | 'right'
): THREE.ExtrudeGeometry {
  const shape = createRoundedPolygonShape(pts);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: WING_DEPTH,
    bevelEnabled: true,
    bevelThickness: WING_BEVEL_THICKNESS,
    bevelSize: WING_BEVEL_SIZE,
    bevelSegments: 16,
    curveSegments: 32,
  });
  geom.translate(0, 0, -WING_DEPTH / 2);
  geom.computeVertexNormals();

  const pos = geom.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const col = new THREE.Color();

  const cPurpleTop = new THREE.Color('#9236ff');
  const cPurpleDeep = new THREE.Color('#5811d4');
  const cOrangeTop = new THREE.Color('#ffa222');
  const cOrangeDeep = new THREE.Color('#f85a0a');

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);

    if (side === 'left') {
      const t =
        THREE.MathUtils.clamp((x + 1.0) / 0.65, 0, 1) * 0.65 +
        THREE.MathUtils.clamp(-y * 0.35, 0, 0.35);
      col.lerpColors(cPurpleTop, cPurpleDeep, t);
    } else {
      const t =
        THREE.MathUtils.clamp((x - 0.3) / 0.7, 0, 1) * 0.55 +
        THREE.MathUtils.clamp((0.6 - y) * 0.4, 0, 0.45);
      col.lerpColors(cOrangeTop, cOrangeDeep, t);
    }

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geom;
}

interface GlassUniforms {
  uRefractionMap: { value: THREE.Texture | null };
  uResolution: { value: THREE.Vector2 };
  uFrostiness: { value: number };
  uSurge: { value: number };
}

function createRefractiveFrostedGlassMaterial(
  uniforms: GlassUniforms,
  tintStrength: number
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.08,
    metalness: 0.03,
    clearcoat: 1.0,
    clearcoatRoughness: 0.018,
    reflectivity: 1.0,
    ior: 1.54,
    envMapIntensity: 3.1,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRefractionMap = uniforms.uRefractionMap;
    shader.uniforms.uResolution = uniforms.uResolution;
    shader.uniforms.uFrostiness = uniforms.uFrostiness;
    shader.uniforms.uSurge = uniforms.uSurge;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vWorldPosGlass;
         varying vec3 vWorldNormGlass;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vec4 wpGlass = modelMatrix * vec4(transformed, 1.0);
         vWorldPosGlass = wpGlass.xyz;
         vWorldNormGlass = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform sampler2D uRefractionMap;
         uniform vec2 uResolution;
         uniform float uFrostiness;
         uniform float uSurge;
         varying vec3 vWorldPosGlass;
         varying vec3 vWorldNormGlass;

         vec3 sampleFrostedBuffer(vec2 uv, float blurRadius, float lod) {
           vec2 o1 = vec2(blurRadius, 0.0);
           vec2 o2 = vec2(0.0, blurRadius);
           vec2 o3 = vec2(blurRadius * 0.7071, blurRadius * 0.7071);
           vec2 o4 = vec2(-blurRadius * 0.7071, blurRadius * 0.7071);

           vec3 sum = textureLod(uRefractionMap, uv, lod).rgb * 0.24;
           sum += textureLod(uRefractionMap, uv + o1, lod).rgb * 0.11;
           sum += textureLod(uRefractionMap, uv - o1, lod).rgb * 0.11;
           sum += textureLod(uRefractionMap, uv + o2, lod).rgb * 0.11;
           sum += textureLod(uRefractionMap, uv - o2, lod).rgb * 0.11;
           sum += textureLod(uRefractionMap, uv + o3, lod).rgb * 0.08;
           sum += textureLod(uRefractionMap, uv - o3, lod).rgb * 0.08;
           sum += textureLod(uRefractionMap, uv + o4, lod).rgb * 0.08;
           sum += textureLod(uRefractionMap, uv - o4, lod).rgb * 0.08;
           return sum;
         }`
      )
      .replace(
        '#include <dithering_fragment>',
        `
         vec3 viewDirW = normalize(cameraPosition - vWorldPosGlass);
         vec3 rawNorm = length(vWorldNormGlass) > 1e-4 ? vWorldNormGlass : vec3(0.0, 0.0, 1.0);
         vec3 normW = normalize(rawNorm);
         float ndv = clamp( abs(dot(normW, viewDirW)), 0.0, 1.0 );

         float fresnel = pow(1.0 - ndv, 2.9);
         vec3 reflDir = reflect(-viewDirW, normW);
         float windowSheen = pow(max(0.0, dot(reflDir, normalize(vec3(-0.38, 0.58, 0.72)))), 28.0) * 0.52
                           + pow(max(0.0, dot(reflDir, normalize(vec3(0.42, 0.50, -0.75)))), 28.0) * 0.45;

         vec2 screenUV = gl_FragCoord.xy / max(uResolution, vec2(1.0));
         vec3 refrVec = refract(-viewDirW, normW, 1.0 / 1.48);
         vec2 refrOffset = refrVec.xy * 0.085;

         float blurR = uFrostiness * 0.030;
         float mipLod = uFrostiness * 5.0;

         vec3 behindR = sampleFrostedBuffer(clamp(screenUV + refrOffset * 0.92, 0.002, 0.998), blurR, mipLod);
         vec3 behindG = sampleFrostedBuffer(clamp(screenUV + refrOffset * 1.00, 0.002, 0.998), blurR, mipLod);
         vec3 behindB = sampleFrostedBuffer(clamp(screenUV + refrOffset * 1.08, 0.002, 0.998), blurR, mipLod);
         vec3 refractedScene = vec3(behindR.r, behindG.g, behindB.b);

         vec3 glassTint = mix(diffuseColor.rgb, vec3(1.0), 0.36);
         vec3 transmitted = refractedScene * glassTint * 1.32 + refractedScene * 0.36;
         vec3 frostedBody = diffuseColor.rgb * (${tintStrength.toFixed(2)} + 0.14 * uFrostiness);

         vec3 rimGlow = mix(diffuseColor.rgb, vec3(1.0), 0.62) * fresnel * 0.68;
         vec3 specSweep = vec3(1.0, 0.98, 1.0) * windowSheen;

         float surgeHdr = uSurge * uSurge * 28.0 + uSurge * 2.8;
         vec3 surgeTint = mix(vec3(0.95, 0.90, 1.0), vec3(1.0, 1.0, 1.0), uSurge);

         gl_FragColor.rgb = gl_FragColor.rgb * (0.62 + 0.58 * fresnel)
                          + transmitted * (0.85 - 0.32 * fresnel)
                          + frostedBody
                          + rimGlow
                          + specSweep
                          + surgeTint * surgeHdr * (0.72 + 0.68 * fresnel);

         #include <dithering_fragment>`
      );
  };

  return mat;
}

function createInnerGlassCoreMaterial(
  opacity: number,
  side: THREE.Side
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side,
    uniforms: {
      uOpacity: { value: opacity },
    },
    vertexShader: `
      attribute vec3 color;
      varying vec3 vColor;
      varying vec3 vWPos;
      varying vec3 vWNorm;
      void main() {
        vColor = color;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWPos = wp.xyz;
        vWNorm = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      varying vec3 vColor;
      varying vec3 vWPos;
      varying vec3 vWNorm;
      void main() {
        vec3 v = normalize(cameraPosition - vWPos);
        float ndv = abs(dot(normalize(vWNorm), v));
        float edge = pow(1.0 - ndv, 1.7);
        vec3 rimCol = mix(vColor, vec3(1.0), 0.38) * 1.45;
        vec3 col = mix(vColor * 0.72, rimCol, edge * 0.85);
        float alpha = uOpacity * (0.42 + 0.58 * edge);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

const GlassLogoSculpture: React.FC<{
  thickness: number;
  frostiness: number;
  glowSurge?: boolean;
  backgroundColor?: string;
}> = ({ thickness, frostiness, glowSurge = false, backgroundColor }) => {
  const rootRef = useRef<THREE.Group>(null);
  const outerGlassGroupRef = useRef<THREE.Group>(null);
  const innerRefractionGroupRef = useRef<THREE.Group>(null);
  const surgeLightRef = useRef<THREE.PointLight>(null);
  const surgeRef = useRef(0);
  const baseBg = useMemo(
    () => (backgroundColor ? new THREE.Color(backgroundColor) : null),
    [backgroundColor]
  );
  const whiteBg = useMemo(() => new THREE.Color('#ffffff'), []);

  const sharedRefractionFbo = useFBO(512, 512, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    samples: 0,
    stencilBuffer: false,
  });

  const glassUniforms = useMemo<GlassUniforms>(
    () => ({
      uRefractionMap: { value: null },
      uResolution: { value: new THREE.Vector2(800, 600) },
      uFrostiness: { value: frostiness },
      uSurge: { value: 0 },
    }),
    []
  );

  const {
    leftGeo,
    rightGeo,
    ribbonGeo,
    leftGlassMat,
    rightGlassMat,
    ribbonGlassMat,
    pillarInnerMat,
    ribbonInnerMat,
  } = useMemo(() => {
    const leftPts: CornerPoint[] = [
      { x: -0.968, y: 0.95, r: 0.038 },
      { x: -0.968, y: -0.96, r: 0.038 },
      { x: -0.39, y: -0.62, r: 0.105 },
      { x: -0.39, y: 0.62, r: 0.105 },
    ];
    const rightPts: CornerPoint[] = [
      { x: 0.33, y: 0.59, r: 0.105 },
      { x: 0.33, y: -0.98, r: 0.038 },
      { x: 0.968, y: -0.56, r: 0.105 },
      { x: 0.968, y: 0.99, r: 0.038 },
    ];

    const leftGeo = createGlassWingGeometry(leftPts, 'left');
    const rightGeo = createGlassWingGeometry(rightPts, 'right');
    const ribbonGeo = createSleekGlassRibbonGeometry();

    return {
      leftGeo,
      rightGeo,
      ribbonGeo,
      leftGlassMat: createRefractiveFrostedGlassMaterial(glassUniforms, 0.2),
      rightGlassMat: createRefractiveFrostedGlassMaterial(glassUniforms, 0.2),
      ribbonGlassMat: createRefractiveFrostedGlassMaterial(glassUniforms, 0.22),
      pillarInnerMat: createInnerGlassCoreMaterial(0.78, THREE.DoubleSide),
      ribbonInnerMat: createInnerGlassCoreMaterial(0.58, THREE.BackSide),
    };
  }, [glassUniforms]);

  useFrame((state, delta) => {
    const dt = Math.min(0.05, delta);
    if (glowSurge) {
      surgeRef.current = Math.min(1, surgeRef.current + dt / 1.2);
    } else if (surgeRef.current > 0) {
      surgeRef.current = Math.max(0, surgeRef.current - dt * 2.2);
    }
    const s = surgeRef.current;
    const smoothSurge = s * s * (3 - 2 * s);
    glassUniforms.uSurge.value = smoothSurge;

    if (surgeLightRef.current) {
      surgeLightRef.current.intensity = smoothSurge * smoothSurge * 42;
    }

    if (baseBg && state.scene.background instanceof THREE.Color) {
      const whiteWash = Math.pow(Math.max(0, (s - 0.34) / 0.66), 1.9);
      state.scene.background.lerpColors(baseBg, whiteBg, whiteWash);
    }

    const t = state.clock.getElapsedTime();
    if (rootRef.current) {
      rootRef.current.position.y = Math.sin(t * 1.7) * 0.03;
    }

    const dpr = state.gl.getPixelRatio();
    glassUniforms.uResolution.value.set(
      state.size.width * dpr,
      state.size.height * dpr
    );
    glassUniforms.uFrostiness.value = frostiness;
    glassUniforms.uRefractionMap.value = sharedRefractionFbo.texture;

    if (!outerGlassGroupRef.current || !innerRefractionGroupRef.current) return;

    outerGlassGroupRef.current.visible = false;
    innerRefractionGroupRef.current.visible = true;

    const oldTone = state.gl.toneMapping;
    state.gl.toneMapping = THREE.NoToneMapping;
    state.gl.setRenderTarget(sharedRefractionFbo);
    state.gl.clear();
    state.gl.render(state.scene, state.camera);
    state.gl.setRenderTarget(null);
    state.gl.toneMapping = oldTone;

    innerRefractionGroupRef.current.visible = false;
    outerGlassGroupRef.current.visible = true;
  });

  return (
    <group ref={rootRef} scale={[1.1, 1.1, 1.1 * thickness]}>
      <pointLight
        ref={surgeLightRef}
        position={[0, 0, 1.6]}
        color="#ffffff"
        intensity={0}
        distance={22}
      />
      <group ref={innerRefractionGroupRef} visible={false}>
        <mesh geometry={leftGeo} material={pillarInnerMat} />
        <mesh geometry={rightGeo} material={pillarInnerMat} />
        <mesh geometry={ribbonGeo} material={ribbonInnerMat} />
      </group>

      <group ref={outerGlassGroupRef}>
        <mesh geometry={leftGeo} material={leftGlassMat} />
        <mesh geometry={rightGeo} material={rightGlassMat} />
        <mesh geometry={ribbonGeo} material={ribbonGlassMat} />
      </group>
    </group>
  );
};

const FullBleedAuthCameraRig: React.FC<{
  active: boolean;
  enableZoom: boolean;
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
}> = ({ active, enableZoom, controlsRef }) => {
  const { camera, size } = useThree();

  React.useLayoutEffect(() => {
    if (!(camera instanceof THREE.PerspectiveCamera)) return;
    if (!active) {
      camera.clearViewOffset();
      camera.updateProjectionMatrix();
      return;
    }

    const W = Math.max(1, size.width);
    const H = Math.max(1, size.height);
    const isDesktop = W >= 1024;

    const cx = isDesktop ? W * 0.285 : W * 0.5;
    const cy = isDesktop ? H * 0.5 : H * 0.285;
    const targetPx = isDesktop
      ? Math.min(W * 0.33, H * 0.56, 520)
      : Math.min(W * 0.62, H * 0.32, 300);

    const halfTan = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const dist = (2.2 * H) / (2 * halfTan * Math.max(120, targetPx));

    camera.setViewOffset(W, H, W / 2 - cx, H / 2 - cy, W, H);
    camera.updateProjectionMatrix();

    if (camera.position.lengthSq() < 1e-4) {
      camera.position.set(-1.2, 0.34, 4.65);
    }
    camera.position.setLength(dist);

    const controls = controlsRef.current;
    if (controls) {
      controls.minDistance = enableZoom ? dist * 0.65 : dist;
      controls.maxDistance = enableZoom ? dist * 1.45 : dist;
      controls.target.set(0, 0, 0);
      controls.update();
    }
  }, [active, enableZoom, camera, size.width, size.height, controlsRef]);

  return null;
};

export const Logo3D: React.FC<Logo3DProps> = ({
  autoRotate = true,
  autoRotateSpeed = 9,
  glowIntensity = 0.85,
  frostiness = 0.245,
  thickness = 1.28,
  backgroundColor,
  enableZoom = false,
  fullBleedAuthLayout = false,
  glowSurge = false,
  paused = false,
  sculptureScale = 1,
  className = '',
}) => {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const effectiveBloomIntensity = glowSurge ? Math.max(glowIntensity, 3.8) : glowIntensity;

  return (
    <div className={`relative h-full w-full select-none ${className}`}>
      <Canvas
        dpr={[1, 2]}
        frameloop={paused ? 'never' : 'always'}
        camera={{ position: [-1.2, 0.34, 4.65], fov: 36 }}
        gl={{ antialias: true, alpha: !backgroundColor, powerPreference: 'high-performance' }}
        style={fullBleedAuthLayout ? { touchAction: 'pan-y' } : undefined}
        className="h-full w-full cursor-grab active:cursor-grabbing"
      >
        {backgroundColor ? <color attach="background" args={[backgroundColor]} /> : null}

        <Environment resolution={128} frames={1}>
          <group rotation={[-0.18, 0.14, 0]}>
            <Lightformer
              form="rect"
              intensity={5.0}
              position={[0, 5.0, 2.8]}
              rotation={[Math.PI / 2.3, 0, 0]}
              scale={[11, 2.2, 1]}
            />
            <Lightformer
              form="rect"
              intensity={4.4}
              position={[-2.2, 2.0, 4.6]}
              rotation={[0, Math.PI / 7, 0.26]}
              scale={[1.1, 9.0, 1]}
            />
            <Lightformer
              form="rect"
              intensity={4.2}
              position={[2.4, -1.0, 4.5]}
              rotation={[0, -Math.PI / 7, -0.24]}
              scale={[1.0, 8.5, 1]}
            />
            <Lightformer
              form="rect"
              intensity={4.2}
              position={[0, 4.2, -4.6]}
              rotation={[Math.PI / 3, 0, 0]}
              scale={[10, 2.0, 1]}
            />
            <Lightformer
              form="rect"
              color="#bc7aff"
              intensity={4.8}
              position={[-5.5, 0.5, -1.0]}
              rotation={[0, Math.PI / 2, 0]}
              scale={[4, 7, 1]}
            />
            <Lightformer
              form="rect"
              color="#ff8f2e"
              intensity={4.8}
              position={[5.5, -0.3, -1.0]}
              rotation={[0, -Math.PI / 2, 0]}
              scale={[4, 7, 1]}
            />
          </group>
        </Environment>

        <ambientLight intensity={0.35} />
        <directionalLight position={[2.6, 3.8, 4.8]} intensity={2.0} />
        <directionalLight position={[-2.6, 2.8, -4.8]} intensity={1.7} />
        <pointLight
          position={[-3.2, 0.4, 1.6]}
          color="#b873ff"
          intensity={2.3}
          distance={9}
        />
        <pointLight
          position={[3.2, -0.2, 1.6]}
          color="#ff9436"
          intensity={2.3}
          distance={9}
        />

        <group scale={sculptureScale}>
          <GlassLogoSculpture
            thickness={thickness}
            frostiness={frostiness}
            glowSurge={glowSurge}
            backgroundColor={backgroundColor}
          />
        </group>

        <OrbitControls
          ref={controlsRef}
          enablePan={false}
          enableZoom={enableZoom}
          minDistance={2.6}
          maxDistance={6.8}
          enableDamping
          dampingFactor={0.055}
          autoRotate={autoRotate}
          autoRotateSpeed={glowSurge ? Math.max(autoRotateSpeed, 18) : autoRotateSpeed}
        />

        <FullBleedAuthCameraRig
          active={fullBleedAuthLayout}
          enableZoom={enableZoom}
          controlsRef={controlsRef}
        />

        {effectiveBloomIntensity > 0.01 && (
          <EffectComposer multisampling={0}>
            <Bloom
              mipmapBlur
              intensity={effectiveBloomIntensity}
              luminanceThreshold={glowSurge ? 0.04 : 0.28}
              luminanceSmoothing={0.85}
              radius={glowSurge ? 0.92 : 0.78}
            />
          </EffectComposer>
        )}
      </Canvas>

      {/* Wide, unclipped atmospheric light diffusion across the entire viewport */}
      {glowIntensity > 0.01 && (
        <div
          aria-hidden="true"
          style={{
            opacity: Math.min(1, glowIntensity * 0.72),
            mixBlendMode: 'screen',
          }}
          className={
            fullBleedAuthLayout
              ? 'pointer-events-none absolute inset-0 bg-[radial-gradient(85vw_55dvh_at_38%_28%,rgba(132,48,255,0.22)_0%,rgba(132,48,255,0.07)_42%,transparent_86%),radial-gradient(85vw_55dvh_at_62%_29%,rgba(255,108,20,0.19)_0%,rgba(255,108,20,0.06)_42%,transparent_86%)] lg:bg-[radial-gradient(58vw_78dvh_at_24%_50%,rgba(132,48,255,0.22)_0%,rgba(132,48,255,0.07)_44%,transparent_88%),radial-gradient(58vw_78dvh_at_34%_50%,rgba(255,108,20,0.19)_0%,rgba(255,108,20,0.06)_44%,transparent_88%)]'
              : 'pointer-events-none absolute inset-0 bg-[radial-gradient(55%_55%_at_40%_50%,rgba(132,48,255,0.22)_0%,transparent_85%),radial-gradient(55%_55%_at_60%_50%,rgba(255,108,20,0.20)_0%,transparent_85%)]'
          }
        />
      )}
    </div>
  );
};

export default Logo3D;
