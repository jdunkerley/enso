/** @file Keeps secrets out of what is reported about a form. */

const SENSITIVE_KEY = /token|secret|password/i

/** A copy of `value` with every field whose key looks secret (token, secret, password) redacted. */
export function redactSensitiveFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSensitiveFields)
  if (value == null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key,
      SENSITIVE_KEY.test(key) ? '[redacted]' : redactSensitiveFields(field),
    ]),
  )
}
