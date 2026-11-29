import { describe, expect, it } from 'vitest'
import { detectDataLang, formatDataValue } from './formatDataValue'

describe('formatDataValue', () => {
  it('pretty-prints JSON from .json key', () => {
    const raw = '{"editable":true,"links":[{"asDropdown":true}]}'
    const out = formatDataValue('dash.json', raw)
    expect(out.lang).toBe('json')
    expect(out.formatted).toBe(true)
    expect(out.text).toContain('\n')
    expect(out.text).toContain('"editable": true')
  })

  it('detects JSON from content without extension', () => {
    expect(detectDataLang('data', '{"a":1}')).toBe('json')
  })

  it('detects yaml / properties / pem by key or content', () => {
    expect(detectDataLang('app.yaml', 'a: 1\n')).toBe('yaml')
    expect(detectDataLang('app.env', 'FOO=bar\nBAZ=1\n')).toBe('properties')
    expect(detectDataLang('tls.crt', '-----BEGIN CERTIFICATE-----\nMII\n-----END CERTIFICATE-----\n')).toBe('pem')
  })
})
