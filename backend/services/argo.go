package services

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
)

var argoApplicationGVR = schema.GroupVersionResource{
	Group:    "argoproj.io",
	Version:  "v1alpha1",
	Resource: "applications",
}

const argoRefreshAnnotation = "argocd.argoproj.io/refresh"

// ArgoApplication is a flattened Argo CD Application CR for the UI.
type ArgoApplication struct {
	Name           string `json:"name"`
	Namespace      string `json:"namespace"`
	Project        string `json:"project"`
	SyncStatus     string `json:"syncStatus"`
	HealthStatus   string `json:"healthStatus"`
	RepoURL        string `json:"repoURL"`
	Path           string `json:"path"`
	TargetRevision string `json:"targetRevision"`
	Revision       string `json:"revision"`
	DestServer     string `json:"destServer"`
	DestNamespace  string `json:"destNamespace"`
	Age            int64  `json:"age"`
	// ParentName / ParentNamespace: managing Application (app-of-apps), when known.
	ParentName      string `json:"parentName,omitempty"`
	ParentNamespace string `json:"parentNamespace,omitempty"`
}

type ArgoApplicationList struct {
	Available bool              `json:"available"`
	Items     []ArgoApplication `json:"items"`
}

// ArgoResource is one entry from Application.status.resources (flat; no owner tree).
type ArgoResource struct {
	Group         string `json:"group"`
	Version       string `json:"version"`
	Kind          string `json:"kind"`
	Namespace     string `json:"namespace"`
	Name          string `json:"name"`
	SyncStatus    string `json:"syncStatus"`
	HealthStatus  string `json:"healthStatus"`
	HealthMsg     string `json:"healthMsg,omitempty"`
	RequiresPrune bool   `json:"requiresPrune,omitempty"`
}

// ArgoHistoryEntry is one status.history deploy (for History / Rollback).
type ArgoHistoryEntry struct {
	ID          int64  `json:"id"`
	Revision    string `json:"revision"`
	DeployedAt  string `json:"deployedAt,omitempty"`
	SourcePath  string `json:"sourcePath,omitempty"`
	RepoURL     string `json:"repoURL,omitempty"`
	InitiatedBy string `json:"initiatedBy,omitempty"`
}

// ArgoApplicationDetail is a single Application CR plus resources / auto-sync.
type ArgoApplicationDetail struct {
	ArgoApplication
	AutoSync  bool               `json:"autoSync"`
	Resources []ArgoResource     `json:"resources"`
	History   []ArgoHistoryEntry `json:"history"`
}

func isArgoCRDMissing(err error) bool {
	if err == nil {
		return false
	}
	if meta.IsNoMatchError(err) || k8serrors.IsNotFound(err) {
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "no matches for kind") ||
		strings.Contains(msg, "the server could not find the requested resource")
}

// ListArgoApplications lists Application CRs cluster-wide. If the CRD is absent,
// Available is false and Items is empty (not an error).
func ListArgoApplications(ctx context.Context, k8sCfg *rest.Config) (*ArgoApplicationList, error) {
	dyn, err := dynamic.NewForConfig(k8sCfg)
	if err != nil {
		return nil, fmt.Errorf("create dynamic client: %w", err)
	}

	list, err := dyn.Resource(argoApplicationGVR).Namespace("").List(ctx, metav1.ListOptions{})
	if err != nil {
		if isArgoCRDMissing(err) {
			return &ArgoApplicationList{Available: false, Items: []ArgoApplication{}}, nil
		}
		return nil, fmt.Errorf("list argo applications: %w", err)
	}

	raw := make([]ArgoApplication, 0, len(list.Items))
	hints := make([]string, 0, len(list.Items))
	for i := range list.Items {
		app := flattenArgoApplication(&list.Items[i])
		raw = append(raw, app)
		hints = append(hints, argoParentHint(&list.Items[i]))
	}
	return &ArgoApplicationList{Available: true, Items: resolveArgoParents(raw, hints)}, nil
}

func flattenArgoApplication(obj *unstructured.Unstructured) ArgoApplication {
	project, _, _ := unstructured.NestedString(obj.Object, "spec", "project")
	if project == "" {
		project = "default"
	}
	syncStatus, _, _ := unstructured.NestedString(obj.Object, "status", "sync", "status")
	healthStatus, _, _ := unstructured.NestedString(obj.Object, "status", "health", "status")
	revision, _, _ := unstructured.NestedString(obj.Object, "status", "sync", "revision")
	destServer, _, _ := unstructured.NestedString(obj.Object, "spec", "destination", "server")
	destNS, _, _ := unstructured.NestedString(obj.Object, "spec", "destination", "namespace")

	repoURL, path, targetRev := argoSourceFields(obj)

	var age int64
	if t := obj.GetCreationTimestamp(); !t.IsZero() {
		age = t.Unix()
	}

	return ArgoApplication{
		Name:           obj.GetName(),
		Namespace:      obj.GetNamespace(),
		Project:        project,
		SyncStatus:     syncStatus,
		HealthStatus:   healthStatus,
		RepoURL:        repoURL,
		Path:           path,
		TargetRevision: targetRev,
		Revision:       shortRevision(revision),
		DestServer:     destServer,
		DestNamespace:  destNS,
		Age:            age,
	}
}

// argoParentHint returns the managing Application name for app-of-apps children
// (ownerRef, tracking-id, or instance label). Empty if this looks like a root.
func argoParentHint(obj *unstructured.Unstructured) string {
	self := obj.GetName()
	for _, o := range obj.GetOwnerReferences() {
		if o.Kind == "Application" && o.Name != "" && o.Name != self {
			return o.Name
		}
	}
	if ann := obj.GetAnnotations(); ann != nil {
		if tid := ann["argocd.argoproj.io/tracking-id"]; tid != "" {
			if i := strings.IndexByte(tid, ':'); i > 0 {
				name := tid[:i]
				if name != "" && name != self {
					return name
				}
			}
		}
	}
	if labels := obj.GetLabels(); labels != nil {
		for _, key := range []string{"app.kubernetes.io/instance", "argocd.argoproj.io/instance"} {
			if inst := labels[key]; inst != "" && inst != self {
				return inst
			}
		}
	}
	return ""
}

// resolveArgoParents sets ParentName/ParentNamespace when the hint matches an
// Application in the list (prefer same namespace as the child).
func resolveArgoParents(items []ArgoApplication, hints []string) []ArgoApplication {
	byName := make(map[string][]int, len(items))
	for i := range items {
		byName[items[i].Name] = append(byName[items[i].Name], i)
	}
	out := make([]ArgoApplication, len(items))
	copy(out, items)
	for i, hint := range hints {
		if hint == "" {
			continue
		}
		cands := byName[hint]
		if len(cands) == 0 {
			continue
		}
		pick := cands[0]
		for _, ci := range cands {
			if items[ci].Namespace == items[i].Namespace {
				pick = ci
				break
			}
		}
		if items[pick].Name == items[i].Name && items[pick].Namespace == items[i].Namespace {
			continue
		}
		out[i].ParentName = items[pick].Name
		out[i].ParentNamespace = items[pick].Namespace
	}
	return out
}

func argoSourceFields(obj *unstructured.Unstructured) (repoURL, path, targetRev string) {
	repoURL, _, _ = unstructured.NestedString(obj.Object, "spec", "source", "repoURL")
	path, _, _ = unstructured.NestedString(obj.Object, "spec", "source", "path")
	targetRev, _, _ = unstructured.NestedString(obj.Object, "spec", "source", "targetRevision")
	if repoURL != "" {
		return repoURL, path, targetRev
	}
	sources, found, _ := unstructured.NestedSlice(obj.Object, "spec", "sources")
	if !found || len(sources) == 0 {
		return "", "", ""
	}
	first, ok := sources[0].(map[string]interface{})
	if !ok {
		return "", "", ""
	}
	repoURL, _, _ = unstructured.NestedString(first, "repoURL")
	path, _, _ = unstructured.NestedString(first, "path")
	targetRev, _, _ = unstructured.NestedString(first, "targetRevision")
	return repoURL, path, targetRev
}

func shortRevision(rev string) string {
	if len(rev) > 7 {
		return rev[:7]
	}
	return rev
}

// GetArgoApplication returns one Application with status.resources and syncPolicy.
func GetArgoApplication(ctx context.Context, k8sCfg *rest.Config, namespace, name string) (*ArgoApplicationDetail, error) {
	dyn, err := dynamic.NewForConfig(k8sCfg)
	if err != nil {
		return nil, fmt.Errorf("create dynamic client: %w", err)
	}
	obj, err := dyn.Resource(argoApplicationGVR).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("get argo application: %w", err)
	}

	base := flattenArgoApplication(obj)
	_, autoSync, _ := unstructured.NestedFieldNoCopy(obj.Object, "spec", "syncPolicy", "automated")
	resources := extractArgoResources(obj)
	history := extractArgoHistory(obj)

	return &ArgoApplicationDetail{
		ArgoApplication: base,
		AutoSync:        autoSync,
		Resources:       resources,
		History:         history,
	}, nil
}

func extractArgoHistory(obj *unstructured.Unstructured) []ArgoHistoryEntry {
	raw, found, _ := unstructured.NestedSlice(obj.Object, "status", "history")
	if !found || len(raw) == 0 {
		return []ArgoHistoryEntry{}
	}
	out := make([]ArgoHistoryEntry, 0, len(raw))
	for _, item := range raw {
		m, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		id, _, _ := unstructured.NestedInt64(m, "id")
		revision, _, _ := unstructured.NestedString(m, "revision")
		deployedAt, _, _ := unstructured.NestedString(m, "deployedAt")
		path, _, _ := unstructured.NestedString(m, "source", "path")
		repoURL, _, _ := unstructured.NestedString(m, "source", "repoURL")
		initiatedBy, _, _ := unstructured.NestedString(m, "initiatedBy", "username")
		out = append(out, ArgoHistoryEntry{
			ID:          id,
			Revision:    revision,
			DeployedAt:  deployedAt,
			SourcePath:  path,
			RepoURL:     repoURL,
			InitiatedBy: initiatedBy,
		})
	}
	return out
}

// RollbackArgoApplication rolls back to a status.history id via argocd-server,
// or falls back to syncing that entry's git revision on the Application CR.
func RollbackArgoApplication(ctx context.Context, k8sCfg *rest.Config, namespace, name string, historyID int64) error {
	dyn, err := dynamic.NewForConfig(k8sCfg)
	if err != nil {
		return fmt.Errorf("create dynamic client: %w", err)
	}
	obj, err := dyn.Resource(argoApplicationGVR).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("get argo application: %w", err)
	}
	history := extractArgoHistory(obj)
	var entry *ArgoHistoryEntry
	for i := range history {
		if history[i].ID == historyID {
			entry = &history[i]
			break
		}
	}
	if entry == nil {
		return fmt.Errorf("history id %d not found", historyID)
	}

	client, err := clientset(k8sCfg)
	if err == nil {
		if ref, ferr := findArgoServer(ctx, client, namespace); ferr == nil {
			if token, lerr := argoLogin(ctx, client, ref); lerr == nil {
				body, _ := json.Marshal(map[string]interface{}{
					"name": name,
					"id":   historyID,
				})
				path := "/api/v1/applications/" + url.PathEscape(name) + "/rollback"
				params := map[string]string{}
				if namespace != "" && namespace != ref.Namespace {
					params["appNamespace"] = namespace
				}
				if _, perr := argoProxy(ctx, client, ref, http.MethodPost, path, params, token, body); perr == nil {
					return nil
				}
			}
		}
	}

	if entry.Revision == "" {
		return fmt.Errorf("history id %d has no revision for kube-native rollback", historyID)
	}
	patch := []byte(fmt.Sprintf(
		`{"operation":{"initiatedBy":{"username":"kubespade"},"sync":{"revision":%q}}}`,
		entry.Revision,
	))
	_, err = dyn.Resource(argoApplicationGVR).Namespace(namespace).Patch(
		ctx, name, types.MergePatchType, patch, metav1.PatchOptions{},
	)
	if err != nil {
		return fmt.Errorf("rollback argo application: %w", err)
	}
	return nil
}

func extractArgoResources(obj *unstructured.Unstructured) []ArgoResource {
	raw, found, _ := unstructured.NestedSlice(obj.Object, "status", "resources")
	if !found || len(raw) == 0 {
		return []ArgoResource{}
	}
	out := make([]ArgoResource, 0, len(raw))
	for _, item := range raw {
		m, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		group, _, _ := unstructured.NestedString(m, "group")
		version, _, _ := unstructured.NestedString(m, "version")
		kind, _, _ := unstructured.NestedString(m, "kind")
		ns, _, _ := unstructured.NestedString(m, "namespace")
		name, _, _ := unstructured.NestedString(m, "name")
		syncStatus, _, _ := unstructured.NestedString(m, "status")
		healthStatus, _, _ := unstructured.NestedString(m, "health", "status")
		healthMsg, _, _ := unstructured.NestedString(m, "health", "message")
		requiresPrune, _, _ := unstructured.NestedBool(m, "requiresPruning")
		out = append(out, ArgoResource{
			Group:         group,
			Version:       version,
			Kind:          kind,
			Namespace:     ns,
			Name:          name,
			SyncStatus:    syncStatus,
			HealthStatus:  healthStatus,
			HealthMsg:     healthMsg,
			RequiresPrune: requiresPrune,
		})
	}
	return out
}

// RefreshArgoApplication sets the refresh annotation so the controller re-compares live state.
func RefreshArgoApplication(ctx context.Context, k8sCfg *rest.Config, namespace, name string) error {
	dyn, err := dynamic.NewForConfig(k8sCfg)
	if err != nil {
		return fmt.Errorf("create dynamic client: %w", err)
	}
	patch := []byte(`{"metadata":{"annotations":{"` + argoRefreshAnnotation + `":"normal"}}}`)
	_, err = dyn.Resource(argoApplicationGVR).Namespace(namespace).Patch(
		ctx, name, types.MergePatchType, patch, metav1.PatchOptions{},
	)
	if err != nil {
		return fmt.Errorf("refresh argo application: %w", err)
	}
	return nil
}

// SyncArgoApplication sets operation.sync on the Application CR (kube-native sync).
func SyncArgoApplication(ctx context.Context, k8sCfg *rest.Config, namespace, name string) error {
	dyn, err := dynamic.NewForConfig(k8sCfg)
	if err != nil {
		return fmt.Errorf("create dynamic client: %w", err)
	}

	patch := []byte(`{"operation":{"initiatedBy":{"username":"kubespade"},"sync":{}}}`)
	_, err = dyn.Resource(argoApplicationGVR).Namespace(namespace).Patch(
		ctx, name, types.MergePatchType, patch, metav1.PatchOptions{},
	)
	if err != nil {
		return fmt.Errorf("sync argo application: %w", err)
	}
	return nil
}
