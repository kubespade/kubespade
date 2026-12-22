/**
 * Minimal KYAML serializer (Kubernetes flow-style YAML subset).
 * Spec: https://kubernetes.io/docs/reference/encodings/kyaml/
 *
 * Output is valid YAML (and usually readable as “JSON with unquoted keys”).
 * Used for view-only formatting in the YAML panel — not a full kubectl port.
 */

const AMBIGUOUS_KEYS = new Set([
  'y', 'Y', 'yes', 'Yes', 'YES',
  'n', 'N', 'no', 'No', 'NO',
  'true', 'True', 'TRUE',
  'false', 'False', 'FALSE',
  'on', 'On', 'ON',
  'off', 'Off', 'OFF',
  'null', 'Null', 'NULL', '~',
])

function isSafeKey(key: string): boolean {
  if (AMBIGUOUS_KEYS.has(key)) return false
  // Alphanumeric, _, -, ., /, and DNS-label style prefixes (app.kubernetes.io/name).
  return /^[A-Za-z0-9](?:[A-Za-z0-9_.\-/]*[A-Za-z0-9])?$/.test(key) || /^[A-Za-z0-9]$/.test(key)
}

function escapeString(s: string): string {
  return JSON.stringify(s)
}

function indent(level: number): string {
  return '  '.repeat(level)
}

function formatValue(value: unknown, level: number): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return escapeString(String(value))
    return String(value)
  }
  if (typeof value === 'string') return escapeString(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const inner = value.map(v => `${indent(level + 1)}${formatValue(v, level + 1)},`).join('\n')
    return `[\n${inner}\n${indent(level)}]`
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) return '{}'
    // Stable-ish: preserve insertion order from JSON/API objects.
    const lines = entries.map(([k, v]) => {
      const key = isSafeKey(k) ? k : escapeString(k)
      return `${indent(level + 1)}${key}: ${formatValue(v, level + 1)},`
    })
    return `{\n${lines.join('\n')}\n${indent(level)}}`
  }
  return escapeString(String(value))
}

/** Render a Kubernetes object as KYAML (with document header). */
export function toKyaml(doc: unknown): string {
  return `---\n${formatValue(doc, 0)}\n`
}

export function toPrettyJson(doc: unknown): string {
  return `${JSON.stringify(doc, null, 2)}\n`
}
