varying vec3 vColor;
varying float vFade;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv) * 2.0;
  if (d > 1.0) discard;
  float a = (1.0 - d);
  a *= a;
  gl_FragColor = vec4(vColor * 0.9, a * vFade);
}
