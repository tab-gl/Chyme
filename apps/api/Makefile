# Chyme API — Go build and check targets.
#
# The service has one dependency (chi) and uses the standard library for
# everything else, so these targets are the whole toolchain.

GO ?= go
BIN := bin/chyme-api
PKG := ./...

.PHONY: all build run test vet tidy

# The tree is indented with tabs and aligned with spaces, which is not
# canonical gofmt output, so there is no format-check target: vet, the
# race-enabled test suite and the build are the gates (same as CI).
all: vet test build

build:
	$(GO) build -trimpath -o $(BIN) ./cmd/chyme-api

run:
	$(GO) run ./cmd/chyme-api

test:
	$(GO) test -race $(PKG)

vet:
	$(GO) vet $(PKG)


tidy:
	$(GO) mod tidy
