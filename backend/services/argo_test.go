package services

import (
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestArgoParentHintAndResolve(t *testing.T) {
	child := &unstructured.Unstructured{Object: map[string]interface{}{
		"metadata": map[string]interface{}{
			"name":      "contenthub-service",
			"namespace": "argocd",
			"labels": map[string]interface{}{
				"app.kubernetes.io/instance": "ebcont",
			},
		},
	}}
	hint := argoParentHint(child)
	if hint != "ebcont" {
		t.Fatalf("hint = %q", hint)
	}
	items := []ArgoApplication{
		{Name: "ebcont", Namespace: "argocd"},
		{Name: "contenthub-service", Namespace: "argocd"},
	}
	out := resolveArgoParents(items, []string{"", "ebcont"})
	if out[1].ParentName != "ebcont" || out[1].ParentNamespace != "argocd" {
		t.Fatalf("child parent = %+v", out[1])
	}
	if out[0].ParentName != "" {
		t.Fatalf("root should have no parent: %+v", out[0])
	}
}

func TestFlattenArgoApplication(t *testing.T) {
	obj := &unstructured.Unstructured{Object: map[string]interface{}{
		"metadata": map[string]interface{}{
			"name":      "demo",
			"namespace": "argocd",
		},
		"spec": map[string]interface{}{
			"project": "default",
			"source": map[string]interface{}{
				"repoURL":        "https://github.com/example/app.git",
				"path":           "deploy",
				"targetRevision": "main",
			},
			"destination": map[string]interface{}{
				"server":    "https://kubernetes.default.svc",
				"namespace": "demo",
			},
		},
		"status": map[string]interface{}{
			"sync": map[string]interface{}{
				"status":   "Synced",
				"revision": "abcdef0123456789",
			},
			"health": map[string]interface{}{
				"status": "Healthy",
			},
		},
	}}

	app := flattenArgoApplication(obj)
	if app.Name != "demo" || app.Namespace != "argocd" {
		t.Fatalf("identity = %s/%s", app.Namespace, app.Name)
	}
	if app.SyncStatus != "Synced" || app.HealthStatus != "Healthy" {
		t.Fatalf("status sync=%s health=%s", app.SyncStatus, app.HealthStatus)
	}
	if app.RepoURL != "https://github.com/example/app.git" || app.Path != "deploy" {
		t.Fatalf("source = %s %s", app.RepoURL, app.Path)
	}
	if app.Revision != "abcdef0" {
		t.Fatalf("revision short = %q", app.Revision)
	}
	if app.DestNamespace != "demo" {
		t.Fatalf("dest ns = %q", app.DestNamespace)
	}
}

func TestExtractArgoHistory(t *testing.T) {
	obj := &unstructured.Unstructured{Object: map[string]interface{}{
		"status": map[string]interface{}{
			"history": []interface{}{
				map[string]interface{}{
					"id":         int64(3),
					"revision":   "abcdef0123456789",
					"deployedAt": "2024-06-04T13:50:37Z",
					"source": map[string]interface{}{
						"path":    "deploy",
						"repoURL": "https://github.com/example/app.git",
					},
					"initiatedBy": map[string]interface{}{"username": "admin"},
				},
			},
		},
	}}
	h := extractArgoHistory(obj)
	if len(h) != 1 || h[0].ID != 3 || h[0].Revision != "abcdef0123456789" {
		t.Fatalf("%+v", h)
	}
	if h[0].InitiatedBy != "admin" || h[0].SourcePath != "deploy" {
		t.Fatalf("%+v", h[0])
	}
}

func TestArgoResourceKey(t *testing.T) {
	if argoResourceKey("Apps", "Deployment", "ns", "web") != "apps|Deployment|ns|web" {
		t.Fatal(argoResourceKey("Apps", "Deployment", "ns", "web"))
	}
}

func TestJSONOrYAMLToYAML(t *testing.T) {
	out := jsonOrYAMLToYAML(`{"replicas":2,"image":"x:1"}`)
	if !strings.Contains(out, "replicas: 2") || !strings.Contains(out, "image: x:1") {
		t.Fatalf("yaml=%q", out)
	}
	if jsonOrYAMLToYAML("") != "" || jsonOrYAMLToYAML("null") != "" {
		t.Fatal("empty expected")
	}
}

func TestExtractArgoResources(t *testing.T) {
	obj := &unstructured.Unstructured{Object: map[string]interface{}{
		"status": map[string]interface{}{
			"resources": []interface{}{
				map[string]interface{}{
					"group":     "apps",
					"version":   "v1",
					"kind":      "Deployment",
					"namespace": "demo",
					"name":      "web",
					"status":    "OutOfSync",
					"health": map[string]interface{}{
						"status":  "Progressing",
						"message": "Waiting for rollout",
					},
				},
			},
		},
	}}
	res := extractArgoResources(obj)
	if len(res) != 1 {
		t.Fatalf("len=%d", len(res))
	}
	if res[0].Kind != "Deployment" || res[0].SyncStatus != "OutOfSync" || res[0].HealthStatus != "Progressing" {
		t.Fatalf("%+v", res[0])
	}
	if res[0].HealthMsg != "Waiting for rollout" {
		t.Fatalf("msg=%q", res[0].HealthMsg)
	}
}

func TestFlattenArgoApplicationMultiSource(t *testing.T) {
	obj := &unstructured.Unstructured{Object: map[string]interface{}{
		"metadata": map[string]interface{}{"name": "ms", "namespace": "argocd"},
		"spec": map[string]interface{}{
			"sources": []interface{}{
				map[string]interface{}{
					"repoURL":        "https://github.com/example/multi.git",
					"path":           "charts/app",
					"targetRevision": "v1",
				},
			},
		},
	}}
	app := flattenArgoApplication(obj)
	if app.RepoURL != "https://github.com/example/multi.git" || app.Path != "charts/app" {
		t.Fatalf("multi-source = %s %s", app.RepoURL, app.Path)
	}
}
