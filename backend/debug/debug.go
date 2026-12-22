package debug

import (
	"bytes"
	"fmt"
	"sync"
	"time"
)

const maxBufBytes = 50 * 1024 * 1024 // 50 MB hard cap

var (
	mu      sync.RWMutex
	enabled bool
	buf     bytes.Buffer
)

// IsEnabled reports whether debug logging is currently active.
func IsEnabled() bool {
	mu.RLock()
	defer mu.RUnlock()
	return enabled
}

// SetEnabled turns debug logging on or off.
// Re-enabling resets the buffer so each session starts fresh.
func SetEnabled(v bool) {
	mu.Lock()
	defer mu.Unlock()
	if v && !enabled {
		buf.Reset()
	}
	enabled = v
}

// Log appends a timestamped line to the in-memory buffer when debug is active.
func Log(source, msg string) {
	mu.Lock()
	defer mu.Unlock()
	if !enabled || buf.Len() >= maxBufBytes {
		return
	}
	ts := time.Now().UTC().Format("2006-01-02 15:04:05.000")
	fmt.Fprintf(&buf, "[%s] [%s] %s\n", ts, source, msg)
}

// GetLogs returns everything collected so far without clearing the buffer.
func GetLogs() string {
	mu.RLock()
	defer mu.RUnlock()
	return buf.String()
}

// GoWriter implements io.Writer and routes Go's log package output into the buffer.
type GoWriter struct{}

func (GoWriter) Write(p []byte) (int, error) {
	Log("GO", string(bytes.TrimRight(p, "\n\r")))
	return len(p), nil
}
