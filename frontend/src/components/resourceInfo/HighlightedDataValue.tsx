import { Fragment, type ReactNode } from 'react'
import type { DataLang } from '../../lib/formatDataValue'

/** Simple JSON tokenizer for read-only display (no extra deps). */
function highlightJson(src: string): ReactNode[] {
  const re =
    /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],])/g
  const nodes: ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) {
      nodes.push(<Fragment key={`t${i++}`}>{src.slice(last, m.index)}</Fragment>)
    }
    if (m[1] != null) {
      if (m[2] != null) {
        nodes.push(
          <Fragment key={`k${i++}`}>
            <span className="ip-hl-key">{m[1]}</span>
            {m[2]}
          </Fragment>,
        )
      } else {
        nodes.push(<span key={`s${i++}`} className="ip-hl-str">{m[1]}</span>)
      }
    } else if (m[3] != null) {
      nodes.push(<span key={`n${i++}`} className="ip-hl-num">{m[3]}</span>)
    } else if (m[4] != null) {
      nodes.push(<span key={`b${i++}`} className="ip-hl-bool">{m[4]}</span>)
    } else if (m[5] != null) {
      nodes.push(<span key={`p${i++}`} className="ip-hl-punct">{m[5]}</span>)
    }
    last = re.lastIndex
  }
  if (last < src.length) nodes.push(<Fragment key={`e${i}`}>{src.slice(last)}</Fragment>)
  return nodes
}

function highlightProperties(src: string): ReactNode[] {
  const lines = src.split('\n')
  return lines.map((line, idx) => {
    const m = line.match(/^(\s*)([A-Za-z_][\w.-]*)(\s*=\s*)(.*)$/)
    const nl = idx < lines.length - 1 ? '\n' : ''
    if (!m) {
      return (
        <Fragment key={idx}>
          {line}
          {nl}
        </Fragment>
      )
    }
    return (
      <Fragment key={idx}>
        {m[1]}
        <span className="ip-hl-key">{m[2]}</span>
        {m[3]}
        <span className="ip-hl-str">{m[4]}</span>
        {nl}
      </Fragment>
    )
  })
}

function highlightXml(src: string): ReactNode[] {
  const re = /(<\/?[A-Za-z][\w:.-]*[^>]*\/?>)|([^<]+)/g
  const nodes: ReactNode[] = []
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(src)) !== null) {
    if (m[1]) nodes.push(<span key={i++} className="ip-hl-key">{m[1]}</span>)
    else if (m[2]) nodes.push(<Fragment key={i++}>{m[2]}</Fragment>)
  }
  return nodes
}

export function HighlightedDataValue({
  lang,
  text,
  masked,
}: {
  lang: DataLang
  text: string
  masked?: boolean
}) {
  let body: ReactNode = text
  if (!masked) {
    if (lang === 'json') body = highlightJson(text)
    else if (lang === 'properties') body = highlightProperties(text)
    else if (lang === 'xml' || lang === 'html') body = highlightXml(text)
  }
  return (
    <pre
      className={`ip-secret-val ip-data-val ip-data-${lang}${masked ? ' ip-secret-val-masked' : ''}`}
    >
      {body}
    </pre>
  )
}
