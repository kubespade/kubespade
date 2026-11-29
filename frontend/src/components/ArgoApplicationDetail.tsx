import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, History, RefreshCw, RotateCcw, Undo2 } from 'lucide-react'
import { api } from '../api/client'
import { ArgoHistoryDialog } from './ArgoHistoryDialog'
import {
  ArgoResourceRow,
  argoHealthBadgeClass,
  argoKindShort,
  argoResourceKey,
  argoSyncBadgeClass,
  type ArgoResourceRowModel,
} from './ArgoResourceRow'
import { ArgoSyncApprovalDrawer } from './ArgoSyncApprovalDrawer'
import { EmptyState } from './EmptyState'
import { ErrorReconnectBanner } from './ErrorReconnectBanner'
import { NameFilterInput, matchesNameQuery } from './NameFilterInput'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { argoResourceToInfoTarget } from '../lib/argoInfoTarget'
import { ResourceInfoOverlay } from './ResourceInfoOverlay'
import type { InfoTarget } from './ResourceInfoPanel'
import type {
  ArgoApplicationDetail as ArgoDetail,
  ArgoResource,
  ArgoTreeNode,
  ArgoTreeResult,
} from '../types'
import { fixedAnchorCenterTop } from '../lib/uiZoom'

const KIND_ORDER = [
  'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Pod',
  'Service', 'Ingress', 'ConfigMap', 'Secret', 'PersistentVolumeClaim',
  'HorizontalPodAutoscaler', 'ServiceAccount', 'Role', 'RoleBinding',
  'Certificate', 'ExternalSecret',
]

const BAD_HEALTH = new Set(['Degraded', 'Missing'])

type ResourceFilter = 'all' | 'drift' | 'unhealthy' | 'prune'

function problemRank(r: ArgoResourceRowModel): number {
  let n = 0
  if (r.requiresPrune) n += 40
  if (r.healthStatus === 'Missing') n += 50
  if (r.healthStatus === 'Degraded') n += 45
  if (r.syncStatus === 'OutOfSync') n += 30
  if (r.healthStatus === 'Progressing') n += 5
  if (r.healthMsg && /crash|error|fail|backoff|oom/i.test(r.healthMsg)) n += 20
  return n
}

function matchesResourceFilter(r: ArgoResourceRowModel, f: ResourceFilter): boolean {
  if (r.synthetic) return f === 'all'
  if (f === 'all') return true
  if (f === 'drift') return r.syncStatus === 'OutOfSync' || !!r.requiresPrune
  if (f === 'unhealthy') return BAD_HEALTH.has(r.healthStatus) || r.healthStatus === 'Progressing'
  if (f === 'prune') return !!r.requiresPrune
  return true
}

function buildTreeRows(
  detail: ArgoDetail,
  tree: ArgoTreeResult,
): ArgoResourceRowModel[] {
  const syncByKey = new Map<string, ArgoResource>()
  for (const r of detail.resources) {
    syncByKey.set(argoResourceKey(r.group, r.kind, r.namespace, r.name), r)
  }

  const byKey = new Map<string, ArgoTreeNode>()
  const children = new Map<string, string[]>()
  for (const n of tree.nodes) {
    const key = argoResourceKey(n.group, n.kind, n.namespace, n.name)
    byKey.set(key, n)
    children.set(key, [])
  }
  const roots: string[] = []
  for (const n of tree.nodes) {
    const key = argoResourceKey(n.group, n.kind, n.namespace, n.name)
    const parents = (n.parentKeys || []).filter(p => byKey.has(p))
    if (parents.length === 0) roots.push(key)
    else children.get(parents[0])!.push(key)
  }

  const sortKeys = (keys: string[]) => {
    keys.sort((a, b) => {
      const na = byKey.get(a)!
      const nb = byKey.get(b)!
      const ia = KIND_ORDER.indexOf(na.kind)
      const ib = KIND_ORDER.indexOf(nb.kind)
      if (ia !== ib) {
        if (ia === -1 && ib === -1) {
          if (na.kind !== nb.kind) return na.kind.localeCompare(nb.kind)
        } else if (ia === -1) return 1
        else if (ib === -1) return -1
        else return ia - ib
      }
      return na.name.localeCompare(nb.name)
    })
  }
  sortKeys(roots)
  for (const kids of children.values()) sortKeys(kids)

  const rows: ArgoResourceRowModel[] = [{
    key: `app|Application|${detail.namespace}|${detail.name}`,
    depth: 0,
    kind: 'Application',
    name: detail.name,
    namespace: detail.namespace,
    syncStatus: detail.syncStatus,
    healthStatus: detail.healthStatus,
    synthetic: true,
  }]

  const walk = (key: string, depth: number) => {
    const n = byKey.get(key)!
    const sync = syncByKey.get(key)
    rows.push({
      key,
      depth,
      group: n.group,
      version: n.version,
      kind: n.kind,
      name: n.name,
      namespace: n.namespace,
      syncStatus: sync?.syncStatus || '',
      healthStatus: n.healthStatus || sync?.healthStatus || '',
      healthMsg: n.healthMsg || sync?.healthMsg,
      requiresPrune: sync?.requiresPrune,
    })
    for (const child of children.get(key) || []) walk(child, depth + 1)
  }
  for (const root of roots) walk(root, 1)
  return rows
}

/** Flat mockup-style list from status.resources when resource-tree is unavailable. */
function buildFlatRows(detail: ArgoDetail): ArgoResourceRowModel[] {
  const items = detail.resources.map(r => ({
    key: argoResourceKey(r.group, r.kind, r.namespace, r.name),
    depth: 1,
    group: r.group,
    version: r.version,
    kind: r.kind,
    name: r.name,
    namespace: r.namespace,
    syncStatus: r.syncStatus || '',
    healthStatus: r.healthStatus || '',
    healthMsg: r.healthMsg,
    requiresPrune: r.requiresPrune,
  }))

  items.sort((a, b) => {
    const pr = problemRank(b) - problemRank(a)
    if (pr !== 0) return pr
    const ia = KIND_ORDER.indexOf(a.kind)
    const ib = KIND_ORDER.indexOf(b.kind)
    if (ia !== ib) {
      if (ia === -1 && ib === -1) {
        if (a.kind !== b.kind) return a.kind.localeCompare(b.kind)
      } else if (ia === -1) return 1
      else if (ib === -1) return -1
      else return ia - ib
    }
    return a.name.localeCompare(b.name)
  })

  return [
    {
      key: `app|Application|${detail.namespace}|${detail.name}`,
      depth: 0,
      kind: 'Application',
      name: detail.name,
      namespace: detail.namespace,
      syncStatus: detail.syncStatus,
      healthStatus: detail.healthStatus,
      synthetic: true,
    },
    ...items,
  ]
}

function shortRepo(url: string): string {
  if (!url) return '—'
  try {
    const u = new URL(url.replace(/^git@([^:]+):/, 'https://$1/'))
    const path = u.pathname.replace(/\.git$/, '').replace(/^\//, '')
    return path || u.host
  } catch {
    return url.length > 48 ? `${url.slice(0, 45)}…` : url
  }
}

interface Props {
  profile: string
  namespace: string
  name: string
  onBack: () => void
  /** Open the sync approval drawer after the first successful load. */
  initialOpenSync?: boolean
  /** Full drill-down path including the current app (for crumbs). */
  crumbTrail?: { namespace: string; name: string }[]
  onCrumbTo?: (index: number) => void
  /** Navigate into a child Application CR (app-of-apps). */
  onOpenApplication?: (namespace: string, name: string) => void
}

export function ArgoApplicationDetail({
  profile,
  namespace,
  name,
  onBack,
  initialOpenSync = false,
  crumbTrail,
  onCrumbTo,
  onOpenApplication,
}: Props) {
  const [detail, setDetail] = useState<ArgoDetail | null>(null)
  const [tree, setTree] = useState<ArgoTreeResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [syncOpen, setSyncOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [syncError, setSyncError] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null)
  const [pendingOpenSync, setPendingOpenSync] = useState(initialOpenSync)
  const [resFilter, setResFilter] = useState<ResourceFilter>('all')
  const [nameQuery, setNameQuery] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [infoTarget, setInfoTarget] = useState<InfoTarget | null>(null)

  useEscapeKey(onBack, !syncOpen && !historyOpen && !infoTarget)

  async function load() {
    setLoading(true)
    setError('')
    try {
      const [d, t] = await Promise.all([
        api.getArgoApplication(profile, namespace, name),
        api.getArgoApplicationTree(profile, namespace, name).catch(() => ({
          available: false,
          reason: 'Could not load resource tree',
          nodes: [],
        } as ArgoTreeResult)),
      ])
      setDetail(d)
      setTree(t)
      if (pendingOpenSync) {
        setPendingOpenSync(false)
        setSyncError('')
        setSyncOpen(true)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load application')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setResFilter('all')
    setNameQuery('')
    setSelectedKey(null)
    setInfoTarget(null)
    setSyncOpen(false)
    setHistoryOpen(false)
    void load()
  }, [profile, namespace, name])

  function openResource(row: ArgoResourceRowModel) {
    if (row.synthetic) return
    if (row.kind === 'Application' && onOpenApplication) {
      onOpenApplication(row.namespace || namespace, row.name)
      return
    }
    if (row.healthStatus === 'Missing') {
      setInfoTarget(null)
      setSelectedKey(row.key)
      return
    }
    const target = argoResourceToInfoTarget(row)
    if (!target) {
      setInfoTarget(null)
      setSelectedKey(row.key)
      return
    }
    setSelectedKey(null)
    setInfoTarget(target)
  }

  const treeAvailable = !!(tree?.available && tree.nodes.length > 0)

  const allRows = useMemo(() => {
    if (!detail) return [] as ArgoResourceRowModel[]
    if (treeAvailable && tree) return buildTreeRows(detail, tree)
    return buildFlatRows(detail)
  }, [detail, tree, treeAvailable])

  const counts = useMemo(() => {
    let drift = 0, unhealthy = 0, prune = 0
    for (const r of allRows) {
      if (r.synthetic) continue
      if (r.syncStatus === 'OutOfSync' || r.requiresPrune) drift++
      if (BAD_HEALTH.has(r.healthStatus) || r.healthStatus === 'Progressing') unhealthy++
      if (r.requiresPrune) prune++
    }
    return { drift, unhealthy, prune, total: allRows.filter(r => !r.synthetic).length }
  }, [allRows])

  const visibleRows = useMemo(() => {
    return allRows.filter(r => {
      if (!matchesResourceFilter(r, resFilter)) return false
      if (!nameQuery.trim()) return true
      if (r.synthetic) return true
      return matchesNameQuery(r.name, nameQuery)
        || matchesNameQuery(r.namespace, nameQuery)
        || matchesNameQuery(r.kind, nameQuery)
    })
  }, [allRows, resFilter, nameQuery])

  /** Kind column width = longest visible Kind label (no empty gap after short chips). */
  const kindColStyle = useMemo(() => {
    let max = 8
    for (const r of visibleRows) {
      max = Math.max(max, argoKindShort(r.kind).length)
    }
    return { ['--argo-kind-col' as string]: `calc(${max}ch + 1rem)` }
  }, [visibleRows])

  const selected = useMemo(
    () => (selectedKey ? allRows.find(r => r.key === selectedKey) ?? null : null),
    [allRows, selectedKey],
  )

  useEffect(() => {
    if (selectedKey && !allRows.some(r => r.key === selectedKey)) {
      setSelectedKey(null)
    }
  }, [allRows, selectedKey])

  async function doRefresh() {
    setError('')
    try {
      await api.refreshArgoApplication(profile, namespace, name)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Refresh failed')
    }
  }

  async function confirmSync() {
    if (syncing) return
    setSyncing(true)
    setSyncError('')
    try {
      await api.syncArgoApplication(profile, namespace, name)
      setSyncOpen(false)
      await load()
    } catch (e) {
      setSyncError(e instanceof Error ? e.message : 'Sync failed')
    } finally {
      setSyncing(false)
    }
  }

  function tipBtn(label: string, onClick: () => void, icon: ReactNode, extraClass = '') {
    return (
      <button
        type="button"
        className={`row-action-btn${extraClass}`}
        aria-label={label}
        onClick={onClick}
        onMouseEnter={e => {
          const { x, y } = fixedAnchorCenterTop(e.currentTarget)
          setTip({ text: label, x, y })
        }}
        onMouseLeave={() => setTip(null)}
      >
        {icon}
      </button>
    )
  }

  const history = detail?.history || []
  const prevHistory = history.length > 1
    ? [...history].sort((a, b) => b.id - a.id)[1]
    : null

  function toggleFilter(f: ResourceFilter) {
    setResFilter(cur => (cur === f ? 'all' : f))
  }

  return (
    <div className="argo-detail-page">
      <div className="argo-detail-crumb">
        <button
          type="button"
          className="argo-detail-back"
          onClick={() => {
            if (crumbTrail && crumbTrail.length > 1 && onCrumbTo) onCrumbTo(crumbTrail.length - 2)
            else onBack()
          }}
        >
          <ArrowLeft size={14} />
          {crumbTrail && crumbTrail.length > 1
            ? crumbTrail[crumbTrail.length - 2].name
            : 'Argo CD'}
        </button>
        {(crumbTrail && crumbTrail.length > 0 ? crumbTrail : [{ namespace, name }]).map((c, i, arr) => (
          <span key={`${c.namespace}/${c.name}`} className="argo-detail-crumb-seg">
            <span className="argo-detail-crumb-sep">/</span>
            {i < arr.length - 1 && onCrumbTo ? (
              <button
                type="button"
                className="argo-detail-crumb-link"
                onClick={() => onCrumbTo(i)}
              >
                {c.name}
              </button>
            ) : (
              <span className="argo-detail-crumb-name">{c.name}</span>
            )}
          </span>
        ))}
      </div>

      {loading && !detail && <div className="cv-loading">Loading application…</div>}
      <ErrorReconnectBanner error={error || null} onReconnect={() => { void load() }} />

      {detail && (
        <>
          <div className="argo-detail-hd">
            <div className="argo-detail-hd-left">
              <h2 className="argo-detail-title">{detail.name}</h2>
              {detail.syncStatus && (
                <span className={`badge ${argoSyncBadgeClass(detail.syncStatus)}`}>{detail.syncStatus}</span>
              )}
              {detail.healthStatus && (
                <span className={`badge ${argoHealthBadgeClass(detail.healthStatus)}`}>{detail.healthStatus}</span>
              )}
            </div>
            <div className="argo-detail-hd-actions">
              {tipBtn('Refresh', () => { void doRefresh() }, <RotateCcw size={14} />)}
              {tipBtn(
                prevHistory
                  ? `Rollback / History (${prevHistory.revision.slice(0, 7)})`
                  : 'History',
                () => setHistoryOpen(true),
                prevHistory ? <Undo2 size={14} /> : <History size={14} />,
              )}
              <button
                type="button"
                className="page-header-btn argo-detail-sync-btn"
                onClick={() => { setSyncError(''); setSyncOpen(true) }}
              >
                <RefreshCw size={14} style={{ marginRight: 6 }} />
                Sync…
              </button>
            </div>
          </div>

          <div className="argo-detail-metabar">
            <span><em>Project</em><span>{detail.project || '—'}</span></span>
            <span><em>Repo</em><span title={detail.repoURL}>{shortRepo(detail.repoURL)}</span></span>
            <span><em>Revision</em><span>{detail.revision || detail.targetRevision || '—'}</span></span>
            <span><em>Dest</em><span>{detail.destNamespace || '—'}</span></span>
            <span><em>Auto-sync</em><span>{detail.autoSync ? 'enabled' : 'disabled'}</span></span>
          </div>

          <div className="argo-detail-tree">
            <div className="argo-detail-tree-hd">
              <div className="argo-detail-tree-title">
                {treeAvailable ? 'Resource tree' : 'Resources'}
                <span className="argo-detail-tree-count">{counts.total}</span>
              </div>
              <div className="argo-detail-tree-tools">
                <NameFilterInput
                  value={nameQuery}
                  onChange={setNameQuery}
                  placeholder="Filter resources…"
                />
                <div className="argo-detail-filter-chips">
                  <button
                    type="button"
                    className={`argo-chip${resFilter === 'all' ? ' sel' : ''}`}
                    onClick={() => setResFilter('all')}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    className={`argo-chip argo-chip-warn${resFilter === 'drift' ? ' sel' : ''}`}
                    onClick={() => toggleFilter('drift')}
                    disabled={counts.drift === 0}
                  >
                    <span className="argo-chip-dot" />
                    Drift {counts.drift}
                  </button>
                  <button
                    type="button"
                    className={`argo-chip argo-chip-danger${resFilter === 'unhealthy' ? ' sel' : ''}`}
                    onClick={() => toggleFilter('unhealthy')}
                    disabled={counts.unhealthy === 0}
                  >
                    <span className="argo-chip-dot" />
                    Unhealthy {counts.unhealthy}
                  </button>
                  <button
                    type="button"
                    className={`argo-chip argo-chip-warn${resFilter === 'prune' ? ' sel' : ''}`}
                    onClick={() => toggleFilter('prune')}
                    disabled={counts.prune === 0}
                  >
                    <span className="argo-chip-dot" />
                    Prune {counts.prune}
                  </button>
                </div>
              </div>
            </div>

            {!treeAvailable && (
              <div className="argo-detail-tree-note">
                Showing Application status resources (problems first).
                {tree?.reason ? ` Ownership tree unavailable: ${tree.reason}` : ''}
                {onOpenApplication ? ' Click an Application to open it.' : ''}
              </div>
            )}

            {allRows.length <= 1 && (
              <EmptyState
                compact
                title="No resources reported"
                hint="Refresh the application, or wait for Argo CD to populate status.resources."
              />
            )}

            {allRows.length > 1 && visibleRows.length === 0 && (
              <EmptyState
                compact
                title="No resources match"
                hint="Clear the name filter or switch the status chip."
              />
            )}

            {visibleRows.length > 0 && (
              <div className="argo-detail-tree-rows" style={kindColStyle}>
                {visibleRows.map(row => {
                  const isChildApp = row.kind === 'Application' && !row.synthetic && !!onOpenApplication
                  const canOpenInfo = !row.synthetic && row.kind !== 'Application' && row.healthStatus !== 'Missing'
                  return (
                    <ArgoResourceRow
                      key={row.key}
                      row={row}
                      selected={selectedKey === row.key}
                      openable={isChildApp || canOpenInfo}
                      onSelect={() => openResource(row)}
                      onOpen={() => openResource(row)}
                    />
                  )
                })}
              </div>
            )}

            {selected && !selected.synthetic && selected.healthStatus === 'Missing' && !infoTarget && (
              <div className="argo-detail-sel">
                <div className="argo-detail-sel-title">
                  {selected.kind}{' '}
                  <strong>{selected.namespace ? `${selected.namespace}/` : ''}{selected.name}</strong>
                </div>
                <div className="argo-detail-sel-grid">
                  <span>Resource is missing in the cluster — nothing to open yet.</span>
                  {selected.healthMsg && (
                    <span className="argo-detail-sel-msg"><em>Message</em> {selected.healthMsg}</span>
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {tip && createPortal(
        <span className="row-action-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</span>,
        document.body,
      )}

      {infoTarget && (
        <ResourceInfoOverlay
          profile={profile}
          target={infoTarget}
          onClose={() => setInfoTarget(null)}
        />
      )}

      {syncOpen && detail && (
        <ArgoSyncApprovalDrawer
          profile={profile}
          detail={detail}
          syncing={syncing}
          error={syncError || undefined}
          onReject={() => { if (!syncing) setSyncOpen(false) }}
          onApprove={() => { void confirmSync() }}
        />
      )}

      {historyOpen && detail && (
        <ArgoHistoryDialog
          profile={profile}
          name={detail.name}
          namespace={detail.namespace}
          history={detail.history || []}
          onClose={() => setHistoryOpen(false)}
          onRolledBack={() => { void load() }}
        />
      )}
    </div>
  )
}
