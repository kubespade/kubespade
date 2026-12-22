package services

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
)

func TestApplyResourcePatch(t *testing.T) {
	rr := corev1.ResourceRequirements{
		Requests: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("100m"),
			corev1.ResourceMemory: resource.MustParse("128Mi"),
		},
		Limits: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("200m"),
			corev1.ResourceMemory: resource.MustParse("256Mi"),
		},
	}
	err := applyResourcePatch(&rr, PodContainerResourcePatch{
		Name:          "app",
		CPURequest:    "250m",
		MemoryLimit:   "512Mi",
		ClearCPULimit: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := rr.Requests.Cpu().String(); got != "250m" {
		t.Fatalf("cpu request = %s, want 250m", got)
	}
	if _, ok := rr.Limits[corev1.ResourceCPU]; ok {
		t.Fatal("cpu limit should be cleared")
	}
	if got := rr.Limits.Memory().String(); got != "512Mi" {
		t.Fatalf("memory limit = %s, want 512Mi", got)
	}
}

func TestApplyResourcePatchInvalid(t *testing.T) {
	rr := corev1.ResourceRequirements{}
	err := applyResourcePatch(&rr, PodContainerResourcePatch{CPURequest: "not-a-qty"})
	if err == nil {
		t.Fatal("expected error")
	}
}
