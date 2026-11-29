import { useMemo, useState } from 'react'
import { api } from '../api/client'
import type { ArgoHistoryEntry } from '../types'
import { formatAge } from '../lib/formatAge'
import { Modal } from './Modal'

interface Props {
  profile: string
  name: string
  namespace: string
  history: ArgoHistoryEntry[]
  onClose: () => void
  onRolledBack: () => void
}

function shortRev(rev: string): string {
  if (!rev) return '—'
  return rev.length > 7 ? rev.slice(0, 7) : rev
}

export function ArgoHistoryDialog({
  profile,
  name,
  namespace,
  history,
  onClose,
  onRolledBack,
}: Props) {
  const [error, setError] = useState('')
  const [rolling, setRolling] = useState<number | null>(null)

  const rows = useMemo(
    () => [...history].sort((a, b) => b.id - a.id),
    [history],
  )
  const currentId = rows.length > 0 ? rows[0].id : -1

  async function handleRollback(entry: ArgoHistoryEntry) {
    setRolling(entry.id)
    setError('')
    try {
      await api.rollbackArgoApplication(profile, namespace, name, entry.id)
      onRolledBack()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Rollback failed')
      setRolling(null)
    }
  }

  return (
    <Modal
      onClose={onClose}
      backdropClassName="confirm-backdrop overlay-backdrop"
      className="confirm-dialog overlay-pop"
      dismissTrigger="click"
      closeOnEscape={false}
      style={{ width: 640 }}
    >
      <div className="confirm-title">Argo history — {name}</div>
      {error && <div className="confirm-error">{error}</div>}
      {rows.length === 0 && !error && (
        <div className="confirm-message">No sync history yet.</div>
      )}
      {rows.length > 0 && (
        <table className="rollout-history-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Revision</th>
              <th>Deployed</th>
              <th>By</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} className={r.id === currentId ? 'rollout-current' : undefined}>
                <td>
                  {r.id}
                  {r.id === currentId && <span className="rollout-current-badge">current</span>}
                </td>
                <td className="rollout-images" title={r.revision}>
                  {shortRev(r.revision)}
                  {r.sourcePath ? ` · ${r.sourcePath}` : ''}
                </td>
                <td>
                  {r.deployedAt
                    ? formatAge(Date.now(), Math.floor(new Date(r.deployedAt).getTime() / 1000))
                    : '—'}
                </td>
                <td className="rollout-cause">{r.initiatedBy || '—'}</td>
                <td>
                  {r.id !== currentId && (
                    <button
                      type="button"
                      className="confirm-btn confirm-btn-primary"
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      disabled={rolling !== null}
                      onClick={() => handleRollback(r)}
                    >
                      {rolling === r.id ? '…' : 'Rollback'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="confirm-actions">
        <button
          type="button"
          className="confirm-btn confirm-btn-cancel"
          onClick={onClose}
          disabled={rolling !== null}
        >
          Close
        </button>
      </div>
    </Modal>
  )
}
