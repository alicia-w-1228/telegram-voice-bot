# Release Policy, Verification & Security Assurance Guide

> 🌐 **Language**: **English** | [繁體中文](./RELEASE_PROCESS.md)

> This document defines the project's **official release discipline (release cadence, Semantic Versioning, and Pre-release rules)** as well as the complete automated verification and live-machine testing pipeline executed prior to every release. It serves both **end users downloading releases** and **project maintainers**.

---

## 1. Release Policy & Versioning Rules

To ensure every official release undergoes full verification and to avoid confusing users with frequent, fragmented minor releases, this project strictly enforces the following three rules:

1. **Batch Changes on a Weekly Cadence**
   - Small bug fixes, documentation updates, and non-urgent improvements are **merged and accumulated on `main`**, then shipped together in a consolidated release.
   - As a rule, **at most one release is published per week** (except for critical security vulnerabilities or severe blocking regressions, which trigger an emergency hotfix patch).
2. **All Versions Under Testing Must Be Tagged as Pre-release**
   - Versions still undergoing real-machine verification or public beta testing **must include a pre-release suffix** in both the Git tag and `package.json` version (e.g., `v2.3.0-rc.1`, `v2.3.0-beta.1`, `v2.3.0-alpha.1`).
   - `.github/workflows/release.yml` automatically detects tags containing `-alpha.*` / `-beta.*` / `-rc.*`, marks the GitHub Release as **`Pre-release`** (and **does not overwrite** the `Latest` stable release label), and only promotes to a stable release (e.g., `v2.3.0`) after all verification passes.
3. **Strict Adherence to Semantic Versioning (`vMAJOR.MINOR.PATCH`)**

| Bump Type | Example | When to Use |
|---|---|---|
| **Patch (+1)** | `2.2.0` → **`2.2.1`** | Bug fixes, security vulnerability patches, minor performance tweaks, documentation / install script fixes (100% backward compatible) |
| **Minor (+1)** | `2.2.0` → **`2.3.0`** | New backward-compatible features (e.g., persistent conversation memory, switchable TTS, dynamic hot-reload, switchable Auth module) |
| **Major (+1)** | `2.x.x` → **`3.0.0`** | Incompatible architectural refactors, breaking API or environment configuration changes |
| **Pre-release** | `2.3.0-rc.1` / `2.2.1-beta.1` | Release candidates / beta builds still under verification (automatically marked as Pre-release by CI) |

> `.github/workflows/release.yml` includes a built-in regular expression guard: any tag that does not match `vX.Y.Z` or `vX.Y.Z-{alpha|beta|rc}.N`, is not on `main`, or does not match `package.json` is automatically rejected.

---

## 2. For Users Downloading Releases: Artifact Inventory & Verification Checklist

Every official release is built and packaged automatically by GitHub Actions (`.github/workflows/release.yml`) from the reviewed and merged `main` branch — never manually packaged on a personal machine:

| Release Artifact | Description |
|---|---|
| `telegram-voice-bot-vX.Y.Z-linux.tar.gz` | Linux release archive (includes pre-built production frontend `dist/`, top-level `INSTALL.md`, `start-linux.sh`, and visual user guide) |
| `telegram-voice-bot-vX.Y.Z-windows.zip` | Windows 11 release archive (includes pre-built production frontend `dist\`, top-level `INSTALL.md`, `Start-Windows.bat`, `start-win11.ps1`, and visual user guide) |
| `SHA256SUMS.txt` | Official SHA-256 checksum manifest covering all archives and SBOMs |
| `sbom-npm.json` | CycloneDX SBOM for production frontend / Node.js dependencies (excluding `devDependencies`) |
| `sbom-python.json` | CycloneDX SBOM for production Python dependencies (generated from `requirements.lock`) |

### 4 Must-Check Items After Downloading
1. **Prefer the release labeled `Latest`**: Releases marked `Pre-release` are for testing only; for production use, always download the latest stable version.
2. **Verify `SHA256SUMS.txt` before extracting**: If even a single character of the checksum mismatches, immediately delete the file and do not execute it.
3. **Preserve local security boundaries**: Binds strictly to `127.0.0.1:3000` by default; keep `.env` permissions at `600` on Linux and owner-only NTFS ACL on Windows.
4. **Extract into a fresh folder when upgrading**: Copy only the previous `.env` and re-verify its permissions; never overwrite an existing `node_modules` or `.venv` directory with a new release.

---

## 3. 4 Automated Quality & Security Gates Passed Before Every Release

Enforced strictly by `.github/workflows/release.yml` — **failure on any gate immediately aborts publication** so unverified artifacts are never released:

1. **Gate 1 — Full CI & Security Scanning (`ci`)**
   - Full Python 3.11 / 3.12 suite: `pytest`, `ruff check`, `ruff format --check`, `mypy`
   - Node.js suite: `npm ci --ignore-scripts`, `npm run lint`, `npm run build`, `npm run test:guard`, `npm run test:unit`
   - Malicious package lockfile scan, dependency vulnerability auditing, and static security analysis (CodeQL / Codacy)
2. **Gate 2 — Live Windows Startup & Boundary Verification (`verify-windows` on `windows-latest`)**
   - Official PowerShell parser validation ensuring zero syntax errors in `start-win11.ps1`
   - Clean runtime setup using `npm ci --ignore-scripts` + `npm rebuild esbuild` and `pip install --require-hashes`
   - Configures owner-only NTFS `.env` and runs `npm run doctor`
   - Launches the production server and verifies `/health`, `/ready`, `/`, and `/api/bot/challenge`
   - **Negative security tests**: Confirms requests failing BotGuard return `403`, and requests carrying a forged `X-Forwarded-For` header without `WEB_API_TOKEN` return `403`
3. **Gate 3 — Clean Packaging, Zero-Secret Check & SBOM / SHA-256 Generation (`release`)**
   - Validates that the tag conforms to SemVer, resides on `main`, and exactly matches `package.json`; automatically determines Stable vs. Pre-release status
   - Uses `git archive` to export a clean source tree (excluding all untracked or local secret files) and verifies **zero `.env` leakage** in both archives
   - Generates `sbom-npm.json`, `sbom-python.json`, and `SHA256SUMS.txt`
4. **Gate 4 — Live Linux Release Archive Extraction & Startup Smoke Test**
   - Verifies `sha256sum -c SHA256SUMS.txt` in a clean temporary directory and extracts the freshly packaged `telegram-voice-bot-vX.Y.Z-linux.tar.gz`
   - Verifies top-level `INSTALL.md`, `docs/USER_GUIDE_VISUAL.md`, `docs/release/RELEASE_PROCESS.md`, `dist/index.html`, and `start-linux.sh` exist and pass syntax checks
   - **Negative security gate live tests**:
     - With `.env` set to `chmod 644`, confirms the server **refuses to start** and reports `env_file_permissions`
     - With `HOST=0.0.0.0` and no `WEB_API_TOKEN`, confirms the server **refuses to start** and reports `non_loopback_missing_web_token`
   - Sets valid `chmod 600` and confirms `npm run doctor` and the production server report healthy and ready

---

## 4. Maintainer Release Standard Operating Procedure (SOP)

1. **Accumulate Changes & Confirm Timing**: Verify that no release has been published this week (unless it is an emergency security hotfix) and that all target PRs have passed CI, CodeQL, and Codacy and been merged into `main`.
2. **Determine the Semantic Version**:
   - Bug fixes / documentation fixes → bump Patch (e.g., `2.2.1`)
   - New features → bump Minor (e.g., `2.3.0`)
   - Pending live-machine validation → ship a Pre-release first (e.g., `2.3.0-rc.1`)
3. **Update Versions via PR, Build, and Push to a Fresh Preview Branch (Mandatory Pre-Release Cross-Model Verification Gate)**:
   - Synchronize `package.json`, `package-lock.json`, `CHANGELOG.md`, `CHANGELOG.zh-TW.md`, `VERSION_UPDATE.md`, `VERSION_UPDATE.en.md`, `telegram-voice-bot/VERSION_UPDATE.{md,en.md}`, and `docs/release/INSTALL-{LINUX,WINDOWS}.{md,en.md}`, and complete full local test and production build verification (`npm run build`, `npm run test:unit`, `npm run test:guard`, `pytest`).
   - **Preview Bundle & Branch Discipline (No Force-Push)**:
     - Both platform archives (Linux `.tar.gz` and Windows `.zip`) MUST include top-level **`INSTALL.md` (Traditional Chinese)** and **`INSTALL.en.md` (English)** with zero `.env` or secret files.
     - Whenever republishing a preview bundle, **always create a new incremented branch (e.g., `preview/v2.3.1-rc.6` → `preview/v2.3.1-rc.7`) and delete the superseded branch — NEVER `git push -f` over an existing preview branch**.
     - Proactively notify the project maintainer (with `main` commit SHA, preview branch link, and `SHA256SUMS.txt`) for cross-model and independent runtime verification.
   - **Wait until the maintainer confirms external verification passed and explicitly approves release sign-off before proceeding to Step 4 to push the tag.**
4. **Push the Tag After Sign-Off**:
   - Pre-release build (automatically marked as Pre-release):
     ```bash
     git tag -a v2.3.1-rc.1 -m "Pre-release v2.3.1-rc.1"
     git push origin v2.3.1-rc.1
     ```
   - Official stable release (after confirming the pre-release and all 4 gates pass with zero issues):
     ```bash
     git tag -a v2.3.1 -m "Release v2.3.1"
     git push origin v2.3.1
     ```
5. **Verify the Release Page**: Wait for all 4 gates in the GitHub Actions `Release` workflow to pass, then inspect GitHub Releases to confirm the `Pre-release` / `Latest` badge is accurate and that both platform archives, `SHA256SUMS.txt`, and both SBOM files are attached completely.
