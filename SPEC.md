# Mapletrace

<!-- impeccable:product-schema 1 -->

> **Change control:** Before any future modification to this file, ask the user and team, summarize the proposed changes, and wait for explicit approval. Silence, partial responses, or one person's assumed consent do not count as approval. Agents without team messaging access must ask the user to obtain team approval; agents must never contact people without explicit authorization to message them. This rule applies to `SPEC.md` only; routine implementation and other documentation work follows the project's normal instructions.

## Platform

Web.

## Users

Mapletrace serves people reviewing evidence across domains, including insurance fraud investigators, detectives, and lawyers. The portfolio showcase gives visitors a three-minute walkthrough of a fictional investigation.

## Product Purpose

Help reviewers explore case evidence, inspect relationships, identify gaps, and decide what evidence to seek next while keeping the original sources accessible.

Demo success means a clear, reliable path from the landing page's single demo action through the replayed analysis of the fictional Kestrel case to an inspectable evidence board, ranked gaps, suggested evidence, source inspection, recorded chat, and an audit trail. On the public demo, upload entries stay visible and disabled, with the reason beside them.

## Operating Context

- The public showcase uses fictional case data and runs in read-only mode. Local or self-hosted deployments can enable ZIP ingestion and investigator corrections.
- The main workspace is an interactive evidence board intended to remain usable on laptop screens, with pan, zoom, fit view, and a minimap.
- Reviewers can inspect entities, relationships, gaps, insights, suggestions, and source excerpts within the same workspace.
- The backend stores case data, numbered ingestion and analysis versions, and investigator corrections on disk.

## Capabilities and Constraints

- Use Vite, React, TypeScript, React Flow, TanStack Query, and Bun 1.4.4 for dependencies and scripts.
- Load backend case data through `CaseApi` and TanStack Query. The separate mock adapter uses fictional fixtures and simulates upload progress without reading the ZIP. Disclose that behavior beside mock upload controls.
- Every graph relationship, gap, and insight must expose original source citations. Preserve source inspection for suggested evidence and audit records as well.
- Distinguish observed evidence from inference. A gap is not proof.
- Preserve computed evidence hashes and original record locators. The public snapshot and mock fixtures both represent fictional evidence.

## Brand Commitments

The product name is Mapletrace. Keep language useful across evidence-review domains rather than assuming every user works in law enforcement. The demo must combine working interactions with an appealing presentation.

## Product Principles

1. Make the three-minute demonstration clear and reliable.
2. Keep every interpretation traceable to its cited sources.
3. Treat missing evidence as uncertainty, never proof.
4. Be explicit about simulation and fictional data.
5. Preserve a useful evidence-review workflow across professional domains.

## Accessibility & Inclusion

Preserve keyboard access to the upload flow and source inspector. The upload modal traps focus and supports Escape when idle or ready; the inspector supports Escape. Keep the evidence board navigable on laptop screens.

## Intended Workflow and Roadmap

Reviewers work from an evidence bundle containing files such as messages, location logs, photos, and statements. The board connects people, locations, devices, events, and statements. Selecting a gap should explain why it matters, which claims it affects, what is missing, and which artifact or request could clarify it. Reviewers can follow citations back to the relevant row, line, page, or other record locator.

## Current Prototype

The React workspace supports story and full-graph views, relationship and source inspection, raw evidence, an audit trail, and case chat. In the public showcase, the board plays back a finished Kestrel snapshot. Its four suggested chat questions replay recorded answers with citations.

## Backend and API

The Python backend verifies and parses ZIP evidence, stores normalized records in SQLite, and produces versioned analysis. Deterministic rules produce findings; classical ML and optional LangChain Deep Agents add cited signals and insights. The audit trail connects the original evidence hashes to the generated outputs. The FastAPI service exposes case-scoped evidence, findings, audit and chat endpoints, plus upload jobs when enabled. See the [backend guide](backend/README.md) for contracts and configuration.

## Demo Success

- A judge can follow the path from the landing page to the replayed board in under three minutes.
- The public upload entry explains that uploads are disabled. Where the mock upload flow is available, it identifies itself as simulated.
- The board is legible and usable on a laptop with pan, zoom, fit view, and minimap.
- Reviewers can open gaps, insights, relationships, suggestions, and audit entries and reach their cited source material.
- Ranking and next steps are easy to find, and uncertainty is represented clearly.
- No demo screen implies that mock ingestion parses ZIP files or performs real analysis.

Kestrel demonstrates functionality with fictional data. Professional efficacy and numerical user or performance targets remain unvalidated.

## Evidence on Hand

- [Kestrel case](cases/kestrel/README.md), the committed analysis snapshot, and the recorded replay caches.
- [Documentation index](README.md#docs) for local setup, API contracts, and the design system.

## Open Decisions

- Which professional workflow and dataset should guide further validation?
- Which user group and review tasks should be validated first? What are typical case sizes and evidence volumes?
- How will ML and agent outputs be scored, calibrated, reviewed, and explained?
- Which provider, hosting environment, privacy policy, and retention controls are acceptable for sensitive evidence?
- Which evidence formats and size limits are required, especially for video, audio, and biological data?
- What production workflow, security, and deployment requirements are necessary beyond the hackathon prototype?

