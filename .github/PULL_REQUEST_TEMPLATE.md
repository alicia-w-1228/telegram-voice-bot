> 🌐 **Language**: **English** | [繁體中文](./PULL_REQUEST_TEMPLATE.zh-TW.md)

## What

<!-- Brief description of changes -->

## Why

<!-- Motivation and context -->

## Checklist

- [ ] Python checks pass (`pytest`, `ruff check .`, `mypy bot/ main.py --ignore-missing-imports`)
- [ ] Web/Node checks pass (`npm run lint`, `npm run test:guard`, `npm run test:unit`, `npm run build`)
- [ ] No hardcoded secrets
- [ ] `CHANGELOG.md` / docs updated if behavior changed
- [ ] Conventional commit message
- [ ] Follows [docs/開發安全規範.md](https://github.com/alicia-w-1228/telegram-voice-bot/blob/main/docs/開發安全規範.md): new routes are non-public by default, literal subprocess argv, no dynamic imports, no secret-like names
- [ ] Any `nosec` / `eslint-disable` / `noqa` is justified inline and traced to a non-user-input source
- [ ] Refactors prove "no behavior change" (recorded before/after) and add regression tests

## Security trade-offs (required if this PR adds or changes a protection, or touches auth / input handling / dependencies; otherwise write "N/A")

<!-- Record the reasoning in the PR and, if it changes a layer, update docs/安全設計與取捨.md. Execution alone is not enough; show the trade-off. -->

- **Threat**: which attacker / asset does this address? (see the threat model in [docs/安全設計與取捨.md](https://github.com/alicia-w-1228/telegram-voice-bot/blob/main/docs/安全設計與取捨.md))
- **Why this control**: what alternatives were considered, and why were they rejected?
- **Failure modes**: how does it fail or get bypassed? Does it fail closed or fail open, and why?
- **Scale limit**: at what scale / deployment shape does it stop working (e.g. multi-instance, multi-user)?
- **Verification**: which test or CI step proves it? State plainly what is not proven.

- [ ] `docs/安全設計與取捨.md` updated (or N/A: no protection layer changed)
