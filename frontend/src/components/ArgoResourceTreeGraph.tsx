import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { argoTreeLayout } from '../lib/argoTreeLayout'
import type { ArgoTreeBag, ArgoTreePresentRow } from '../lib/argoTreePresent'
import {
  argoHealthBadgeClass,
  argoKindChipClass,
  argoKindIcon,
  argoKindShort,
  argoResourceTag,
  argoSyncBadgeClass,
} from './ArgoResourceRow'

interface Props {
  bag: ArgoTreeBag
  isCollapsed: (row: ArgoTreePresentRow) => boolean
  selectedKey?: string | null
  onSelect: (row: ArgoTreePresentRow) => void
  onToggleCollapse: (row: ArgoTreePresentRow) => void
  /** Zoom lives in the parent so the control can sit in the header. */
  scale: number
  onScaleChange: (updater: (s: number) => number) => void
  /** Bumped by the header "reset" button to recenter the canvas. */
  fitNonce: number
}

const MIN_SCALE = 0.35
const MAX_SCALE = 2
const clamp = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))
/** How far past the tree edge the pan may go (keeps a small gap, no empty void). */
const PAN_MARGIN = 80

export function ArgoResourceTreeGraph({
  bag,
  isCollapsed,
  selectedKey,
  onSelect,
  onToggleCollapse,
  scale,
  onScaleChange,
  fitNonce,
}: Props) {
  const layout = useMemo(() => argoTreeLayout(bag, isCollapsed), [bag, isCollapsed])
  const rootRef = useRef<HTMLDivElement>(null)
  const [tx, setTx] = useState(0)
  const [ty, setTy] = useState(0)
  // Nodes glide to new positions on a data-driven reflow (e.g. a new pod shifts
  // its siblings), but a collapse/expand reflow is kept instant — see handleToggle.
  const [glide, setGlide] = useState(true)
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null)
  const anchor = useRef<{ key: string; screenY: number } | null>(null)

  // Collapsing/expanding a node reflows the whole tree. Remember the toggled
  // node's on-screen position so we can keep it in place after the reflow,
  // instead of letting it jump off-screen. Suppress the position glide for this
  // one reflow so the anchored node stays rock-steady instead of wobbling.
  function handleToggle(row: ArgoTreePresentRow) {
    const n = layout.nodes.find(nn => nn.key === row.key)
    if (n) anchor.current = { key: row.key, screenY: (n.y + n.h / 2) * scale + ty }
    setGlide(false)
    onToggleCollapse(row)
  }

  // Re-enable gliding one frame after a collapse settles, so future live updates
  // animate again.
  useEffect(() => {
    if (glide) return
    const id = requestAnimationFrame(() => setGlide(true))
    return () => cancelAnimationFrame(id)
  }, [glide])

  useLayoutEffect(() => {
    const a = anchor.current
    if (!a) return
    anchor.current = null
    const n = layout.nodes.find(nn => nn.key === a.key)
    if (n) setTy(a.screenY - (n.y + n.h / 2) * scale)
  }, [layout, scale])

  // Recenter when the header "reset" button bumps fitNonce.
  useEffect(() => { setTx(0); setTy(0) }, [fitNonce])

  function clampPan(nx: number, ny: number): [number, number] {
    const el = rootRef.current
    if (!el) return [nx, ny]
    const axis = (v: number, viewport: number, content: number) => {
      const lo = Math.min(PAN_MARGIN, viewport - content - PAN_MARGIN)
      return Math.max(lo, Math.min(PAN_MARGIN, v))
    }
    return [
      axis(nx, el.clientWidth, layout.width * scale),
      axis(ny, el.clientHeight, layout.height * scale),
    ]
  }

  // Keep the pan within the tree bounds (+margin) so the canvas can't be
  // scrolled off into empty space and the tree lost.
  useLayoutEffect(() => {
    const [cx, cy] = clampPan(tx, ty)
    if (cx !== tx) setTx(cx)
    if (cy !== ty) setTy(cy)
  }, [tx, ty, scale, layout])

  // Wheel / trackpad scroll PANS the canvas; ctrl/cmd+wheel (and pinch) zooms.
  // Native non-passive listener so we can preventDefault the page scroll.
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    function onWheel(e: WheelEvent) {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) {
        onScaleChange(s => clamp(s - e.deltaY * 0.002))
      } else {
        setTx(x => x - e.deltaX)
        setTy(y => y - e.deltaY)
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [onScaleChange])

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('.argo-graph-node')) return
    drag.current = { x: e.clientX, y: e.clientY, tx, ty }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current) return
    setTx(drag.current.tx + (e.clientX - drag.current.x))
    setTy(drag.current.ty + (e.clientY - drag.current.y))
  }
  function endDrag(e: ReactPointerEvent<HTMLDivElement>) {
    drag.current = null
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* no capture */ }
  }

  return (
    <div
      ref={rootRef}
      className="argo-graph"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div
        className={`argo-graph-canvas${glide ? '' : ' no-glide'}`}
        style={{ transform: `translate(${tx}px, ${ty}px) scale(${scale})`, width: layout.width, height: layout.height }}
      >
        <svg className="argo-graph-edges" width={layout.width} height={layout.height} aria-hidden>
          {layout.edges.map(e => (
            <path key={e.key} d={e.path} className="argo-graph-edge" fill="none" />
          ))}
        </svg>
        {layout.nodes.map(n => {
          const row = n.row
          const tag = argoResourceTag(row)
          const bad = row.healthStatus === 'Degraded' || row.healthStatus === 'Missing'
          const drift = row.syncStatus === 'OutOfSync' || row.requiresPrune
          const hasKids = (bag.children.get(n.key)?.length || 0) > 0
          const collapsed = isCollapsed(row)
          const title = row.namespace ? `${row.namespace}/${row.name}` : row.name
          return (
            <button
              key={n.key}
              type="button"
              className={`argo-graph-node${selectedKey === n.key ? ' sel' : ''}${bad ? ' bad' : ''}${drift ? ' drift' : ''}`}
              style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
              onClick={() => onSelect(row)}
              title={title}
            >
              <span className="argo-graph-node-hd">
                <span className={`argo-kind-mark ${argoKindChipClass(row.kind)}`}>
                  {argoKindIcon(row.kind)}
                  <span>{argoKindShort(row.kind)}</span>
                </span>
                {hasKids ? (
                  <span
                    className="argo-graph-twist"
                    role="button"
                    aria-label={collapsed ? 'Expand' : 'Collapse'}
                    onClick={e => { e.stopPropagation(); handleToggle(row) }}
                  >{collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</span>
                ) : (
                  <span className="argo-graph-twist-spacer" aria-hidden />
                )}
              </span>
              <span className="argo-graph-node-name">{row.name}</span>
              <span className="argo-graph-node-badges">
                {row.syncStatus && !row.healthyRsGroup && (
                  <span className={`badge ${argoSyncBadgeClass(row.syncStatus)}`}>{row.syncStatus}</span>
                )}
                {row.healthStatus && !row.healthyRsGroup && (
                  <span className={`badge ${argoHealthBadgeClass(row.healthStatus)}`}>{row.healthStatus}</span>
                )}
                {tag && <span className={`argo-detail-tag${tag.danger ? ' danger' : ''}`}>{tag.text}</span>}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
