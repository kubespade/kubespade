import type { InfoTarget } from '../components/resourceInfo/types'

/** PascalCase Kind → API plural for kinds backed by our core /k8s/resources routes. */
const KIND_TO_K8S_PLURAL: Record<string, string> = {
  Pod: 'pods',
  ReplicationController: 'replicationcontrollers',
  Service: 'services',
  Endpoints: 'endpoints',
  PersistentVolumeClaim: 'persistentvolumeclaims',
  PersistentVolume: 'persistentvolumes',
  ConfigMap: 'configmaps',
  Secret: 'secrets',
  ResourceQuota: 'resourcequotas',
  LimitRange: 'limitranges',
  ServiceAccount: 'serviceaccounts',
  Namespace: 'namespaces',
  Node: 'nodes',
  Deployment: 'deployments',
  ReplicaSet: 'replicasets',
  DaemonSet: 'daemonsets',
  StatefulSet: 'statefulsets',
  Job: 'jobs',
  CronJob: 'cronjobs',
  Ingress: 'ingresses',
  IngressClass: 'ingressclasses',
  NetworkPolicy: 'networkpolicies',
  EndpointSlice: 'endpointslices',
  StorageClass: 'storageclasses',
  HorizontalPodAutoscaler: 'horizontalpodautoscalers',
  PodDisruptionBudget: 'poddisruptionbudgets',
  PriorityClass: 'priorityclasses',
  RuntimeClass: 'runtimeclasses',
  Lease: 'leases',
  Role: 'roles',
  RoleBinding: 'rolebindings',
  ClusterRole: 'clusterroles',
  ClusterRoleBinding: 'clusterrolebindings',
  Event: 'events',
}

const CORE_API_GROUPS = new Set([
  '',
  'apps',
  'batch',
  'networking.k8s.io',
  'discovery.k8s.io',
  'storage.k8s.io',
  'autoscaling',
  'policy',
  'scheduling.k8s.io',
  'node.k8s.io',
  'coordination.k8s.io',
  'rbac.authorization.k8s.io',
  'events.k8s.io',
  'certificates.k8s.io',
  'admissionregistration.k8s.io',
  'flowcontrol.apiserver.k8s.io',
])

/** Rough Kind→plural for CRDs (matches kubectl UnsafeGuessKindToResource for common cases). */
export function guessResourcePlural(kind: string): string {
  const k = kind.trim()
  if (!k) return 'unknowns'
  if (/y$/i.test(k) && !/[aeiou]y$/i.test(k)) {
    return `${k.slice(0, -1).toLowerCase()}ies`
  }
  if (/(s|x|z|ch|sh)$/i.test(k)) {
    return `${k.toLowerCase()}es`
  }
  return `${k.toLowerCase()}s`
}

export function argoResourceToInfoTarget(r: {
  group?: string
  version?: string
  kind: string
  namespace?: string
  name: string
  synthetic?: boolean
}): InfoTarget | null {
  if (!r.name || !r.kind || r.synthetic) return null
  // Nested Applications drill down via onOpenApplication, not the kube info panel.
  if (r.kind === 'Application') return null

  const group = (r.group || '').trim()
  const version = (r.version || 'v1').trim() || 'v1'
  const ns = r.namespace?.trim() || undefined
  const knownPlural = KIND_TO_K8S_PLURAL[r.kind]

  if (knownPlural && CORE_API_GROUPS.has(group)) {
    return {
      type: 'k8s',
      kind: knownPlural,
      name: r.name,
      namespace: ns,
    }
  }

  if (!group) {
    // Unknown core-looking kind — try the pluralized k8s route.
    return {
      type: 'k8s',
      kind: knownPlural || guessResourcePlural(r.kind),
      name: r.name,
      namespace: ns,
    }
  }

  return {
    type: 'crd',
    group,
    version,
    plural: knownPlural || guessResourcePlural(r.kind),
    kind: r.kind,
    name: r.name,
    namespace: ns,
  }
}
