/**
 * Canonical JSON: one byte string for each value, so that a signature or a digest over a value means the
 * same thing to every verifier.
 *
 * Accepted values: null, booleans, safe integers (not -0), well-formed Unicode strings, arrays of at most
 * 256 entries and plain objects of at most 64 keys, nested at most 12 deep. Object keys are sorted by
 * UTF-16 code units, as Array.prototype.sort does by default. Anything else is rejected with an exception,
 * never coerced.
 *
 * INV 1 (canonical encoding is injective). For accepted values a and b, canonical(a) = canonical(b)
 * implies a and b are equal as JSON values.
 *
 * Informal proof. The encoding is the JSON grammar with all freedom removed: no whitespace, integers in
 * shortest decimal form, strings via JSON.stringify (a bijection from well-formed strings to JSON string
 * literals), arrays in order, object members in one fixed key order. JSON is unambiguous to parse, so
 * parsing canonical(a) returns a; equal encodings therefore parse to equal values. Floats are excluded
 * because two decimal forms can denote one float; lone surrogates are excluded because JSON.stringify
 * escapes them in a way other languages decode differently.
 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export const LIMITS = { depth: 12, array: 256, keys: 64 } as const;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function canonical(value: unknown, depth = 0): string {
  if (depth > LIMITS.depth) throw new Error('JSON nesting exceeds limit');
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) throw new Error('Only safe JSON integers are accepted');
    return String(value);
  }
  if (typeof value === 'string') {
    if (LONE_SURROGATE.test(value)) throw new Error('Invalid Unicode');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (value.length > LIMITS.array) throw new Error('Array exceeds limit');
    // A sparse array (a hole, such as [,1]) or one with extra properties has no single JSON form.
    const keys = Object.keys(value);
    if (keys.length !== value.length || keys.some((k, i) => k !== String(i))) throw new Error('Sparse or decorated arrays are not accepted');
    return '[' + value.map(v => canonical(v, depth + 1)).join(',') + ']';
  }
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new Error('Only plain objects are accepted');
    const keys = Object.keys(value).sort();
    if (keys.length > LIMITS.keys || keys.some(k => FORBIDDEN_KEYS.has(k) || LONE_SURROGATE.test(k))) throw new Error('Invalid object keys');
    const obj = value as Record<string, unknown>;
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonical(obj[k], depth + 1)).join(',') + '}';
  }
  throw new Error('Unsupported canonical value');
}

/** True when `value` is a plain object with exactly the listed own enumerable string keys. */
export function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every(k => own.includes(k));
}
