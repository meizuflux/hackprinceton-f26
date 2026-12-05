.DEFAULT_GOAL := help
.PHONY: help frontend-install frontend-dev frontend-build frontend-build-mock frontend-test frontend-preview frontend-format frontend-format-check \
	hooks-setup hooks-test policy-test \
	data-install data-generate data-verify data-truth backend-install backend-test backend-typecheck backend-ingest-kestrel \
	backend-analyze-kestrel backend-serve backend-seed-kestrel backend-llm-record backend-vision-record backend-label-record backend-demo-snapshot backend-chat-record dev \
	docker-up docker-down docker-logs vultr-deploy vultr-test

PYTHON ?= python3
UV ?= uv
GENERATOR := generator/generate.py
# Backend commands run in the uv project at backend/ (pyproject.toml + uv.lock), from backend/.
# --locked fails if uv.lock is out of date with pyproject.toml instead of silently re-resolving.
BACKEND_PY := $(UV) run --locked python
API ?= http://127.0.0.1:8000
VULTR_ARGS ?=

help:
	@echo "make frontend-install  Install locked dependencies"
	@echo "make frontend-dev      Start Vite at http://localhost:5173"
	@echo "make frontend-build    Build the frontend for /api (override VITE_API_BASE_URL to change it)"
	@echo "make frontend-build-mock  Build the fixture-only frontend into frontend/dist/"
	@echo "make frontend-test     Run contract tests"
	@echo "make frontend-preview  Preview the production build"
	@echo "make frontend-format   Format source files"
	@echo "make frontend-format-check  Check source formatting without writing files"
	@echo "make hooks-setup       Install the pinned Impeccable hook engine (checksum-verified)"
	@echo "make hooks-test        Run the Codex hook routing tests"
	@echo "make policy-test       Check frozen replay assets and repository boundaries"
	@echo "make data-install      Install generator dependencies with uv (UV=uv)"
	@echo "make data-generate     Regenerate the synthetic Kestrel case in cases/kestrel/"
	@echo "make data-verify       Rebuild the case in a temp dir and check every file hash"
	@echo "make data-truth        Write the answer key to .truth/kestrel/ (git-ignored; scoring only)"
	@echo "make backend-install   Sync backend/.venv from backend/uv.lock with uv (Python 3.12, dev group included)"
	@echo "make backend-test      Run backend tests, including a full Kestrel ingestion"
	@echo "make backend-typecheck  Check backend and test types with ty"
	@echo "make backend-ingest-kestrel  Ingest the Kestrel upload ZIP into backend/runs/kestrel/"
	@echo "make backend-analyze-kestrel Run the reasoning pipeline on backend/runs/kestrel/"
	@echo "make backend-serve     Start the API at http://127.0.0.1:8000"
	@echo "make backend-seed-kestrel  Upload the Kestrel ZIP to the running API and wait for analysis (API=...)"
	@echo "make backend-llm-record    Record Kestrel LLM responses into backend/llm_cache/ (billed; needs ANTHROPIC_API_KEY)"
	@echo "make backend-vision-record Record image descriptions of the Kestrel photos and video into backend/llm_cache/vision-*.jsonl, then rebuild the snapshot (billed; needs ANTHROPIC_API_KEY)"
	@echo "make backend-label-record  Record short display labels for hard-to-read Kestrel cards into backend/llm_cache/labels-*.jsonl (MAPLETRACE_LABELS_MODEL, default claude-haiku-5-5), then rebuild the snapshot (billed; needs that provider's key)"
	@echo "make backend-demo-snapshot Rebuild backend/demo/kestrel.tar.gz by replaying the cache (no API calls)"
	@echo "make backend-chat-record   Record answers to the Kestrel chat's suggested questions (billed; needs ANTHROPIC_API_KEY)"
	@echo "make dev               Start the API and Vite together (the frontend proxies /api to the API)"
	@echo "make docker-up         Build and start the backend and frontend containers at http://localhost:5173"
	@echo "make docker-down       Stop the containers (case data stays in the mapletrace-data volume)"
	@echo "make docker-logs       Follow the container logs"
	@echo "make vultr-deploy     Deploy to Vultr with uv (VULTR_ARGS='--help' for options)"
	@echo "make vultr-test       Run Vultr deployment tests with uv"

frontend-install:
	cd frontend && bun install --frozen-lockfile

frontend-dev:
	cd frontend && bun run --bun dev --host 127.0.0.1 --port 5173 --strictPort

VITE_API_BASE_URL ?= /api
frontend-build:
	cd frontend && VITE_API_BASE_URL="$(VITE_API_BASE_URL)" bun run --bun build

frontend-build-mock:
	cd frontend && VITE_API_BASE_URL=mock bun run --bun build

frontend-test:
	cd frontend && bun run --bun test

frontend-preview:
	cd frontend && bun run --bun preview --host 127.0.0.1

frontend-format:
	cd frontend && bun run --bun format

frontend-format-check:
	cd frontend && bun run --bun format:check

hooks-setup:
	.agents/skills/impeccable/scripts/impeccable engine-probe

hooks-test:
	sh .codex/hooks/test-codex-hook.sh

policy-test:
	$(PYTHON) scripts/policy/check.py
	$(PYTHON) -m unittest scripts.policy.test_check

data-install:
	$(UV) sync --locked --script $(GENERATOR)

data-generate:
	$(UV) run --locked --script $(GENERATOR)

data-verify:
	$(UV) run --locked --script $(GENERATOR) --verify

data-truth:
	$(UV) run --locked --script $(GENERATOR) --truth-out .truth/kestrel

backend-install:
	cd backend && $(UV) sync --locked

backend-test:
	cd backend && $(BACKEND_PY) -m pytest -q tests

backend-typecheck:
	cd backend && $(UV) run --locked ty check --python .venv mapletrace_api mapletrace_ingest mapletrace_reason tests

backend-ingest-kestrel:
	cd backend && $(BACKEND_PY) -m mapletrace_ingest ingest ../cases/kestrel/kestrel_case_upload.zip --out runs/kestrel --overwrite

backend-analyze-kestrel:
	cd backend && $(BACKEND_PY) -m mapletrace_reason analyze runs/kestrel

backend-serve:
	cd backend && $(BACKEND_PY) -m uvicorn mapletrace_api.app:app --host 127.0.0.1 --port 8000

backend-seed-kestrel:
	@job=$$(curl -sf -F file=@cases/kestrel/kestrel_case_upload.zip -F case_name=Kestrel $(API)/upload \
		| $(PYTHON) -c "import json,sys; print(json.load(sys.stdin)['jobId'])") || \
		{ echo "Upload failed: is the API running? (make backend-serve)"; exit 1; }; \
	echo "Analysing Kestrel (job $$job)..."; \
	for i in $$(seq 1 120); do \
		status=$$(curl -sf $(API)/status/$$job | $(PYTHON) -c "import json,sys; j=json.load(sys.stdin); print(j['status'], j.get('caseId', ''))"); \
		case "$$status" in \
			ready*) echo "Ready: http://127.0.0.1:5173/cases/$${status#ready }"; exit 0;; \
			failed*) echo "Analysis failed; see GET $(API)/status/$$job"; exit 1;; \
		esac; \
		sleep 1; \
	done; echo "Timed out waiting for analysis"; exit 1

dev:
	$(MAKE) -j2 backend-serve frontend-dev

backend-llm-record:
	cd backend && $(BACKEND_PY) -m mapletrace_api.demo record

backend-vision-record:
	cd backend && $(BACKEND_PY) -m mapletrace_api.demo record-vision
	$(MAKE) backend-demo-snapshot

backend-label-record:
	cd backend && $(BACKEND_PY) -m mapletrace_api.demo record-labels
	$(MAKE) backend-demo-snapshot

backend-demo-snapshot:
	cd backend && $(BACKEND_PY) -m mapletrace_api.demo snapshot

DOCKER_COMPOSE ?= docker compose

docker-up:
	$(DOCKER_COMPOSE) up --build -d

docker-down:
	$(DOCKER_COMPOSE) down

docker-logs:
	$(DOCKER_COMPOSE) logs -f

backend-chat-record:
	cd backend && $(BACKEND_PY) -m mapletrace_api.chat record

# VULTR_ARGS passes non-secret CLI options through to the deployment script.
vultr-deploy:
	$(UV) run --no-project --script scripts/deploy-vultr.py $(VULTR_ARGS)

vultr-test:
	$(UV) run --no-project --python '>=3.11' python -m unittest discover -s scripts -p 'test_*.py' -q
