import type { ReactNode } from 'react'
import {
  Activity, AppWindow, Box, FileKey, FileText, Layers, Lock, Network, Settings2,
} from 'lucide-react'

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
    case 'Job':
    case 'CronJob': return 'k-deploy'
    case 'Gateway':
    case 'VirtualService':
    case 'DestinationRule':
    case 'HTTPRoute': return 'k-deploy'
    default: return 'k-other'
  }
}

/** Compact Kind label for tree chips. */
export function argoKindShort(kind: string): string {
  switch (kind) {
    case 'Deployment': return 'Deploy'
    case 'ReplicaSet': return 'RS'
    case 'StatefulSet': return 'STS'
    case 'DaemonSet': return 'DS'
    case 'ConfigMap': return 'CM'
    case 'Service': return 'Svc'
    case 'Secret': return 'Secret'
    case 'HorizontalPodAutoscaler': return 'HPA'
    case 'Application': return 'App'
    case 'PersistentVolumeClaim': return 'PVC'
    case 'ServiceAccount': return 'SA'
    case 'NetworkPolicy': return 'NetPol'
    case 'CronJob': return 'CronJob'
    case 'Job': return 'Job'
    case 'Pod': return 'Pod'
    case 'ExternalSecret': return 'ExtSec'
    case 'PodDisruptionBudget': return 'PDB'
    case 'ServiceEntry': return 'SvcEnt'
    case 'Certificate': return 'Cert'
    case 'Namespace': return 'NS'
    case 'Role': return 'Role'
    case 'RoleBinding': return 'RB'
    case 'ClusterRole': return 'CRole'
    case 'ClusterRoleBinding': return 'CRB'
    case 'Ingress': return 'Ing'
    case 'PersistentVolume': return 'PV'
    case 'Gateway': return 'GW'
    case 'VirtualService': return 'VSvc'
    case 'DestinationRule': return 'DRule'
    case 'HTTPRoute': return 'Route'
    default: return (kind && kind.length > 8) ? `${kind.slice(0, 7)}…` : (kind?.trim() || '?')
  }
}

export function argoKindIcon(kind: string): ReactNode {
  const props = { size: 11 as const, strokeWidth: 2 as const }
  switch (kind) {
    case 'Deployment':
    case 'StatefulSet':
    case 'DaemonSet':
    case 'ReplicaSet': return <Layers {...props} />
    case 'Pod': return <Box {...props} />
    case 'Service':
    case 'Ingress':
    case 'NetworkPolicy': return <Network {...props} />
    case 'ConfigMap': return <FileText {...props} />
    case 'Secret': return <Lock {...props} />
    case 'HorizontalPodAutoscaler': return <Activity {...props} />
    case 'Application': return <AppWindow {...props} />
    case 'Certificate': return <FileKey {...props} />
    case 'Job':
    case 'CronJob': return <Settings2 {...props} />
    default: return <Box {...props} />
  }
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
  connector?: string
  selected?: boolean
  /** Row opens a detail surface (child Application or ResourceInfoPanel). */
  openable?: boolean
  openHint?: string
  hasChildren?: boolean
  collapsed?: boolean
  groupChip?: boolean
  onToggleCollapse?: () => void
  onSelect?: () => void
  onOpen?: () => void
}

export function ArgoResourceRow({
  row,
  connector = '',
  selected,
  openable,
  hasChildren,
  collapsed,
  groupChip,
  onToggleCollapse,
  onSelect,
  onOpen,
}: Props) {
  const tag = argoResourceTag(row)
  const title = row.namespace ? `${row.namespace}/${row.name}` : row.name

  return (
    <div
      className={[
        'argo-detail-node',
        row.depth > 0 ? 'argo-detail-node-nested' : '',
        selected ? 'selected' : '',
        openable ? 'openable' : '',
        groupChip ? 'argo-detail-node-group' : '',
        row.syncStatus === 'OutOfSync' || row.requiresPrune ? 'drift' : '',
        row.healthStatus === 'Degraded' || row.healthStatus === 'Missing' ? 'bad' : '',
      ].filter(Boolean).join(' ')}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={hasChildren ? !collapsed : undefined}
    >
      <span className="argo-detail-conn" aria-hidden>{connector || (row.depth === 0 ? '' : '')}</span>
      {hasChildren ? (
        <button
          type="button"
          className="argo-detail-twist"
          aria-label={collapsed ? 'Expand' : 'Collapse'}
          onClick={e => { e.stopPropagation(); onToggleCollapse?.() }}
        >
          {collapsed ? '▸' : '▾'}
        </button>
      ) : (
        <span className="argo-detail-twist-spacer" aria-hidden />
      )}
      <span className={`argo-kind-mark ${argoKindChipClass(row.kind)}`} title={row.kind}>
        {argoKindIcon(row.kind)}
        <span>{argoKindShort(row.kind)}</span>
      </span>
      <button
        type="button"
        className="argo-detail-node-main-btn"
        onClick={() => {
          if (groupChip) {
            onToggleCollapse?.()
            return
          }
          if (openable && onOpen) onOpen()
          else onSelect?.()
        }}
      >
        <span className="argo-detail-node-main">
          <span className="argo-detail-node-name" title={title}>
            {row.name}
          </span>
          {row.namespace && !row.synthetic && !groupChip && (
            <span className="argo-detail-node-ns">{row.namespace}</span>
          )}
        </span>
      </button>
      {tag && (
        <span className={`argo-detail-tag${tag.danger ? ' danger' : ''}`}>{tag.text}</span>
      )}
      <span className="argo-detail-node-status">
        {row.syncStatus ? (
          <span className={`badge ${argoSyncBadgeClass(row.syncStatus)}`}>{row.syncStatus}</span>
        ) : null}
        {row.healthStatus && !groupChip ? (
          <span className={`badge ${argoHealthBadgeClass(row.healthStatus)}`}>{row.healthStatus}</span>
        ) : null}
        {openable && !groupChip && <span className="argo-detail-open-hint">Open →</span>}
      </span>
    </div>
  )
}
