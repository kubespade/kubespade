import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  RefreshCw, RotateCcw, ChevronRight, ChevronDown, AlertTriangle, Filter, CheckSquare, Search, X,
} from 'lucide-react'
import { api } from '../api/client'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { EmptyState } from '../components/EmptyState'
import { ErrorReconnectBanner } from '../components/ErrorReconnectBanner'
import { matchesNameQuery } from '../components/NameFilterInput'
import { ArgoApplicationDetail } from '../components/ArgoApplicationDetail'
import { usePolledResource } from '../hooks/usePolledResource'
import type { ArgoApplication } from '../types'
import { formatAge } from '../lib/formatAge'
import { fixedAnchorCenterTop } from '../lib/uiZoom'

const BAD_HEALTH = new Set(['Degraded', 'Missing'])

type GroupBy = 'project' | 'namespace' | 'destination'

function syncStatusClass(status: string): string {
  switch (status) {
    case 'Synced': return 'ok'
    case 'OutOfSync': return 'warn'
    default: return 'muted'
  }
}

function healthStatusClass(status: string): string {
  switch (status) {
    case 'Healthy': return 'ok'
    case 'Progressing': return 'info'
    case 'Suspended': return 'warn'
    case 'Degraded':
    case 'Missing': return 'danger'
    default: return 'muted'
  }
}

function StatusDot({ label, tone }: { label: string; tone: string }) {
  if (!label) return <span className="argo-status muted">—</span>
  return (
    <span className={`argo-status ${tone}`}>
      <span className="argo-status-dot" />
      {label}
    </span>
  )
}

function shortRepo(url: string): string {
  if (!url) return '—'
  try {
    const u = new URL(url.replace(/^git@([^:]+):/, 'https://$1/'))
    const path = u.pathname.replace(/\.git$/, '').replace(/^\//, '')
    return path || u.host
  } catch {
    return url
  }
}

function shortDestCluster(server: string): string {
  if (!server) return 'in-cluster'
  if (server.includes('kubernetes.default')) return 'in-cluster'
  try {
    const u = new URL(server)
    return u.host || server
  } catch {
    return server.length > 36 ? `${server.slice(0, 33)}…` : server
  }
}

function appKey(a: ArgoApplication): string {
  return `${a.namespace}/${a.name}`
}

function needsAttention(a: ArgoApplication): boolean {
  if (a.syncStatus === 'OutOfSync') return true
  return a.healthStatus !== '' && a.healthStatus !== 'Healthy'
}

function attnRank(a: ArgoApplication): number {
  let r = 0
  if (BAD_HEALTH.has(a.healthStatus)) r += 100
  if (a.syncStatus === 'OutOfSync') r += 10
  if (a.healthStatus === 'Progressing') r += 1
  return r
}

function groupKey(a: ArgoApplication, by: GroupBy): string {
  if (by === 'namespace') return a.namespace || '—'
  if (by === 'destination') return shortDestCluster(a.destServer)
  return a.project || 'default'
}

/** True when this app is managed by another Application that exists in the list. */
function isNestedChild(a: ArgoApplication, keys: Set<string>): boolean {
  if (!a.parentName || !a.parentNamespace) return false
  const pk = `${a.parentNamespace}/${a.parentName}`
  return pk !== appKey(a) && keys.has(pk)
}

export function ArgoApplicationsPage({ profile }: { profile: string }) {
  const { data, loading, error, reload } = usePolledResource(
    () => api.listArgoApplications(profile),
    [profile],
    {
      initial: { available: true, items: [] as ArgoApplication[] },
      errorLabel: 'Failed to load Argo CD applications',
    },
  )
  const apps = data.items
  const available = data.available
  const [nameQuery, setNameQuery] = useState('')
  const [syncFilter, setSyncFilter] = useState<string | null>(null)
  const [healthFilter, setHealthFilter] = useState<string | null>(null)
  const [projectFilter, setProjectFilter] = useState<string | null>(null)
  const [groupBy, setGroupBy] = useState<GroupBy>('project')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [openOverride, setOpenOverride] = useState<Record<string, boolean>>({})
  const [actionError, setActionError] = useState('')
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null)
  /** Stack for app-of-apps drill-down (last = current detail). */
  const [navStack, setNavStack] = useState<{ namespace: string; name: string; openSync?: boolean }[]>([])
  const [checked, setChecked] = useState<Set<string>>(() => new Set())
  const [batchConfirm, setBatchConfirm] = useState(false)
  const [batchSyncing, setBatchSyncing] = useState(false)
  const [batchError, setBatchError] = useState('')
  /** null until ↑/↓ — avoid a permanent “selected” outline on the first row. */
  const [focusIdx, setFocusIdx] = useState<number | null>(null)
  const filtersRef = useRef<HTMLDivElement>(null)

  const showProjectCol = groupBy !== 'project'
  const gridClass = showProjectCol ? 'argo-grid show-project' : 'argo-grid'

  const projects = useMemo(() => {
    const set = new Set<string>()
    for (const a of apps) set.add(a.project || 'default')
    return [...set].sort((x, y) => x.localeCompare(y))
  }, [apps])

  let cSynced = 0, cOutOfSync = 0, cHealthy = 0, cProgressing = 0, cDegraded = 0
  for (const a of apps) {
    if (a.syncStatus === 'Synced') cSynced++
    else if (a.syncStatus === 'OutOfSync') cOutOfSync++
    if (a.healthStatus === 'Healthy') cHealthy++
    else if (a.healthStatus === 'Progressing') cProgressing++
    else if (BAD_HEALTH.has(a.healthStatus)) cDegraded++
  }

  function matchesFilters(a: ArgoApplication): boolean {
    if (syncFilter && a.syncStatus !== syncFilter) return false
    if (healthFilter) {
      if (healthFilter === 'Degraded') {
        if (!BAD_HEALTH.has(a.healthStatus)) return false
      } else if (a.healthStatus !== healthFilter) return false
    }
    if (projectFilter && (a.project || 'default') !== projectFilter) return false
    return true
  }

  const appKeys = useMemo(() => new Set(apps.map(appKey)), [apps])
  const searching = nameQuery.trim() !== ''
  const activeFilterCount =
    (syncFilter ? 1 : 0) + (healthFilter ? 1 : 0) + (projectFilter ? 1 : 0)
  const filtering = activeFilterCount > 0

  const filtered = apps.filter(a =>
    (matchesNameQuery(a.name, nameQuery)
      || matchesNameQuery(a.namespace, nameQuery)
      || matchesNameQuery(a.project, nameQuery)
      || matchesNameQuery(a.destNamespace, nameQuery)
      || matchesNameQuery(a.destServer, nameQuery)
      || matchesNameQuery(a.path, nameQuery))
    && matchesFilters(a),
  )

  /**
   * Nested children stay out of the main list — open the parent to see them.
   * Search and status chips (Synced / Healthy / …) include them so matches are visible.
   */
  const listApps = searching || filtering
    ? filtered
    : filtered.filter(a => !isNestedChild(a, appKeys))

  const childCountByParent = useMemo(() => {
    const m = new Map<string, number>()
    for (const a of apps) {
      if (!isNestedChild(a, appKeys)) continue
      const pk = `${a.parentNamespace}/${a.parentName}`
      m.set(pk, (m.get(pk) ?? 0) + 1)
    }
    return m
  }, [apps, appKeys])

  const attention = listApps.filter(needsAttention).sort((x, y) => attnRank(y) - attnRank(x))
  const attentionKeys = useMemo(() => new Set(attention.map(appKey)), [attention])

  /** Flat matches while searching — skip Project/Namespace group headers. */
  const searchResults = useMemo(
    () => listApps.slice().sort((a, b) => {
      const d = attnRank(b) - attnRank(a)
      return d !== 0 ? d : a.name.localeCompare(b.name)
    }),
    [listApps],
  )

  const groupMap = new Map<string, ArgoApplication[]>()
  for (const a of listApps) {
    const key = groupKey(a, groupBy)
    const arr = groupMap.get(key)
    if (arr) arr.push(a)
    else groupMap.set(key, [a])
  }
  const groups = [...groupMap.entries()]
    .map(([key, items]) => ({
      key,
      items: items.slice().sort((x, y) => x.name.localeCompare(y.name)),
    }))
    .sort((x, y) => x.key.localeCompare(y.key))

  function groupOpen(key: string, _anyAttention: boolean): boolean {
    // Default open so rows exist for keyboard nav; user can still collapse.
    // Filters / search still expand everything via list flattening above.
    return openOverride[key] ?? true
  }
  function toggleGroup(key: string, cur: boolean) {
    setOpenOverride(o => ({ ...o, [key]: !cur }))
  }

  function toggleChipSync(val: string) {
    setSyncFilter(f => (f === val ? null : val))
  }
  function toggleChipHealth(val: string) {
    setHealthFilter(f => (f === val ? null : val))
  }

  // Visible row order for keyboard / select-all (attention first, then open groups; no dupes).
  const visibleRows = useMemo(() => {
    if (searching) return searchResults
    const rows: ArgoApplication[] = []
    const seen = new Set<string>()
    for (const a of attention) {
      const k = appKey(a)
      if (!seen.has(k)) {
        seen.add(k)
        rows.push(a)
      }
    }
    for (const { key, items } of groups) {
      const anyAttention = items.some(needsAttention)
      if (!groupOpen(key, anyAttention)) continue
      for (const a of items) {
        const k = appKey(a)
        if (attentionKeys.has(k) || seen.has(k)) continue
        seen.add(k)
        rows.push(a)
      }
    }
    return rows
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openOverride drives groupOpen
  }, [searching, searchResults, attention, attentionKeys, groups, openOverride, groupBy])

  useEffect(() => {
    if (focusIdx == null) return
    if (visibleRows.length === 0) {
      setFocusIdx(null)
      return
    }
    if (focusIdx >= visibleRows.length) {
      setFocusIdx(visibleRows.length - 1)
    }
  }, [visibleRows.length, focusIdx])

  useEffect(() => {
    if (!filtersOpen) return
    function onDoc(e: MouseEvent) {
      if (filtersRef.current && !filtersRef.current.contains(e.target as Node)) {
        setFiltersOpen(false)
      }
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [filtersOpen])

  useEffect(() => {
    if (navStack.length > 0 || batchConfirm) return
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null
      const inArgoSearch = !!t?.closest?.('.argo-search')
      const inField = !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable))
      // From the always-visible search box, only ↑/↓ steal focus for list nav (typing still works).
      if (inField) {
        if (!(inArgoSearch && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) return
      }
      if (visibleRows.length === 0) return
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (inArgoSearch) (t as HTMLElement).blur()
        setFocusIdx(i => {
          if (i == null) return 0
          return Math.min(visibleRows.length - 1, i + 1)
        })
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (inArgoSearch) (t as HTMLElement).blur()
        setFocusIdx(i => {
          if (i == null) return 0
          return Math.max(0, i - 1)
        })
      } else if (e.key === 'Enter') {
        if (focusIdx == null) return
        e.preventDefault()
        const a = visibleRows[focusIdx]
        if (a) setNavStack([{ namespace: a.namespace, name: a.name }])
      } else if (e.key === 's' || e.key === 'S') {
        if (e.metaKey || e.ctrlKey || e.altKey || focusIdx == null) return
        e.preventDefault()
        const a = visibleRows[focusIdx]
        if (a) setNavStack([{ namespace: a.namespace, name: a.name, openSync: true }])
      } else if (e.key === ' ' && !e.metaKey && !e.ctrlKey) {
        if (focusIdx == null) return
        e.preventDefault()
        const a = visibleRows[focusIdx]
        if (a) toggleChecked(appKey(a))
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [navStack.length, batchConfirm, visibleRows, focusIdx])

  useEffect(() => {
    if (focusIdx == null) return
    const el = document.querySelector('.argo-card.focus')
    el?.scrollIntoView({ block: 'nearest' })
  }, [focusIdx])

  function toggleChecked(key: string) {
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleSelectVisible() {
    const keys = visibleRows.map(appKey)
    const allOn = keys.length > 0 && keys.every(k => checked.has(k))
    setChecked(prev => {
      const next = new Set(prev)
      if (allOn) {
        for (const k of keys) next.delete(k)
      } else {
        for (const k of keys) next.add(k)
      }
      return next
    })
  }

  const checkedApps = listApps.filter(a => checked.has(appKey(a)))

  async function doRefresh(app: ArgoApplication) {
    setActionError('')
    try {
      await api.refreshArgoApplication(profile, app.namespace, app.name)
      reload()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Refresh failed')
    }
  }

  async function confirmBatchSync() {
    if (batchSyncing || checkedApps.length === 0) return
    setBatchSyncing(true)
    setBatchError('')
    const failures: string[] = []
    for (const a of checkedApps) {
      try {
        await api.syncArgoApplication(profile, a.namespace, a.name)
      } catch (e) {
        failures.push(`${a.name}: ${e instanceof Error ? e.message : 'failed'}`)
      }
    }
    setBatchSyncing(false)
    if (failures.length > 0) {
      setBatchError(`${failures.length} failed — ${failures.slice(0, 3).join('; ')}`)
      return
    }
    setBatchConfirm(false)
    setChecked(new Set())
    reload()
  }

  function tipBtn(label: string, onClick: () => void, icon: ReactNode, extraClass = '') {
    return (
      <button
        type="button"
        className={`row-action-btn${extraClass}`}
        aria-label={label}
        onClick={e => { e.stopPropagation(); onClick() }}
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

  function Row({ a, rowIndex, showCta }: { a: ArgoApplication; rowIndex: number; showCta?: boolean }) {
    const attn = needsAttention(a)
    const deg = BAD_HEALTH.has(a.healthStatus)
    const key = appKey(a)
    const isChecked = checked.has(key)
    const isFocused = focusIdx != null && rowIndex >= 0 && rowIndex === focusIdx
    const nestedN = childCountByParent.get(key) ?? 0
    const underParent = searching && isNestedChild(a, appKeys)
    const subParts = [
      underParent && a.parentName ? `under ${a.parentName}` : null,
      a.path || null,
      a.namespace !== 'argocd' ? a.namespace : null,
    ].filter(Boolean)
    const sub = [...new Set(subParts)].join(' · ')
    const ageLabel = a.age ? formatAge(Date.now(), a.age) : ''
    const nameTitle = [sub || a.namespace, ageLabel ? `age ${ageLabel}` : null].filter(Boolean).join(' · ')
    const openApp = () => setNavStack([{ namespace: a.namespace, name: a.name }])
    const openSync = () => setNavStack([{ namespace: a.namespace, name: a.name, openSync: true }])

    return (
      <div
        className={`argo-card${attn ? ' attn' : ''}${deg ? ' deg' : ''}${isFocused ? ' focus' : ''}${isChecked ? ' checked' : ''}`}
        role="row"
        aria-selected={isFocused}
      >
        <div className={`${gridClass} argo-row`}>
          <label className="argo-check" onClick={e => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={isChecked}
              onChange={() => toggleChecked(key)}
              aria-label={`Select ${a.name}`}
            />
          </label>
          <div className="argo-name-cell">
            <div className="argo-name-stack">
              <span className="argo-name-line">
                <button
                  type="button"
                  className="argo-name-btn"
                  title={nameTitle || undefined}
                  onClick={openApp}
                >
                  <span className="argo-name">{a.name}</span>
                </button>
                {nestedN > 0 && (
                  <button
                    type="button"
                    className="argo-nested-badge"
                    title="Open app to see nested Applications"
                    onClick={openApp}
                  >
                    {nestedN} nested
                  </button>
                )}
              </span>
              <button
                type="button"
                className="argo-name-btn argo-name-sub-btn"
                title={nameTitle || undefined}
                onClick={openApp}
              >
                <span className="argo-name-sub">{sub || a.namespace}</span>
              </button>
            </div>
          </div>
          {showProjectCol && <span className="argo-muted argo-col-project">{a.project || '—'}</span>}
          <span className="argo-col-sync">
            <StatusDot label={a.syncStatus} tone={syncStatusClass(a.syncStatus)} />
          </span>
          <span className="argo-col-health">
            <StatusDot label={a.healthStatus} tone={healthStatusClass(a.healthStatus)} />
          </span>
          <span className="argo-repo argo-col-repo" title={a.repoURL || undefined}>{shortRepo(a.repoURL)}</span>
          <span className="argo-rev argo-col-rev" title={a.targetRevision ? `target ${a.targetRevision}` : undefined}>
            {a.revision || a.targetRevision || '—'}
          </span>
          <span className="argo-muted argo-col-dest" title={a.destServer || undefined}>{a.destNamespace || '—'}</span>
          <div className="row-actions argo-col-actions">
            {tipBtn('Refresh', () => { void doRefresh(a) }, <RotateCcw size={13} />)}
            {tipBtn(
              attn ? 'Review & sync' : 'Sync',
              openSync,
              <RefreshCw size={13} />,
              attn ? ' row-action-accent' : '',
            )}
          </div>
        </div>
        {showCta && attn && (
          <div className="argo-card-footer">
            <span className="argo-card-footer-hint">
              {a.syncStatus === 'OutOfSync'
                ? 'Out of sync with Git'
                : BAD_HEALTH.has(a.healthStatus)
                  ? `Health: ${a.healthStatus}`
                  : 'Needs review'}
            </span>
            <button type="button" className="argo-card-cta" onClick={openSync}>
              Review diff &amp; sync →
            </button>
          </div>
        )}
      </div>
    )
  }

  const current = navStack.length > 0 ? navStack[navStack.length - 1] : null
  if (current) {
    return (
      <ArgoApplicationDetail
        profile={profile}
        namespace={current.namespace}
        name={current.name}
        initialOpenSync={current.openSync === true}
        crumbTrail={navStack.map(s => ({ namespace: s.namespace, name: s.name }))}
        onBack={() => {
          setNavStack(s => {
            const next = s.slice(0, -1)
            if (next.length === 0) reload()
            return next
          })
        }}
        onCrumbTo={index => {
          setNavStack(s => s.slice(0, index + 1))
        }}
        onOpenApplication={(ns, appName) => {
          setNavStack(s => [...s.map(({ namespace: n, name: nm }) => ({ namespace: n, name: nm })), { namespace: ns, name: appName }])
        }}
      />
    )
  }

  const hasApps = available && apps.length > 0
  const visibleKeys = visibleRows.map(appKey)
  const allVisibleChecked = visibleKeys.length > 0 && visibleKeys.every(k => checked.has(k))
  const someVisibleChecked = visibleKeys.some(k => checked.has(k))
  const showAttentionSection = attention.length > 0

  const colHead = (
    <div className={`${gridClass} argo-colhead`}>
      <label className="argo-check">
        <input
          type="checkbox"
          checked={allVisibleChecked}
          ref={el => {
            if (el) el.indeterminate = someVisibleChecked && !allVisibleChecked
          }}
          onChange={toggleSelectVisible}
          aria-label="Select visible applications"
        />
      </label>
      <div className="argo-col-name">Name</div>
      {showProjectCol && <div className="argo-col-project">Project</div>}
      <div className="argo-col-sync">Sync</div>
      <div className="argo-col-health">Health</div>
      <div className="argo-col-repo">Repo</div>
      <div className="argo-col-rev">Revision</div>
      <div className="argo-col-dest">Dest</div>
      <div className="argo-col-actions">Actions</div>
    </div>
  )

  const rowIndexByKey = new Map(visibleRows.map((a, i) => [appKey(a), i]))

  const filtersPanel = (
    <div className="argo-filters-wrap" ref={filtersRef}>
      <button
        type="button"
        className={`argo-toolbar-btn${filtersOpen || activeFilterCount > 0 ? ' sel' : ''}`}
        onClick={() => setFiltersOpen(o => !o)}
        aria-expanded={filtersOpen}
      >
        <Filter size={13} />
        Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
      </button>
      {filtersOpen && (
        <div className="argo-filters-panel">
          <label className="argo-filters-field">
            Sync
            <select
              value={syncFilter || ''}
              onChange={e => setSyncFilter(e.target.value || null)}
            >
              <option value="">Any</option>
              <option value="Synced">Synced</option>
              <option value="OutOfSync">OutOfSync</option>
            </select>
          </label>
          <label className="argo-filters-field">
            Health
            <select
              value={healthFilter || ''}
              onChange={e => setHealthFilter(e.target.value || null)}
            >
              <option value="">Any</option>
              <option value="Healthy">Healthy</option>
              <option value="Progressing">Progressing</option>
              <option value="Degraded">Degraded / Missing</option>
            </select>
          </label>
          <label className="argo-filters-field">
            Project
            <select
              value={projectFilter || ''}
              onChange={e => setProjectFilter(e.target.value || null)}
            >
              <option value="">Any</option>
              {projects.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </label>
          {activeFilterCount > 0 && (
            <button
              type="button"
              className="argo-filters-clear"
              onClick={() => {
                setSyncFilter(null)
                setHealthFilter(null)
                setProjectFilter(null)
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      )}
    </div>
  )

  return (
    <div className="apps-page">
      <div className="argo-head">
        {hasApps && (
          <div className="argo-head-stats">
            <div className="argo-head-stats-main">
              <span className="argo-sum-count">{apps.length} applications</span>
              <span className="argo-sum-meta">{projects.length} project{projects.length !== 1 ? 's' : ''}</span>
              <span className="argo-sum-sep" />
              <button type="button" className={`argo-chip argo-chip-ok${syncFilter === 'Synced' ? ' sel' : ''}`} onClick={() => toggleChipSync('Synced')}>
                <span className="argo-chip-dot" />{cSynced} Synced
              </button>
              {cOutOfSync > 0 && (
                <button type="button" className={`argo-chip argo-chip-warn${syncFilter === 'OutOfSync' ? ' sel' : ''}`} onClick={() => toggleChipSync('OutOfSync')}>
                  <span className="argo-chip-dot" />{cOutOfSync} OutOfSync
                </button>
              )}
              <button type="button" className={`argo-chip argo-chip-ok${healthFilter === 'Healthy' ? ' sel' : ''}`} onClick={() => toggleChipHealth('Healthy')}>
                <span className="argo-chip-dot" />{cHealthy} Healthy
              </button>
              {cProgressing > 0 && (
                <button type="button" className={`argo-chip argo-chip-info${healthFilter === 'Progressing' ? ' sel' : ''}`} onClick={() => toggleChipHealth('Progressing')}>
                  <span className="argo-chip-dot" />{cProgressing} Progressing
                </button>
              )}
              {cDegraded > 0 && (
                <button type="button" className={`argo-chip argo-chip-danger${healthFilter === 'Degraded' ? ' sel' : ''}`} onClick={() => toggleChipHealth('Degraded')}>
                  <span className="argo-chip-dot" />{cDegraded} Degraded
                </button>
              )}
            </div>
            {!loading && !error && available && (
              <span className="last-updated argo-head-live"><span className="live-dot" />live</span>
            )}
          </div>
        )}

        <div className="argo-head-bar">
          <label className="argo-search">
            <Search size={14} className="argo-search-ic" aria-hidden />
            <input
              type="search"
              value={nameQuery}
              onChange={e => setNameQuery(e.target.value)}
              placeholder="Search applications…"
              aria-label="Search applications"
            />
            {nameQuery.trim() !== '' && (
              <button
                type="button"
                className="argo-search-clear"
                aria-label="Clear search"
                onClick={() => setNameQuery('')}
              >
                <X size={13} />
              </button>
            )}
          </label>
          <label className="argo-toolbar-label">
            Group by
            <select
              className="argo-toolbar-select"
              value={groupBy}
              onChange={e => {
                setGroupBy(e.target.value as GroupBy)
                setOpenOverride({})
              }}
            >
              <option value="project">Project</option>
              <option value="namespace">Namespace</option>
              <option value="destination">Destination cluster</option>
            </select>
          </label>
          {filtersPanel}
          <div className="argo-head-actions">
            <button
              type="button"
              className="argo-toolbar-btn"
              onClick={() => { setActionError(''); reload() }}
              disabled={loading}
            >
              <RotateCcw size={13} />
              Refresh all
            </button>
            <button
              type="button"
              className="page-header-btn argo-batch-sync"
              disabled={checkedApps.length === 0}
              onClick={() => { setBatchError(''); setBatchConfirm(true) }}
            >
              <CheckSquare size={14} style={{ marginRight: 6 }} />
              Sync selected{checkedApps.length > 0 ? ` (${checkedApps.length})` : ''}
            </button>
          </div>
        </div>
      </div>

      {loading && apps.length === 0 && available && (
        <div className="cv-loading">Loading Argo CD applications…</div>
      )}
      <ErrorReconnectBanner error={error || actionError || null} onReconnect={() => { setActionError(''); reload() }} />

      {!loading && !error && !available && (
        <div className="res-placeholder">
          <EmptyState
            title="Argo CD not found"
            hint="This cluster has no Application CRDs (argoproj.io). Install Argo CD, or open a cluster where it is already running."
          />
        </div>
      )}

      {!loading && !error && available && apps.length === 0 && (
        <div className="res-placeholder">
          <EmptyState title="No Argo CD applications" hint="Create an Application in this cluster to see sync and health here." />
        </div>
      )}

      {hasApps && listApps.length === 0 && (
        <div className="res-placeholder">
          <EmptyState compact title="No applications found" hint="Nothing matches this filter." />
        </div>
      )}

      {hasApps && listApps.length > 0 && (
        <div className="argo-list">
          {colHead}

          {searching ? (
            <div className="argo-rows">
              {searchResults.map(a => (
                <Row
                  key={`search-${appKey(a)}`}
                  a={a}
                  rowIndex={rowIndexByKey.get(appKey(a)) ?? -1}
                  showCta={needsAttention(a)}
                />
              ))}
            </div>
          ) : (
            <>
              {showAttentionSection && (
                <>
                  <div className="argo-group attn">
                    <AlertTriangle size={15} className="argo-group-ic" />
                    <span className="argo-group-name">Needs attention</span>
                    <span className="argo-group-roll">
                      {cOutOfSync > 0 && <span className="warn">{cOutOfSync} OutOfSync</span>}
                      {cOutOfSync > 0 && cDegraded > 0 && ' · '}
                      {cDegraded > 0 && <span className="danger">{cDegraded} Degraded</span>}
                    </span>
                    <span className="argo-group-count">{attention.length} apps</span>
                  </div>
                  <div className="argo-rows">
                    {attention.map(a => (
                      <Row
                        key={`attn-${appKey(a)}`}
                        a={a}
                        rowIndex={rowIndexByKey.get(appKey(a)) ?? -1}
                        showCta
                      />
                    ))}
                  </div>
                </>
              )}

              {groups.map(({ key, items }) => {
                const attnInGroup = items.filter(needsAttention).length
                const healthy = items.length - attnInGroup
                const anyAttention = attnInGroup > 0
                const open = groupOpen(key, anyAttention)
                const groupRows = showAttentionSection
                  ? items.filter(a => !attentionKeys.has(appKey(a)))
                  : items
                return (
                  <div key={key}>
                    <button type="button" className="argo-group argo-group-btn" onClick={() => toggleGroup(key, open)}>
                      {open ? <ChevronDown size={16} className="argo-chev" /> : <ChevronRight size={16} className="argo-chev" />}
                      <span className="argo-group-name">{key}</span>
                      <span className="argo-group-roll">
                        {anyAttention && showAttentionSection
                          ? (
                            <>
                              <span className="ok">{healthy} healthy</span>
                              {' · '}
                              <span className="warn">{attnInGroup} need attention (above)</span>
                            </>
                          )
                          : anyAttention
                            ? (
                              <>
                                <span className="ok">{healthy} healthy</span>
                                {' · '}
                                <span className="warn">{attnInGroup} need attention</span>
                              </>
                            )
                            : <span className="ok">all healthy &amp; synced</span>}
                      </span>
                      <span className="argo-group-count">{items.length} apps</span>
                    </button>
                    {open && groupRows.length > 0 && (
                      <div className="argo-rows">
                        {groupRows.map(a => (
                          <Row
                            key={`${key}-${appKey(a)}`}
                            a={a}
                            rowIndex={rowIndexByKey.get(appKey(a)) ?? -1}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </>
          )}
        </div>
      )}

      {tip && createPortal(
        <span className="row-action-tip" style={{ left: tip.x, top: tip.y }}>{tip.text}</span>,
        document.body,
      )}

      {batchConfirm && (
        <ConfirmDialog
          title={`Sync ${checkedApps.length} application${checkedApps.length !== 1 ? 's' : ''}?`}
          message="Argo CD will reconcile each selected Application to its desired Git state. This skips the per-app YAML diff drawer — open an app and use Sync… for a reviewable diff."
          confirmLabel={batchSyncing ? 'Syncing…' : 'Sync selected'}
          danger={false}
          error={batchError || undefined}
          onCancel={() => { if (!batchSyncing) setBatchConfirm(false) }}
          onConfirm={() => { void confirmBatchSync() }}
        >
          <ul className="argo-batch-list">
            {checkedApps.slice(0, 12).map(a => (
              <li key={appKey(a)}>{a.namespace}/{a.name}</li>
            ))}
            {checkedApps.length > 12 && (
              <li>…and {checkedApps.length - 12} more</li>
            )}
          </ul>
        </ConfirmDialog>
      )}
    </div>
  )
}
