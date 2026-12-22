import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { Modal } from './Modal'

export type ContainerResourceDraft = {
  name: string
  cpuRequest: string
  cpuLimit: string
  memoryRequest: string
  memoryLimit: string
}

interface Props {
  profile: string
  podName: string
  namespace?: string
  onConfirm: (containers: ContainerResourceDraft[]) => void
  onCancel: () => void
  error?: string
  loading?: boolean
}

function qty(obj: unknown, key: string): string {
  if (!obj || typeof obj !== 'object') return ''
  const v = (obj as Record<string, unknown>)[key]
  return typeof v === 'string' ? v : ''
}

function draftsFromPod(obj: Record<string, unknown>): ContainerResourceDraft[] {
  const spec = obj.spec as Record<string, unknown> | undefined
  const containers = (spec?.containers as Record<string, unknown>[] | undefined) ?? []
  return containers.map(c => {
    const resources = (c.resources as Record<string, unknown> | undefined) ?? {}
    const requests = resources.requests
    const limits = resources.limits
    return {
      name: String(c.name ?? ''),
      cpuRequest: qty(requests, 'cpu'),
      cpuLimit: qty(limits, 'cpu'),
      memoryRequest: qty(requests, 'memory'),
      memoryLimit: qty(limits, 'memory'),
    }
  }).filter(c => c.name)
}

function Field({
  label, value, placeholder, onChange,
}: {
  label: string
  value: string
  placeholder: string
  onChange: (v: string) => void
}) {
  return (
    <label className="resize-pod-field">
      <span className="resize-pod-label">{label}</span>
      <input
        className="resize-pod-input"
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        onChange={e => onChange(e.target.value)}
      />
    </label>
  )
}

export function ResizePodDialog({
  profile, podName, namespace, onConfirm, onCancel, error, loading,
}: Props) {
  const [drafts, setDrafts] = useState<ContainerResourceDraft[]>([])
  const [loadError, setLoadError] = useState('')
  const [loadingSpec, setLoadingSpec] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoadingSpec(true)
    setLoadError('')
    api.getResourceDetail(profile, 'pods', podName, namespace)
      .then(obj => {
        if (cancelled) return
        const next = draftsFromPod(obj)
        if (next.length === 0) setLoadError('No containers found on this pod')
        setDrafts(next)
      })
      .catch(e => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : 'Failed to load pod')
      })
      .finally(() => {
        if (!cancelled) setLoadingSpec(false)
      })
    return () => { cancelled = true }
  }, [profile, podName, namespace])

  function update(i: number, key: keyof ContainerResourceDraft, value: string) {
    setDrafts(prev => prev.map((d, idx) => idx === i ? { ...d, [key]: value } : d))
  }

  function handleKey(e: React.KeyboardEvent) {
    if (e.key === 'Escape') onCancel()
  }

  const busy = loading || loadingSpec

  return (
    <Modal
      onClose={onCancel}
      backdropClassName="confirm-backdrop overlay-backdrop"
      className="confirm-dialog confirm-dialog-wide overlay-pop resize-pod-dialog"
      dismissTrigger="click"
      closeOnEscape={false}
      onKeyDown={handleKey}
    >
      <div className="confirm-title">Resize resources</div>
      <div className="resize-pod-meta">
        <span className="resize-pod-name" title={podName}>{podName}</span>
        {namespace ? <span className="resize-pod-ns">{namespace}</span> : null}
      </div>
      <p className="confirm-message resize-pod-hint">
        Updates CPU and memory on the running pod when the cluster supports in-place resize (Kubernetes 1.35+).
        Lowering memory may restart the container if its resizePolicy requires it.
      </p>

      {loadingSpec && <div className="resize-pod-status">Loading containers…</div>}
      {loadError && <div className="confirm-error">{loadError}</div>}

      {!loadingSpec && !loadError && (
        <div className="resize-pod-body">
          {drafts.map((d, i) => (
            <section key={d.name} className="resize-pod-container">
              <div className="resize-pod-container-name">{d.name}</div>
              <div className="resize-pod-grid">
                <Field label="CPU request" value={d.cpuRequest} placeholder="100m" onChange={v => update(i, 'cpuRequest', v)} />
                <Field label="CPU limit" value={d.cpuLimit} placeholder="500m" onChange={v => update(i, 'cpuLimit', v)} />
                <Field label="Memory request" value={d.memoryRequest} placeholder="128Mi" onChange={v => update(i, 'memoryRequest', v)} />
                <Field label="Memory limit" value={d.memoryLimit} placeholder="256Mi" onChange={v => update(i, 'memoryLimit', v)} />
              </div>
            </section>
          ))}
        </div>
      )}

      {error && <div className="confirm-error">{error}</div>}
      <div className="confirm-actions">
        <button type="button" className="confirm-btn confirm-btn-cancel" onClick={onCancel} disabled={loading}>Cancel</button>
        <button
          type="button"
          className="confirm-btn confirm-btn-primary"
          onClick={() => onConfirm(drafts)}
          disabled={busy || drafts.length === 0}
        >
          {loading ? 'Resizing…' : 'Resize'}
        </button>
      </div>
    </Modal>
  )
}
