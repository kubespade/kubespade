package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"k8s-client/services"
)

func GetArgoApplications(c *gin.Context) {
	_, _, k8sCfg, ok := resolveK8s(c)
	if !ok {
		return
	}

	list, err := services.ListArgoApplications(c.Request.Context(), k8sCfg)
	if err != nil {
		respondErr(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, list)
}

func GetArgoApplication(c *gin.Context) {
	_, _, k8sCfg, ok := resolveK8s(c)
	if !ok {
		return
	}
	ns := c.Param("namespace")
	name := c.Param("appName")
	if ns == "" || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and app name required"})
		return
	}
	detail, err := services.GetArgoApplication(c.Request.Context(), k8sCfg, ns, name)
	if err != nil {
		respondErr(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, detail)
}

func GetArgoApplicationDiff(c *gin.Context) {
	_, _, k8sCfg, ok := resolveK8s(c)
	if !ok {
		return
	}
	ns := c.Param("namespace")
	name := c.Param("appName")
	if ns == "" || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and app name required"})
		return
	}
	diff, err := services.GetArgoApplicationDiff(c.Request.Context(), k8sCfg, ns, name)
	if err != nil {
		respondErr(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, diff)
}

func GetArgoApplicationTree(c *gin.Context) {
	_, _, k8sCfg, ok := resolveK8s(c)
	if !ok {
		return
	}
	ns := c.Param("namespace")
	name := c.Param("appName")
	if ns == "" || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and app name required"})
		return
	}
	tree, err := services.GetArgoResourceTree(c.Request.Context(), k8sCfg, ns, name)
	if err != nil {
		respondErr(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, tree)
}

type argoRollbackBody struct {
	HistoryID int64 `json:"historyId"`
}

func RollbackArgoApplication(c *gin.Context) {
	_, _, k8sCfg, ok := resolveK8s(c)
	if !ok {
		return
	}
	ns := c.Param("namespace")
	name := c.Param("appName")
	if ns == "" || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and app name required"})
		return
	}
	var body argoRollbackBody
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "historyId required"})
		return
	}
	if err := services.RollbackArgoApplication(c.Request.Context(), k8sCfg, ns, name, body.HistoryID); err != nil {
		respondErr(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func RefreshArgoApplication(c *gin.Context) {
	_, _, k8sCfg, ok := resolveK8s(c)
	if !ok {
		return
	}
	ns := c.Param("namespace")
	name := c.Param("appName")
	if ns == "" || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and app name required"})
		return
	}
	if err := services.RefreshArgoApplication(c.Request.Context(), k8sCfg, ns, name); err != nil {
		respondErr(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func SyncArgoApplication(c *gin.Context) {
	_, _, k8sCfg, ok := resolveK8s(c)
	if !ok {
		return
	}
	ns := c.Param("namespace")
	name := c.Param("appName")
	if ns == "" || name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "namespace and app name required"})
		return
	}
	if err := services.SyncArgoApplication(c.Request.Context(), k8sCfg, ns, name); err != nil {
		respondErr(c, http.StatusInternalServerError, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}
