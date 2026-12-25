/**
 * Money helpers for the Tomato AI Platform.
 *
 * All costs are stored as integer micro-inr (1 INR = 1_000_000 micro_inr).
 * Never use floating point for money — sub-paisa amounts round UP (ceil) so
 * they never silently collapse to 0.
 */
export const MICRO_INR_PER_INR: bigint = 1_000_000n;

function _validateFiniteNonNegative(value: bigint | number): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError('money input must be finite');
    if (value < 0) throw new RangeError('money input must not be negative');
  } else if (value < 0n) {
    throw new RangeError('money input must not be negative');
  }
}

/** Convert INR (whole or fractional rupees) to micro_inr exactly. */
export function inrToMicro(inr: bigint | number): bigint {
  _validateFiniteNonNegative(inr);
  if (typeof inr === 'bigint') return inr * MICRO_INR_PER_INR;
  // Guard against toFixed(6) emitting scientific notation (e.g. 1e+21) which crashes BigInt().
  if (inr > 1e15) throw new RangeError('money input exceeds supported range');
  // Exact decimal string conversion: avoids IEEE-754 float multiplication error
  // (0.29 * 1_000_000 = 289999.99999999997). Parse whole + first-6 fractional
  // digits as an integer micro_inr value, then ceil: any precision beyond 6 dp
  // rounds up by 1 micro_inr (never silently to 0).
  const text = inr.toFixed(6);
  const dot = text.indexOf('.');
  const wholeStr = dot === -1 ? text : text.slice(0, dot);
  const fracStr = dot === -1 ? '' : text.slice(dot + 1);
  const whole = BigInt(wholeStr);
  const frac6 = BigInt((fracStr + '000000').slice(0, 6));
  let micro = whole * MICRO_INR_PER_INR + frac6;
  if (inr > Number(text)) micro += 1n;
  return micro;
}

/** Convert micro_inr to INR (decimal, may be fractional). */
export function microToInr(micro: bigint | number): number {
  _validateFiniteNonNegative(micro);
  const m = typeof micro === 'bigint' ? micro : BigInt(Math.round(micro));
  return Number(m) / Number(MICRO_INR_PER_INR);
}

/**
 * Cost in micro_inr for prompt + completion tokens, rounded UP (ceil) so
 * sub-paisa calls never round silently to 0.
 *
 * cost = ceil(promptTokens * inputPer1m / 1_000_000) + ceil(completionTokens * outputPer1m / 1_000_000)
 */
export function calcCostMicroInr(
  promptTokens: bigint | number,
  completionTokens: bigint | number,
  inputPer1m: bigint | number,
  outputPer1m: bigint | number,
): bigint {
  _validateFiniteNonNegative(promptTokens);
  _validateFiniteNonNegative(completionTokens);
  _validateFiniteNonNegative(inputPer1m);
  _validateFiniteNonNegative(outputPer1m);
  const p = typeof promptTokens === 'bigint' ? promptTokens : BigInt(Math.ceil(promptTokens));
  const c = typeof completionTokens === 'bigint' ? completionTokens : BigInt(Math.ceil(completionTokens));
  const i = typeof inputPer1m === 'bigint' ? inputPer1m : BigInt(Math.ceil(inputPer1m));
  const o = typeof outputPer1m === 'bigint' ? outputPer1m : BigInt(Math.ceil(outputPer1m));
  const ceilDiv = (num: bigint, den: bigint): bigint => (den <= 0n ? 0n : (num + den - 1n) / den);
  return ceilDiv(p * i, MICRO_INR_PER_INR) + ceilDiv(c * o, MICRO_INR_PER_INR);
}

