package server

// Tracking coordinates the existing conversation; it never grants execution,
// installs a goal, consumes scheduler capacity or inherits goal lifecycle.
// Empty mode is the persisted legacy scheduled path.
func trackingWork(item *sdkWorkItem) bool { return item != nil && item.Mode == "tracking" }
