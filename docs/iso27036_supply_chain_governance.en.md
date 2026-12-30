# ISO/IEC 27036 Supplier Relationship Information Security Governance Standard & Procurement Audit Practical Guide

> 🌐 **Language**: **English** | [繁體中文](./iso27036_supply_chain_governance.md)

> This document is divided into two main parts:
> - **Part 1 (Core Principles & Quick Audit Reference)**: Breaks down ISO/IEC 27036 outsourcing governance principles into an actionable procurement and audit checklist for IT and information security leaders.
> - **Part 2 (Project-Specific Governance Framework)**: Establishes actionable risk classifications, contract SLA clause templates, and a 14-day offboarding & data destruction procedure tailored to this system's (Web Voice Bot & Telegram Voice Bot) external AI, speech, messaging, and caching suppliers as well as open-source components.

---

## Part 1: ISO/IEC 27036 Outsourcing Security Quick Audit Checklist (Executive Reference)

### 1. Eliminating Three Traditional Outsourcing Blind Spots
| Traditional Practice | Why It Fails in Practice | ISO/IEC 27036 Practical Solution |
| --- | --- | --- |
| Checking "Yes" on all questionnaire items | Vendors claim verbal compliance to win bids without objective evidence | Require verifiable evidence prior to award (SAST / vulnerability scan reports, MFA & access control records, third-party certification) |
| Omitting incident notification SLAs from contracts | Ransomware or zero-day vulnerabilities are reported days late, missing the critical containment window and violating regulations | Explicitly mandate in contracts a **24-hour early warning**, **72-hour formal notification**, and cooperation in root-cause analysis |
| Managing onboarding while neglecting offboarding | External contractor VPNs, API keys, and test backups linger outside the organization and become attack vectors | Enforce a mandatory offboarding checklist: revoke access within **14 days** of termination and obtain a signed *Certificate of Destruction* |

### 2. Four-Stage Outsourcing Lifecycle Playbook
1. **Pre-Acquisition Assessment & Risk Classification**
   - Classify suppliers into **High / Medium / Low Risk** based on the sensitivity of data accessed (PII, cryptographic keys, core source code, voice audio) and the impact of service disruption.
   - Mandate security due diligence for high-risk suppliers before contract award rather than relying on a single one-size-fits-all questionnaire.
2. **Contracting & SLA Binding**
   - Incorporate baseline security controls, sub-contracting approval, audit rights, and notification timelines into legally binding contract addenda.
3. **Ongoing Monitoring & Incident Integration**
   - Periodically review access logs (least privilege) and require deliverables to include an **SBOM (Software Bill of Materials)** and vulnerability scan evidence.
   - Connect supplier security anomalies directly into internal **ISO/IEC 27035 (Information Security Incident Management)** and **ISO/IEC 30111 (Vulnerability Handling Processes)**.
4. **Termination & Offboarding**
   - Immediately disable all accounts, tokens, and VPN access, recover physical hardware and test data, and obtain a signed *Certificate of Destruction*.

### 3. Pre-Award Must-Check: 5 Essential Outsourcing Contract Clauses Checklist
- [ ] **1. Sub-contracting Control**: No sub-contracting without prior written consent from Party A; approved subcontractors must assume equivalent security and confidentiality obligations.
- [ ] **2. Incident & Vulnerability Notification SLA**: Upon any incident affecting Party A's systems/data or any actively exploited vulnerability, deliver an early warning within **24 hours**, a formal report within **72 hours**, and full cooperation in root-cause analysis (aligned with EU CRA Article 14 / NIS2 and Taiwan regulatory timelines).
- [ ] **3. Least Privilege & Log Retention**: Outsourced personnel must use individual dedicated accounts (shared accounts prohibited) with mandatory MFA; operational and access logs must be retained for at least **6 months (180 days)** for audit review.
- [ ] **4. Deliverable Security Gate**: Prior to delivery, software/firmware must be accompanied by vulnerability scan / SAST reports with zero high-risk vulnerabilities and a standard-format **SBOM (e.g., CycloneDX / SPDX)**.
- [ ] **5. Audit Rights & 14-Day Offboarding Destruction**: Party A retains the right to periodic and event-triggered documentary or on-site audits; within **14 days** of contract termination, Party B must complete full data erasure and issue a written Certificate of Destruction.

---

## Part 2: Project-Specific ISO/IEC 27036 Governance Architecture for Web Voice Bot / Telegram Voice Bot

### 4. Project Supplier & External Dependency Risk Classification Matrix

| Supplier / External Dependency | Role & Data Flow | Risk Level | Sensitive Credentials (Env Vars Only) | Mandatory Controls & Notification SLA | Offboarding / Rotation Actions |
| --- | --- | --- | --- | --- | --- |
| **Google Gemini API** | LLM conversation generation and Speech-to-Text (STT) | **High Risk** | `GEMINI_API_KEY` | 24h anomaly early warning, TLS encryption in transit, Prompt Injection filtering, output secret redaction | Disable and delete API key; verify no training data retention |
| **Telegram Bot API** | Bot message and voice file ingress/egress | **High Risk** | `TELEGRAM_BOT_TOKEN` / `TELEGRAM_BOT_TOKENS` | 24h anomaly early warning, default-deny allowlist (`ALLOWED_USER_IDS`), anti-malicious-bot detection (`BotGuard`) | Revoke token via `@BotFather` using `/revoke` and clear Webhook |
| **Whisper / Groq / Self-Hosted STT** | Voice audio transcription to text | **High Risk** | `WHISPER_API_KEY` / `WHISPER_URL` | 24h early warning, 10MB file size cap, immediate deletion of local temporary audio files after processing | Revoke STT API key; clear temporary audio files in `TMP_DIR` |
| **Edge-TTS / OpenAI / Piper** | AI response Text-to-Speech (TTS) synthesis | **Medium Risk** | `TTS_API_KEY` (optional) | 24h early warning, safe timeout fallback to plain-text reply, distributed semaphore concurrency limiting | Revoke external TTS key; verify local Piper / text fallback availability |
| **Redis Server** | Daily quotas and distributed lease locks for FFmpeg / TTS | **Medium Risk** | `REDIS_URL` (with ACL password) | Fail-Open fault-tolerant degradation, listen strictly on localhost or encrypted internal network, automatic URL password masking in logs | Rotate Redis ACL credentials; purge `quota:*` and `sem:*` keys |
| **npm & PyPI Open-Source Packages** | Express, React, PTB, httpx, edge-tts, redis | **Medium Risk** | None (open-source dependencies) | Generate **CycloneDX 1.5 SBOM** per delivery, pin versions, run `tsc` / `ruff` / `mypy` / `pytest` in CI | Archive lockfiles and final SBOM audit snapshot |

---

### 5. Cross-Standard & Regulatory Integration Mapping

| Standard / Regulation | Integration Point with ISO/IEC 27036 | Implemented Mechanism in This Project |
| --- | --- | --- |
| **ISO/IEC 27035 (Incident Management)** | Direct routing of supplier security anomalies into internal notification, triage, containment, and root-cause analysis | Structured JSON logs (with `trace_id` / `span_id`), automatic isolation of anomalous sources by `BotGuard`, incident SLA tracking records |
| **ISO/IEC 30111 (Vulnerability Handling)** | Upstream open-source component or API vulnerabilities trigger severity classification, remediation SLAs, and verified deployment | Automated CycloneDX 1.5 SBOM generation, alerts for unpinned package versions, automated CI test verification |
| **EU CRA (Article 14) / NIS2 / DORA** | 24h early warning and 72h formal report for actively exploited vulnerabilities, supply-chain risk assessment, and operational resilience testing | Supplier notification SLA tracking log; Redis Fail-Open, TTS fallback, and 1C1G protection mode ensuring operational resilience |
| **ISO/IEC 27001 / ERM / Taiwan PDPA** | Least privilege, key protection, audit trails, and board/executive risk reporting | Default-deny allowlist, `WEB_API_TOKEN` / `ADMIN_API_TOKEN`, Git pre-commit anti-leak hook, log redaction of sensitive data |

---

### 6. Outsourcing Contract Addendum: Security & Notification SLA Clause Templates (Ready to Adopt)

> **Clause 1 (Sub-contracting Restriction)**  
> Without the prior written consent of Party A, Party B shall not sub-contract or assign all or any part of the work under this Agreement to any third party (including cloud sub-processors). Where Party A approves sub-contracting, Party B shall ensure the subcontractor executes equivalent information security and confidentiality obligations and shall remain jointly and severally liable for the subcontractor's performance.
>
> **Clause 2 (Security Incident & High-Risk Vulnerability Notification SLA)**  
> If Party B discovers any security incident, data breach, or actively exploited critical vulnerability affecting Party A's systems, data, credentials, or delivered components, Party B shall issue a written early warning via emergency contact channels within **24 hours** of awareness, submit a formal report containing scope of impact, interim containment measures, and remediation timeline within **72 hours**, and fully cooperate in root-cause investigation.
>
> **Clause 3 (Least Privilege & Audit Logging)**  
> When Party B's operations or development personnel access Party A's environment, they shall use individual dedicated accounts with mandatory multi-factor authentication (MFA); shared accounts and hardcoded credentials are strictly prohibited. All access and change logs shall be retained intact for at least **180 days** and provided unconditionally upon Party A's audit request.
>
> **Clause 4 (Secure Delivery Gate & SBOM)**  
> Prior to acceptance, all source code, container images, or integrated services delivered by Party B shall be accompanied by Static Application Security Testing (SAST) and vulnerability scan reports showing zero high/critical unresolved vulnerabilities, together with a machine-readable standard Software Bill of Materials (SBOM in CycloneDX or SPDX format).
>
> **Clause 5 (Audit Rights & Offboarding Secure Destruction)**  
> Party A may conduct documentary or on-site security audits of Party B annually or upon the occurrence of a major security incident. Within **14 days** after expiration, termination, or rescission of this Agreement, Party B shall revoke all related access credentials, return or irreversibly destroy all Party A data and test backups, and issue a *Certificate of Destruction* signed by an authorized representative.

---

### 7. 14-Day Offboarding & Credential Destruction Checklist

| ID | Checklist Item | Responsible Role | Deadline | Supporting Evidence |
| --- | --- | --- | --- | --- |
| OFF-01 | Revoke outsourced personnel's individual SSH / VPN / cloud console access and MFA bindings | IT / Operations Lead | Termination Day (T+0) | IAM deactivation log screenshots |
| OFF-02 | Rotate and revoke all sensitive keys (`GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `WHISPER_API_KEY`, `TTS_API_KEY`, `WEB_API_TOKEN`, `ADMIN_API_TOKEN`, `BOT_GUARD_SECRET`, `REDIS_URL` password) | Security / Engineering Lead | Within T+1 day | Key rotation log and verification that old keys are invalidated |
| OFF-03 | Audit `.env`, `TMP_DIR`, `STATE_DIR`, test backups, and local logs to ensure no unauthorized copies leaked externally | Operations Lead | Within T+3 days | File and backup inventory record |
| OFF-04 | Export and archive the final **CycloneDX 1.5 SBOM** and project audit log snapshot | Security Engineer | Within T+7 days | `web-voice-bot-sbom-cyclonedx.json` |
| OFF-05 | Obtain and archive the *Certificate of Destruction* signed by Party B | Procurement / Security Lead | Within T+14 days | Counter-signed Certificate of Destruction PDF |
