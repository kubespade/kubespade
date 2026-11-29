/** Detect / pretty-print ConfigMap & Secret values by key name and content. */

export type DataLang =
  | 'json'
  | 'yaml'
  | 'xml'
  | 'html'
  | 'properties'
  | 'toml'
  | 'shell'
  | 'pem'
  | 'text'

export type FormattedDataValue = {
  lang: DataLang
  /** Display text (pretty-printed when possible). */
  text: string
  /** True when we reformatted the source. */
  formatted: boolean
}

const EXT_LANG: Record<string, DataLang> = {
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  xml: 'xml',
  html: 'html',
  htm: 'html',
  svg: 'xml',
  properties: 'properties',
  props: 'properties',
  env: 'properties',
  conf: 'properties',
  cfg: 'properties',
  ini: 'properties',
  toml: 'toml',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  pem: 'pem',
  crt: 'pem',
  cer: 'pem',
  key: 'pem',
}

function extFromKey(key: string): string {
  const base = key.trim().split(/[/\\]/).pop() || key
  const i = base.lastIndexOf('.')
  if (i <= 0 || i === base.length - 1) return ''
  return base.slice(i + 1).toLowerCase()
}

function sniffLang(text: string): DataLang | null {
  const t = text.trim()
  if (!t) return null
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      JSON.parse(t)
      return 'json'
    } catch { /* fall through */ }
  }
  if (t.startsWith('<?xml') || /^<[A-Za-z][\w:.-]*[\s>]/.test(t)) return 'xml'
  if (/^-----BEGIN [A-Z0-9 ]+-----/.test(t)) return 'pem'
  if (/^(\s*#.*\n)*\s*\[[^\]]+\]/m.test(t) && /=/.test(t)) return 'toml'
  // KEY=value lines (env / properties), not YAML docs
  if (/^[A-Za-z_][\w.-]*\s*=/m.test(t) && !/^---\s*$/m.test(t) && !/:\s+\S/m.test(t.split('\n')[0] || '')) {
    const lines = t.split('\n').filter(l => l.trim() && !l.trim().startsWith('#'))
    if (lines.length > 0 && lines.every(l => /^[A-Za-z_][\w.-]*\s*=/.test(l.trim()))) return 'properties'
  }
  if (/^---\s*$/m.test(t) || /^[A-Za-z_][\w.-]*:\s/m.test(t)) return 'yaml'
  return null
}

export function detectDataLang(key: string, text: string): DataLang {
  const ext = extFromKey(key)
  if (ext && EXT_LANG[ext]) return EXT_LANG[ext]
  return sniffLang(text) || 'text'
}

function prettyJson(raw: string): string | null {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return null
  }
}

/** Lightweight XML/HTML indent (best-effort; leaves invalid markup alone). */
function prettyXml(raw: string): string {
  const compact = raw.trim().replace(/>\s+</g, '><')
  let pad = 0
  const out: string[] = []
  const parts = compact.split(/(<\/?[^>]+>)/g).filter(Boolean)
  for (const part of parts) {
    if (/^<\//.test(part)) {
      pad = Math.max(0, pad - 1)
      out.push(`${'  '.repeat(pad)}${part}`)
    } else if (/^<[^!?/][^>]*[^/]>$/.test(part)) {
      out.push(`${'  '.repeat(pad)}${part}`)
      pad++
    } else if (/^<[^!?].*\/>$/.test(part) || /^<\?/.test(part) || /^<!/.test(part)) {
      out.push(`${'  '.repeat(pad)}${part}`)
    } else {
      const trimmed = part.trim()
      if (trimmed) out.push(`${'  '.repeat(pad)}${trimmed}`)
    }
  }
  return out.join('\n')
}

export function formatDataValue(key: string, text: string): FormattedDataValue {
  const lang = detectDataLang(key, text)
  if (lang === 'json') {
    const pretty = prettyJson(text)
    if (pretty != null && pretty !== text.trim()) {
      return { lang, text: pretty, formatted: true }
    }
    return { lang, text, formatted: false }
  }
  if ((lang === 'xml' || lang === 'html') && text.trim() && !text.includes('\n')) {
    return { lang, text: prettyXml(text), formatted: true }
  }
  return { lang, text, formatted: false }
}

export function dataLangLabel(lang: DataLang): string {
  switch (lang) {
    case 'json': return 'JSON'
    case 'yaml': return 'YAML'
    case 'xml': return 'XML'
    case 'html': return 'HTML'
    case 'properties': return 'properties'
    case 'toml': return 'TOML'
    case 'shell': return 'shell'
    case 'pem': return 'PEM'
    default: return 'text'
  }
}
