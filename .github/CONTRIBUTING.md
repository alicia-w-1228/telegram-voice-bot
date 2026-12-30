# Contributing

> 🌐 **Language**: **English** | [繁體中文](./CONTRIBUTING.zh-TW.md)

1. Fork the repository
2. Create a feature branch
3. Make changes
4. Run Python checks (`cd telegram-voice-bot && pytest && ruff check . && mypy bot/ main.py --ignore-missing-imports`) and Web/Node checks (`npm run lint && npm run test:guard && npm run test:unit && npm run build`) — all must pass
5. Commit with a conventional commit message
6. Open a Pull Request targeting `main`

## Standards

- **Read and follow [docs/開發安全規範.md](../docs/開發安全規範.md)** (secrets, exposed routes, subprocess/path/import rules, suppression policy, pre-PR checks). It is mandatory for every change, including AI-assisted ones.
- Review [docs/SECURITY_CHECKLIST.md](../docs/SECURITY_CHECKLIST.md) before changing deployment or auth settings.
- CI & CodeQL checks must pass
- No hardcoded secrets
- Follow existing code style (`ruff` for Python, strict TypeScript for Web/Node)
