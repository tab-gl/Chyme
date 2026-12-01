# Chyme API — Go build and check targets.
#
# The service has one dependency (chi) and uses the standard library for
# everything else, so these targets are the whole toolchain.

GO ?= go
BIN := bin/chyme-api
PKG := ./...

.PHONY: all build run test vet fmt fmt-check tidy

all: fmt-check vet test build

build:
	$(GO) build -trimpath -o $(BIN) ./cmd/chyme-api

run:
	$(GO) run ./cmd/chyme-api

test:
	$(GO) test -race $(PKG)

vet:
	$(GO) vet $(PKG)

fmt:
	$(GO) fmt $(PKG)

fmt-check:
	@out="$$(gofmt -l .)"; \
	if [ -n "$$out" ]; then \
		echo "gofmt needed for:"; echo "$$out"; exit 1; \
	fi

tidy:
	$(GO) mod tidy
