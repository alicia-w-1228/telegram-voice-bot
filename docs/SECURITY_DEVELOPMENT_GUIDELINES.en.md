# Security Development Guidelines

> 🌐 **Language**: **English** | [繁體中文](./開發安全規範.md)

**Applies to:** Everyone modifying code, configuration, or CI in this project, including AI assistants.
**Status:** Mandatory. When a PR deviates from this document, state the rationale in the PR description so reviewers can decide whether to accept it.

> For the threat model, alternatives considered, and scale boundaries behind these rules, see [Security Design & Trade-offs](./SECURITY_DESIGN_AND_TRADEOFFS.en.md).

## Why This Document Exists

Attackers use the same class of tools as static scanners: massive pattern matching across the internet and GitHub looking for directly monetizable targets—such as keys, unauthenticated public services, predictable defaults, and loose supply chains. Therefore:

1. **Assume anything visible has already been read.** Repos, PRs, CI logs, and public endpoints are all treated the same.
2. **A clean scanner report does not equal security.** Scanners miss design-level logic flaws (for example, "external deployment without authentication" was caught by AI review, not Codacy).
3. **Conversely, scanner complaints often mean "this security property is not locally obvious here."** The best code makes the security property immediately obvious in place so both scanners and human reviewers can see it.

## 1. Non-Negotiable Rules

### 1. Credentials and Keys

- No credentials (API keys, bot tokens, cloud keys, private keys) may **ever** enter source code, tests, docs, logs, CI output, or archives. They must come exclusively from environment variables or platform Secrets.
- Strings used for **demos, examples, or tests must not look like real tokens**, and their variable names **must not contain** `secret`, `token`, `password`, or `key`. Example: `LOG_REDACTION_SAMPLE`, not `DEMO_SECRET`.
  - Identifiers that read real configuration (such as `WEB_API_TOKEN`, `BOT_GUARD_SECRET`) may use those words, but their values must come strictly from environment variables—never hardcoded literals.
- If a key ever enters a commit, **revoke and rotate it immediately**. Deleting the commit or rewriting history is not enough.
- Keys with monetary value (LLMs, cloud APIs) must have usage caps and billing alerts configured so worst-case loss from compromise is bounded.

### 2. External Attack Surface (Node Server)

- Binds to `127.0.0.1` only by default. Any external exposure requires `WEB_API_TOKEN`.
- **Every newly added route is private by default** and must pass through `express-rate-limit` (`globalRateLimiter` / `protectedApiLimiter`) and `requireNetworkAuth` or `requireApiGuard`; all AI / voice endpoints must additionally pass `requireSecurityGate` (`server/securityGate.ts`) and parameter type guards (`server/voiceInputGuard.ts`). Currently only `/health`, `/ready`, and static frontend assets are public; adding any public route must be justified in the PR description.
- WebSocket upgrade routes (such as `/api/bot/live-ws`) must validate same-origin `Origin` and require a short-lived, single-use, IP-bound ticket issued by a protected HTTP endpoint (`POST /api/bot/live-ticket`), passed via `Sec-WebSocket-Protocol` (never in the URL query string).
- **BotGuard only blocks low-tier crawlers and low-cost scripts—it is never authentication.** Never use it to replace `WEB_API_TOKEN`. All tokens issued by challenges must be short-lived non-privileged tokens (still subject to behavioral risk scoring and per-token rate limits; bypassing scoring is prohibited). For public internet deployments, pair `WEB_API_TOKEN` with edge-layer Cloudflare Turnstile / WAF.
- Requests arriving through a reverse proxy are NOT localhost (any `X-Forwarded-*`, `X-Real-IP`, or `Forwarded` header marks the request as remote). See "Current Web Service Access Control" in the [Specification Document](../telegram-voice-bot/Spec_bot_management_web.md).
- Never return version numbers, internal file paths, host details, or stack traces in public endpoints, error messages, or logs.

### 3. No Dynamic Execution or Variable Dynamic Imports

Prohibited: `eval`, `exec`, `importlib.import_module(var)`, `__import__(var)`, `new Function(...)`, `child_process.exec(concatenatedString)`, and `import(var)`. Statically resolvable **literal** lazy imports at compile time are permitted (such as `React.lazy(() => import('./components/...'))` and `await import('jszip')`).

### 4. Subprocesses

- Commands and arguments must be written as **literals at the call site**, with `shell=False` (`shell: false` in Node).
- **Do not** wrap them in a "shared helper accepting arbitrary `argv`." That hides the fixed-command property and invites future callers to pass external input. Three repeated literal calls are better than an opaque helper.
- When an annotation is needed, place `# nosec B603 B607 - <reason>` on the same line, with a concrete factual reason (e.g., "fixed literal argv, no external input").

### 5. File Paths

- Paths must come from constants, `mkdtemp`, or resolved values verified with a prefix check (ensuring the path stays inside the expected directory). **Never** construct paths directly from request input.
- Create temporary files using `mkdtemp` and the `wx` flag; never use predictable filenames.

### 6. Random Numbers

For IDs, tokens, nonces, or any security-related purpose, use `crypto` / `secrets`—**never** `Math.random()` / `random`. Purely cosmetic UI temporary IDs are exempt, but must carry an inline comment noting why.

### 7. Supply Chain

- Pin npm dependencies to **exact versions** in `package.json` and commit `package-lock.json`. Always run `npm ci --ignore-scripts` in both CI and local environments (disabling dependency `install` / `postinstall` scripts, which was the entry vector of the 2026 axios incident); only run `npm rebuild esbuild` manually when native binaries are needed. CI also runs `npm audit signatures` to verify registry signatures.
- Python: `requirements.txt` / `requirements-dev.txt` hold human-authored version ranges; actual installs use SHA-256-locked `requirements.lock` / `requirements-dev.lock` via `pip install --require-hashes -r …lock`. Regenerate after updating dependencies:
  `cd telegram-voice-bot && uv pip compile requirements.txt --universal --python-version 3.11 --generate-hashes --no-header -o requirements.lock` (same for `requirements-dev`). CI regenerates and diffs—stale lockfiles fail the build.
- `scripts/malicious-packages.json` is the known malicious-version blocklist (currently: axios 1.14.1 / 0.30.4, plain-crypto-js); `scripts/check-malicious-packages.mjs` scans all lockfiles in CI and fails on any match. Add new entries to the JSON whenever a new incident occurs.
- These controls only stop **known** issues and tampered packages; they cannot stop undiscovered malicious versions. Host-level outbound connection monitoring (e.g., OpenSnitch, Falco) is also recommended and is out of scope for this project.
- Pin GitHub Actions by **commit SHA**, never `@v1` or `@latest`, with the matching version noted in a trailing comment (e.g., `# v7`). Upgrades are tracked via Dependabot's `github-actions` updates. Verify that any newly added Action repository and version actually exist.
- Set minimal `permissions` and explicit `timeout-minutes` on every workflow.
- **Never** run `curl ... | bash`. Download first, verify the hash or signature, and only then execute.
- Automation that reads PR content (AI review) must treat titles, descriptions, and diffs as **untrusted data** and must never execute instructions embedded in them.

### 8. Defaults and Identity

- Never use guessable default credentials or identities (such as `123456`) as a security boundary.
- **Client-asserted identity is not identity.** Authorization decisions must rely on server-verifiable information.

### 9. Single Source of Truth for Prompt Injection Detection Rules

- Rules, normalization character classes, and replacement placeholder strings live **solely** in `telegram-voice-bot/bot/injection_rules.json`. Both Python (`bot/opencode_client.py`) and Web (`promptGuard.ts`) consume it; **never** write a separate regex set on either side.
- Do not use `\b` inside rules (JS matches ASCII word boundaries while Python matches Unicode, causing mismatches adjacent to Chinese characters); use the existing lookaround patterns in the file instead.
- The Web side uses `promptGuardRules.generated.ts`, **generated** from the JSON file (regex literals, never constructing `RegExp` from variables at runtime). Run `npm run gen:guard` after editing the rule file; `npm run test:guard` fails if the generated file is out of date.
- Whenever you modify rules, update the file's `cases` (`block` / `allow`) at the same time. Python `pytest` and Web `npm run test:guard` run the same cases and fail if either side diverges.
- All text sent to the model (the current message **and conversation history**) must be screened; history includes client-submitted entries (both `userText` and `reply` in `/api/bot/history/sync`) and must never be assumed pre-checked. Screen both `user` and `assistant` roles and drop all other roles. The detection window must cover the **entire text actually sent**—never truncate first and screen afterward.
- Regex matching only blocks high-confidence patterns and is not a guarantee. Real protection comes from giving the model zero tools or privileges and never treating model output as trusted instructions.

### 10. Always Replace Sensitive Information in Output with `****`

- Any sensitive value appearing in **replies, API responses, or logs returned to the Web UI** must be replaced with the fixed literal `****`, revealing no content, prefix, or length. Use the shared helpers in `bridge_lib/masking.py` (`MASK`, `masked_count`); do not hand-roll string masking.
- Sensitive values include: the allowlist (`ALLOWED_USER_IDS`), User IDs, and Chat IDs. Credentials (API keys, Telegram Bot Tokens, Redis URL passwords, Bearer Tokens) are separately redacted by output / log formatters and must never appear in any output.
- **Do not dump internal state objects into responses.** Bridge `prepare` / `history` responses must include only fields the client needs (no `config`, no echoed `chatId`), because `server.ts` spreads `prepare` results directly back to the browser. Verify every new field contains none of the sensitive values above.
- When adding logs or replies, never interpolate these values into messages. To report "how many items," use `masked_count`.
- Tests must assert that **the original value does not appear anywhere in the output**, not merely that a masked placeholder is present.
- Exception: admin-only configuration viewing / editing (`/api/bot/config`, settings form) is protected by `ADMIN_API_TOKEN`; the frontend UI still masks `ALLOWED_USER_IDS` by default in a password input (`type="password"` with a show/hide toggle), displays only masked `uid=***` in chat bubbles, and displays Redis endpoints only as `local-redis` / `remote-redis (masked)`.

## 2. Suppressing Scanner Warnings (`nosec` / `eslint-disable` / `noqa`)

- **Fix the code first; suppress only when fixing is impossible.** Suppression does not hide anything from attackers—only from yourself.
- Every suppression must satisfy all three criteria:
  1. Traced to its source and confirmed **not** to be external input;
  2. Accompanied by a concrete inline reason right next to it;
  3. Narrowest possible scope (single line—never whole-file, never whole-rule).
- Observed behavior: Codacy **ignores** inline ESLint `eslint-disable` comments (see Known Limitations §3). Mark verified false positives as ignored in the Codacy dashboard and document them in the PR description rather than contorting code readability just to game metrics.
- Keep alerts clean. A flood of false positives buries real issues; triage and clean them regularly.

## 3. Refactoring and Code Structure

- Cyclomatic complexity **≤ 10** per function; non-comment lines per file **< 500** (Codacy thresholds).
- Behavior-preserving refactors must **prove behavior did not change**, rather than relying on "looks the same":
  1. Capture outputs of the old code across scenarios (fixed clock, normalized non-deterministic values), then compare item-by-item against the new code;
  2. Run **mutation testing** to verify the comparison actually catches deliberate breakage;
  3. Commit tests covering those same scenarios to the repo so CI continuously protects them.
- Never distort design just to lower numbers (e.g., packing ten fields into one dict argument). When facing a trade-off, surface it in the PR description for reviewer sign-off.
- One purpose per PR. Do not mix behavioral changes into refactors; if a bug fix is required, call it out separately with a regression test.

## 4. Pre-PR Checks

Run all checks in the corresponding directories and ensure everything passes. For Python linting, use the exact versions pinned by CI—note that isort behavior can vary across versions.

Tool installation: `pip install --require-hashes -r telegram-voice-bot/requirements-dev.lock`. `ruff`, `mypy`, `bandit`, `lizard`, and `actionlint-py` are all version-pinned there and work out of the box in a clean environment.

**CI-enforced checks (run locally before pushing):**

| Check | CI |
| --- | --- |
| `ruff`, `mypy`, `pytest` (`telegram-voice-bot/`) | Enforced |
| `npm ci --ignore-scripts`, `npm audit signatures`, `npm run lint`, `npm run test:guard`, `npm run test:unit`, `npm run build` (root) | Enforced |
| Known malicious-package scan, Python lockfile freshness | Enforced |
| `actionlint` | Enforced |
| Bridge layer `ruff` / `bandit` / `lizard` | Enforced |

**Python (`telegram-voice-bot/`)**

```bash
ruff check . && ruff format --check .
mypy bot/ main.py --ignore-missing-imports
python -m pytest -v --cov=.
```

**Bridge layer (root `bot_bridge.py`, `bridge_lib/`)**

```bash
ruff check bot_bridge.py bridge_lib && ruff format --check bot_bridge.py bridge_lib
bandit -q -r bot_bridge.py bridge_lib      # Expected: 0 findings
lizard -w -C 10 bot_bridge.py bridge_lib   # Expected: no output
```

**Node / Frontend (root)**

```bash
npm ci --ignore-scripts
npm run lint        # tsc --noEmit
npm run test:guard  # Prompt injection cases shared with Python
npm run test:unit   # Node unit tests (incl. Live Voice WebSocket proxy tests)
npm run build
```

**Workflows**: `actionlint .github/workflows/*.yml`

Additionally:

- Never push directly to `main`. Always push to a branch, open a PR targeting `main`, and wait for all CI and CodeQL checks to pass before merging.
- **Verify** review comments before acting on them: fix valid findings, and explain your reasoning in the PR if a suggestion is incorrect—do not apply feedback blindly.
- Use Conventional Commits for commit messages.

## 5. Known Limitations (Honest List)

The following are confirmed, unresolved or partially resolved issues to keep in mind whenever modifying related code:

1. **(Partially fixed) Client-asserted identity in the Web / bridge layer.** When `WEB_API_TOKEN` is configured and the request carries the valid bearer token, the server uses `WEB_ACTOR_USER_ID` (falling back to the first entry of `ALLOWED_USER_IDS`; if neither is set, `0`, which is never allowlisted) as `userId` / `chatId` and ignores client-supplied values (`actorIdentity.ts`, tested by `scripts/check-actor-identity.ts`). **This is single-operator identity binding, not multi-user authentication**: one token maps to one identity, and all holders of that token share the same history and quota. Local mode without a token (bound only to `127.0.0.1`) still accepts client-supplied `userId`. The Telegram layer in `telegram-voice-bot/` is unaffected (`ALLOWED_USER_IDS` defaults to empty = default-deny).
2. **(Fixed) `getClientIp()` no longer blindly trusts `X-Forwarded-For`.** Logic lives in `clientIp.ts`: defaults to the socket peer address; only honors `X-Forwarded-For` when `TRUST_PROXY=1`, taking the **rightmost** entry (appended by the trusted proxy). Behind a reverse proxy, `TRUST_PROXY=1` must be set, otherwise all clients share the proxy's address (stricter rate limiting, never looser). Supports single-layer proxies only; multi-layer proxies require custom adjustment. Test: `scripts/check-client-ip.ts` (part of `npm run test:guard`).
3. **Codacy ignores `eslint-disable`, and some alerts cannot be eliminated in code.** Itemized audit results (17 security findings among the 50 visible in PR #63; the remaining 331 were not exposed by the API and were not triaged):
   - Confirmed false positives: `prompt_exfiltration` rule in `promptGuardRules.generated.ts` (measured max 1.2 ms on 32,000 chars, linear); `Object.create(null)` object-injection warning in `doctor.mjs` (tested `__proto__` does not pollute); `runCmd` in `doctor.mjs` (all callers pass literals or the operator's own `PYTHON_BIN`, `shell: false`); 7 dynamic-path alerts in `doctor.mjs` (all `path.join(ROOT, literal)`, local CLI); `html_url` in `App.tsx` (URL string, not HTML); loop indices in `guard/evaluate.ts` and `observability.ts` (verified by code inspection only, no separate test written).
   - **Not false positives (fixed)**: `^\s*###` in `role_spoofing` had quadratic complexity (32,000 newlines took 548 ms in JS / 898 ms in Python); changed to `^[ \t]*###[ \t]*` and guarded by `scripts/check-guard-perf.ts` and `tests/test_opencode_client.py`. `botGuardFetch` previously did not enforce its path; now restricted to same-origin `/api/bot/`.
   - (Fixed) `DeveloperSetting/` no longer executes unverified remote code: the Linux script pins the Gitleaks version and verifies SHA-256 against the official `checksums.txt` (or a user-supplied `GITLEAKS_SHA256`), aborting on mismatch; macOS no longer auto-installs Homebrew via `curl | bash` and instructs the user to install it manually; Windows no longer silently downloads the "latest" VSIX and instructs installing from Visual Studio's Extension Manager. **Limitation**: `checksums.txt` and the tarball come from the same release, which catches transit corruption and partial tampering but not a full release compromise; for stricter assurance, supply `GITLEAKS_SHA256` obtained from an independent channel.
4. **(Fixed) The Telegram bot no longer invokes the model when an injection pattern matches.** `worker.py` intercepts via `is_injection_attempt` after voice transcription and before calling the model: replies with a fixed message, does not write to memory, and refunds that daily quota unit (keyed by `Task.user_id`). Pre-model `screen_user_text` remains as defense in depth. Test: `tests/test_worker.py`.

Keep this section updated whenever new limitations are identified or resolved.
