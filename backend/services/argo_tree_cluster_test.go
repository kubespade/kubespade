package services

import (
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

func TestPodHealthStatus_InitImagePullBackOff(t *testing.T) {
	pod := corev1.Pod{
		Status: corev1.PodStatus{
			Phase: corev1.PodPending,
			InitContainerStatuses: []corev1.ContainerStatus{{
				Name: "init-fetch",
				State: corev1.ContainerState{
					Waiting: &corev1.ContainerStateWaiting{Reason: "ImagePullBackOff"},
				},
			}},
		},
	}
	hs, msg := podHealthStatus(pod)
	if hs != "Degraded" {
		t.Fatalf("health=%q want Degraded", hs)
	}
	if msg != "init:ImagePullBackOff" {
		t.Fatalf("msg=%q want init:ImagePullBackOff", msg)
	}
}

func TestPodHealthStatus_CrashLoop(t *testing.T) {
	pod := corev1.Pod{
		Status: corev1.PodStatus{
			Phase: corev1.PodRunning,
			ContainerStatuses: []corev1.ContainerStatus{{
				Name: "app",
				State: corev1.ContainerState{
					Waiting: &corev1.ContainerStateWaiting{Reason: "CrashLoopBackOff"},
				},
			}},
		},
	}
	hs, msg := podHealthStatus(pod)
	if hs != "Degraded" || msg != "CrashLoopBackOff" {
		t.Fatalf("got %s/%s", hs, msg)
	}
}

func TestPodHealthStatus_RunningReady(t *testing.T) {
	pod := corev1.Pod{
		Status: corev1.PodStatus{
			Phase: corev1.PodRunning,
			ContainerStatuses: []corev1.ContainerStatus{{
				Name:  "app",
				Ready: true,
				State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}},
			}},
		},
	}
	hs, msg := podHealthStatus(pod)
	if hs != "Healthy" || msg != "" {
		t.Fatalf("got %s/%q", hs, msg)
	}
}

func TestPodHealthStatus_PendingProgressing(t *testing.T) {
	pod := corev1.Pod{
		Status: corev1.PodStatus{
			Phase: corev1.PodPending,
			InitContainerStatuses: []corev1.ContainerStatus{{
				Name: "init",
				State: corev1.ContainerState{
					Waiting: &corev1.ContainerStateWaiting{Reason: "PodInitializing"},
				},
			}},
		},
	}
	hs, msg := podHealthStatus(pod)
	if hs != "Progressing" {
		t.Fatalf("health=%q want Progressing", hs)
	}
	if msg != "init:PodInitializing" {
		t.Fatalf("msg=%q", msg)
	}
}

func TestWorseHealth(t *testing.T) {
	hs, msg := worseHealth("Healthy", "", "Degraded", "init:ImagePullBackOff")
	if hs != "Degraded" || msg != "init:ImagePullBackOff" {
		t.Fatalf("got %s/%s", hs, msg)
	}
	hs, msg = worseHealth("Degraded", "CrashLoopBackOff", "Progressing", "Pending")
	if hs != "Degraded" || msg != "CrashLoopBackOff" {
		t.Fatalf("got %s/%s", hs, msg)
	}
}

func TestAggregateWorkloadHealth_PropagatesPodDegraded(t *testing.T) {
	depKey := argoResourceKey("apps", "Deployment", "ns", "api")
	rsKey := argoResourceKey("apps", "ReplicaSet", "ns", "api-abc")
	podKey := argoResourceKey("", "Pod", "ns", "api-abc-pod")

	byKey := map[string]ArgoTreeNode{
		depKey: {Group: "apps", Kind: "Deployment", Namespace: "ns", Name: "api", HealthStatus: "Healthy"},
		rsKey: {
			Group: "apps", Kind: "ReplicaSet", Namespace: "ns", Name: "api-abc",
			HealthStatus: "Progressing", ParentKeys: []string{depKey},
		},
		podKey: {
			Kind: "Pod", Namespace: "ns", Name: "api-abc-pod",
			HealthStatus: "Degraded", HealthMsg: "init:ImagePullBackOff",
			ParentKeys: []string{rsKey},
		},
	}
	aggregateWorkloadHealth(byKey)

	if byKey[depKey].HealthStatus != "Degraded" {
		t.Fatalf("deployment health=%q want Degraded", byKey[depKey].HealthStatus)
	}
	if byKey[depKey].HealthMsg != "init:ImagePullBackOff" {
		t.Fatalf("deployment msg=%q", byKey[depKey].HealthMsg)
	}
	if byKey[rsKey].HealthStatus != "Degraded" {
		t.Fatalf("rs health=%q", byKey[rsKey].HealthStatus)
	}
}

func TestExpandNamespace_DeploymentRSPods(t *testing.T) {
	depUID := types.UID("dep-uid")
	rsUID := types.UID("rs-uid")
	podUID := types.UID("pod-uid")
	replicas := int32(1)

	cache := &nsOwnerCache{
		deployments: map[string]appsv1.Deployment{
			"api": {ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: "prod", UID: depUID}},
		},
		replicaSets:  map[string]appsv1.ReplicaSet{},
		statefulSets: map[string]appsv1.StatefulSet{},
		daemonSets:   map[string]appsv1.DaemonSet{},
		jobs:         map[string]batchv1.Job{},
		cronJobs:     map[string]batchv1.CronJob{},
		rsByOwner: map[types.UID][]appsv1.ReplicaSet{
			depUID: {{
				ObjectMeta: metav1.ObjectMeta{
					Name: "api-rs1", Namespace: "prod", UID: rsUID,
					OwnerReferences: []metav1.OwnerReference{{UID: depUID, Kind: "Deployment"}},
				},
				Spec:   appsv1.ReplicaSetSpec{Replicas: &replicas},
				Status: appsv1.ReplicaSetStatus{ReadyReplicas: 0, Replicas: 1},
			}},
		},
		podsByOwner: map[types.UID][]corev1.Pod{
			rsUID: {{
				ObjectMeta: metav1.ObjectMeta{
					Name: "api-rs1-xyz", Namespace: "prod", UID: podUID,
					OwnerReferences: []metav1.OwnerReference{{UID: rsUID, Kind: "ReplicaSet"}},
				},
				Status: corev1.PodStatus{
					Phase: corev1.PodPending,
					InitContainerStatuses: []corev1.ContainerStatus{{
						State: corev1.ContainerState{
							Waiting: &corev1.ContainerStateWaiting{Reason: "ImagePullBackOff"},
						},
					}},
				},
			}},
		},
		jobsByOwner: map[types.UID][]batchv1.Job{},
	}

	byKey := map[string]ArgoTreeNode{}
	addNode := func(n ArgoTreeNode) {
		key := argoResourceKey(n.Group, n.Kind, n.Namespace, n.Name)
		byKey[key] = n
	}

	roots := []ArgoResource{{
		Group: "apps", Version: "v1", Kind: "Deployment",
		Namespace: "prod", Name: "api", HealthStatus: "Healthy",
	}}
	expandNamespace(roots, cache, addNode)

	depKey := argoResourceKey("apps", "Deployment", "prod", "api")
	rsKey := argoResourceKey("apps", "ReplicaSet", "prod", "api-rs1")
	podKey := argoResourceKey("", "Pod", "prod", "api-rs1-xyz")

	if _, ok := byKey[depKey]; !ok {
		t.Fatal("missing deployment node")
	}
	rs, ok := byKey[rsKey]
	if !ok {
		t.Fatal("missing replica set node")
	}
	if len(rs.ParentKeys) != 1 || rs.ParentKeys[0] != depKey {
		t.Fatalf("rs parents=%v", rs.ParentKeys)
	}
	pod, ok := byKey[podKey]
	if !ok {
		t.Fatal("missing pod node")
	}
	if len(pod.ParentKeys) != 1 || pod.ParentKeys[0] != rsKey {
		t.Fatalf("pod parents=%v", pod.ParentKeys)
	}
	if pod.HealthStatus != "Degraded" || pod.HealthMsg != "init:ImagePullBackOff" {
		t.Fatalf("pod health=%s/%s", pod.HealthStatus, pod.HealthMsg)
	}
}
