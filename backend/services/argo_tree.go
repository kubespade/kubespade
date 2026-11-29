package services

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"k8s.io/client-go/rest"
)

// ArgoTreeNode is one node from argocd-server resource-tree (flat + parentRefs).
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

// ArgoTreeResult is returned by GET …/tree. Available=false → UI keeps Kind groups (2a).
type ArgoTreeResult struct {
	Available bool           `json:"available"`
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

// GetArgoResourceTree fetches the ownership tree via argocd-server Service proxy.
func GetArgoResourceTree(ctx context.Context, k8sCfg *rest.Config, appNamespace, appName string) (*ArgoTreeResult, error) {
	client, err := clientset(k8sCfg)
	if err != nil {
		return nil, fmt.Errorf("create k8s client: %w", err)
	}

	ref, err := findArgoServer(ctx, client, appNamespace)
	if err != nil {
		return &ArgoTreeResult{Available: false, Reason: err.Error(), Nodes: []ArgoTreeNode{}}, nil
	}

	token, err := argoLogin(ctx, client, ref)
	if err != nil {
		return &ArgoTreeResult{
			Available: false,
			Reason:    "Could not authenticate to argocd-server (" + err.Error() + "). Showing Kind groups.",
			Nodes:     []ArgoTreeNode{},
		}, nil
	}

	path := "/api/v1/applications/" + url.PathEscape(appName) + "/resource-tree"
	params := map[string]string{}
	if appNamespace != "" && appNamespace != ref.Namespace {
		params["appNamespace"] = appNamespace
	}
	raw, err := argoProxy(ctx, client, ref, http.MethodGet, path, params, token, nil)
	if err != nil {
		return &ArgoTreeResult{
			Available: false,
			Reason:    "argocd-server resource-tree failed: " + err.Error(),
			Nodes:     []ArgoTreeNode{},
		}, nil
	}

	var resp argoResourceTreeResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		return &ArgoTreeResult{
			Available: false,
			Reason:    "Could not parse resource-tree response",
			Nodes:     []ArgoTreeNode{},
		}, nil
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

	return &ArgoTreeResult{Available: true, Nodes: nodes}, nil
}
