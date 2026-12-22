import { describe, expect, it } from 'vitest'
import { toKyaml, toPrettyJson } from './kyaml'

describe('toKyaml', () => {
  it('quotes string values and leaves safe keys bare', () => {
    const out = toKyaml({
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: { name: 'my-pod', labels: { app: 'demo' } },
      spec: { containers: [{ name: 'nginx', image: 'nginx:1.20' }] },
    })
    expect(out.startsWith('---\n')).toBe(true)
    expect(out).toContain('apiVersion: "v1"')
    expect(out).toContain('kind: "Pod"')
    expect(out).toContain('name: "my-pod"')
    expect(out).toContain('image: "nginx:1.20"')
    expect(out).toContain('containers: [')
  })

  it('quotes ambiguous keys like no', () => {
    const out = toKyaml({ metadata: { labels: { no: 'norway' } } })
    expect(out).toContain('"no": "norway"')
  })

  it('renders empty collections compactly', () => {
    expect(toKyaml({ a: [], b: {} })).toContain('a: []')
    expect(toKyaml({ a: [], b: {} })).toContain('b: {}')
  })
})

describe('toPrettyJson', () => {
  it('pretty-prints', () => {
    expect(toPrettyJson({ a: 1 })).toBe('{\n  "a": 1\n}\n')
  })
})
