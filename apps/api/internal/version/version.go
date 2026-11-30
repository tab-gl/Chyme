// Package version carries the build identity of the Chyme API.
//
// The values are overridden at link time:
//
//	go build -ldflags "-X github.com/tab-gl/chyme/apps/api/internal/version.Version=1.2.3"
package version

// Version is the semantic version of the build. It defaults to "dev" for
// local builds that are not stamped by the release pipeline.
var Version = "dev"

// Commit is the git commit the binary was built from, when known.
var Commit = "unknown"

// BuildDate is the RFC3339 build timestamp, when known.
var BuildDate = "unknown"

// Name is the service name reported by health and version endpoints.
const Name = "chyme-api"
