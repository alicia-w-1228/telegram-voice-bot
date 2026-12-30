# Preview Release Candidate Bundle: `v2.3.1-rc.10`

- **Source commit on `main`**: `7af5cdb92f7a250152d24086369b6bae73a1b838` (`7af5cdb`)
- **Purpose**: Pre-release verification bundle (Linux `.tar.gz` + Windows `.zip` with bilingual `INSTALL.md` & `INSTALL.en.md`, root & subpackage `VERSION_UPDATE.{md,en.md}`, full `openspec/` registry & ADRs, CycloneDX SBOM, and `SHA256SUMS.txt`) for cross-model and manual verification before tagging an official GitHub Release.
- **Included since `rc.9` (PR `#165` — Docs-Only Isolated STT Benchmark Backfill, ZERO code edits)**:
  - Benchmarked `whisper.cpp @ c331e9c` (`tiny/base/small` Q5_1) and `faster-whisper 1.2.1` (`ctranslate2 4.9.5`, `int8` + VAD) in an isolated `/tmp/stt-bench` sandbox on real Mandarin/English speech (`19.97 s` / `56.81 s`, Xeon 2.3 GHz AVX2, pinned 1-core `taskset -c 0` & 4-core).
  - Backfilled all `[Measured]` Peak RSS, latency, speedup, `ffmpeg silencedetect`, OpenCC `s2twp`, and PyAV bypass findings into bilingual `openspec/changes/non-llm-audio-transcription/{proposal,design}.{md,en.md}` (`status: proposed`, awaiting approval).

## Checksums (`SHA256SUMS.txt`)

```text
f9ece28acacf37ce3b3896b6309913e7e64af8b4f15d19dba8bcefd9ab8c8621  sbom-npm.json
b93f8900c56c3be7cc7beeb93764d0635dcb96df3bb8ceb80ede0b8b0675c661  telegram-voice-bot-v2.3.1-rc.10-linux.tar.gz
b5e3877c597d76f7a43403a08b9f86fd1762f546575350e3275e6c07145db08c  telegram-voice-bot-v2.3.1-rc.10-windows.zip
```
