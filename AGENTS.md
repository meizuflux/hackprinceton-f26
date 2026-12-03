# MapleTrace agent instructions

MapleTrace is a hackathon prototype. Preserve the reliable three-minute fictional Kestrel demo. Start with the [documentation index](README.md#docs). Keep this file for cross-cutting rules and decisions that are easy to get wrong.

## Working in this repository

- Run Make from the root. Keep dependencies, build output and documentation with their component. Use Docker and Compose only when requested.
- Fetch remote refs at task start and before integrating shared work. Prefer Luna for delegated work unless the user names another model. Make one signed commit per feature with `git commit -S -m "message"`.
- Frontend work uses Vite, React, TypeScript, TanStack Query and React Flow. From `frontend/`, use Bun 1.4.4, install with `bun install --frozen-lockfile`, and run `bun run --bun format`, `bun run --bun test` and `bun run --bun build` after changes.
- Backend work uses uv from `backend/`. Add dependencies with `uv add`, commit the lockfile and run `make backend-test` from the root.
- Before editing [SPEC.md](SPEC.md), present the changes and obtain explicit approval from the user and team members. Ask the user to obtain team approval if no channel has been authorized. This approval applies only to the spec.

## Case data and evidence

- The backend owns all case facts. Adapt the frontend contract to backend output. Every relationship, gap and insight must link to original evidence through a citation identifying exactly one record. Preserve raw values, locators and uncertainty when formatting them.
- Hash originals before parsing, check manifest hashes, use read-only working copies and preserve the audit chain. Ingestion verification must pass. Reasoning reads case.db and writes a new analysis version whose chain continues from ingestion. Keep investigator overrides and the machine results they annotate across runs.
- Use each file’s declared time basis and flag assumptions. Human reports are asserted. Merge identities only on explicit evidence. Count independent origins for corroboration. Keep observations, claims and inferences distinct. Contradictions admit multiple explanations and gaps cannot establish a verdict.
- Generate fictional evidence through the generator. Never hand-edit cases. Run `make data-generate` and `make data-verify` after generator changes. Keep generated ZIPs, run outputs and the scoring key out of Git. Never send the answer key or generator code to a model. Exclude protected attributes from model features and API responses.

## Analysis and replay

- Deterministic analysis must work without credentials. ML produces cited signals only. Keep signals out of downstream finding generation. Vision descriptions are inferred media annotations. Readable labels are presentation only. See the [media](backend/MEDIA.md) and [label](backend/LABELS.md) contracts.
- Resolve models per role in `mapletrace_reason/models.py`. Keep keys server-side. Live uploads use case-local caches. Preserve the checked-in replay caches and finished Kestrel snapshot. Keep upload-form values out of prompts.
- Tool names, docstrings, outputs and dependency-provided schemas affect replay keys. Avoid PyAV in the backend. After changing model inputs, rebuild the investigator recording, demo snapshot and chat recording using the root Make targets. Recording incurs charges. See [LLM costs](backend/LLM_COSTS.md).
- Treat the [run trace](backend/TRACE.md) as presentation telemetry. Preserve recorded versus estimated timing and live versus replay labels. Keep the API error envelope `{"error":{"code","message"}}`.

## Frontend and deployment

- Load case data through CaseApi. Keep fixtures behind the mock adapter. Disclose beside mock upload controls that ZIP contents are never read. Keep uploads gated by UPLOADS_ENABLED for the hackathon deployment.
- Board layout and replay can position, group or reveal existing items. Use backend certainty, direction, provenance, citations and story membership. Preserve keyboard inspection, source access, pan, zoom and fit on laptop screens.
- Follow the [frontend guide](frontend/README.md), [design system](frontend/DESIGN.md) and [chat contract](frontend/CHAT.md). SPEC.md is the sole product spec and Impeccable product context. Keep Impeccable work in the frontend and use the code-first landing-page workflow.
- For runtime files, check the root Docker allowlist. Keep Caddy’s upload limit aligned with the backend. The Vultr deployment is unauthenticated. Deploy committed revisions through the root Make targets.
