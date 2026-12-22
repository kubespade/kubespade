import type { ArgoApplicationDetail, ArgoResource, ArgoTreeNode, ArgoTreeResult } from '../types'
import { argoResourceKey, type ArgoResourceRowModel } from '../components/ArgoResourceRow'

const KIND_ORDER = [
  'Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Pod',
  'Service', 'Ingress', 'ConfigMap', 'Secret', 'PersistentVolumeClaim',
  'HorizontalPodAutoscaler', 'ServiceAccount', 'Role', 'RoleBinding',
  'Certificate', 'ExternalSecret', 'Job', 'CronJob',
]

export function argoProblemRank(r: Pick<ArgoResourceRowModel, 'requiresPrune' | 'healthStatus' | 'syncStatus' | 'healthMsg'>): number {
  let n = 0
  if (r.requiresPrune) n += 40
  if (r.healthStatus === 'Missing') n += 50
  if (r.healthStatus === 'Degraded') n += 45
  if (r.syncStatus === 'OutOfSync') n += 30
  if (r.healthStatus === 'Progressing') n += 5
  if (r.healthMsg && /crash|error|fail|backoff|oom/i.test(r.healthMsg)) n += 20
  return n
}

export type ArgoTreePresentRow = ArgoResourceRowModel & {
  parentKey?: string
  childKeys: string[]
  /** True if this node or any descendant needs attention. */
  subtreeProblem: boolean
  /** Synthetic row that stands in for collapsed healthy ReplicaSets. */
  healthyRsGroup?: boolean
  /** Keys of RS hidden behind a healthyRsGroup row. */
  groupMemberKeys?: string[]
}

export type ArgoTreeBag = {
  byKey: Map<string, ArgoTreePresentRow>
  children: Map<string, string[]>
  appKey: string
}

function sortKindName(a: { kind: string; name: string }, b: { kind: string; name: string }): number {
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
}

function markSubtreeProblems(bag: ArgoTreeBag) {
  const memo = new Map<string, boolean>()
  const walk = (key: string): boolean => {
    if (memo.has(key)) return memo.get(key)!
    const n = bag.byKey.get(key)!
    let bad = argoProblemRank(n) > 0
    for (const ck of bag.children.get(key) || []) {
      if (walk(ck)) bad = true
    }
    n.subtreeProblem = bad
    memo.set(key, bad)
    return bad
  }
  walk(bag.appKey)
}

/** Healthy ReplicaSet with no Pod children — old scaled-down revision noise. */
export function isHealthyIdleReplicaSet(
  key: string,
  byKey: Map<string, ArgoTreePresentRow>,
  children: Map<string, string[]>,
): boolean {
  const n = byKey.get(key)
  if (!n || n.kind !== 'ReplicaSet') return false
  if (n.healthStatus !== 'Healthy') return false
  if (n.syncStatus === 'OutOfSync' || n.requiresPrune) return false
  const kids = children.get(key) || []
  return !kids.some(k => byKey.get(k)?.kind === 'Pod')
}

function collapseHealthyReplicaSets(bag: ArgoTreeBag) {
  for (const [parentKey, kids] of [...bag.children.entries()]) {
    const parent = bag.byKey.get(parentKey)
    if (!parent) continue
    if (parent.kind !== 'Deployment' && parent.kind !== 'StatefulSet' && parent.kind !== 'DaemonSet') {
      continue
    }
    const idle: string[] = []
    const keep: string[] = []
    for (const k of kids) {
      if (isHealthyIdleReplicaSet(k, bag.byKey, bag.children)) idle.push(k)
      else keep.push(k)
    }
    if (idle.length === 0) continue

    const groupKey = `group|healthy-rs|${parentKey}`
    bag.byKey.set(groupKey, {
      key: groupKey,
      depth: parent.depth + 1,
      kind: 'ReplicaSet',
      name: `${idle.length} healthy ReplicaSet${idle.length === 1 ? '' : 's'}`,
      namespace: parent.namespace,
      syncStatus: '',
      healthStatus: 'Healthy',
      synthetic: true,
      healthyRsGroup: true,
      groupMemberKeys: idle,
      parentKey,
      childKeys: idle,
      subtreeProblem: false,
    })
    for (const ik of idle) {
      const n = bag.byKey.get(ik)
      if (n) n.parentKey = groupKey
    }
    bag.children.set(groupKey, idle)
    const next = [...keep, groupKey]
    next.sort((a, b) => sortKindName(bag.byKey.get(a)!, bag.byKey.get(b)!))
    bag.children.set(parentKey, next)
    parent.childKeys = next
  }
}

/** Finished-and-fine Job (healthy, in Git) — e.g. a successful CronJob run. */
export function isDoneHealthyJob(
  key: string,
  byKey: Map<string, ArgoTreePresentRow>,
): boolean {
  const n = byKey.get(key)
  if (!n || n.kind !== 'Job') return false
  if (n.healthStatus !== 'Healthy') return false
  if (n.syncStatus === 'OutOfSync' || n.requiresPrune) return false
  return true
}

/** Collapse completed/healthy Jobs under a CronJob behind a group chip, so only
 *  failing/active runs stay visible. Mirrors collapseHealthyReplicaSets. */
function collapseCompletedJobs(bag: ArgoTreeBag) {
  for (const [parentKey, kids] of [...bag.children.entries()]) {
    const parent = bag.byKey.get(parentKey)
    if (!parent || parent.kind !== 'CronJob') continue
    const done: string[] = []
    const keep: string[] = []
    for (const k of kids) {
      if (isDoneHealthyJob(k, bag.byKey)) done.push(k)
      else keep.push(k)
    }
    if (done.length === 0) continue

    const groupKey = `group|done-jobs|${parentKey}`
    bag.byKey.set(groupKey, {
      key: groupKey,
      depth: parent.depth + 1,
      kind: 'Job',
      name: `${done.length} completed Job${done.length === 1 ? '' : 's'}`,
      namespace: parent.namespace,
      syncStatus: '',
      healthStatus: 'Healthy',
      synthetic: true,
      healthyRsGroup: true,
      groupMemberKeys: done,
      parentKey,
      childKeys: done,
      subtreeProblem: false,
    })
    for (const ik of done) {
      const n = bag.byKey.get(ik)
      if (n) n.parentKey = groupKey
    }
    bag.children.set(groupKey, done)
    const next = [...keep, groupKey]
    next.sort((a, b) => sortKindName(bag.byKey.get(a)!, bag.byKey.get(b)!))
    bag.children.set(parentKey, next)
    parent.childKeys = next
  }
}

export function buildArgoTreePresent(
  detail: ArgoApplicationDetail,
  tree: ArgoTreeResult,
): ArgoTreeBag {
  const syncByKey = new Map<string, ArgoResource>()
  for (const r of detail.resources) {
    syncByKey.set(argoResourceKey(r.group, r.kind, r.namespace, r.name), r)
  }

  const rawByKey = new Map<string, ArgoTreeNode>()
  const rawChildren = new Map<string, string[]>()
  for (const n of tree.nodes) {
    const key = argoResourceKey(n.group, n.kind, n.namespace, n.name)
    rawByKey.set(key, n)
    rawChildren.set(key, [])
  }
  const roots: string[] = []
  for (const n of tree.nodes) {
    const key = argoResourceKey(n.group, n.kind, n.namespace, n.name)
    const parents = (n.parentKeys || []).filter(p => rawByKey.has(p))
    if (parents.length === 0) roots.push(key)
    else rawChildren.get(parents[0])!.push(key)
  }
  roots.sort((a, b) => {
    const na = rawByKey.get(a)!
    const nb = rawByKey.get(b)!
    return sortKindName(na, nb)
  })

  const byKey = new Map<string, ArgoTreePresentRow>()
  const children = new Map<string, string[]>()
  const appKey = `app|Application|${detail.namespace}|${detail.name}`

  byKey.set(appKey, {
    key: appKey,
    depth: 0,
    kind: 'Application',
    name: detail.name,
    namespace: detail.namespace,
    syncStatus: detail.syncStatus,
    healthStatus: detail.healthStatus,
    synthetic: true,
    childKeys: [],
    subtreeProblem: false,
  })

  const walk = (key: string, depth: number, parentKey: string) => {
    const n = rawByKey.get(key)!
    const sync = syncByKey.get(key)
    byKey.set(key, {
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
      parentKey,
      childKeys: [],
      subtreeProblem: false,
    })
    const kids = [...(rawChildren.get(key) || [])]
    kids.sort((a, b) => sortKindName(rawByKey.get(a)!, rawByKey.get(b)!))
    children.set(key, kids)
    byKey.get(key)!.childKeys = kids
    for (const ck of kids) walk(ck, depth + 1, key)
  }

  for (const r of roots) walk(r, 1, appKey)
  children.set(appKey, roots)
  byKey.get(appKey)!.childKeys = roots

  const bag: ArgoTreeBag = { byKey, children, appKey }
  collapseHealthyReplicaSets(bag)
  collapseCompletedJobs(bag)
  markSubtreeProblems(bag)
  return bag
}

export function buildArgoFlatPresent(detail: ArgoApplicationDetail): ArgoTreeBag {
  const appKey = `app|Application|${detail.namespace}|${detail.name}`
  const byKey = new Map<string, ArgoTreePresentRow>()
  const children = new Map<string, string[]>()
  byKey.set(appKey, {
    key: appKey,
    depth: 0,
    kind: 'Application',
    name: detail.name,
    namespace: detail.namespace,
    syncStatus: detail.syncStatus,
    healthStatus: detail.healthStatus,
    synthetic: true,
    childKeys: [],
    subtreeProblem: false,
  })
  const items = detail.resources.map(r => {
    const key = argoResourceKey(r.group, r.kind, r.namespace, r.name)
    const row: ArgoTreePresentRow = {
      key,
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
      parentKey: appKey,
      childKeys: [],
      subtreeProblem: argoProblemRank(r) > 0,
    }
    byKey.set(key, row)
    return key
  })
  items.sort((a, b) => {
    const ra = byKey.get(a)!
    const rb = byKey.get(b)!
    const pr = argoProblemRank(rb) - argoProblemRank(ra)
    if (pr !== 0) return pr
    return sortKindName(ra, rb)
  })
  children.set(appKey, items)
  byKey.get(appKey)!.childKeys = items
  byKey.get(appKey)!.subtreeProblem = items.some(k => byKey.get(k)!.subtreeProblem)
  return { byKey, children, appKey }
}

export function formatArgoTreeConnector(ancestorContinues: boolean[], isLast: boolean): string {
  let s = ''
  for (let i = 0; i < ancestorContinues.length; i++) {
    s += ancestorContinues[i] ? '│  ' : '   '
  }
  s += isLast ? '└─ ' : '├─ '
  return s
}

export interface FlattenOpts {
  collapseOverride: Record<string, boolean>
  expandedGroups: Record<string, boolean>
  nameQuery: string
  matchesName: (name: string, q: string) => boolean
  resFilter: (row: ArgoTreePresentRow) => boolean
}

function defaultCollapsed(row: ArgoTreePresentRow): boolean {
  if (row.healthyRsGroup) return true
  if (row.childKeys.length === 0) return false
  // The Application root is always expanded so its resources are visible; deeper
  // nodes stay collapsed unless something in their subtree needs attention.
  if (row.depth === 0) return false
  return !row.subtreeProblem
}

export function isArgoNodeCollapsed(row: ArgoTreePresentRow, opts: FlattenOpts): boolean {
  if (row.healthyRsGroup) return !opts.expandedGroups[row.key]
  if (row.key in opts.collapseOverride) return opts.collapseOverride[row.key]
  return defaultCollapsed(row)
}

export function flattenArgoTreePresent(
  bag: ArgoTreeBag,
  opts: FlattenOpts,
): Array<ArgoTreePresentRow & { connector: string }> {
  const out: Array<ArgoTreePresentRow & { connector: string }> = []
  const q = opts.nameQuery.trim()

  const matchesSelfOrDesc = (key: string): boolean => {
    const n = bag.byKey.get(key)
    if (!n) return false
    if (n.healthyRsGroup) {
      if (!opts.resFilter(n)) return false
      if (!q) return true
      return opts.matchesName(n.name, q) || (n.groupMemberKeys || []).some(matchesSelfOrDesc)
    }
    if (!n.synthetic && !opts.resFilter(n)) return false
    if (!q) return true
    if (n.synthetic) return true
    if (opts.matchesName(n.name, q) || opts.matchesName(n.namespace, q) || opts.matchesName(n.kind, q)) {
      return true
    }
    return (bag.children.get(key) || []).some(matchesSelfOrDesc)
  }

  const walk = (key: string, ancestorContinues: boolean[], isLast: boolean, depth: number) => {
    const n = bag.byKey.get(key)
    if (!n || !matchesSelfOrDesc(key)) return

    const connector = depth === 0 ? '' : formatArgoTreeConnector(ancestorContinues, isLast)
    out.push({ ...n, depth, connector })

    if (isArgoNodeCollapsed(n, opts)) return

    const kids = (bag.children.get(key) || []).filter(matchesSelfOrDesc)
    kids.forEach((ck, i) => {
      const last = i === kids.length - 1
      const nextAnc = depth === 0 ? [] : [...ancestorContinues, !isLast]
      walk(ck, nextAnc, last, depth + 1)
    })
  }

  walk(bag.appKey, [], true, 0)
  return out
}
