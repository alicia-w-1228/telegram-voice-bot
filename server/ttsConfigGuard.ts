/**
 * Pluggable TTS provider validation, anti-SSRF guard, and zero-secret readiness probe.
 * Implements OpenSpec Phase 2 (Issue #25).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type TtsProviderName = 'edge' | 'openai' | 'piper';
export type TtsFallbackProviderName = 'edge' | 'none';

export interface TtsProviderReadiness {
  available: boolean;
  reason?: string;
}

export interface TtsProbeReport {
  checkedAt: string;
  providers: {
    edge: TtsProviderReadiness;
    openai: TtsProviderReadiness;
    piper: TtsProviderReadiness;
  };
}

const VALID_PROVIDERS = new Set<TtsProviderName>(['edge', 'openai', 'piper']);
const VALID_FALLBACKS = new Set<TtsFallbackProviderName>(['edge', 'none']);

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '169.254.170.2',
  'fd00:ec2::254',
  '[fd00:ec2::254]',
]);

export function validateTtsApiBase(raw: string): { ok: boolean; normalized?: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, normalized: 'https://api.openai.com/v1' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'TTS_API_BASE 格式無效，請輸入合法的 http:// 或 https:// 網址。' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'TTS_API_BASE 僅允許 http:// 或 https:// 協定（已阻擋非法協定）。' };
  }
  const host = parsed.hostname.toLowerCase();
  const bareHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (
    BLOCKED_METADATA_HOSTS.has(host) ||
    BLOCKED_METADATA_HOSTS.has(bareHost) ||
    bareHost.startsWith('169.254.') ||
    bareHost.startsWith('fe80:') ||
    bareHost === '0.0.0.0' ||
    bareHost === '::'
  ) {
    return {
      ok: false,
      error: 'TTS_API_BASE 不可指向雲端中繼資料或 link-local 位址（SSRF 防護）。',
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'TTS_API_BASE 不可在網址中嵌入帳號密碼，請改用 .env 的 TTS_API_KEY。' };
  }
  return { ok: true, normalized: parsed.toString().replace(/\/+$/, '') };
}

export function validatePiperModelPath(raw: string): { ok: boolean; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true };
  const segments = trimmed.split(/[\\/]+/);
  if (segments.includes('..')) {
    return { ok: false, error: 'PIPER_MODEL_PATH 不可包含「..」路徑遍歷字元。' };
  }
  if (!trimmed.toLowerCase().endsWith('.onnx')) {
    return { ok: false, error: 'PIPER_MODEL_PATH 必須指向 .onnx 語音模型檔案。' };
  }
  return { ok: true };
}

export function validateTtsConfigUpdate(
  body: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env
): { ok: boolean; error?: string } {
  if (body.TTS_PROVIDER !== undefined) {
    const prov = String(body.TTS_PROVIDER ?? '').trim().toLowerCase();
    if (!VALID_PROVIDERS.has(prov as TtsProviderName)) {
      return {
        ok: false,
        error: `不支援的 TTS_PROVIDER（${prov || '空值'}），請選擇 edge、openai 或 piper。`,
      };
    }
    if (prov === 'openai' && !(env.TTS_API_KEY ?? '').trim()) {
      return {
        ok: false,
        error:
          '無法切換至 OpenAI TTS：尚未在主機 .env 設定 TTS_API_KEY。請先於 .env 新增 TTS_API_KEY 並重新啟動伺服器。',
      };
    }
    if (prov === 'piper') {
      const modelCandidate =
        typeof body.PIPER_MODEL_PATH === 'string'
          ? body.PIPER_MODEL_PATH
          : (env.PIPER_MODEL_PATH ?? '');
      if (!modelCandidate.trim()) {
        return {
          ok: false,
          error: '無法切換至 Piper TTS：尚未設定 PIPER_MODEL_PATH（.onnx 模型路徑）。',
        };
      }
      const pathCheck = validatePiperModelPath(modelCandidate);
      if (!pathCheck.ok) return pathCheck;
    }
  }

  if (body.TTS_API_BASE !== undefined) {
    const baseCheck = validateTtsApiBase(String(body.TTS_API_BASE ?? ''));
    if (!baseCheck.ok) return { ok: false, error: baseCheck.error };
  }

  if (body.PIPER_MODEL_PATH !== undefined) {
    const pathCheck = validatePiperModelPath(String(body.PIPER_MODEL_PATH ?? ''));
    if (!pathCheck.ok) return pathCheck;
  }

  if (body.TTS_FALLBACK_PROVIDER !== undefined) {
    const fb = String(body.TTS_FALLBACK_PROVIDER ?? '').trim().toLowerCase();
    if (!VALID_FALLBACKS.has(fb as TtsFallbackProviderName)) {
      return { ok: false, error: 'TTS_FALLBACK_PROVIDER 僅允許 edge 或 none。' };
    }
  }

  return { ok: true };
}

function defaultBinaryCheck(binName: string): boolean {
  const safeBin = binName.trim();
  if (!safeBin || /[\s;&|`$]/.test(safeBin)) return false;
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(cmd, [safeBin], { stdio: 'ignore', timeout: 2000 });
  return res.status === 0;
}

function defaultFileExists(filePath: string): boolean {
  const trimmed = filePath.trim();
  if (!trimmed) return false;
  const check = validatePiperModelPath(trimmed);
  if (!check.ok) return false;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- validated .onnx path without traversal
    return fs.statSync(path.resolve(trimmed)).isFile();
  } catch {
    return false;
  }
}

export function probeTtsProviders(
  env: NodeJS.ProcessEnv = process.env,
  overrides: {
    piperModelPath?: string;
    binaryExists?: (bin: string) => boolean;
    fileExists?: (filePath: string) => boolean;
  } = {}
): TtsProbeReport {
  const hasKey = Boolean((env.TTS_API_KEY ?? '').trim());
  const piperBin = (env.PIPER_BIN ?? '').trim() || 'piper';
  const piperModelPath = (overrides.piperModelPath ?? env.PIPER_MODEL_PATH ?? '').trim();
  const binaryExists = overrides.binaryExists ?? defaultBinaryCheck;
  const fileExists = overrides.fileExists ?? defaultFileExists;

  let piperReadiness: TtsProviderReadiness;
  if (!binaryExists(piperBin)) {
    piperReadiness = { available: false, reason: 'piper_binary_not_found' };
  } else if (!piperModelPath) {
    piperReadiness = { available: false, reason: 'missing_piper_model_path' };
  } else if (!validatePiperModelPath(piperModelPath).ok) {
    piperReadiness = { available: false, reason: 'invalid_piper_model_path' };
  } else if (!fileExists(piperModelPath)) {
    piperReadiness = { available: false, reason: 'piper_model_file_not_found' };
  } else {
    piperReadiness = { available: true };
  }

  return {
    checkedAt: new Date().toISOString(),
    providers: {
      edge: { available: true },
      openai: hasKey
        ? { available: true }
        : { available: false, reason: 'missing_tts_api_key' },
      piper: piperReadiness,
    },
  };
}
