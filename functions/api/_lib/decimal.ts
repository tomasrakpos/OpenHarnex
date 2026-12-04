/**
 * Exact decimal arithmetic for authoritative billing.
 *
 * JavaScript numbers are binary floating point: `0.1 + 0.2 !== 0.3`, and a
 * price such as `$0.15 per million tokens` multiplied by a token count and a
 * margin accumulates rounding error. Nothing in the billing path may rely on
 * that, so every monetary and credit figure is computed here as a scaled
 * `bigint` (fixed point, 18 decimal places) and only converted to a JS number
 * for display.
 *
 * Rules:
 *   - Values are immutable; every operation returns a new `Decimal`.
 *   - A JS `number` is read as its shortest decimal literal (`(0.1).toString()`
 *     is `"0.1"`), never as its binary expansion.
 *   - Multiplication and division are exact up to 18 decimals, then rounded
 *     half away from zero. Rounding is explicit at the points where money is
 *     materialised (`round`, `quantize`, `toFixed`).
 */

const SCALE = 18;
const BASE = 10n ** BigInt(SCALE);
/** Guards against absurd exponents (`1e999999`) turning into huge allocations. */
const MAX_EXPONENT = 60;
const MAX_DIGITS = 400;

const DECIMAL_RE = /^([+-])?(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d{1,4}))?$/;
const LEADING_DOT_RE = /^([+-])?\.(\d+)(?:[eE]([+-]?\d{1,4}))?$/;

export type RoundingMode = "half_up" | "up" | "down";

function pow10(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

/**
 * Integer division with an explicit rounding mode.
 *   half_up -> half away from zero (money rounding)
 *   up      -> toward +infinity (what a credit hold needs)
 *   down    -> toward -infinity
 */
function divWithMode(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  if (denominator === 0n) throw new RangeError("Decimal: division by zero");
  const negative = numerator < 0n !== denominator < 0n;
  const absNumerator = numerator < 0n ? -numerator : numerator;
  const absDenominator = denominator < 0n ? -denominator : denominator;
  const quotient = absNumerator / absDenominator;
  const remainder = absNumerator % absDenominator;
  let rounded = quotient;
  if (remainder !== 0n) {
    if (mode === "half_up") {
      if (remainder * 2n >= absDenominator) rounded = quotient + 1n;
    } else if (mode === "up") {
      if (!negative) rounded = quotient + 1n;
    } else if (negative) {
      rounded = quotient + 1n;
    }
  }
  return negative ? -rounded : rounded;
}

/** Rescales an integer from `fromScale` to `toScale` decimals with `mode`. */
function rescale(value: bigint, fromScale: number, toScale: number, mode: RoundingMode): bigint {
  if (fromScale === toScale) return value;
  if (fromScale < toScale) return value * pow10(toScale - fromScale);
  return divWithMode(value, pow10(fromScale - toScale), mode);
}

export class Decimal {
  /** Number of decimal places kept internally. */
  static readonly SCALE = SCALE;

  private constructor(readonly unscaled: bigint) {}

  static zero(): Decimal {
    return new Decimal(0n);
  }

  static one(): Decimal {
    return new Decimal(BASE);
  }

  /**
   * Parses a decimal string, a finite JS number, a bigint or another Decimal.
   * Throws on anything that is not a finite decimal value: a silent `0` for a
   * malformed price would be a billing error, not a convenience.
   */
  static from(value: Decimal | string | number | bigint | null | undefined): Decimal {
    if (value instanceof Decimal) return value;
    if (typeof value === "bigint") return new Decimal(value * BASE);
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new TypeError(`Decimal: not a finite number: ${String(value)}`);
      // `toString()` yields the shortest round-trip literal (e.g. "1e-7").
      return Decimal.from(value.toString());
    }
    if (typeof value !== "string") throw new TypeError(`Decimal: unsupported value: ${String(value)}`);
    const text = value.trim();
    if (!text) throw new TypeError("Decimal: empty string");
    if (text.length > MAX_DIGITS) throw new RangeError("Decimal: value is too long");
    const match = DECIMAL_RE.exec(text) ?? LEADING_DOT_RE.exec(text);
    if (!match) throw new TypeError(`Decimal: not a decimal number: ${text.slice(0, 40)}`);
    const sign = match[1] === "-" ? -1n : 1n;
    const integerPart = match[2] ?? "0";
    const fractionPart = match[3] ?? "";
    const exponent = match[4] ? Number.parseInt(match[4], 10) : 0;
    if (!Number.isInteger(exponent) || Math.abs(exponent) > MAX_EXPONENT) {
      throw new RangeError("Decimal: exponent out of range");
    }
    const digits = `${integerPart}${fractionPart}`;
    if (digits.length > MAX_DIGITS) throw new RangeError("Decimal: value is too long");
    const raw = BigInt(digits);
    const rawScale = fractionPart.length - exponent;
    const unscaled = rescale(raw, rawScale, SCALE, "half_up");
    return new Decimal(sign * unscaled);
  }

  /**
   * Reads a value that came from Postgres/PostgREST. Returns null for NULL or
   * anything unparsable so the caller can decide explicitly (a missing price
   * must never become a silent zero).
   */
  static fromDb(value: unknown): Decimal | null {
    if (value === null || value === undefined) return null;
    if (typeof value === "number" || typeof value === "string" || typeof value === "bigint") {
      try {
        return Decimal.from(value);
      } catch {
        return null;
      }
    }
    return null;
  }

  isZero(): boolean {
    return this.unscaled === 0n;
  }

  isNegative(): boolean {
    return this.unscaled < 0n;
  }

  isPositive(): boolean {
    return this.unscaled > 0n;
  }

  cmp(other: Decimal): number {
    const a = this.unscaled;
    const b = other.unscaled;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  eq(other: Decimal): boolean {
    return this.unscaled === other.unscaled;
  }

  lt(other: Decimal): boolean {
    return this.unscaled < other.unscaled;
  }

  lte(other: Decimal): boolean {
    return this.unscaled <= other.unscaled;
  }

  gt(other: Decimal): boolean {
    return this.unscaled > other.unscaled;
  }

  gte(other: Decimal): boolean {
    return this.unscaled >= other.unscaled;
  }

  add(other: Decimal): Decimal {
    return new Decimal(this.unscaled + other.unscaled);
  }

  sub(other: Decimal): Decimal {
    return new Decimal(this.unscaled - other.unscaled);
  }

  neg(): Decimal {
    return new Decimal(-this.unscaled);
  }

  abs(): Decimal {
    return new Decimal(this.unscaled < 0n ? -this.unscaled : this.unscaled);
  }

  mul(other: Decimal): Decimal {
    return new Decimal(divWithMode(this.unscaled * other.unscaled, BASE, "half_up"));
  }

  div(other: Decimal): Decimal {
    return new Decimal(divWithMode(this.unscaled * BASE, other.unscaled, "half_up"));
  }

  static min(a: Decimal, b: Decimal): Decimal {
    return a.lte(b) ? a : b;
  }

  static max(a: Decimal, b: Decimal): Decimal {
    return a.gte(b) ? a : b;
  }

  static sum(values: readonly Decimal[]): Decimal {
    let total = 0n;
    for (const value of values) total += value.unscaled;
    return new Decimal(total);
  }

  /** Rounds to `places` decimals (0–18) with the given mode. */
  round(places: number, mode: RoundingMode = "half_up"): Decimal {
    if (!Number.isInteger(places) || places < 0 || places > SCALE) {
      throw new RangeError(`Decimal: places must be an integer in [0, ${SCALE}]`);
    }
    if (places === SCALE) return this;
    // Drop the extra digits, then restore the internal scale (the value stays
    // an 18-decimal fixed-point number; only its precision changes).
    const rounded = rescale(this.unscaled, SCALE, places, mode);
    return new Decimal(rescale(rounded, places, SCALE, mode));
  }

  /** Rounds to the nearest multiple of `quantum` (the minimum billable step). */
  quantize(quantum: Decimal, mode: RoundingMode = "half_up"): Decimal {
    if (quantum.isZero() || quantum.isNegative()) {
      throw new RangeError("Decimal: quantum must be positive");
    }
    const steps = divWithMode(this.unscaled, quantum.unscaled, mode);
    return new Decimal(steps * quantum.unscaled);
  }

  /** Exact string with exactly `places` decimals. */
  toFixed(places: number): string {
    if (!Number.isInteger(places) || places < 0 || places > SCALE) {
      throw new RangeError(`Decimal: places must be an integer in [0, ${SCALE}]`);
    }
    const rounded = rescale(this.unscaled, SCALE, places, "half_up");
    const negative = rounded < 0n;
    const digits = (negative ? -rounded : rounded).toString().padStart(places + 1, "0");
    const whole = digits.slice(0, digits.length - places);
    const fraction = places > 0 ? `.${digits.slice(digits.length - places)}` : "";
    return `${negative ? "-" : ""}${whole}${fraction}`;
  }

  /** Canonical form: no exponent, no trailing zeros, never "-0". */
  toString(): string {
    if (this.unscaled === 0n) return "0";
    const fixed = this.toFixed(SCALE);
    const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, "");
    return trimmed === "-0" ? "0" : trimmed;
  }

  /** Lossy. For display and logging only — never for a charge. */
  toNumber(): number {
    return Number(this.toString());
  }

  toJSON(): string {
    return this.toString();
  }
}

/** `tokens × pricePerMillion / 1_000_000`, exact to 18 decimals. */
export function tokenCost(tokens: number, pricePerMillion: Decimal): Decimal {
  if (!Number.isFinite(tokens) || tokens <= 0) return Decimal.zero();
  const count = BigInt(Math.floor(tokens));
  return pricePerMillion.mul(Decimal.from(count)).div(Decimal.from(1_000_000));
}

/** Ceiling division for non-negative integers. */
export function ceilDiv(numerator: number, denominator: number): number {
  if (denominator <= 0) throw new RangeError("ceilDiv: denominator must be positive");
  if (numerator <= 0) return 0;
  return Math.ceil(numerator / denominator);
}
