import { describe, expect, it } from 'vitest'
import {
  formatArgoTreeConnector,
  isHealthyIdleReplicaSet,
  type ArgoTreePresentRow,
} from './argoTreePresent'

describe('formatArgoTreeConnector', () => {
  it('formats first-level branches', () => {
    expect(formatArgoTreeConnector([], false)).toBe('├─ ')
    expect(formatArgoTreeConnector([], true)).toBe('└─ ')
  })

  it('keeps vertical rails for nested nodes', () => {
    expect(formatArgoTreeConnector([true], false)).toBe('│  ├─ ')
    expect(formatArgoTreeConnector([true], true)).toBe('│  └─ ')
    expect(formatArgoTreeConnector([false], true)).toBe('   └─ ')
  })
})

describe('isHealthyIdleReplicaSet', () => {
  it('collapses healthy RS without pods', () => {
    const byKey = new Map<string, ArgoTreePresentRow>([
      ['rs', {
        key: 'rs', depth: 2, kind: 'ReplicaSet', name: 'old', namespace: 'ns',
        syncStatus: 'Synced', healthStatus: 'Healthy', childKeys: [], subtreeProblem: false,
      }],
    ])
    const children = new Map<string, string[]>([['rs', []]])
    expect(isHealthyIdleReplicaSet('rs', byKey, children)).toBe(true)
  })

  it('keeps RS that still own pods', () => {
    const byKey = new Map<string, ArgoTreePresentRow>([
      ['rs', {
        key: 'rs', depth: 2, kind: 'ReplicaSet', name: 'active', namespace: 'ns',
        syncStatus: 'Synced', healthStatus: 'Healthy', childKeys: ['pod'], subtreeProblem: false,
      }],
      ['pod', {
        key: 'pod', depth: 3, kind: 'Pod', name: 'p', namespace: 'ns',
        syncStatus: '', healthStatus: 'Healthy', childKeys: [], subtreeProblem: false,
      }],
    ])
    const children = new Map<string, string[]>([['rs', ['pod']]])
    expect(isHealthyIdleReplicaSet('rs', byKey, children)).toBe(false)
  })
})
