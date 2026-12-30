# Refactoring Plan

> 🌐 **Language**: **English** | [繁體中文](./refactory.md)

## 1. Overall Objectives

This project already delivers a working voice assistant, management UI, deployment diagnostics, and security protections, but the primary logic is concentrated in large monolithic files, leading to overlapping responsibilities, high change risk, testing friction, and elevated cost for adding new features.

This plan follows an incremental refactoring principle — migrating code in batches without altering external APIs, user experience, or startup workflows.

Primary objectives:

- Split the monolithic backend `server.ts` into configuration, services, controllers, routes, middleware, and startup entrypoint modules.
- Split large React components into page sections, feature components, hooks, and services.
- Establish clear module boundaries and unidirectional dependency flow.
- Isolate third-party SDKs, the Python Bridge, filesystem access, and network access behind replaceable interfaces.
- Introduce repeatable unit, integration, and end-to-end tests.
- Maintain compatibility with Windows and Linux/macOS launch scripts as well as existing `.env` file formats.
- Bring single-file size, complexity, and dependency direction under continuous automated checks.

Out of scope for this refactoring:

- Rewriting product features.
- Changing existing HTTP endpoints, request/response schemas, or data storage formats.
- Altering existing runtime behavior of Gemini, Telegram, Edge-TTS, ffmpeg, or Python.
- Fixing pre-existing functional bugs unrelated to refactoring.

## 2. Current State Assessment

### 2.1 Backend

The core entrypoint is currently `server.ts` (~3,868 lines). Several standalone modules have already been extracted: `guard/` (BotGuard), `server/live/` (RFC 6455 WebSocket and Gemini Live proxy), `server/securityGate.ts`, `server/voiceInputGuard.ts`, `server/domains/compliance/`, `clientIp.ts`, `actorIdentity.ts`, `promptGuard.ts`, and `observability.ts`. However, `server.ts` still concentrates most HTTP routes, ffmpeg/Python Bridge execution, and status diagnostics.

This introduces the following risks:

- Modifying one feature can inadvertently affect unrelated routes or startup flow.
- Local testing requires starting the full server and external services.
- Identical configuration, validation, or error-handling logic may be duplicated.
- New contributors struggle to tell which functions belong to configuration, integration, business logic, or transport layers.

### 2.2 Frontend

The frontend already organizes code into `components/`, `services/`, `utils/`, and `types/`, and has enabled `React.lazy` tab code splitting and lazy loading for `JSZip`. However, `BotLiveConsole.tsx` (~3,520 lines) still carries multiple state and UI responsibilities and is tracked in the follow-up refactoring backlog (see `docs/TODO.md`).

### 2.3 Existing Verification Capabilities (Updated 2026-12-29)

`package.json` currently provides:

- `npm run dev` / `npm run build` / `npm run lint` / `npm run doctor` / `npm run clean`
- `npm run test:unit` (127 Node/TS unit tests covering PromptGuard, BotGuard, SecurityGate, Live Voice, Observability, CodeQL hardening, etc.)
- `npm run test:guard` (6 security rule, ReDoS, IP, identity, and path guard scripts)
- 394 `pytest` unit tests on the Python side (89% coverage)

Still worth adding before refactoring:

- Standalone Express HTTP route integration test suites (currently covered by live E2E and Release Smoke Tests).
- Automated React component test scripts.

## 3. Target Architecture

Adopt a layered modular architecture: Express handles the transport layer, the service layer handles application workflows and business rules, and the integration layer handles external systems.

```text
src/
  app/
	App.tsx
	providers/
  features/
	conversation/
	voice-diagnostics/
	system-resources/
	email-delivery/
	github/
  components/
  hooks/
  services/
  types/
  utils/

server/
  config/
  middleware/
  routes/
  controllers/
  services/
  integrations/
  repositories/
  types/
  utils/
  app.ts

server.ts
```

Actual naming may be adapted to filesystem and existing conventions, but responsibility boundaries should remain consistent.

Recommended dependency direction:

```text
Entrypoint -> Routes -> Controllers -> Services -> Integrations/Repositories
Frontend Pages -> Feature Hooks -> Feature Services -> API Client
```

Prohibited:

- Routes directly invoking ffmpeg, Python, Gemini SDK, or the filesystem.
- Controllers containing domain rules.
- Integration layer directly reading Express request/response objects.
- React components scattering direct third-party SDK calls.
- Cross-module imports reaching into unexposed internal files.

## 4. Backend Refactoring Plan

### 4.1 Startup Entrypoint

Shrink `server.ts` strictly to bootstrap responsibilities:

- Load environment configuration.
- Initialize logger and container.
- Call `createApp()` to construct the Express application.
- Start the HTTP server.
- Configure signal handlers and graceful shutdown.

Can be split into:

```text
server.ts
server/app.ts
server/container.ts
server/config/environment.ts
```

### 4.2 Configuration Module

Centralize environment variables, deployment profiles, paths, and feature flags.

Recommended exported types:

- `ServerConfig`
- `GeminiConfig`
- `DeploymentConfig`
- `SecurityConfig`
- `PythonBridgeConfig`

The configuration module must not contain business logic and must validate required fields at startup.

### 4.3 Logging & Error Handling

Create a shared logger and an `AppError` exception hierarchy:

- `ValidationError`
- `AuthenticationError`
- `AuthorizationError`
- `NotFoundError`
- `UpstreamTimeoutError`
- `UpstreamUnavailableError`

All APIs should respond consistently through a centralized error middleware returning:

- HTTP status
- Error code
- User-readable message
- Correlation/request ID

Never leak API keys, internal paths, or raw third-party error payloads.

### 4.4 Middleware

Extract the following concerns into standalone middleware:

- Request logging and timing.
- Local-bind vs. cloud deployment detection.
- API Guard.
- Web API bearer token authentication.
- Admin API token authentication.
- Bot Guard.
- Rate limiting.
- Error handling.

Each middleware should own a single concern and receive deployment/security parameters via injected configuration.

### 4.5 Routes & Controllers

Group routes by functional domain:

```text
server/routes/health.routes.ts
server/routes/conversation.routes.ts
server/routes/voice.routes.ts
server/routes/settings.routes.ts
server/routes/download.routes.ts
server/routes/system.routes.ts
server/routes/diagnostics.routes.ts
```

Controllers are strictly responsible for:

- Reading request parameters.
- Invoking validation utilities.
- Calling application/service methods.
- Translating results into HTTP responses.

Controllers must not execute ffmpeg, Python, file I/O, or direct SDK calls.

### 4.6 Conversation Pipeline

Preserve the existing conversation flow while decomposing it into explicit use-cases and steps:

- Input transcription.
- Prompt Guard.
- Conversation memory lookup.
- Gemini reply generation.
- TTS text sanitization.
- Speech synthesis.
- Response delivery and record persistence.

Recommended interfaces:

```text
SpeechTranscriber
ConversationGenerator
SpeechSynthesizer
ConversationStore
PromptGuard
```

Wrap existing implementations with adapters first, then replace internal logic incrementally.

### 4.7 External Integrations

Create isolated integration modules:

```text
server/integrations/gemini/
server/integrations/python-bridge/
server/integrations/ffmpeg/
server/integrations/telegram/
server/integrations/redis/
```

Each integration module exposes application-level interfaces without leaking third-party SDK types into controllers or routes.

This stage should also apply:

- Timeouts.
- Retries, restricted strictly to explicit transient errors.
- Circuit breakers, rolled out progressively based on operational needs.
- Explicit fail-open/fail-closed configuration and logging.
- Dependency injection to simplify substituting test doubles.

### 4.8 Filesystem & ZIP

Move the following responsibilities out of routes into services:

- File tree traversal.
- File content reading.
- ZIP archive collection.
- Safe path validation for file downloads.
- Launcher and `dist` file serving.

All output paths must be confined to an allowed root directory to prevent path traversal.

### 4.9 Continuation of `sendFile` Fixes

The three existing `res.sendFile()` call sites must continue using absolute paths rather than unsupported `root` options:

- Launcher script.
- Linux startup script.
- `dist/index.html`.

After refactoring, centralize these under the Download Service. If the product genuinely requires relative download filenames with a root directory, handle them inside the download service using the existing safe wrapper rather than passing `root` directly back into Express options.

## 5. Frontend Refactoring Plan

### 5.1 Feature Slices

Organize frontend code by feature rather than component type:

```text
src/features/conversation/
src/features/voice-diagnostics/
src/features/system-resources/
src/features/email-delivery/
src/features/compliance/
src/features/github/
src/features/load-test/
```

Each feature slice can contain:

- page/container
- component
- hook
- service/client
- type
- test

### 5.2 API Client

Create a shared API client to centralize:

- Base URL.
- JSON/content type headers.
- Auth headers.
- Timeouts.
- Standardized error shapes.
- Network retry policy.

Domain services should call the shared API client instead of scattering raw `fetch()` calls across multiple components.

### 5.3 Hooks & State

Extract the following logic into custom Hooks:

- Polling.
- Load/error/retry state.
- Form state.
- Polling cancellation and cleanup.
- WebSocket/SSE connections.
- Real-time configuration updates.

Large components should focus on visual composition, delegating data fetching and side effects to containers/hooks.

### 5.4 Component Splitting Rules

Each component should prioritize:

- Single UI responsibility.
- Explicit, minimal props.
- No direct non-UI business rules.
- No direct SDK calls or environment configuration reads.
- Receiving dependencies via props or context.
- Staying under ~300 lines; when exceeded, extract feature sections first and helper functions second.

Typical split boundaries:

- Layout.
- Toolbar.
- Status card.
- Result table.
- Dialog.
- Empty/error/loading state.

### 5.5 Error Boundary

Retain React Error Boundaries and enhance with:

- Feature-section-level fallbacks.
- Non-sensitive error logging.
- Retry or reload actions.
- Distinction between API errors and component rendering errors.

## 6. Phased Execution Order

### Phase 0: Baseline & Safeguards

Target duration: 1 to 2 days.

Tasks:

1. Document the existing list of API endpoints and request/response schemas.
2. Record smoke test results for core user journeys.
3. Complete missing dependency installation and verify clean installs.
4. Set up backend and frontend testing environments.
5. Run `npm ci`, `npm run lint`, and `npm run build` in CI first.
6. Establish version-control branching and refactoring commit granularity rules.

Exit criteria:

- Baseline tests are repeatable.
- Core API behavior is documented prior to refactoring.
- Reproducible build and lint baselines exist for later comparison.

### Phase 1: Extract Configuration, Logging & Shared Middleware

Target duration: 2 to 3 days.

Tasks:

- Build the environment/config module.
- Build the centralized logger.
- Build the centralized error handler.
- Extract auth, guard, and rate-limit middleware.
- Extract shared path and file utilities.

Exit criteria:

- `server.ts` no longer mixes config validation and middleware implementations inline.
- Config and security behavior are verified by unit tests.
- Error response schemas remain unchanged.

### Phase 2: Extract External Integrations

Target duration: 3 to 5 days.

Tasks:

- Build the Gemini client adapter.
- Build the ffmpeg executor adapter.
- Build the Python Bridge client.
- Build the Redis/Conversation Store adapter.
- Implement timeouts, retries, and error mapping.

Exit criteria:

- Business services no longer import raw SDK implementation details.
- Unit tests run cleanly with fake/mocked integrations.
- Timeout and transient error behaviors are covered by tests.

### Phase 3: Split Express Routes

Target duration: 3 to 5 days.

Tasks:

- Create routes and controllers.
- Migrate one low-dependency group of endpoints at a time.
- Start with health, download, and diagnostics.
- Follow with settings, voice, and conversation.
- Finish with security-sensitive and admin APIs.

Recommended vertical slice order:

1. `/api/bot/status`
2. Launcher and static file downloads.
3. System and diagnostics endpoints.
4. Settings read and update.
5. Voice transcription and synthesis.
6. Conversation pipeline.

Exit criteria:

- Each route group can be tested independently.
- Endpoint responses and HTTP status codes remain compatible.
- `server.ts` is reduced to assembling the application.

### Phase 4: Split Conversation Pipeline

Target duration: 4 to 7 days.

Tasks:

- Extract transcription service.
- Extract Gemini reply service.
- Extract TTS service.
- Extract conversation orchestration service.
- Extract memory repository.
- Extract prompt guard.

Exit criteria:

- Individual pipeline steps can be tested in isolation.
- External service failures produce explicit outcomes and mapped HTTP errors.
- Audio format handling and model configuration remain compatible.

### Phase 5: Refactor Frontend Feature Modules

Target duration: 4 to 7 days.

Tasks:

- Build the shared API client.
- Create feature slices and custom Hooks.
- Extract polling, retry, and error handling.
- Split large components into container and presentational components.
- Add component and Hook tests.

Recommended priority order:

1. System Resources.
2. Voice Diagnostics.
3. Load Test Report.
4. Email Delivery.
5. Bot Console.
6. Overall `App.tsx` assembly.

Exit criteria:

- Components do not duplicate API request logic.
- Polling and cancellation are testable.
- UI loading/error/empty states are consistent.

### Phase 6: Cleanup, Governance & Continuous Improvement

Target duration: 2 to 4 days.

Tasks:

- Remove unused imports and dead code.
- Standardize file and folder naming.
- Complete TypeScript types for public interfaces.
- Write module READMEs and usage examples.
- Enforce coverage thresholds.
- Enforce file-size and dependency-boundary rules.
- Run full regression and performance smoke tests.

Exit criteria:

- Zero circular dependencies.
- Zero duplicated implementations of the same responsibility.
- Startup, build, lint, and test commands run repeatably.

## 7. Recommended Design Patterns

### Service/Use-Case Pattern

Suitable for:

- Conversation pipeline.
- Transcription.
- TTS.
- File downloads.
- Diagnostics and environment checks.

Each use-case handles a single concrete goal without HTTP or React UI details.

### Repository Pattern

Suitable for:

- Conversation memory.
- Settings persistence.
- Redis operations.
- Local file storage.

Services should not need to know whether underlying storage is in-memory, filesystem, or Redis.

### Adapter Pattern

Suitable for:

- Gemini SDK.
- Telegram SDK.
- Firebase.
- Python Bridge.
- ffmpeg.
- JSZip.

Adapters translate external types into internal project types.

### Dependency Injection

Start with simple factories or a lightweight container rather than introducing a heavy DI framework immediately.

Example responsibilities:

- Lifecycle instantiation.
- Dependency wiring.
- Test-double injection.
- Avoiding ad-hoc SDK client instantiation across files.

### Strategy Pattern

Suitable for:

- Different TTS providers.
- Different deployment profiles.
- Different storage providers.
- Platform-specific launcher downloads.

### Factory Pattern

Suitable for:

- Creating Gemini clients.
- Creating Python Bridge clients.
- Creating deployment-specific configurations.
- Creating the Express application.

### Result/Typed Error Pattern

For expected, controllable errors, use Typed Errors or Result types instead of converting all failures into raw strings.

Unexpected errors still flow to the centralized error handler; never swallow errors or return fake success responses.

### Central Error Handling

Applies to both Express and the frontend:

- Backend translates errors consistently into HTTP responses.
- Frontend translates API errors consistently into UI state.
- Logs retain enough debugging context without leaking sensitive data.

## 8. Testing Strategy

### 8.1 Unit Tests

Cover:

- Prompt Guard.
- Error classification.
- Audio filename and MIME type detection.
- Rate limiting and security validation.
- Configuration parsing.
- Path safety and ZIP file collection.
- Pure React formatters/helpers.

External SDKs, ffmpeg, Python, and network calls must use mocks/fakes.

### 8.2 API Integration Tests

Mount the Express app with injected test dependencies without spawning arbitrary external processes.

At minimum test:

- Normal success responses.
- Validation failures.
- Unauthorized access.
- Upstream timeouts.
- Upstream unavailable errors.
- Invalid bot IDs.
- Invalid/unsafe paths.
- `Content-Disposition` and file downloads.
- Static SPA fallback.

### 8.3 React Tests

At minimum test:

- Loading state.
- Success state.
- Error/retry state.
- Polling cleanup.
- Dialog open/close behavior.
- Data formatting and empty states.

### 8.4 E2E Smoke Test

Preserve coverage of the following core journeys:

- Starting the server.
- Loading the home page.
- Querying bot status.
- Loading diagnostics data.
- Text chat.
- Voice recording and upload.
- Launcher download.
- Full project ZIP download.

Live external Gemini/Telegram APIs do not need to be invoked in every unit or integration test.

## 9. Quality Gates

Recommended rules to enforce:

- Keep individual TypeScript/TSX files under ~400 lines; split when exceeded.
- Keep individual functions under ~50 lines; extract clearly named helper steps when exceeded.
- Controllers must not call SDKs directly.
- Routes must not contain business logic beyond input validation and service invocation.
- Each module exposes an index/barrel or public interface to prevent deep cross-module imports.
- Services must not import Express, React, or browser APIs.
- Integrations must not import controllers, routes, or UI code.
- New features must not continue adding primary logic into `server.ts` or `App.tsx`.
- Target >=80% test coverage for core use-cases.
- Retain at least mocks/fakes plus one smoke test for each external integration.

Recommended tooling:

- TypeScript strict mode.
- ESLint.
- Prettier.
- Vitest.
- React Testing Library.
- Supertest.
- Dependency linting tools or ESLint import-boundary rules.
- CI running lint, test, build, and doctor.

## 10. Acceptance Criteria

Once refactoring is complete, the codebase should satisfy:

1. `server.ts` handles only startup and application assembly.
2. All HTTP endpoints are organized into corresponding routes/controllers.
3. Gemini, Python, ffmpeg, Telegram, and Redis are isolated behind adapters/accessors.
4. Path, secret, launcher, configuration, and security logic are no longer scattered across routes.
5. `App.tsx` and large components no longer carry duplicated API/data orchestration.
6. Unit, integration, and E2E smoke tests run repeatably.
7. Existing Windows/Linux startup flows remain unchanged.
8. Existing API requests/responses remain compatible, or are explicitly versioned with a migration path.
9. `npm run lint` and `npm run build` pass.
10. `npm run doctor` continues to diagnose the environment accurately.
11. Each feature module documents its responsibilities, primary interfaces, and testing instructions.
12. No sensitive keys, internal secrets, or personal settings are added or exposed.

## 11. Recommended Execution Order Summary

| Order | Work Item | Expected Risk | Verification Method |
| :--- | :--- | :--- | :--- |
| 1 | Establish test & CI baseline | Medium; may surface latent issues | lint, build, smoke test |
| 2 | Extract config, logger, error middleware | Medium; paths and config are easy to miswire | unit & server startup tests |
| 3 | Extract auth, guard, rate limit | High; affects security behavior | security & rejection-path tests |
| 4 | Extract external SDK adapters | Medium; requires mocking | integration unit tests |
| 5 | Split routes/controllers by endpoint group | Medium; route ordering can be affected | API integration tests |
| 6 | Split conversation pipeline | High; affects voice & reply quality | audio flow & timeout tests |
| 7 | Refactor frontend feature slices | Medium; state/polling easy to miss | component & E2E tests |
| 8 | Cleanup & governance rules | Low; guard against over-abstraction | lint, coverage, code review |

## 12. Definition of Done

Refactoring is not simply moving code into more directories; it means achieving:

- Changes land cleanly in a single well-defined module.
- Core flows can be tested without launching live Gemini/Telegram/ffmpeg processes.
- Third-party dependencies do not leak across the entire codebase.
- Entrypoint files are strictly limited to wiring and startup.
- New features go into feature modules instead of accumulating in monolithic files.
- The refactored codebase is easier to understand, test, and operate than before.
