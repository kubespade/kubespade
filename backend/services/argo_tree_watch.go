package services

import (
	"context"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	watchpkg "k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
)

// argoWatchKinds are the workload kinds whose changes should refresh the Argo
// resource tree in real time (a pod going CrashLoopBackOff, a new ReplicaSet
// during a rollout, a Job finishing, …).
var argoWatchKinds = []string{
	"pods", "replicasets", "deployments", "statefulsets", "daemonsets", "jobs", "cronjobs",
}

// WatchArgoResourceTree streams the live Argo application snapshot (detail +
// resource tree) over `send`. It watches the Application CR plus the workload
// kinds in the app's target namespaces; on any change — debounced to collapse
// bursts like a rolling update — it rebuilds and pushes a fresh snapshot.
//
// A periodic rebuild is kept as a safety net, so the tree stays correct even
// when some watches are denied by RBAC or a watch connection is dropped.
func WatchArgoResourceTree(ctx context.Context, k8sCfg *rest.Config, appNamespace, appName string, send func(any) bool) error {
	// Initial snapshot first — the UI shows live data immediately on connect.
	if !pushArgoSnapshot(ctx, k8sCfg, appNamespace, appName, send) {
		return nil
	}

	client, err := clientset(k8sCfg)
	if err != nil {
		return err
	}
	dyn, err := dynamic.NewForConfig(k8sCfg)
	if err != nil {
		return err
	}

	// trigger carries a single coalesced "something changed" signal.
	trigger := make(chan struct{}, 1)
	notify := func() {
		select {
		case trigger <- struct{}{}:
		default:
		}
	}

	// Watch the Application CR itself (sync/health/revision changes).
	if w, werr := dyn.Resource(argoApplicationGVR).Namespace(appNamespace).
		Watch(ctx, metav1.ListOptions{FieldSelector: "metadata.name=" + appName}); werr == nil {
		go consumeArgoWatch(ctx, w, notify)
	}

	// Watch the workload kinds across every namespace the app targets.
	for _, ns := range argoTreeNamespaces(ctx, dyn, appNamespace, appName) {
		for _, kind := range argoWatchKinds {
			w, werr := startResourceWatcher(ctx, client, kind, ns)
			if werr != nil {
				continue // RBAC / missing API — the ticker fallback still covers it
			}
			go consumeArgoWatch(ctx, w, notify)
		}
	}

	// Safety-net rebuild in case a watch is denied or its connection drops.
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil

		case <-ticker.C:
			if !pushArgoSnapshot(ctx, k8sCfg, appNamespace, appName, send) {
				return nil
			}

		case <-trigger:
			// Debounce a burst of events before the (relatively costly) rebuild.
			if !sleepCtx(ctx, 400*time.Millisecond) {
				return nil
			}
			drainTrigger(trigger)
			if !pushArgoSnapshot(ctx, k8sCfg, appNamespace, appName, send) {
				return nil
			}
		}
	}
}

// pushArgoSnapshot rebuilds the detail + tree and sends them as one message.
// Transient errors keep the stream alive (the next event/ticker retries).
func pushArgoSnapshot(ctx context.Context, k8sCfg *rest.Config, appNamespace, appName string, send func(any) bool) bool {
	msg := map[string]any{"type": "snapshot"}
	if detail, err := GetArgoApplication(ctx, k8sCfg, appNamespace, appName); err == nil {
		msg["detail"] = detail
	}
	if tree, err := GetArgoResourceTree(ctx, k8sCfg, appNamespace, appName); err == nil {
		msg["tree"] = tree
	}
	if msg["detail"] == nil && msg["tree"] == nil {
		return true // nothing fresh to send, but keep the connection open
	}
	return send(msg)
}

// argoTreeNamespaces returns the distinct namespaces the app's resources live
// in, always including the Application's own namespace.
func argoTreeNamespaces(ctx context.Context, dyn dynamic.Interface, appNamespace, appName string) []string {
	set := map[string]struct{}{appNamespace: {}}
	if obj, err := dyn.Resource(argoApplicationGVR).Namespace(appNamespace).
		Get(ctx, appName, metav1.GetOptions{}); err == nil {
		for _, r := range extractArgoResources(obj) {
			if r.Namespace != "" {
				set[r.Namespace] = struct{}{}
			}
		}
	}
	out := make([]string, 0, len(set))
	for ns := range set {
		out = append(out, ns)
	}
	return out
}

func consumeArgoWatch(ctx context.Context, w watchpkg.Interface, notify func()) {
	defer w.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case _, ok := <-w.ResultChan():
			if !ok {
				return
			}
			notify()
		}
	}
}

func drainTrigger(ch chan struct{}) {
	for {
		select {
		case <-ch:
		default:
			return
		}
	}
}

func sleepCtx(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}
