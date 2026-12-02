const MICRO = 1_000_000;
const SMALLEST = 0.0001;

/**
 * US dollars from whole micro-dollars (docs/02 §3.2 S3). AI calls cost fractions of a cent, so the decimals follow the
 * size: cents from $1, three places from a cent, four below; anything under $0.0001 that isn't zero says so.
 */
export function formatUsd(micro: number): string {
  if (micro === 0) return "$0.00";
  const usd = micro / MICRO;
  if (usd < SMALLEST) return "<$0.0001";
  const digits = usd >= 1 ? 2 : usd >= 0.01 ? 3 : 4;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(usd);
}

/** A whole count with thousands separators. */
export function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

/** A token count, short: 950, 12.4K, 1.3M. */
export function formatTokens(value: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

/** `part` of `whole` as a whole percentage; "—" when the whole is zero. */
export function formatShare(part: number, whole: number): string {
  return whole ? `${Math.round((part / whole) * 100)}%` : "—";
}
