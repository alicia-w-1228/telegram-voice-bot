/**
 * Strict type-safe ingress guards for HTTP voice/text payloads.
 *
 * Prevents parameter-tampering type confusion (e.g. arrays/objects/strings sent
 * where a binary Buffer or scalar string is expected).
 */

export function extractStrictString(input: unknown): string {
  if (typeof input !== 'string') {
    return '';
  }
  return input;
}

export function toStrictAudioBuffer(input: unknown): Buffer {
  if (typeof input === 'string' || Array.isArray(input) || !Buffer.isBuffer(input)) {
    return Buffer.alloc(0);
  }
  return Buffer.from(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
}

export function parseVoiceBase64Buffer(input: unknown): Buffer {
  const b64 = extractStrictString(input).trim();
  if (!b64) {
    return Buffer.alloc(0);
  }
  return Buffer.from(b64, 'base64');
}
