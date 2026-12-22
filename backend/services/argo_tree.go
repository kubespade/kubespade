package services

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"k8s.io/client-go/rest"
)

// ArgoTreeNode is one node from a resource tree (flat + parentKeys).
type ArgoTreeNode struct {
	Group        string   `json:"group"`
	Version      string   `json:"version"`
	Kind         string   `json:"kind"`
	Namespace    string   `json:"namespace"`
	Name         string   `json:"name"`
	UID          string   `json:"uid,omitempty"`
	HealthStatus string   `json:"healthStatus,omitempty"`
	HealthMsg    string   `json:"healthMsg,omitempty"`
	ParentKeys   []string `json:"parentKeys"`
}

// ArgoTreeResult is returned by GET …/tree.
// Source is "cluster" (live ownerRefs) or "argocd-server".
type ArgoTreeResult struct {
	Available bool           `json:"available"`
	Source    string         `json:"source,omitempty"`
	Reason    string         `json:"reason,omitempty"`
	Nodes     []ArgoTreeNode `json:"nodes"`
}

type argoResourceTreeResp struct {
	Nodes []argoAPIResourceNode `json:"nodes"`
}

type argoAPIResourceNode struct {
	Group      string `json:"group"`
	Version    string `json:"version"`
	Kind       string `json:"kind"`
	Namespace  string `json:"namespace"`
	Name       string `json:"name"`
	UID        string `json:"uid"`
	ParentRefs []struct {
		Group     string `json:"group"`
		Kind      string `json:"kind"`
		Namespace string `json:"namespace"`
		Name      string `json:"name"`
		UID       string `json:"uid"`
	} `json:"parentRefs"`
	Health *struct {
		Status  string `json:"status"`
		Message string `json:"message"`
	} `json:"health"`
}

func argoResourceKey(group, kind, ns, name string) string {
	return strings.ToLower(group) + "|" + kind + "|" + ns + "|" + name
}

// GetArgoResourceTree builds a live ownership tree from the cluster (ownerRefs).
// argocd-server is optional enrichment only — auth failures never blank the tree.
func GetArgoResourceTree(ctx context.Context, k8sCfg *rest.Config, appNamespace, appName string) (*ArgoTreeResult, error) {
	cluster, err := BuildClusterResourceTree(ctx, k8sCfg, appNamespace, appName)
	if err != nil {
		return nil, err
	}

	// Optional: if argocd-server is reachable, prefer its tree (same shape).
	if serverTree := tryArgoServerResourceTree(ctx, k8sCfg, appNamespace, appName); serverTree != nil && serverTree.Available && len(serverTree.Nodes) > 0 {
		return serverTree, nil
	}

	return cluster, nil
}

func tryArgoServerResourceTree(ctx context.Context, k8sCfg *rest.Config, appNamespace, appName string) *ArgoTreeResult {
	client, err := clientset(k8sCfg)
	if err != nil {
		return nil
	}
	ref, err := findArgoServer(ctx, client, appNamespace)
	if err != nil {
		return nil
	}
	token, err := argoLogin(ctx, client, ref)
	if err != nil {
		return nil
	}

	path := "/api/v1/applications/" + url.PathEscape(appName) + "/resource-tree"
	params := map[string]string{}
	if appNamespace != "" && appNamespace != ref.Namespace {
		params["appNamespace"] = appNamespace
	}
	raw, err := argoProxy(ctx, client, ref, http.MethodGet, path, params, token, nil)
	if err != nil {
		return nil
	}

	var resp argoResourceTreeResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil
	}

	keySet := map[string]bool{}
	for _, n := range resp.Nodes {
		keySet[argoResourceKey(n.Group, n.Kind, n.Namespace, n.Name)] = true
	}

	nodes := make([]ArgoTreeNode, 0, len(resp.Nodes))
	for _, n := range resp.Nodes {
		parents := make([]string, 0, len(n.ParentRefs))
		for _, p := range n.ParentRefs {
			pk := argoResourceKey(p.Group, p.Kind, p.Namespace, p.Name)
			if keySet[pk] {
				parents = append(parents, pk)
			}
		}
		healthStatus, healthMsg := "", ""
		if n.Health != nil {
			healthStatus = n.Health.Status
			healthMsg = n.Health.Message
		}
		nodes = append(nodes, ArgoTreeNode{
			Group:        n.Group,
			Version:      n.Version,
			Kind:         n.Kind,
			Namespace:    n.Namespace,
			Name:         n.Name,
			UID:          n.UID,
			HealthStatus: healthStatus,
			HealthMsg:    healthMsg,
			ParentKeys:   parents,
		})
	}

	sort.SliceStable(nodes, func(i, j int) bool {
		a, b := nodes[i], nodes[j]
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Namespace != b.Namespace {
			return a.Namespace < b.Namespace
		}
		return a.Name < b.Name
	})

	return &ArgoTreeResult{Available: true, Source: "argocd-server", Nodes: nodes}
}
