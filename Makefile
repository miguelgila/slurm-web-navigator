# Developer shortcuts. `make help` lists them.

IMAGE        ?= slurm-web-navigator:dev
PORT         ?= 8080
VENV         ?= backend/.venv
# Interpreter for the venv when uv is not installed. Empty means: first of
# python3.12 or python3 that is at least 3.12.
PYTHON       ?=
KIND_CLUSTER ?= swn
NAMESPACE    ?= swn
RELEASE      ?= swn
CHART        := deploy/helm/slurm-web-navigator

BIN := $(abspath $(VENV))/bin

.DEFAULT_GOAL := help
.PHONY: help venv dev-backend dev-frontend test lint image run \
        kind-up kind-deploy kind-down chart-lint

help: ## Show this help
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  %-14s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

$(BIN)/swn: backend/pyproject.toml
	@set -e; \
	if [ -z "$(PYTHON)" ] && command -v uv >/dev/null 2>&1; then \
		echo "Creating $(VENV) with uv (Python 3.12)"; \
		uv venv --allow-existing -p 3.12 $(VENV); \
		uv pip install --python $(BIN)/python -e 'backend[dev]'; \
	else \
		py="$(PYTHON)"; \
		if [ -z "$$py" ]; then \
			for c in python3.12 python3; do \
				if command -v $$c >/dev/null 2>&1 && \
				   $$c -c 'import sys; sys.exit(sys.version_info < (3, 12))'; then \
					py=$$c; break; \
				fi; \
			done; \
		fi; \
		if [ -z "$$py" ]; then \
			echo "error: need uv, or Python >= 3.12 as python3.12 or python3 (or set PYTHON=...)" >&2; \
			exit 1; \
		fi; \
		echo "Creating $(VENV) with $$py"; \
		$$py -m venv $(VENV); \
		$(BIN)/python -m pip install -e 'backend[dev]'; \
	fi; \
	touch $@

venv: $(BIN)/swn ## Create backend/.venv with dev dependencies

frontend/node_modules: frontend/package-lock.json
	cd frontend && npm ci --no-audit --no-fund
	@touch $@

dev-backend: venv ## Run the backend on :8080 (demo mode unless SWN_CONFIG is set)
	SWN_STATIC_DIR=$(CURDIR)/frontend/dist $(BIN)/swn

dev-frontend: frontend/node_modules ## Run the Vite dev server
	cd frontend && npm run dev

test: venv frontend/node_modules ## Backend and frontend tests
	cd backend && $(BIN)/pytest
	cd frontend && npm test

lint: venv frontend/node_modules chart-lint ## All linters
	cd backend && $(BIN)/ruff check . && $(BIN)/ruff format --check .
	cd frontend && npm run lint && npm run typecheck

image: ## Build the container image
	docker build -t $(IMAGE) \
		--build-arg VERSION=dev \
		--build-arg REVISION=$$(git rev-parse --short HEAD 2>/dev/null || echo unknown) .

run: image ## Run the image in demo mode (PORT, default 8080)
	docker run --rm -it -p $(PORT):8080 --read-only --tmpfs /tmp --cap-drop ALL $(IMAGE)

chart-lint: ## helm lint and render the chart with every ci/ values file
	@for values in "" $(CHART)/ci/*.yaml; do \
		echo "== $${values:-default values}"; \
		helm lint --strict $(CHART) $${values:+-f $$values} || exit 1; \
		if command -v kubeconform >/dev/null; then \
			helm template $(RELEASE) $(CHART) $${values:+-f $$values} | kubeconform -strict -summary || exit 1; \
		else \
			helm template $(RELEASE) $(CHART) $${values:+-f $$values} >/dev/null || exit 1; \
		fi; \
	done

kind-up: ## Create a local kind cluster
	@kind get clusters 2>/dev/null | grep -qx $(KIND_CLUSTER) || kind create cluster --name $(KIND_CLUSTER)

kind-deploy: kind-up image ## Build, load and install the chart into kind
	kind load docker-image $(IMAGE) --name $(KIND_CLUSTER)
	helm upgrade --install $(RELEASE) $(CHART) \
		--kube-context kind-$(KIND_CLUSTER) \
		--namespace $(NAMESPACE) --create-namespace \
		--set image.repository=$(firstword $(subst :, ,$(IMAGE))) \
		--set image.tag=$(lastword $(subst :, ,$(IMAGE))) \
		--set image.pullPolicy=Never \
		--set-string podAnnotations.swn/deployed-at=$$(date +%s) \
		--wait --timeout 3m
	@echo "kubectl --context kind-$(KIND_CLUSTER) -n $(NAMESPACE) port-forward svc/$(RELEASE)-slurm-web-navigator $(PORT):80"

kind-down: ## Delete the kind cluster
	kind delete cluster --name $(KIND_CLUSTER)
