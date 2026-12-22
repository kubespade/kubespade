import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, History, List, Network, RefreshCw, RotateCcw, Undo2 } from 'lucide-react'
import { api } from '../api/client'
import { ArgoHistoryDialog } from './ArgoHistoryDialog'
import { ArgoResourceTreeGraph } from './ArgoResourceTreeGraph'
import {
  ArgoResourceRow,
  argoHealthBadgeClass,
  argoKindShort,
  argoSyncBadgeClass,
  type ArgoResourceRowModel,
} from './ArgoResourceRow'
import { ArgoSyncApprovalDrawer } from './ArgoSyncApprovalDrawer'
import { EmptyState } from './EmptyState'
import { ErrorReconnectBanner } from './ErrorReconnectBanner'
import { NameFilterInput, matchesNameQuery } from './NameFilterInput'
import { useEscapeKey } from '../hooks/useEscapeKey'
import { useEventSource } from '../hooks/useEventSource'
import { argoResourceToInfoTarget } from '../lib/argoInfoTarget'
import {
  buildArgoFlatPresent,
  buildArgoTreePresent,
  flattenArgoTreePresent,
  isArgoNodeCollapsed,
  type ArgoTreePresentRow,
} from '../lib/argoTreePresent'
import { ResourceInfoOverlay } from './ResourceInfoOverlay'
import type { InfoTarget } from './ResourceInfoPanel'
import type {
  ArgoApplicationDetail as ArgoDetail,
  ArgoTreeResult,
} from '../types'
import { fixedAnchorCenterTop } from '../lib/uiZoom'

const BAD_HEALTH = new Set(['Degraded', 'Missing'])

type ResourceFilter = 'all' | 'drift' | 'unhealthy' | 'prune'

function matchesResourceFilter(r: ArgoTreePresentRow, f: ResourceFilter): boolean {
  if (r.healthyRsGroup) return f === 'all'
  if (r.synthetic) return true
  if (f === 'all') return true
  if (f === 'drift') return r.syncStatus === 'OutOfSync' || !!r.requiresPrune
  if (f === 'unhealthy') return BAD_HEALTH.has(r.healthStatus) || r.healthStatus === 'Progressing'
  if (f === 'prune') return !!r.requiresPrune
  return true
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
  const [refreshing, setRefreshing] = useState(false)
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null)
  const [pendingOpenSync, setPendingOpenSync] = useState(initialOpenSync)
  const [resFilter, setResFilter] = useState<ResourceFilter>('all')
  const [nameQuery, setNameQuery] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [infoTarget, setInfoTarget] = useState<InfoTarget | null>(null)
  const [collapseOverride, setCollapseOverride] = useState<Record<string, boolean>>({})
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [view, setView] = useState<'list' | 'graph'>('list')
  const [graphScale, setGraphScale] = useState(1)
  const [graphFit, setGraphFit] = useState(0)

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
    setCollapseOverride({})
    setExpandedGroups({})
    void load()
  }, [profile, namespace, name])

  // Live updates: subscribe to the watch-driven SSE stream so pod/rollout
  // changes appear in real time instead of on a polling interval. The backend
  // watches the Application CR + workload kinds and pushes a combined
  // { detail, tree } snapshot (debounced) on every cluster change. The initial
  // load() still paints first; the stream also emits a snapshot on connect.
  useEventSource(api.argoApplicationTreeWatchUrl(profile, namespace, name), {
    onMessage: (e) => {
      try {
        const msg = JSON.parse(e.data) as { type?: string; detail?: ArgoDetail; tree?: ArgoTreeResult }
        if (msg.type === 'snapshot') {
          if (msg.detail) setDetail(msg.detail)
          if (msg.tree) setTree(msg.tree)
        }
      } catch { /* ignore malformed frame */ }
    },
  })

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

  const bag = useMemo(() => {
    if (!detail) return null
    if (treeAvailable && tree) return buildArgoTreePresent(detail, tree)
    return buildArgoFlatPresent(detail)
  }, [detail, tree, treeAvailable])

  const flattenOpts = useMemo(() => ({
    collapseOverride,
    expandedGroups,
    nameQuery,
    matchesName: matchesNameQuery,
    resFilter: (r: ArgoTreePresentRow) => matchesResourceFilter(r, resFilter),
  }), [collapseOverride, expandedGroups, nameQuery, resFilter])

  const visibleRows = useMemo(() => {
    if (!bag) return []
    return flattenArgoTreePresent(bag, flattenOpts)
  }, [bag, flattenOpts])

  const counts = useMemo(() => {
    if (!bag) return { drift: 0, unhealthy: 0, prune: 0, total: 0 }
    let drift = 0, unhealthy = 0, prune = 0, total = 0
    for (const n of bag.byKey.values()) {
      if (n.synthetic) continue
      total++
      if (n.syncStatus === 'OutOfSync' || n.requiresPrune) drift++
      if (BAD_HEALTH.has(n.healthStatus) || n.healthStatus === 'Progressing') unhealthy++
      if (n.requiresPrune) prune++
    }
    return { drift, unhealthy, prune, total }
  }, [bag])

  /** Kind column width = longest visible Kind short label. */
  const kindColStyle = useMemo(() => {
    let max = 6
    for (const r of visibleRows) {
      max = Math.max(max, argoKindShort(r.kind).length)
    }
    return { ['--argo-kind-col' as string]: `calc(${Math.min(max, 8)}ch + 1.2rem)` }
  }, [visibleRows])

  const selected = useMemo(
    () => (selectedKey && bag ? bag.byKey.get(selectedKey) ?? null : null),
    [bag, selectedKey],
  )

  useEffect(() => {
    if (selectedKey && bag && !bag.byKey.has(selectedKey)) {
      setSelectedKey(null)
    }
  }, [bag, selectedKey])

  async function doRefresh() {
    if (refreshing) return
    setRefreshing(true)
    setError('')
    try {
      await api.refreshArgoApplication(profile, namespace, name)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Refresh failed')
    } finally {
      setRefreshing(false)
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

  function toggleCollapse(row: ArgoTreePresentRow) {
    if (row.healthyRsGroup) {
      setExpandedGroups(g => ({ ...g, [row.key]: !g[row.key] }))
      return
    }
    const currently = isArgoNodeCollapsed(row, flattenOpts)
    setCollapseOverride(o => ({ ...o, [row.key]: !currently }))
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
              {refreshing && (
                <span className="argo-refreshing"><span className="argo-refreshing-dot" />Refreshing…</span>
              )}
            </div>
            <div className="argo-detail-hd-actions">
              {tipBtn(
                refreshing ? 'Refreshing…' : 'Refresh',
                () => { void doRefresh() },
                <RotateCcw size={14} />,
                refreshing ? ' is-refreshing' : '',
              )}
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
              <div className="argo-detail-view-toggle" role="group" aria-label="Tree view">
                <button
                  type="button"
                  className={`argo-view-btn${view === 'list' ? ' sel' : ''}`}
                  onClick={() => setView('list')}
                  aria-label="List view"
                  aria-pressed={view === 'list'}
                >
                  <List size={13} />
                </button>
                <button
                  type="button"
                  className={`argo-view-btn${view === 'graph' ? ' sel' : ''}`}
                  onClick={() => setView('graph')}
                  aria-label="Graph view"
                  aria-pressed={view === 'graph'}
                >
                  <Network size={13} />
                </button>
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
                {view === 'graph' && (
                  <div className="argo-graph-zoomctl">
                    <button type="button" onClick={() => setGraphScale(s => Math.min(2, Math.max(0.35, s - 0.15)))} aria-label="Zoom out">−</button>
                    <span className="argo-graph-zoom">{Math.round(graphScale * 100)}%</span>
                    <button type="button" onClick={() => setGraphScale(s => Math.min(2, Math.max(0.35, s + 0.15)))} aria-label="Zoom in">+</button>
                    <button type="button" onClick={() => { setGraphScale(1); setGraphFit(n => n + 1) }} aria-label="Reset view" title="Reset view">⤢</button>
                  </div>
                )}
              </div>
            </div>

            {treeAvailable && tree?.source === 'cluster' && (
              <div className="argo-detail-tree-note">
                Tree from live cluster (pods via owner references).
                {onOpenApplication ? ' Click an Application to open it.' : ''}
              </div>
            )}
            {treeAvailable && tree?.source === 'argocd-server' && (
              <div className="argo-detail-tree-note">
                Tree from Argo CD server.
                {onOpenApplication ? ' Click an Application to open it.' : ''}
              </div>
            )}
            {!treeAvailable && (
              <div className="argo-detail-tree-note">
                Showing Application status resources (problems first).
                {onOpenApplication ? ' Click an Application to open it.' : ''}
              </div>
            )}

            {counts.total === 0 && (
              <EmptyState
                compact
                title="No resources reported"
                hint="Refresh the application, or wait for Argo CD to populate status.resources."
              />
            )}

            {counts.total > 0 && visibleRows.length === 0 && (
              <EmptyState
                compact
                title="No resources match"
                hint="Clear the name filter or switch the status chip."
              />
            )}

            {view === 'list' && visibleRows.length > 0 && (
              <div className="argo-detail-tree-rows" style={kindColStyle} role="tree">
                {visibleRows.map(row => {
                  const isGroup = !!row.healthyRsGroup
                  const isChildApp = row.kind === 'Application' && !row.synthetic && !!onOpenApplication
                  const canOpenInfo = !row.synthetic && !isGroup && row.kind !== 'Application' && row.healthStatus !== 'Missing'
                  const hasChildren = (row.childKeys?.length || 0) > 0
                  const collapsed = isArgoNodeCollapsed(row, flattenOpts)
                  return (
                    <ArgoResourceRow
                      key={row.key}
                      row={row}
                      connector={row.connector}
                      selected={selectedKey === row.key}
                      openable={isChildApp || canOpenInfo}
                      hasChildren={hasChildren}
                      collapsed={collapsed}
                      groupChip={isGroup}
                      onToggleCollapse={() => toggleCollapse(row)}
                      onSelect={() => openResource(row)}
                      onOpen={() => openResource(row)}
                    />
                  )
                })}
              </div>
            )}

            {view === 'graph' && counts.total > 0 && bag && (
              <ArgoResourceTreeGraph
                bag={bag}
                isCollapsed={row => isArgoNodeCollapsed(row, flattenOpts)}
                selectedKey={selectedKey}
                onSelect={openResource}
                onToggleCollapse={toggleCollapse}
                scale={graphScale}
                onScaleChange={setGraphScale}
                fitNonce={graphFit}
              />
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
