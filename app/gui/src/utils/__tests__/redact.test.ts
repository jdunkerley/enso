/** @file Fields that look secret must not reach what is reported about a form. */
import { describe, expect, test } from 'vitest'
import { redactSensitiveFields } from '../redact'

describe('redactSensitiveFields', () => {
  test('redacts fields whose key looks secret, recursively', () => {
    expect(
      redactSensitiveFields({
        accessToken: 'pk.secret',
        apiSecret: 's',
        Password: 'p',
        name: 'n',
        nested: { 'api-token': 't', ok: 1 },
      }),
    ).toEqual({
      accessToken: '[redacted]',
      apiSecret: '[redacted]',
      Password: '[redacted]',
      name: 'n',
      nested: { 'api-token': '[redacted]', ok: 1 },
    })
  })
  test('passes non-objects through', () => {
    expect(redactSensitiveFields('x')).toBe('x')
    expect(redactSensitiveFields(null)).toBe(null)
  })
})
