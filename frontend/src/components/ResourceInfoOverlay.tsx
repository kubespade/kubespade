import { useEffect, useState } from 'react'
import { api } from '../api/client'
import type { PortForwardSession } from '../types'
import {
  DEFAULT_DELETE_FORM,
  DeleteOptionsFields,
  deleteFormToOpts,
  type DeleteFormState,
} from './DeleteOptionsFields'
import { ConfirmDialog } from './ConfirmDialog'
import { PortForwardDialog } from './PortForwardDialog'
import { ResourceInfoPanel } from './ResourceInfoPanel'
import type { InfoTarget } from './ResourceInfoPanel'
import { RolloutHistoryDialog } from './RolloutHistoryDialog'
import { ScaleDialog } from './ScaleDialog'
import { ResizePodDialog, type ContainerResourceDraft } from './ResizePodDialog'
import { YamlPanel } from './YamlPanel'
import type { ResourceRef } from './YamlPanel'
import {
  getResourceInfoPanelActionProps,
  type ResourceActionCallbacks,
  type ResourceActionSetters,
} from '../lib/resourceActions'
import { useWorkbenchOptional } from '../lib/workbenchContext'

type Props = {
  profile: string
  target: InfoTarget
  onClose: () => void
}

/**
 * Full ResourceInfoPanel + action dialogs (scale/restart/edit/delete/…)
 * for use outside ResourceTable (e.g. Argo Application detail).
 */
export function ResourceInfoOverlay({ profile, target, onClose }: Props) {
  const workbench = useWorkbenchOptional()
  /** Hide panel while a follow-up dialog owns the screen (scale/history/…); keep this host mounted. */
  const [panelHidden, setPanelHidden] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteForm, setDeleteForm] = useState<DeleteFormState>(DEFAULT_DELETE_FORM)
  const [deleteError, setDeleteError] = useState('')

  const [restartTarget, setRestartTarget] = useState<{ name: string; ns?: string } | null>(null)
  const [evictTarget, setEvictTarget] = useState<{ name: string; ns?: string } | null>(null)
  const [resizeTarget, setResizeTarget] = useState<{ name: string; ns?: string } | null>(null)
  const [resizeLoading, setResizeLoading] = useState(false)
  const [resizeError, setResizeError] = useState('')
  const [suspendTarget, setSuspendTarget] = useState<{ name: string; ns?: string; resume: boolean } | null>(null)
  const [triggerTarget, setTriggerTarget] = useState<{ name: string; ns?: string } | null>(null)
  const [pauseTarget, setPauseTarget] = useState<{ name: string; ns?: string; resume: boolean } | null>(null)
  const [undoTarget, setUndoTarget] = useState<{ name: string; ns?: string } | null>(null)
  const [historyTarget, setHistoryTarget] = useState<{ name: string; ns?: string } | null>(null)
  const [csrTarget, setCsrTarget] = useState<{ name: string; deny: boolean } | null>(null)
  const [scaleTarget, setScaleTarget] = useState<{ name: string; ns?: string; current: number } | null>(null)
  const [scaleLoading, setScaleLoading] = useState(false)
  const [scaleError, setScaleError] = useState('')
  const [pfTarget, setPfTarget] = useState<{ kind: 'pod' | 'service'; name: string; ns: string; suggestedPorts: number[] } | null>(null)
  const [pfLoading, setPfLoading] = useState(false)
  const [pfError, setPfError] = useState('')
  const [pfSessions, setPfSessions] = useState<PortForwardSession[]>([])
  const [scaleCurrent, setScaleCurrent] = useState(1)

  const resource = target.type === 'k8s' ? target.kind : ''
  const kindLabel = target.type === 'k8s' ? target.kind : target.kind

  useEffect(() => {
    if (target.type !== 'k8s') return
    if (resource !== 'pods' && resource !== 'services') return
    let cancelled = false
    function fetchSessions() {
      api.listPortForwards(profile).then(d => { if (!cancelled) setPfSessions(d.sessions) }).catch(() => {})
    }
    fetchSessions()
    const t = setInterval(fetchSessions, 5_000)
    return () => { cancelled = true; clearInterval(t) }
  }, [profile, resource, target.type])

  useEffect(() => {
    if (target.type !== 'k8s') return
    if (!['deployments', 'statefulsets', 'daemonsets', 'replicasets'].includes(resource)) return
    let cancelled = false
    api.getResourceYaml(profile, resource, target.name, target.namespace)
      .then(yaml => {
        if (cancelled) return
        const m = /replicas:\s*(\d+)/.exec(yaml)
        if (m) setScaleCurrent(parseInt(m[1], 10) || 1)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [profile, resource, target])

  function getCurrentReplicas(row: { fields: Record<string, string> }): number {
    const ready = row.fields['ready']
    if (ready) return parseInt(ready.split('/').pop() ?? '0') || 0
    return parseInt(row.fields['desired'] ?? '0') || scaleCurrent
  }

  async function handleRestart(name: string, ns?: string) {
    await api.restartWorkload(profile, resource, name, ns).catch(() => {})
  }

  async function handleEvict(name: string, ns?: string) {
    await api.evictPod(profile, name, ns).catch(() => {})
  }

  async function handleSuspend(name: string, ns: string | undefined, resume: boolean) {
    if (resume) await api.resumeCronJob(profile, name, ns).catch(() => {})
    else await api.suspendCronJob(profile, name, ns).catch(() => {})
  }

  async function handleTrigger(name: string, ns?: string) {
    await api.triggerCronJob(profile, name, ns).catch(() => {})
  }

  async function handlePause(name: string, ns: string | undefined, resume: boolean) {
    if (resume) await api.resumeDeployment(profile, name, ns).catch(() => {})
    else await api.pauseDeployment(profile, name, ns).catch(() => {})
  }

  async function handleUndo(name: string, ns?: string) {
    await api.undoDeployment(profile, name, ns).catch(() => {})
  }

  async function handleCSR(name: string, deny: boolean) {
    if (deny) await api.denyCSR(profile, name).catch(() => {})
    else await api.approveCSR(profile, name).catch(() => {})
  }

  async function handleScale(replicas: number): Promise<boolean> {
    if (!scaleTarget) return false
    setScaleLoading(true)
    setScaleError('')
    try {
      await api.scaleWorkload(profile, resource, scaleTarget.name, replicas, scaleTarget.ns)
      setScaleTarget(null)
      return true
    } catch (e) {
      setScaleError(e instanceof Error ? e.message : 'Scale failed')
      return false
    } finally {
      setScaleLoading(false)
    }
  }

  async function handleResize(containers: ContainerResourceDraft[]): Promise<boolean> {
    if (!resizeTarget) return false
    setResizeLoading(true)
    setResizeError('')
    try {
      await api.resizePod(
        profile,
        resizeTarget.name,
        containers.map(c => ({
          name: c.name,
          cpuRequest: c.cpuRequest || undefined,
          cpuLimit: c.cpuLimit || undefined,
          memoryRequest: c.memoryRequest || undefined,
          memoryLimit: c.memoryLimit || undefined,
          clearCpuRequest: !c.cpuRequest,
          clearCpuLimit: !c.cpuLimit,
          clearMemoryRequest: !c.memoryRequest,
          clearMemoryLimit: !c.memoryLimit,
        })),
        resizeTarget.ns,
      )
      setResizeTarget(null)
      return true
    } catch (e) {
      setResizeError(e instanceof Error ? e.message : 'Resize failed')
      return false
    } finally {
      setResizeLoading(false)
    }
  }

  async function handlePortForward(localPort: number, remotePort: number, openInBrowser: boolean, schemeChoice: 'http' | 'https' | 'auto' = 'auto'): Promise<boolean> {
    if (!pfTarget) return false
    setPfLoading(true)
    setPfError('')
    try {
      const session = pfTarget.kind === 'service'
        ? await api.startServicePortForward(profile, pfTarget.ns, pfTarget.name, localPort, remotePort)
        : await api.startPortForward(profile, pfTarget.ns, pfTarget.name, localPort, remotePort)
      setPfTarget(null)
      api.listPortForwards(profile).then(d => setPfSessions(d.sessions)).catch(() => {})
      if (openInBrowser) {
        const scheme = schemeChoice === 'auto'
          ? (session.scheme === 'https' ? 'https' : 'http')
          : schemeChoice
        window.open(`${scheme}://localhost:${session.localPort}`, '_blank')
      }
      return true
    } catch (e) {
      setPfError(e instanceof Error ? e.message : 'Port forward failed')
      return false
    } finally {
      setPfLoading(false)
    }
  }

  async function handleStopPortForward(sessionId: string) {
    try {
      await api.stopPortForward(profile, sessionId)
      api.listPortForwards(profile).then(d => setPfSessions(d.sessions)).catch(() => {})
    } catch { /* ignore */ }
  }

  async function handleDelete() {
    setDeleting(true)
    setDeleteError('')
    try {
      if (target.type === 'k8s') {
        await api.deleteResource(profile, target.kind, target.name, target.namespace, deleteFormToOpts(deleteForm))
      } else {
        await api.deleteCRDResource(
          profile, target.group, target.version, target.plural,
          target.name, target.namespace, deleteFormToOpts(deleteForm),
        )
      }
      setDeleteOpen(false)
      setDeleteForm(DEFAULT_DELETE_FORM)
      onClose()
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : 'Delete failed')
    } finally {
      setDeleting(false)
    }
  }

  const resourceActionSetters: ResourceActionSetters = {
    setPfError,
    setPfTarget,
    setRestartTarget,
    setEvictTarget,
    setResizeTarget,
    setResizeError,
    setScaleTarget,
    setScaleError,
    setTriggerTarget,
    setSuspendTarget,
    setPauseTarget,
    setUndoTarget,
    setHistoryTarget,
    setCsrTarget,
  }

  const resourceActionCallbacks: ResourceActionCallbacks = {
    openLogs: t => { workbench?.openLogs(profile, t); onClose() },
    openExec: t => { workbench?.openExec(profile, t); onClose() },
    openFiles: t => { workbench?.openFiles(profile, t); onClose() },
    handleStopPortForward,
  }

  const infoPanelActions = target.type === 'k8s'
    ? getResourceInfoPanelActionProps({
        resource: target.kind,
        item: { name: target.name, namespace: target.namespace },
        scaleCurrent,
        pfSessions,
        getCurrentReplicas,
        setters: resourceActionSetters,
        callbacks: resourceActionCallbacks,
        closeInfoPanel: () => setPanelHidden(true),
      })
    : null

  const editRef: ResourceRef = target.type === 'k8s'
    ? { type: 'k8s', kind: target.kind, name: target.name, namespace: target.namespace }
    : {
        type: 'crd',
        group: target.group,
        version: target.version,
        plural: target.plural,
        name: target.name,
        namespace: target.namespace,
      }

  const editTitle = target.type === 'k8s'
    ? `${target.kind}/${target.name}`
    : `${target.plural}/${target.name}`

  const showPanel = !panelHidden && !editOpen && !deleteOpen

  function finishAfterDialog() {
    onClose()
  }

  return (
    <>
      {showPanel && (
        <ResourceInfoPanel
          profile={profile}
          target={target}
          onCopy={() => { void navigator.clipboard.writeText(target.name) }}
          onEdit={() => { setPanelHidden(true); setEditOpen(true) }}
          onDelete={() => {
            setDeleteError('')
            setDeleteForm(DEFAULT_DELETE_FORM)
            setPanelHidden(true)
            setDeleteOpen(true)
          }}
          onClose={onClose}
          {...(infoPanelActions ?? {})}
        />
      )}

      {editOpen && (
        <YamlPanel
          profile={profile}
          title={editTitle}
          resourceRef={editRef}
          onClose={() => {
            setEditOpen(false)
            finishAfterDialog()
          }}
        />
      )}

      {deleteOpen && (
        <ConfirmDialog
          title={`Delete ${kindLabel}`}
          message={`Delete "${target.name}"? This cannot be undone.`}
          confirmLabel={deleting ? 'Deleting…' : 'Delete'}
          error={deleteError}
          onConfirm={() => { void handleDelete() }}
          onCancel={() => {
            setDeleteOpen(false)
            setDeleteError('')
            setDeleteForm(DEFAULT_DELETE_FORM)
            finishAfterDialog()
          }}
        >
          <DeleteOptionsFields value={deleteForm} onChange={setDeleteForm} />
        </ConfirmDialog>
      )}

      {restartTarget && (
        <ConfirmDialog
          title={`Restart ${resource.replace(/s$/, '')} "${restartTarget.name}"?`}
          message="A rolling restart will be triggered. All pods will be replaced one by one."
          confirmLabel="Restart"
          danger={false}
          onConfirm={() => { void handleRestart(restartTarget.name, restartTarget.ns); setRestartTarget(null) }}
          onCancel={() => setRestartTarget(null)}
        />
      )}

      {evictTarget && (
        <ConfirmDialog
          title={`Evict pod "${evictTarget.name}"?`}
          message="The pod will be gracefully evicted. If it belongs to a controller, a replacement will be scheduled. PodDisruptionBudgets will be respected."
          confirmLabel="Evict"
          danger={true}
          onConfirm={() => { void handleEvict(evictTarget.name, evictTarget.ns); setEvictTarget(null) }}
          onCancel={() => setEvictTarget(null)}
        />
      )}

      {suspendTarget && (
        <ConfirmDialog
          title={suspendTarget.resume
            ? `Resume CronJob "${suspendTarget.name}"?`
            : `Suspend CronJob "${suspendTarget.name}"?`}
          message={suspendTarget.resume
            ? 'The CronJob will start creating Jobs again according to its schedule.'
            : 'The CronJob will stop creating new Jobs until resumed. Already running Jobs are not affected.'}
          confirmLabel={suspendTarget.resume ? 'Resume' : 'Suspend'}
          danger={!suspendTarget.resume}
          onConfirm={() => {
            void handleSuspend(suspendTarget.name, suspendTarget.ns, suspendTarget.resume)
            setSuspendTarget(null)
            finishAfterDialog()
          }}
          onCancel={() => { setSuspendTarget(null); finishAfterDialog() }}
        />
      )}

      {triggerTarget && (
        <ConfirmDialog
          title={`Trigger CronJob "${triggerTarget.name}"?`}
          message="A one-off Job will be created from this CronJob template (same as kubectl create job --from=cronjob/…)."
          confirmLabel="Trigger"
          danger={false}
          onConfirm={() => {
            void handleTrigger(triggerTarget.name, triggerTarget.ns)
            setTriggerTarget(null)
            finishAfterDialog()
          }}
          onCancel={() => { setTriggerTarget(null); finishAfterDialog() }}
        />
      )}

      {pauseTarget && (
        <ConfirmDialog
          title={pauseTarget.resume
            ? `Resume rollout "${pauseTarget.name}"?`
            : `Pause rollout "${pauseTarget.name}"?`}
          message={pauseTarget.resume
            ? 'The Deployment will continue rolling out any pending changes.'
            : 'The Deployment rollout will be paused. Spec changes will not create a new rollout until resumed.'}
          confirmLabel={pauseTarget.resume ? 'Resume' : 'Pause'}
          danger={false}
          onConfirm={() => {
            void handlePause(pauseTarget.name, pauseTarget.ns, pauseTarget.resume)
            setPauseTarget(null)
            finishAfterDialog()
          }}
          onCancel={() => { setPauseTarget(null); finishAfterDialog() }}
        />
      )}

      {undoTarget && (
        <ConfirmDialog
          title={`Undo rollout "${undoTarget.name}"?`}
          message="Roll back to the previous revision (same as kubectl rollout undo)."
          confirmLabel="Undo"
          danger={true}
          onConfirm={() => {
            void handleUndo(undoTarget.name, undoTarget.ns)
            setUndoTarget(null)
            finishAfterDialog()
          }}
          onCancel={() => { setUndoTarget(null); finishAfterDialog() }}
        />
      )}

      {historyTarget && (
        <RolloutHistoryDialog
          profile={profile}
          name={historyTarget.name}
          namespace={historyTarget.ns}
          onClose={() => { setHistoryTarget(null); finishAfterDialog() }}
          onRolledBack={() => {}}
        />
      )}

      {csrTarget && (
        <ConfirmDialog
          title={csrTarget.deny
            ? `Deny CSR "${csrTarget.name}"?`
            : `Approve CSR "${csrTarget.name}"?`}
          message={csrTarget.deny
            ? 'The certificate request will be denied and will not be signed. This cannot be undone.'
            : 'The certificate request will be approved. The signer may then issue a certificate. This cannot be undone.'}
          confirmLabel={csrTarget.deny ? 'Deny' : 'Approve'}
          danger={csrTarget.deny}
          onConfirm={() => {
            void handleCSR(csrTarget.name, csrTarget.deny)
            setCsrTarget(null)
            finishAfterDialog()
          }}
          onCancel={() => { setCsrTarget(null); finishAfterDialog() }}
        />
      )}

      {scaleTarget && (
        <ScaleDialog
          resourceName={scaleTarget.name}
          current={scaleTarget.current}
          onConfirm={async (replicas) => {
            if (await handleScale(replicas)) finishAfterDialog()
          }}
          onCancel={() => { setScaleTarget(null); setScaleError(''); finishAfterDialog() }}
          error={scaleError}
          loading={scaleLoading}
        />
      )}

      {resizeTarget && (
        <ResizePodDialog
          profile={profile}
          podName={resizeTarget.name}
          namespace={resizeTarget.ns}
          onConfirm={async (containers) => {
            if (await handleResize(containers)) finishAfterDialog()
          }}
          onCancel={() => { setResizeTarget(null); setResizeError(''); finishAfterDialog() }}
          error={resizeError}
          loading={resizeLoading}
        />
      )}

      {pfTarget && (
        <PortForwardDialog
          podName={pfTarget.name}
          namespace={pfTarget.ns}
          suggestedPorts={pfTarget.suggestedPorts}
          onConfirm={async (...args) => {
            if (await handlePortForward(...args)) finishAfterDialog()
          }}
          onCancel={() => { setPfTarget(null); setPfError(''); finishAfterDialog() }}
          error={pfError}
          loading={pfLoading}
        />
      )}
    </>
  )
}
