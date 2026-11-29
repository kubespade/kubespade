import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api } from '../api/client'
import type { ArgoApplicationDetail, ArgoDiffResult, ArgoResource, ArgoResourceDiff } from '../types'
import { argoKindChipClass, argoKindShort } from './ArgoResourceRow'
import { HelmValuesDiffPanel } from './HelmValuesDiffPanel'
import { Modal } from './Modal'

function syncBadgeClass(status: string): string {
  switch (status) {
    case 'Synced': return 'res-status-running'
    case 'OutOfSync': return 'res-status-warn'
    default: return 'res-status-default'
  }
}

function healthBadgeClass(status: string): string {
  switch (status) {
    case 'Healthy': return 'res-status-running'
    case 'Progressing': return 'res-status-rolling'
    case 'Degraded':
    case 'Missing': return 'res-status-failed'
    default: return 'res-status-default'
  }
}

/** Resources that would change on sync (OutOfSync or prune candidates). */
export function differingArgoResources(resources: ArgoResource[]): ArgoResource[] {
  return resources.filter(r => r.syncStatus === 'OutOfSync' || r.requiresPrune)
}

function resourceTitle(d: ArgoResourceDiff): string {
  const ns = d.namespace ? `${d.namespace}/` : ''
  return `${d.kind} ${ns}${d.name}`
}

interface Props {
  profile: string
  detail: ArgoApplicationDetail
  syncing?: boolean
  error?: string
  onApprove: () => void
  onReject: () => void
}

export function ArgoSyncApprovalDrawer({
  profile,
  detail,
  syncing,
  error,
  onApprove,
  onReject,
}: Props) {
  const differing = differingArgoResources(detail.resources)
  const revision = detail.revision || detail.targetRevision || 'tracked'
  const dest = detail.destNamespace || '—'

  const [diff, setDiff] = useState<ArgoDiffResult | null>(null)
  const [diffLoading, setDiffLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setDiffLoading(true)
    setDiff(null)
    void api.getArgoApplicationDiff(profile, detail.namespace, detail.name)
      .then(res => {
        if (!cancelled) setDiff(res)
      })
      .catch(() => {
        if (!cancelled) {
          setDiff({
            available: false,
            reason: 'Could not load live↔desired diffs. Showing OutOfSync list only.',
            items: [],
          })
        }
      })
      .finally(() => {
        if (!cancelled) setDiffLoading(false)
      })
    return () => { cancelled = true }
  }, [profile, detail.namespace, detail.name])

  const yamlItems = diff?.available ? diff.items : []
  const showYaml = yamlItems.length > 0
  const fallbackNote = !diffLoading && diff && !diff.available
    ? (diff.reason || 'YAML diffs unavailable — showing OutOfSync list.')
    : null

  return (
    <Modal
      onClose={syncing ? () => {} : onReject}
      closeOnEscape={!syncing}
      dismissOnBackdrop={!syncing}
      backdropClassName="argo-sync-backdrop overlay-backdrop"
      className="argo-sync-drawer overlay-drawer"
      role="dialog"
      aria-labelledby="argo-sync-title"
    >
      <div className="argo-sync-hd">
        <div className="argo-sync-eyebrow">Approval required</div>
        <h3 id="argo-sync-title" className="argo-sync-title">Sync {detail.name}</h3>
        <p className="argo-sync-source">
          Source: GitOps sync · Argo CD
          <span className="argo-sync-source-note">
            Same approval step as AI writes and manual edits — nothing applies until you Approve.
          </span>
        </p>
      </div>

      <div className="argo-sync-body">
        <div className="argo-sync-meta">
          <span><em>Desired</em> Git @ {revision}</span>
          <span><em>Namespace</em> {dest}</span>
          <span><em>Project</em> {detail.project || '—'}</span>
        </div>

        {diffLoading && (
          <div className="argo-sync-empty">Loading live ↔ desired diffs…</div>
        )}

        {fallbackNote && (
          <div className="argo-sync-diff-note">{fallbackNote}</div>
        )}

        {!diffLoading && showYaml && (
          <>
            <div className="argo-sync-summary">
              {yamlItems.length} resource{yamlItems.length !== 1 ? 's' : ''} differ
              {dest !== '—' ? ` in namespace ${dest}` : ''} — Live → Desired
            </div>
            <div className="argo-sync-diffs">
              {yamlItems.map(item => (
                <HelmValuesDiffPanel
                  key={`${item.group}/${item.kind}/${item.namespace}/${item.name}`}
                  title={resourceTitle(item)}
                  fromVersion="Live"
                  toVersion="Desired"
                  fromYaml={item.liveYaml || ''}
                  toYaml={item.desiredYaml || ''}
                  unchangedSummary="Identical"
                  unchangedMessage="Live and Desired match for this resource."
                  defaultOpen={yamlItems.length === 1}
                />
              ))}
            </div>
          </>
        )}

        {!diffLoading && !showYaml && (
          differing.length === 0 ? (
            <div className="argo-sync-empty">
              No OutOfSync resources in status — sync will still ask Argo CD to reconcile to the desired revision.
            </div>
          ) : (
            <>
              <div className="argo-sync-summary">
                {differing.length} resource{differing.length !== 1 ? 's' : ''} differ from Git
                {dest !== '—' ? ` in namespace ${dest}` : ''}.
              </div>
              <ul className="argo-sync-list">
                {differing.map(r => (
                  <li key={`${r.group}/${r.kind}/${r.namespace}/${r.name}`} className="argo-sync-item">
                    <span className={`argo-kind ${argoKindChipClass(r.kind)}`}>{argoKindShort(r.kind)}</span>
                    <span className="argo-sync-item-name" title={r.namespace ? `${r.namespace}/${r.name}` : r.name}>
                      {r.name}
                    </span>
                    {r.requiresPrune && <span className="argo-detail-tag">not in Git</span>}
                    {!r.requiresPrune && <span className="argo-detail-tag">changed in Git</span>}
                    <span className="argo-sync-item-status">
                      <span className={`badge ${syncBadgeClass(r.syncStatus)}`}>{r.syncStatus || '—'}</span>
                      {r.healthStatus && (
                        <span className={`badge ${healthBadgeClass(r.healthStatus)}`}>{r.healthStatus}</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )
        )}

        {error && <div className="argo-sync-error">{error}</div>}
      </div>

      <div className="argo-sync-actions">
        <button
          type="button"
          className="confirm-btn confirm-btn-cancel"
          disabled={syncing}
          onClick={onReject}
        >
          Reject
        </button>
        <button
          type="button"
          className="page-header-btn argo-sync-approve"
          disabled={syncing}
          onClick={onApprove}
        >
          <RefreshCw size={14} style={{ marginRight: 6 }} />
          {syncing ? 'Syncing…' : 'Approve & Sync'}
        </button>
      </div>
    </Modal>
  )
}
