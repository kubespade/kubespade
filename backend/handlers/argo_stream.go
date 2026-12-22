package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"
	"k8s-client/services"
)

// StreamArgoApplicationTree opens an SSE stream that pushes the live Argo
// application snapshot (detail + resource tree) using the Kubernetes Watch API,
// so pod/rollout changes show up in real time instead of on a polling interval.
func StreamArgoApplicationTree(c *gin.Context) {
	ns := c.Param("namespace")
	appName := c.Param("appName")
	if ns == "" || appName == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and app name required"})
		return
	}

	_, sess, ok := resolveSession(c)
	if !ok {
		return
	}

	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")

	ctx := c.Request.Context()
	flusher, _ := c.Writer.(http.Flusher)

	sendJSON := func(v any) bool {
		data, err := json.Marshal(v)
		if err != nil {
			return false
		}
		if _, err = fmt.Fprintf(c.Writer, "data: %s\n\n", data); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	authRetries := 0
	for {
		k8sCfg, err := sess.GetK8sConfig(ctx, "")
		if err != nil {
			if services.IsNeedsMFA(err) {
				sendJSON(map[string]any{"type": "needsMFA"})
			} else {
				sendJSON(map[string]any{"type": "error", "message": err.Error()})
			}
			return
		}

		err = services.WatchArgoResourceTree(ctx, k8sCfg, ns, appName, sendJSON)
		select {
		case <-ctx.Done():
			return
		default:
			if err == nil {
				return
			}
			if isAuthError(err) && authRetries < 1 {
				authRetries++
				sess.InvalidateTokens()
				continue
			}
			sendJSON(map[string]any{"type": "error", "message": err.Error()})
			return
		}
	}
}
