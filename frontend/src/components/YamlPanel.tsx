import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Save, RotateCcw } from 'lucide-react'
import { api } from '../api/client'
import { toKyaml, toPrettyJson } from '../lib/kyaml'
import { YamlEditor } from './YamlEditor'

export type ResourceRef =
  | { type: 'k8s'; kind: string; name: string; namespace?: string }
  | { type: 'crd'; group: string; version: string; plural: string; name: string; namespace?: string }

export type YamlViewFormat = 'yaml' | 'kyaml' | 'json'

function resourceRefKey(ref: ResourceRef): string {
  if (ref.type === 'k8s') {
    return `k8s:${ref.kind}:${ref.namespace ?? ''}:${ref.name}`
  }
  return `crd:${ref.group}:${ref.version}:${ref.plural}:${ref.namespace ?? ''}:${ref.name}`
}

interface Props {
  profile: string
  title: string
  /** Required for edit/create of a single resource; unused for mode=apply. */
  resourceRef?: ResourceRef
  onClose: () => void
  mode?: 'edit' | 'create' | 'apply'
  initialYaml?: string
  defaultNamespace?: string
  onCreated?: () => void
  /** Stack above NodeActionLog (drain). */
  aboveActionLog?: boolean
}

export function YamlPanel({
  profile, title, resourceRef, onClose,
  mode = 'edit', initialYaml = '', defaultNamespace, onCreated,
  aboveActionLog = false,
}: Props) {
  const isCreate = mode === 'create'
  const isApply = mode === 'apply'
  const isCompose = isCreate || isApply
  const refKey = resourceRef ? resourceRefKey(resourceRef) : 'apply'
  const [original, setOriginal] = useState(isCompose ? initialYaml : '')
  const [yaml, setYaml] = useState(isCompose ? initialYaml : '')
  const [doc, setDoc] = useState<Record<string, unknown> | null>(null)
  const [viewFormat, setViewFormat] = useState<YamlViewFormat>('yaml')
  const [loading, setLoading] = useState(!isCompose)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saveSuccess, setSaveSuccess] = useState(false)

  useEffect(() => {
    if (isCompose) {
      setOriginal(initialYaml)
      setYaml(initialYaml)
      setDoc(null)
      setViewFormat('yaml')
      setLoading(false)
      setError('')
      return
    }

    if (!resourceRef) {
      setError('Missing resource reference')
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)
    setError('')
    setViewFormat('yaml')

    async function fetchYaml() {
      try {
        let text: string
        let object: Record<string, unknown> | null = null
        if (resourceRef!.type === 'k8s') {
          const [yamlText, detail] = await Promise.all([
            api.getResourceYaml(profile, resourceRef!.kind, resourceRef!.name, resourceRef!.namespace),
            api.getResourceDetail(profile, resourceRef!.kind, resourceRef!.name, resourceRef!.namespace).catch(() => null),
          ])
          text = yamlText
          object = detail
        } else {
          const [yamlText, detail] = await Promise.all([
            api.getCRDResourceYaml(profile, resourceRef!.group, resourceRef!.version, resourceRef!.plural, resourceRef!.name, resourceRef!.namespace),
            api.getCRDResourceDetail(profile, resourceRef!.group, resourceRef!.version, resourceRef!.plural, resourceRef!.name, resourceRef!.namespace).catch(() => null),
          ])
          text = yamlText
          object = detail
        }
        if (!cancelled) {
          setOriginal(text)
          setYaml(text)
          setDoc(object)
          setLoading(false)
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to load YAML')
          setLoading(false)
        }
      }
    }

    fetchYaml()
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- refKey replaces resourceRef object identity
  }, [profile, refKey, isCompose, initialYaml])

  async function handleSave() {
    setSaving(true)
    setError('')
    setSaveSuccess(false)
    try {
      if (isApply) {
        await api.applyManifestYaml(profile, yaml)
        setSaveSuccess(true)
        setTimeout(() => {
          onCreated?.()
          onClose()
        }, 600)
      } else if (isCreate) {
        if (!resourceRef || resourceRef.type !== 'k8s') throw new Error('Create is only supported for standard resources')
        await api.createResourceYaml(profile, resourceRef.kind, yaml, defaultNamespace)
        setSaveSuccess(true)
        setTimeout(() => {
          onCreated?.()
          onClose()
        }, 600)
      } else if (!resourceRef) {
        throw new Error('Missing resource reference')
      } else if (resourceRef.type === 'k8s') {
        await api.applyResourceYaml(profile, resourceRef.kind, resourceRef.name, yaml, resourceRef.namespace)
        setOriginal(yaml)
        setSaveSuccess(true)
        setTimeout(() => setSaveSuccess(false), 2000)
        // Refresh structured doc for KYAML/JSON views.
        api.getResourceDetail(profile, resourceRef.kind, resourceRef.name, resourceRef.namespace)
          .then(setDoc)
          .catch(() => {})
      } else {
        await api.applyCRDResourceYaml(profile, resourceRef.group, resourceRef.version, resourceRef.plural, resourceRef.name, yaml, resourceRef.namespace)
        setOriginal(yaml)
        setSaveSuccess(true)
        setTimeout(() => setSaveSuccess(false), 2000)
        api.getCRDResourceDetail(profile, resourceRef.group, resourceRef.version, resourceRef.plural, resourceRef.name, resourceRef.namespace)
          .then(setDoc)
          .catch(() => {})
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save')
    } finally {
      setSaving(false)
    }
  }

  function handleReset() {
    setYaml(original)
    setError('')
  }

  const isDirty = isCompose ? yaml.trim().length > 0 : yaml !== original && !loading
  const canAltFormat = !!doc && !isCompose
  const editorReadOnly = viewFormat !== 'yaml'

  const displayValue = useMemo(() => {
    if (viewFormat === 'yaml' || !doc) return yaml
    if (viewFormat === 'json') return toPrettyJson(doc)
    return toKyaml(doc)
  }, [viewFormat, yaml, doc])

  function selectFormat(next: YamlViewFormat) {
    if (next === viewFormat) return
    if (next !== 'yaml' && isDirty) {
      setError('Switch back after Reset or Save — KYAML/JSON are view-only while YAML has unsaved edits.')
      return
    }
    setError('')
    setViewFormat(next)
  }

  const saveLabel = isApply
    ? (saving ? 'Applying…' : saveSuccess ? 'Applied!' : 'Apply')
    : isCreate
      ? (saving ? 'Creating…' : saveSuccess ? 'Created!' : 'Create')
      : (saving ? 'Saving…' : saveSuccess ? 'Saved!' : 'Save')

  return createPortal(
    <>
      <div className={`yaml-panel-backdrop overlay-backdrop${aboveActionLog ? ' stack-above-nal' : ''}`} onMouseDown={onClose} />
      <div className={`yaml-panel overlay-sheet${aboveActionLog ? ' stack-above-nal' : ''}`} onMouseDown={e => e.stopPropagation()}>
        <div className="yaml-panel-header">
          <span className="yaml-panel-title">{title}</span>
          <div className="yaml-panel-header-actions">
            {canAltFormat && (
              <div className="yaml-format-toggle" role="group" aria-label="Document format">
                {([
                  ['yaml', 'YAML'],
                  ['kyaml', 'KYAML'],
                  ['json', 'JSON'],
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`yaml-format-btn${viewFormat === id ? ' yaml-format-btn-active' : ''}`}
                    onClick={() => selectFormat(id)}
                    title={id === 'yaml' ? 'Editable YAML' : 'View-only (Kubernetes KYAML / JSON)'}
                    disabled={id !== 'yaml' && isDirty}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            {!isCompose && isDirty && viewFormat === 'yaml' && (
              <button className="yaml-panel-btn yaml-panel-btn-ghost" onClick={handleReset} title="Reset changes">
                <RotateCcw size={13} />
              </button>
            )}
            <button
              className={`yaml-panel-btn ${saveSuccess ? 'yaml-panel-btn-success' : 'yaml-panel-btn-primary'}`}
              onClick={handleSave}
              disabled={!isDirty || saving || viewFormat !== 'yaml'}
              title={viewFormat !== 'yaml' ? 'Switch to YAML to edit and save' : undefined}
            >
              <Save size={13} />
              {saveLabel}
            </button>
            <button className="yaml-panel-btn yaml-panel-btn-ghost" onClick={onClose} title="Close">
              <X size={14} />
            </button>
          </div>
        </div>

        {error && <div className="yaml-panel-error">{error}</div>}
        {viewFormat !== 'yaml' && (
          <div className="yaml-format-note">View-only {viewFormat.toUpperCase()} — switch to YAML to edit.</div>
        )}

        <div className="yaml-panel-body">
          {loading ? (
            <div className="yaml-panel-loading">Loading…</div>
          ) : (
            <YamlEditor
              key={`${refKey}:${viewFormat}`}
              value={displayValue}
              onChange={viewFormat === 'yaml' ? setYaml : undefined}
              readOnly={editorReadOnly}
            />
          )}
        </div>
      </div>
    </>,
    document.body
  )
}
