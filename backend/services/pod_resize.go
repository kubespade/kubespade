package services

import (
	"context"
	"fmt"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"
)

// PodContainerResourcePatch is one container's desired CPU/memory for an in-place resize.
type PodContainerResourcePatch struct {
	Name               string `json:"name"`
	CPURequest         string `json:"cpuRequest,omitempty"`
	CPULimit           string `json:"cpuLimit,omitempty"`
	MemoryRequest      string `json:"memoryRequest,omitempty"`
	MemoryLimit        string `json:"memoryLimit,omitempty"`
	ClearCPURequest    bool   `json:"clearCpuRequest,omitempty"`
	ClearCPULimit      bool   `json:"clearCpuLimit,omitempty"`
	ClearMemoryRequest bool   `json:"clearMemoryRequest,omitempty"`
	ClearMemoryLimit   bool   `json:"clearMemoryLimit,omitempty"`
}

// PodResizeResult is returned after a successful resize subresource update.
type PodResizeResult struct {
	OK     bool   `json:"ok"`
	Status string `json:"status,omitempty"` // Pending / InProgress / Infeasible / Deferred / ""
	Reason string `json:"reason,omitempty"`
}

func parseQuantity(s string) (*resource.Quantity, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, nil
	}
	q, err := resource.ParseQuantity(s)
	if err != nil {
		return nil, fmt.Errorf("invalid quantity %q: %w", s, err)
	}
	return &q, nil
}

func applyResourcePatch(rr *corev1.ResourceRequirements, p PodContainerResourcePatch) error {
	if rr.Requests == nil {
		rr.Requests = corev1.ResourceList{}
	}
	if rr.Limits == nil {
		rr.Limits = corev1.ResourceList{}
	}

	setOrClear := func(list corev1.ResourceList, name corev1.ResourceName, raw string, clear bool) error {
		if clear {
			delete(list, name)
			return nil
		}
		if strings.TrimSpace(raw) == "" {
			return nil
		}
		q, err := parseQuantity(raw)
		if err != nil {
			return err
		}
		if q != nil {
			list[name] = *q
		}
		return nil
	}

	if err := setOrClear(rr.Requests, corev1.ResourceCPU, p.CPURequest, p.ClearCPURequest); err != nil {
		return err
	}
	if err := setOrClear(rr.Limits, corev1.ResourceCPU, p.CPULimit, p.ClearCPULimit); err != nil {
		return err
	}
	if err := setOrClear(rr.Requests, corev1.ResourceMemory, p.MemoryRequest, p.ClearMemoryRequest); err != nil {
		return err
	}
	if err := setOrClear(rr.Limits, corev1.ResourceMemory, p.MemoryLimit, p.ClearMemoryLimit); err != nil {
		return err
	}
	if len(rr.Requests) == 0 {
		rr.Requests = nil
	}
	if len(rr.Limits) == 0 {
		rr.Limits = nil
	}
	return nil
}

func podResizeConditionSummary(pod *corev1.Pod) (status, reason string) {
	for _, c := range pod.Status.Conditions {
		switch c.Type {
		case corev1.PodResizePending:
			status = "Pending"
			if c.Reason != "" {
				status = c.Reason // Deferred / Infeasible
			}
			reason = c.Message
			return
		case corev1.PodResizeInProgress:
			status = "InProgress"
			if c.Reason != "" {
				status = c.Reason
			}
			reason = c.Message
			return
		}
	}
	return "", ""
}

// ResizePodResources updates a running Pod's container CPU/memory via the resize subresource (GA 1.35).
func ResizePodResources(ctx context.Context, k8sCfg *rest.Config, namespace, name string, patches []PodContainerResourcePatch) (*PodResizeResult, error) {
	if len(patches) == 0 {
		return nil, fmt.Errorf("no container resource changes")
	}
	client, err := clientset(k8sCfg)
	if err != nil {
		return nil, err
	}

	pod, err := client.CoreV1().Pods(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}

	byName := make(map[string]PodContainerResourcePatch, len(patches))
	for _, p := range patches {
		if strings.TrimSpace(p.Name) == "" {
			return nil, fmt.Errorf("container name required")
		}
		byName[p.Name] = p
	}

	matched := 0
	for i := range pod.Spec.Containers {
		p, ok := byName[pod.Spec.Containers[i].Name]
		if !ok {
			continue
		}
		matched++
		if err := applyResourcePatch(&pod.Spec.Containers[i].Resources, p); err != nil {
			return nil, err
		}
	}
	if matched == 0 {
		return nil, fmt.Errorf("none of the named containers exist on this pod")
	}
	if matched != len(byName) {
		return nil, fmt.Errorf("one or more containers were not found on this pod")
	}

	updated, err := client.CoreV1().Pods(namespace).UpdateResize(ctx, name, pod, metav1.UpdateOptions{})
	if err != nil {
		return nil, err
	}
	status, reason := podResizeConditionSummary(updated)
	return &PodResizeResult{OK: true, Status: status, Reason: reason}, nil
}
