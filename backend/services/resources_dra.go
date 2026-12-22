package services

import (
	"context"
	"fmt"
	"strings"

	k8serrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// isDRAAPIMissing reports that resource.k8s.io is not served (older clusters / no DRA).
func isDRAAPIMissing(err error) bool {
	if err == nil {
		return false
	}
	if meta.IsNoMatchError(err) || k8serrors.IsNotFound(err) {
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "no matches for kind") ||
		strings.Contains(msg, "the server could not find the requested resource") ||
		strings.Contains(msg, "no resource type") ||
		(strings.Contains(msg, "resource.k8s.io") &&
			(strings.Contains(msg, "could not find") || strings.Contains(msg, "the server doesn't have")))
}

func emptyDRAList(kind string) *ResourceList {
	return &ResourceList{Kind: kind, Items: []ResourceRow{}}
}

func listResourceClaims(ctx context.Context, client *kubernetes.Clientset, namespace string) (*ResourceList, error) {
	list, err := client.ResourceV1().ResourceClaims(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		if isDRAAPIMissing(err) {
			return emptyDRAList("resourceclaims"), nil
		}
		return nil, err
	}
	items := make([]ResourceRow, 0, len(list.Items))
	for _, rc := range list.Items {
		state := "Pending"
		if rc.Status.Allocation != nil {
			state = "Allocated"
		}
		items = append(items, ResourceRow{
			Name:      rc.Name,
			Namespace: rc.Namespace,
			Age:       rc.CreationTimestamp.Unix(),
			Fields: map[string]string{
				"state":       state,
				"reservedFor": fmt.Sprintf("%d", len(rc.Status.ReservedFor)),
			},
		})
	}
	return &ResourceList{Kind: "resourceclaims", Items: items}, nil
}

func listResourceClaimTemplates(ctx context.Context, client *kubernetes.Clientset, namespace string) (*ResourceList, error) {
	list, err := client.ResourceV1().ResourceClaimTemplates(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		if isDRAAPIMissing(err) {
			return emptyDRAList("resourceclaimtemplates"), nil
		}
		return nil, err
	}
	items := make([]ResourceRow, 0, len(list.Items))
	for _, t := range list.Items {
		items = append(items, ResourceRow{
			Name:      t.Name,
			Namespace: t.Namespace,
			Age:       t.CreationTimestamp.Unix(),
			Fields:    map[string]string{},
		})
	}
	return &ResourceList{Kind: "resourceclaimtemplates", Items: items}, nil
}

func listDeviceClasses(ctx context.Context, client *kubernetes.Clientset, _ string) (*ResourceList, error) {
	list, err := client.ResourceV1().DeviceClasses().List(ctx, metav1.ListOptions{})
	if err != nil {
		if isDRAAPIMissing(err) {
			return emptyDRAList("deviceclasses"), nil
		}
		return nil, err
	}
	items := make([]ResourceRow, 0, len(list.Items))
	for _, dc := range list.Items {
		items = append(items, ResourceRow{
			Name: dc.Name,
			Age:  dc.CreationTimestamp.Unix(),
			Fields: map[string]string{
				"selectors": fmt.Sprintf("%d", len(dc.Spec.Selectors)),
			},
		})
	}
	return &ResourceList{Kind: "deviceclasses", Items: items}, nil
}

func listResourceSlices(ctx context.Context, client *kubernetes.Clientset, _ string) (*ResourceList, error) {
	list, err := client.ResourceV1().ResourceSlices().List(ctx, metav1.ListOptions{})
	if err != nil {
		if isDRAAPIMissing(err) {
			return emptyDRAList("resourceslices"), nil
		}
		return nil, err
	}
	items := make([]ResourceRow, 0, len(list.Items))
	for _, rs := range list.Items {
		node := ""
		if rs.Spec.NodeName != nil {
			node = *rs.Spec.NodeName
		}
		items = append(items, ResourceRow{
			Name: rs.Name,
			Age:  rs.CreationTimestamp.Unix(),
			Fields: map[string]string{
				"node":    node,
				"driver":  rs.Spec.Driver,
				"devices": fmt.Sprintf("%d", len(rs.Spec.Devices)),
			},
		})
	}
	return &ResourceList{Kind: "resourceslices", Items: items}, nil
}
