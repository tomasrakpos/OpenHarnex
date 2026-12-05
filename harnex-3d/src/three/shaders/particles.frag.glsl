varying vec3 vColor;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv) * 2.0;
  if (d > 1.0) discard;
  float a = 1.0 - d;
  a = a * a * (3.0 - 2.0 * a);
  float core = pow(1.0 - d, 4.0);
  gl_FragColor = vec4(vColor * (0.6 + core * 1.6), a);
}
