package services

import (
	"context"
	"fmt"
	"sort"
	"strings"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// BuildClusterResourceTree expands Application.status.resources into a live
// ownership tree (Deployment→RS→Pod, …) using cluster List + ownerReferences.
// Does not require argocd-server. Partial trees are OK on RBAC denials.
func BuildClusterResourceTree(ctx context.Context, k8sCfg *rest.Config, appNamespace, appName string) (*ArgoTreeResult, error) {
	dyn, err := dynamic.NewForConfig(k8sCfg)
	if err != nil {
		return nil, fmt.Errorf("create dynamic client: %w", err)
	}
	obj, err := dyn.Resource(argoApplicationGVR).Namespace(appNamespace).Get(ctx, appName, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("get argo application: %w", err)
	}
	roots := extractArgoResources(obj)
	if len(roots) == 0 {
		return &ArgoTreeResult{Available: true, Source: "cluster", Nodes: []ArgoTreeNode{}}, nil
	}

	client, err := clientset(k8sCfg)
	if err != nil {
		return nil, fmt.Errorf("create k8s client: %w", err)
	}

	byKey := map[string]ArgoTreeNode{}

	addNode := func(n ArgoTreeNode) {
		key := argoResourceKey(n.Group, n.Kind, n.Namespace, n.Name)
		if existing, ok := byKey[key]; ok {
			// Prefer richer health/msg from later live enrichment.
			if n.HealthStatus != "" {
				existing.HealthStatus = n.HealthStatus
			}
			if n.HealthMsg != "" {
				existing.HealthMsg = n.HealthMsg
			}
			if n.UID != "" {
				existing.UID = n.UID
			}
			if len(n.ParentKeys) > 0 && len(existing.ParentKeys) == 0 {
				existing.ParentKeys = n.ParentKeys
			}
			byKey[key] = existing
			return
		}
		byKey[key] = n
	}

	for _, r := range roots {
		addNode(ArgoTreeNode{
			Group:        r.Group,
			Version:      r.Version,
			Kind:         r.Kind,
			Namespace:    r.Namespace,
			Name:         r.Name,
			HealthStatus: r.HealthStatus,
			HealthMsg:    r.HealthMsg,
			ParentKeys:   nil,
		})
	}

	nsSet := map[string]struct{}{}
	for _, r := range roots {
		if r.Namespace != "" && isExpandableKind(r.Kind) {
			nsSet[r.Namespace] = struct{}{}
		}
	}

	for ns := range nsSet {
		cache, cerr := loadNamespaceOwnerCache(ctx, client, ns)
		if cerr != nil {
			// Keep roots; skip expansion for this namespace.
			continue
		}
		expandNamespace(roots, cache, addNode)
	}

	// Bottom-up: refresh workload health from children.
	aggregateWorkloadHealth(byKey)

	out := make([]ArgoTreeNode, 0, len(byKey))
	for _, n := range byKey {
		out = append(out, n)
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Namespace != b.Namespace {
			return a.Namespace < b.Namespace
		}
		return a.Name < b.Name
	})

	return &ArgoTreeResult{
		Available: true,
		Source:    "cluster",
		Nodes:     out,
	}, nil
}

func isExpandableKind(kind string) bool {
	switch kind {
	case "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob":
		return true
	default:
		return false
	}
}

type nsOwnerCache struct {
	deployments  map[string]appsv1.Deployment  // name → obj
	replicaSets  map[string]appsv1.ReplicaSet  // name → obj
	statefulSets map[string]appsv1.StatefulSet // name → obj
	daemonSets   map[string]appsv1.DaemonSet   // name → obj
	jobs         map[string]batchv1.Job        // name → obj
	cronJobs     map[string]batchv1.CronJob    // name → obj
	pods         []corev1.Pod
	rsByOwner    map[types.UID][]appsv1.ReplicaSet
	podsByOwner  map[types.UID][]corev1.Pod
	jobsByOwner  map[types.UID][]batchv1.Job
}

func loadNamespaceOwnerCache(ctx context.Context, client *kubernetes.Clientset, ns string) (*nsOwnerCache, error) {
	c := &nsOwnerCache{
		deployments:  map[string]appsv1.Deployment{},
		replicaSets:  map[string]appsv1.ReplicaSet{},
		statefulSets: map[string]appsv1.StatefulSet{},
		daemonSets:   map[string]appsv1.DaemonSet{},
		jobs:         map[string]batchv1.Job{},
		cronJobs:     map[string]batchv1.CronJob{},
		rsByOwner:    map[types.UID][]appsv1.ReplicaSet{},
		podsByOwner:  map[types.UID][]corev1.Pod{},
		jobsByOwner:  map[types.UID][]batchv1.Job{},
	}

	listOrEmpty := func(listFn func() error) error {
		err := listFn()
		if err == nil {
			return nil
		}
		if k8serrors.IsForbidden(err) || k8serrors.IsUnauthorized(err) || k8serrors.IsNotFound(err) {
			return nil // partial OK
		}
		return err
	}

	if err := listOrEmpty(func() error {
		list, err := client.AppsV1().Deployments(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		for _, d := range list.Items {
			c.deployments[d.Name] = d
		}
		return nil
	}); err != nil {
		return nil, err
	}

	if err := listOrEmpty(func() error {
		list, err := client.AppsV1().ReplicaSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		for _, rs := range list.Items {
			c.replicaSets[rs.Name] = rs
			for _, o := range rs.OwnerReferences {
				if o.UID != "" {
					c.rsByOwner[o.UID] = append(c.rsByOwner[o.UID], rs)
				}
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}

	if err := listOrEmpty(func() error {
		list, err := client.AppsV1().StatefulSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		for _, s := range list.Items {
			c.statefulSets[s.Name] = s
		}
		return nil
	}); err != nil {
		return nil, err
	}

	if err := listOrEmpty(func() error {
		list, err := client.AppsV1().DaemonSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		for _, d := range list.Items {
			c.daemonSets[d.Name] = d
		}
		return nil
	}); err != nil {
		return nil, err
	}

	if err := listOrEmpty(func() error {
		list, err := client.BatchV1().Jobs(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		for _, j := range list.Items {
			c.jobs[j.Name] = j
			for _, o := range j.OwnerReferences {
				if o.UID != "" {
					c.jobsByOwner[o.UID] = append(c.jobsByOwner[o.UID], j)
				}
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}

	if err := listOrEmpty(func() error {
		list, err := client.BatchV1().CronJobs(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		for _, cj := range list.Items {
			c.cronJobs[cj.Name] = cj
		}
		return nil
	}); err != nil {
		return nil, err
	}

	if err := listOrEmpty(func() error {
		list, err := client.CoreV1().Pods(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return err
		}
		c.pods = list.Items
		for i := range list.Items {
			p := list.Items[i]
			for _, o := range p.OwnerReferences {
				if o.UID != "" {
					c.podsByOwner[o.UID] = append(c.podsByOwner[o.UID], p)
				}
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}

	return c, nil
}

func expandNamespace(roots []ArgoResource, cache *nsOwnerCache, addNode func(ArgoTreeNode)) {
	for _, r := range roots {
		if r.Namespace == "" {
			continue
		}
		switch r.Kind {
		case "Deployment":
			d, ok := cache.deployments[r.Name]
			if !ok {
				continue
			}
			parentKey := argoResourceKey(r.Group, r.Kind, r.Namespace, r.Name)
			addNode(ArgoTreeNode{
				Group: r.Group, Version: r.Version, Kind: r.Kind,
				Namespace: r.Namespace, Name: r.Name, UID: string(d.UID),
				HealthStatus: r.HealthStatus, HealthMsg: r.HealthMsg,
			})
			for _, rs := range cache.rsByOwner[d.UID] {
				addRSAndPods(rs, parentKey, cache, addNode)
			}
		case "ReplicaSet":
			rs, ok := cache.replicaSets[r.Name]
			if !ok {
				continue
			}
			parentKey := argoResourceKey(r.Group, r.Kind, r.Namespace, r.Name)
			addNode(ArgoTreeNode{
				Group: r.Group, Version: orDefault(r.Version, "v1"), Kind: r.Kind,
				Namespace: r.Namespace, Name: r.Name, UID: string(rs.UID),
				HealthStatus: r.HealthStatus, HealthMsg: r.HealthMsg,
			})
			addPodsForUID(rs.UID, parentKey, cache, addNode)
		case "StatefulSet":
			s, ok := cache.statefulSets[r.Name]
			if !ok {
				continue
			}
			parentKey := argoResourceKey(r.Group, r.Kind, r.Namespace, r.Name)
			addNode(ArgoTreeNode{
				Group: r.Group, Version: r.Version, Kind: r.Kind,
				Namespace: r.Namespace, Name: r.Name, UID: string(s.UID),
				HealthStatus: r.HealthStatus, HealthMsg: r.HealthMsg,
			})
			addPodsForUID(s.UID, parentKey, cache, addNode)
		case "DaemonSet":
			d, ok := cache.daemonSets[r.Name]
			if !ok {
				continue
			}
			parentKey := argoResourceKey(r.Group, r.Kind, r.Namespace, r.Name)
			addNode(ArgoTreeNode{
				Group: r.Group, Version: r.Version, Kind: r.Kind,
				Namespace: r.Namespace, Name: r.Name, UID: string(d.UID),
				HealthStatus: r.HealthStatus, HealthMsg: r.HealthMsg,
			})
			addPodsForUID(d.UID, parentKey, cache, addNode)
		case "Job":
			j, ok := cache.jobs[r.Name]
			if !ok {
				continue
			}
			parentKey := argoResourceKey(r.Group, r.Kind, r.Namespace, r.Name)
			addNode(ArgoTreeNode{
				Group: r.Group, Version: orDefault(r.Version, "v1"), Kind: r.Kind,
				Namespace: r.Namespace, Name: r.Name, UID: string(j.UID),
				HealthStatus: r.HealthStatus, HealthMsg: r.HealthMsg,
			})
			addPodsForUID(j.UID, parentKey, cache, addNode)
		case "CronJob":
			cj, ok := cache.cronJobs[r.Name]
			if !ok {
				continue
			}
			parentKey := argoResourceKey(r.Group, r.Kind, r.Namespace, r.Name)
			addNode(ArgoTreeNode{
				Group: r.Group, Version: orDefault(r.Version, "v1"), Kind: r.Kind,
				Namespace: r.Namespace, Name: r.Name, UID: string(cj.UID),
				HealthStatus: r.HealthStatus, HealthMsg: r.HealthMsg,
			})
			for _, j := range cache.jobsByOwner[cj.UID] {
				jobKey := argoResourceKey("batch", "Job", j.Namespace, j.Name)
				hs, hm := jobHealth(j)
				addNode(ArgoTreeNode{
					Group: "batch", Version: "v1", Kind: "Job",
					Namespace: j.Namespace, Name: j.Name, UID: string(j.UID),
					HealthStatus: hs, HealthMsg: hm,
					ParentKeys: []string{parentKey},
				})
				addPodsForUID(j.UID, jobKey, cache, addNode)
			}
		}
	}
}

func addRSAndPods(rs appsv1.ReplicaSet, deployParentKey string, cache *nsOwnerCache, addNode func(ArgoTreeNode)) {
	rsKey := argoResourceKey("apps", "ReplicaSet", rs.Namespace, rs.Name)
	hs, hm := replicaSetHealth(rs)
	addNode(ArgoTreeNode{
		Group: "apps", Version: "v1", Kind: "ReplicaSet",
		Namespace: rs.Namespace, Name: rs.Name, UID: string(rs.UID),
		HealthStatus: hs, HealthMsg: hm,
		ParentKeys: []string{deployParentKey},
	})
	addPodsForUID(rs.UID, rsKey, cache, addNode)
}

func addPodsForUID(uid types.UID, parentKey string, cache *nsOwnerCache, addNode func(ArgoTreeNode)) {
	for _, p := range cache.podsByOwner[uid] {
		hs, hm := podHealthStatus(p)
		addNode(ArgoTreeNode{
			Group: "", Version: "v1", Kind: "Pod",
			Namespace: p.Namespace, Name: p.Name, UID: string(p.UID),
			HealthStatus: hs, HealthMsg: hm,
			ParentKeys: []string{parentKey},
		})
	}
}

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

func podHealthStatus(pod corev1.Pod) (status, msg string) {
	if pod.DeletionTimestamp != nil {
		return "Progressing", "Terminating"
	}

	// Init containers: surface backoff / pull errors like Argo UI (init:Reason).
	for _, st := range pod.Status.InitContainerStatuses {
		if st.State.Waiting != nil {
			reason := st.State.Waiting.Reason
			if reason == "" {
				continue
			}
			if isDegradedWaitingReason(reason) {
				return "Degraded", "init:" + reason
			}
			if reason != "PodInitializing" {
				return "Progressing", "init:" + reason
			}
			return "Progressing", "init:" + reason
		}
		if st.State.Terminated != nil && st.State.Terminated.ExitCode != 0 {
			reason := st.State.Terminated.Reason
			if reason == "" {
				reason = "Error"
			}
			return "Degraded", "init:" + reason
		}
	}

	for _, st := range pod.Status.ContainerStatuses {
		if st.State.Waiting != nil {
			reason := st.State.Waiting.Reason
			if reason == "" {
				continue
			}
			if isDegradedWaitingReason(reason) {
				return "Degraded", reason
			}
			return "Progressing", reason
		}
		if st.State.Terminated != nil && st.State.Terminated.ExitCode != 0 {
			reason := st.State.Terminated.Reason
			if reason == "" {
				reason = "Error"
			}
			return "Degraded", reason
		}
	}

	switch pod.Status.Phase {
	case corev1.PodSucceeded:
		return "Healthy", "Completed"
	case corev1.PodFailed:
		reason := pod.Status.Reason
		if reason == "" {
			reason = "Failed"
		}
		return "Degraded", reason
	case corev1.PodPending:
		return "Progressing", string(pod.Status.Phase)
	case corev1.PodRunning:
		ready := true
		for _, st := range pod.Status.ContainerStatuses {
			if !st.Ready {
				ready = false
				break
			}
		}
		if !ready {
			return "Progressing", "Running"
		}
		return "Healthy", ""
	default:
		if pod.Status.Phase != "" {
			return "Progressing", string(pod.Status.Phase)
		}
		return "Unknown", ""
	}
}

func isDegradedWaitingReason(reason string) bool {
	switch reason {
	case "CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull", "InvalidImageName",
		"CreateContainerConfigError", "CreateContainerError", "RunContainerError",
		"Error", "OOMKilled":
		return true
	default:
		return strings.Contains(strings.ToLower(reason), "backoff") ||
			strings.Contains(strings.ToLower(reason), "error")
	}
}

func replicaSetHealth(rs appsv1.ReplicaSet) (status, msg string) {
	desired := int32(0)
	if rs.Spec.Replicas != nil {
		desired = *rs.Spec.Replicas
	}
	if desired == 0 {
		return "Healthy", ""
	}
	if rs.Status.ReadyReplicas >= desired {
		return "Healthy", ""
	}
	if rs.Status.AvailableReplicas == 0 && rs.Status.Replicas > 0 {
		return "Progressing", fmt.Sprintf("%d/%d ready", rs.Status.ReadyReplicas, desired)
	}
	return "Progressing", fmt.Sprintf("%d/%d ready", rs.Status.ReadyReplicas, desired)
}

func jobHealth(j batchv1.Job) (status, msg string) {
	if j.Status.Failed > 0 {
		return "Degraded", "Failed"
	}
	if j.Status.Succeeded > 0 {
		return "Healthy", "Completed"
	}
	return "Progressing", ""
}

func aggregateWorkloadHealth(byKey map[string]ArgoTreeNode) {
	children := map[string][]string{}
	for key, n := range byKey {
		for _, p := range n.ParentKeys {
			children[p] = append(children[p], key)
		}
	}

	var walk func(key string) (string, string)
	walk = func(key string) (string, string) {
		n, ok := byKey[key]
		if !ok {
			return "", ""
		}
		kids := children[key]
		if len(kids) == 0 {
			return n.HealthStatus, n.HealthMsg
		}
		worst, worstMsg := n.HealthStatus, n.HealthMsg
		for _, ck := range kids {
			hs, hm := walk(ck)
			worst, worstMsg = worseHealth(worst, worstMsg, hs, hm)
		}
		// Only upgrade/downgrade expandable workloads from children.
		if isExpandableKind(n.Kind) || n.Kind == "ReplicaSet" {
			n.HealthStatus = worst
			if worstMsg != "" {
				n.HealthMsg = worstMsg
			}
			byKey[key] = n
		}
		return n.HealthStatus, n.HealthMsg
	}

	for key, n := range byKey {
		if len(n.ParentKeys) == 0 {
			walk(key)
		}
	}
}

func worseHealth(aStatus, aMsg, bStatus, bMsg string) (string, string) {
	rank := func(s string) int {
		switch s {
		case "Degraded", "Missing":
			return 40
		case "Suspended":
			return 30
		case "Progressing":
			return 20
		case "Healthy":
			return 10
		default:
			return 0
		}
	}
	if rank(bStatus) > rank(aStatus) {
		return bStatus, bMsg
	}
	if rank(bStatus) == rank(aStatus) && aMsg == "" && bMsg != "" {
		return aStatus, bMsg
	}
	return aStatus, aMsg
}
