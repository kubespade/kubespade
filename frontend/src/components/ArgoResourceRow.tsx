export function argoKindChipClass(kind: string): string {
  switch (kind) {
    case 'Deployment':
    case 'StatefulSet':
    case 'DaemonSet': return 'k-deploy'
    case 'Pod':
    case 'ReplicaSet': return 'k-pod'
    case 'Service':
    case 'Ingress': return 'k-svc'
    case 'ConfigMap': return 'k-cm'
    case 'Secret': return 'k-sec'
    case 'HorizontalPodAutoscaler': return 'k-hpa'
    case 'Application': return 'k-app'
    case 'Certificate': return 'k-pod'
    case 'NetworkPolicy': return 'k-svc'
    case 'Gateway':
    case 'VirtualService':
    case 'DestinationRule':
    case 'HTTPRoute': return 'k-deploy'
    default: return 'k-other'
  }
}

/** Full Kubernetes Kind label for chips — never truncate (NETWOR/GATEWA looked broken). */
export function argoKindShort(kind: string): string {
  return kind?.trim() || '?'
}

export function argoSyncBadgeClass(status: string): string {
  switch (status) {
    case 'Synced': return 'res-status-running'
    case 'OutOfSync': return 'res-status-warn'
    default: return 'res-status-default'
  }
}

export function argoHealthBadgeClass(status: string): string {
  switch (status) {
    case 'Healthy': return 'res-status-running'
    case 'Progressing': return 'res-status-rolling'
    case 'Suspended': return 'res-status-warn'
    case 'Degraded':
    case 'Missing': return 'res-status-failed'
    default: return 'res-status-default'
  }
}

export function argoResourceKey(group: string, kind: string, ns: string, name: string): string {
  return `${(group || '').toLowerCase()}|${kind}|${ns || ''}|${name}`
}

export type ArgoRowTag = { text: string; danger?: boolean }

/** Inline tag for drift / prune / health message. Prefer message only when short/actionable. */
export function argoResourceTag(r: {
  healthMsg?: string
  requiresPrune?: boolean
  syncStatus?: string
  healthStatus?: string
}): ArgoRowTag | null {
  if (r.requiresPrune) return { text: 'not in Git' }
  if (r.healthStatus === 'Missing') return { text: 'missing', danger: true }
  if (r.healthMsg) {
    const short = r.healthMsg.length > 40 ? `${r.healthMsg.slice(0, 37)}…` : r.healthMsg
    const danger = /crash|error|fail|backoff|oom|unavail/i.test(r.healthMsg)
    // Prefer known phase tokens as tags; long prose stays in the detail strip.
    if (r.healthMsg.length <= 40 || danger) return { text: short, danger }
  }
  if (r.syncStatus === 'OutOfSync') return { text: 'changed in Git' }
  return null
}

export interface ArgoResourceRowModel {
  key: string
  depth: number
  group?: string
  version?: string
  kind: string
  name: string
  namespace: string
  syncStatus: string
  healthStatus: string
  healthMsg?: string
  requiresPrune?: boolean
  synthetic?: boolean
}

interface Props {
  row: ArgoResourceRowModel
  selected?: boolean
  /** Row opens a detail surface (child Application or ResourceInfoPanel). */
  openable?: boolean
  openHint?: string
  onSelect?: () => void
  onOpen?: () => void
}

export function ArgoResourceRow({ row, selected, openable, openHint, onSelect, onOpen }: Props) {
  const tag = argoResourceTag(row)
  const title = row.namespace ? `${row.namespace}/${row.name}` : row.name
  const pad = 10 + Math.max(0, row.depth) * 18
  const hint = openHint || (row.kind === 'Application' ? 'Open application' : 'Open details')

  return (
    <button
      type="button"
      className={[
        'argo-detail-node',
        row.depth > 0 ? 'argo-detail-node-nested' : '',
        selected ? 'selected' : '',
        openable ? 'openable' : '',
        row.syncStatus === 'OutOfSync' || row.requiresPrune ? 'drift' : '',
        row.healthStatus === 'Degraded' || row.healthStatus === 'Missing' ? 'bad' : '',
      ].filter(Boolean).join(' ')}
      style={{ paddingLeft: pad }}
      onClick={() => {
        if (openable && onOpen) onOpen()
        else onSelect?.()
      }}
      aria-pressed={selected}
    >
      <span className={`argo-kind ${argoKindChipClass(row.kind)}`}>{argoKindShort(row.kind)}</span>
      <span className="argo-detail-node-main">
        <span className="argo-detail-node-name" title={title}>{row.name}</span>
        {row.namespace && !row.synthetic && (
          <span className="argo-detail-node-ns">
            {row.namespace}
            {openable ? ` · ${hint.toLowerCase()}` : ''}
          </span>
        )}
      </span>
      {tag && (
        <span className={`argo-detail-tag${tag.danger ? ' danger' : ''}`}>{tag.text}</span>
      )}
      <span className="argo-detail-node-status">
        {row.syncStatus ? (
          <span className={`badge ${argoSyncBadgeClass(row.syncStatus)}`}>{row.syncStatus}</span>
        ) : null}
        {row.healthStatus ? (
          <span className={`badge ${argoHealthBadgeClass(row.healthStatus)}`}>{row.healthStatus}</span>
        ) : null}
        {openable && <span className="argo-detail-open-hint">Open →</span>}
      </span>
    </button>
  )
}
