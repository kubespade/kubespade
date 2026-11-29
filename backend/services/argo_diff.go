package services

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	sigsyaml "sigs.k8s.io/yaml"
)

// ArgoResourceDiff is one live↔desired pair for the approval drawer.
type ArgoResourceDiff struct {
	Group       string `json:"group"`
	Kind        string `json:"kind"`
	Namespace   string `json:"namespace"`
	Name        string `json:"name"`
	LiveYAML    string `json:"liveYaml"`
	DesiredYAML string `json:"desiredYaml"`
	Modified    bool   `json:"modified"`
}

// ArgoDiffResult is returned by GET …/diff. Available=false when argocd-server
// cannot be reached or authenticated — UI keeps the OutOfSync list (3a).
type ArgoDiffResult struct {
	Available bool               `json:"available"`
	Reason    string             `json:"reason,omitempty"`
	Items     []ArgoResourceDiff `json:"items"`
}

type argoServerRef struct {
	Namespace string
	Name      string
	Scheme    string // http | https
	Port      string
}

type argoManagedResourcesResp struct {
	Items []argoManagedResource `json:"items"`
}

type argoManagedResource struct {
	Group               string `json:"group"`
	Kind                string `json:"kind"`
	Namespace           string `json:"namespace"`
	Name                string `json:"name"`
	TargetState         string `json:"targetState"`
	LiveState           string `json:"liveState"`
	NormalizedLiveState string `json:"normalizedLiveState"`
	Modified            bool   `json:"modified"`
	Hook                bool   `json:"hook"`
}

// GetArgoApplicationDiff fetches live↔desired YAML via argocd-server (kube Service proxy).
func GetArgoApplicationDiff(ctx context.Context, k8sCfg *rest.Config, appNamespace, appName string) (*ArgoDiffResult, error) {
	client, err := clientset(k8sCfg)
	if err != nil {
		return nil, fmt.Errorf("create k8s client: %w", err)
	}

	ref, err := findArgoServer(ctx, client, appNamespace)
	if err != nil {
		return &ArgoDiffResult{Available: false, Reason: err.Error(), Items: []ArgoResourceDiff{}}, nil
	}

	token, err := argoLogin(ctx, client, ref)
	if err != nil {
		return &ArgoDiffResult{
			Available: false,
			Reason:    "Could not authenticate to argocd-server (" + err.Error() + "). Showing OutOfSync list only.",
			Items:     []ArgoResourceDiff{},
		}, nil
	}

	path := "/api/v1/applications/" + url.PathEscape(appName) + "/managed-resources"
	params := map[string]string{}
	if appNamespace != "" && appNamespace != ref.Namespace {
		params["appNamespace"] = appNamespace
	}
	raw, err := argoProxy(ctx, client, ref, http.MethodGet, path, params, token, nil)
	if err != nil {
		return &ArgoDiffResult{
			Available: false,
			Reason:    "argocd-server managed-resources failed: " + err.Error(),
			Items:     []ArgoResourceDiff{},
		}, nil
	}

	var resp argoManagedResourcesResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		return &ArgoDiffResult{
			Available: false,
			Reason:    "Could not parse managed-resources response",
			Items:     []ArgoResourceDiff{},
		}, nil
	}

	items := make([]ArgoResourceDiff, 0)
	for _, it := range resp.Items {
		if it.Hook {
			continue
		}
		if !it.Modified && it.TargetState != "" && it.LiveState == it.TargetState {
			continue
		}
		live := it.NormalizedLiveState
		if live == "" {
			live = it.LiveState
		}
		desired := it.TargetState
		liveYAML := jsonOrYAMLToYAML(live)
		desiredYAML := jsonOrYAMLToYAML(desired)
		if liveYAML == "" && desiredYAML == "" {
			continue
		}
		if !it.Modified && liveYAML == desiredYAML {
			continue
		}
		items = append(items, ArgoResourceDiff{
			Group:       it.Group,
			Kind:        it.Kind,
			Namespace:   it.Namespace,
			Name:        it.Name,
			LiveYAML:    liveYAML,
			DesiredYAML: desiredYAML,
			Modified:    true,
		})
	}

	return &ArgoDiffResult{Available: true, Items: items}, nil
}

func findArgoServer(ctx context.Context, client *kubernetes.Clientset, preferNS string) (*argoServerRef, error) {
	tryNS := []string{}
	seen := map[string]bool{}
	add := func(ns string) {
		ns = strings.TrimSpace(ns)
		if ns == "" || seen[ns] {
			return
		}
		seen[ns] = true
		tryNS = append(tryNS, ns)
	}
	add(preferNS)
	add("argocd")

	for _, ns := range tryNS {
		if ref, err := argoServerInNamespace(ctx, client, ns); err == nil {
			return ref, nil
		}
	}

	svcs, err := client.CoreV1().Services("").List(ctx, metav1.ListOptions{
		LabelSelector: "app.kubernetes.io/name=argocd-server",
	})
	if err == nil {
		for i := range svcs.Items {
			if ref := argoRefFromService(&svcs.Items[i]); ref != nil {
				return ref, nil
			}
		}
	}
	return nil, fmt.Errorf("argocd-server Service not found in cluster")
}

func argoServerInNamespace(ctx context.Context, client *kubernetes.Clientset, ns string) (*argoServerRef, error) {
	svc, err := client.CoreV1().Services(ns).Get(ctx, "argocd-server", metav1.GetOptions{})
	if err != nil {
		list, lerr := client.CoreV1().Services(ns).List(ctx, metav1.ListOptions{
			LabelSelector: "app.kubernetes.io/name=argocd-server",
		})
		if lerr != nil || len(list.Items) == 0 {
			return nil, fmt.Errorf("no argocd-server in %s", ns)
		}
		svc = &list.Items[0]
	}
	ref := argoRefFromService(svc)
	if ref == nil {
		return nil, fmt.Errorf("argocd-server has no usable port")
	}
	return ref, nil
}

func argoRefFromService(svc *corev1.Service) *argoServerRef {
	if svc == nil || len(svc.Spec.Ports) == 0 {
		return nil
	}
	// Prefer plain HTTP (common with --insecure / port name http).
	var httpPort, httpsPort *corev1.ServicePort
	for i := range svc.Spec.Ports {
		p := &svc.Spec.Ports[i]
		name := strings.ToLower(p.Name)
		if name == "http" || p.Port == 80 || p.Port == 8080 {
			httpPort = p
		}
		if name == "https" || p.Port == 443 || p.Port == 8443 {
			httpsPort = p
		}
	}
	if httpPort != nil {
		return &argoServerRef{
			Namespace: svc.Namespace,
			Name:      svc.Name,
			Scheme:    "http",
			Port:      strconv.Itoa(int(httpPort.Port)),
		}
	}
	if httpsPort != nil {
		return &argoServerRef{
			Namespace: svc.Namespace,
			Name:      svc.Name,
			Scheme:    "https",
			Port:      strconv.Itoa(int(httpsPort.Port)),
		}
	}
	p := svc.Spec.Ports[0]
	scheme := "http"
	if p.Port == 443 || p.Port == 8443 {
		scheme = "https"
	}
	return &argoServerRef{
		Namespace: svc.Namespace,
		Name:      svc.Name,
		Scheme:    scheme,
		Port:      strconv.Itoa(int(p.Port)),
	}
}

func argoLogin(ctx context.Context, client *kubernetes.Clientset, ref *argoServerRef) (string, error) {
	pass, err := argoAdminPassword(ctx, client, ref.Namespace)
	if err != nil {
		return "", err
	}
	body, _ := json.Marshal(map[string]string{
		"username": "admin",
		"password": pass,
	})
	raw, err := argoProxy(ctx, client, ref, http.MethodPost, "/api/v1/session", nil, "", body)
	if err != nil {
		return "", err
	}
	var out struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || out.Token == "" {
		return "", fmt.Errorf("session response missing token")
	}
	return out.Token, nil
}

func argoAdminPassword(ctx context.Context, client *kubernetes.Clientset, ns string) (string, error) {
	sec, err := client.CoreV1().Secrets(ns).Get(ctx, "argocd-initial-admin-secret", metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("read argocd-initial-admin-secret: %w", err)
	}
	if b, ok := sec.Data["password"]; ok && len(b) > 0 {
		return string(b), nil
	}
	return "", fmt.Errorf("password key missing in argocd-initial-admin-secret")
}

func argoProxy(
	ctx context.Context,
	client *kubernetes.Clientset,
	ref *argoServerRef,
	method, path string,
	params map[string]string,
	token string,
	body []byte,
) ([]byte, error) {
	// /api/v1/namespaces/{ns}/services/{scheme}:{name}:{port}/proxy/{path}
	u := fmt.Sprintf("/api/v1/namespaces/%s/services/%s:%s:%s/proxy%s",
		ref.Namespace, ref.Scheme, ref.Name, ref.Port, path)
	if len(params) > 0 {
		q := url.Values{}
		for k, v := range params {
			q.Set(k, v)
		}
		u += "?" + q.Encode()
	}

	restReq := client.CoreV1().RESTClient().Verb(method).RequestURI(u)
	if token != "" {
		restReq = restReq.SetHeader("Authorization", "Bearer "+token)
	}
	if len(body) > 0 {
		restReq = restReq.SetHeader("Content-Type", "application/json").Body(bytes.NewReader(body))
	}
	raw, err := restReq.Do(ctx).Raw()
	if err != nil {
		return nil, err
	}
	return raw, nil
}

func jsonOrYAMLToYAML(s string) string {
	s = strings.TrimSpace(s)
	if s == "" || s == "null" || s == "{}" {
		return ""
	}
	var raw interface{}
	if err := json.Unmarshal([]byte(s), &raw); err != nil {
		// Already YAML (or opaque) — return as-is.
		return s
	}
	b, err := sigsyaml.Marshal(raw)
	if err != nil {
		return s
	}
	return string(b)
}
