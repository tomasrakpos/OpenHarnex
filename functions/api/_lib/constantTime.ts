/**
 * Constant-time comparison for shared secrets.
 *
 * `a === b` on strings returns as soon as the first differing character is
 * found, so the time a request takes reveals how much of a guess was correct.
 * Hashing both sides first makes them the same length (so the secret's length
 * stays hidden too) and the XOR/OR fold below always walks every byte.
 *
 * This is a hardening measure for a secret that is already high-entropy and
 * rate-limited; it is not a substitute for either.
 */
export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const left = new Uint8Array(digestA);
  const right = new Uint8Array(digestB);
  let diff = left.length ^ right.length;
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}
