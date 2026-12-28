/**
 * Minimal, zero-dependency RFC 6455 WebSocket server connection over Node's Duplex socket.
 *
 * Designed specifically for the Gemini Live voice proxy so the project stays
 * zero-new-dependency (keeping all four lockfiles untouched and supply-chain tight).
 */
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const WS_OPCODE = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
} as const;

export const DEFAULT_MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const MAX_CONTROL_PAYLOAD_BYTES = 125;

/**
 * RFC 6455 Section 4.2.2 handshake accept key derivation.
 * Note: secWebSocketKey is a public per-connection HTTP nonce header, never a credential.
 */
export function computeWebSocketAcceptKey(secWebSocketKey: string): string {
  return crypto
    .createHash('sha1')
    .update(secWebSocketKey.trim() + WS_MAGIC_GUID, 'ascii')
    .digest('base64');
}

export function parseWebSocketProtocols(header: string | string[] | undefined): string[] {
  const raw = Array.isArray(header) ? header.join(',') : header ?? '';
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const MAX_OUTGOING_WS_FRAME_BYTES = 1024 * 1024;

/**
 * Encode an unmasked server-to-client WebSocket frame (RFC 6455 Section 5.2).
 */
export function encodeWebSocketFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.byteLength;
  if (len > MAX_OUTGOING_WS_FRAME_BYTES) {
    throw new RangeError(`Outgoing WebSocket frame too large (${len} bytes).`);
  }

  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f); // FIN=1, RSV=0
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return len > 0 ? Buffer.concat([header, payload]) : header;
}

export function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  statusText: string,
  body = ''
): void {
  if (socket.destroyed) return;
  const payload = body || statusText;
  const payloadBytes = Buffer.byteLength(payload, 'utf-8');
  const response = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    'Connection: close',
    'Content-Type: text/plain; charset=utf-8',
    `Content-Length: ${payloadBytes}`,
    '',
    payload,
  ].join('\r\n');
  try {
    socket.end(response);
  } catch {
    socket.destroy();
  }
}

export interface SimpleWebSocketHandlers {
  onText?: (text: string) => void;
  onBinary?: (data: Buffer) => void;
  onClose?: (code: number, reason: string) => void;
  onError?: (err: Error) => void;
  onPong?: () => void;
}

export class SimpleWebSocketConnection {
  private readonly socket: Duplex;
  private readonly maxPayloadBytes: number;
  private readonly handlers: SimpleWebSocketHandlers = {};
  private buffer: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private fragTotalBytes = 0;
  private closed = false;
  private closeFrameSent = false;

  constructor(socket: Duplex, initialHead?: Buffer, maxPayloadBytes = DEFAULT_MAX_WS_PAYLOAD_BYTES) {
    this.socket = socket;
    this.maxPayloadBytes = maxPayloadBytes;

    socket.on('data', (chunk: Buffer) => {
      this.handleData(chunk);
    });
    socket.on('error', (err: Error) => {
      if (!this.closed) {
        this.handlers.onError?.(err);
        this.finishClose(1006, 'socket_error');
      }
    });
    socket.on('close', () => {
      this.finishClose(1006, 'socket_closed');
    });
    socket.on('end', () => {
      this.finishClose(1000, '');
    });

    if (initialHead && initialHead.byteLength > 0) {
      this.handleData(initialHead);
    }
  }

  setHandlers(handlers: SimpleWebSocketHandlers): void {
    Object.assign(this.handlers, handlers);
  }

  get isOpen(): boolean {
    return !this.closed && !this.socket.destroyed && this.socket.writable;
  }

  get bufferedBytes(): number {
    return this.socket.writableLength;
  }

  sendText(text: string): boolean {
    if (!this.isOpen) return false;
    const payload = Buffer.from(text, 'utf-8');
    return this.writeFrame(WS_OPCODE.TEXT, payload);
  }

  sendBinary(data: Uint8Array): boolean {
    if (!this.isOpen) return false;
    return this.writeFrame(WS_OPCODE.BINARY, data);
  }

  ping(payload: Uint8Array = Buffer.alloc(0)): boolean {
    if (!this.isOpen) return false;
    return this.writeFrame(WS_OPCODE.PING, payload.subarray(0, MAX_CONTROL_PAYLOAD_BYTES));
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    if (!this.closeFrameSent && !this.socket.destroyed && this.socket.writable) {
      this.closeFrameSent = true;
      const reasonBuf = Buffer.from(reason, 'utf-8').subarray(0, MAX_CONTROL_PAYLOAD_BYTES - 2);
      const payload = Buffer.allocUnsafe(2 + reasonBuf.byteLength);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      try {
        this.socket.write(encodeWebSocketFrame(WS_OPCODE.CLOSE, payload));
        this.socket.end();
        const destroyTimer = setTimeout(() => {
          if (!this.socket.destroyed) this.socket.destroy();
        }, 500);
        if (typeof destroyTimer.unref === 'function') {
          destroyTimer.unref();
        }
      } catch {
        this.socket.destroy();
      }
    }
    this.finishClose(code, reason);
  }

  terminate(): void {
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
    this.finishClose(1006, 'terminated');
  }

  private writeFrame(opcode: number, payload: Uint8Array): boolean {
    if (this.closed || this.socket.destroyed || !this.socket.writable) {
      return false;
    }
    try {
      this.socket.write(encodeWebSocketFrame(opcode, payload));
      return true;
    } catch {
      this.terminate();
      return false;
    }
  }

  private finishClose(code: number, reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    this.fragTotalBytes = 0;
    this.handlers.onClose?.(code, reason);
  }

  private handleData(chunk: Buffer): void {
    if (this.closed || chunk.byteLength === 0) return;

    // Guard against unbounded buffering of incomplete headers/frames
    if (this.buffer.byteLength + chunk.byteLength > this.maxPayloadBytes + 64) {
      this.close(1009, 'frame_too_large');
      return;
    }
    this.buffer = this.buffer.byteLength === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (!this.closed && this.buffer.byteLength >= 2) {
      const firstByte = this.buffer[0];
      const secondByte = this.buffer[1];
      const fin = (firstByte & 0x80) !== 0;
      const rsv = firstByte & 0x70;
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;

      if (rsv !== 0) {
        this.close(1002, 'unsupported_rsv_bits');
        return;
      }

      // RFC 6455 Section 5.1: client-to-server frames MUST be masked
      if (!masked) {
        this.close(1002, 'unmasked_client_frame');
        return;
      }

      let offset = 2;
      if (payloadLen === 126) {
        if (this.buffer.byteLength < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.byteLength < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.close(1009, 'payload_too_large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const isControl = (opcode & 0x08) !== 0;
      if (isControl && (!fin || payloadLen > MAX_CONTROL_PAYLOAD_BYTES)) {
        this.close(1002, 'invalid_control_frame');
        return;
      }
      if (payloadLen > this.maxPayloadBytes) {
        this.close(1009, 'payload_too_large');
        return;
      }

      const frameTotalLen = offset + 4 + payloadLen;
      if (this.buffer.byteLength < frameTotalLen) {
        return; // Wait for remaining TCP bytes
      }

      const maskKey = this.buffer.subarray(offset, offset + 4);
      const maskedPayload = this.buffer.subarray(offset + 4, frameTotalLen);
      const payload = Buffer.allocUnsafe(payloadLen);
      for (let i = 0; i < payloadLen; i += 1) {
        payload[i] = maskedPayload[i] ^ maskKey[i & 3];
      }

      // Slice remaining bytes cleanly
      this.buffer =
        frameTotalLen === this.buffer.byteLength
          ? Buffer.alloc(0)
          : Buffer.from(this.buffer.subarray(frameTotalLen));

      this.dispatchFrame(opcode, fin, payload);
    }
  }

  private dispatchFrame(opcode: number, fin: boolean, payload: Buffer): void {
    if (opcode === WS_OPCODE.CLOSE) {
      let code = 1000;
      let reason = '';
      if (payload.byteLength >= 2) {
        code = payload.readUInt16BE(0);
        reason = payload.subarray(2).toString('utf-8');
      }
      this.close(code, reason);
      return;
    }

    if (opcode === WS_OPCODE.PING) {
      this.writeFrame(WS_OPCODE.PONG, payload);
      return;
    }

    if (opcode === WS_OPCODE.PONG) {
      this.handlers.onPong?.();
      return;
    }

    if (opcode === WS_OPCODE.TEXT || opcode === WS_OPCODE.BINARY) {
      if (this.fragOpcode !== null) {
        this.close(1002, 'interleaved_data_frame');
        return;
      }
      if (fin) {
        this.deliverDataMessage(opcode, payload);
        return;
      }
      this.fragOpcode = opcode;
      this.fragChunks = [payload];
      this.fragTotalBytes = payload.byteLength;
      return;
    }

    if (opcode === WS_OPCODE.CONTINUATION) {
      if (this.fragOpcode === null) {
        this.close(1002, 'unexpected_continuation');
        return;
      }
      this.fragTotalBytes += payload.byteLength;
      if (this.fragTotalBytes > this.maxPayloadBytes) {
        this.close(1009, 'fragmented_payload_too_large');
        return;
      }
      this.fragChunks.push(payload);
      if (fin) {
        const fullOpcode = this.fragOpcode;
        const fullPayload = Buffer.concat(this.fragChunks, this.fragTotalBytes);
        this.fragOpcode = null;
        this.fragChunks = [];
        this.fragTotalBytes = 0;
        this.deliverDataMessage(fullOpcode, fullPayload);
      }
      return;
    }

    this.close(1002, 'unsupported_opcode');
  }

  private deliverDataMessage(opcode: number, payload: Buffer): void {
    if (opcode === WS_OPCODE.TEXT) {
      this.handlers.onText?.(payload.toString('utf-8'));
    } else if (opcode === WS_OPCODE.BINARY) {
      this.handlers.onBinary?.(payload);
    }
  }
}

export interface UpgradeAcceptOptions {
  /** Selected Sec-WebSocket-Protocol to echo back (must be a safe token, never a secret). */
  protocol?: string;
  maxPayloadBytes?: number;
}

/**
 * Validate WebSocket upgrade headers and complete the HTTP 101 handshake.
 * Returns null (and sends an HTTP error) if the request is not a valid RFC 6455 upgrade.
 */
export function acceptWebSocketUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: UpgradeAcceptOptions = {}
): SimpleWebSocketConnection | null {
  const upgradeHeader = String(req.headers.upgrade ?? '').toLowerCase();
  const wsVersion = String(req.headers['sec-websocket-version'] ?? '');
  const wsKey = String(req.headers['sec-websocket-key'] ?? '').trim();

  if (upgradeHeader !== 'websocket' || wsVersion !== '13' || !wsKey) {
    rejectUpgrade(socket, 400, 'Bad Request', 'Invalid WebSocket upgrade headers.');
    return null;
  }

  const acceptKey = computeWebSocketAcceptKey(wsKey);
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey}`,
  ];
  if (options.protocol) {
    headers.push(`Sec-WebSocket-Protocol: ${options.protocol}`);
  }
  headers.push('', '');

  try {
    socket.write(headers.join('\r\n'));
  } catch {
    socket.destroy();
    return null;
  }

  return new SimpleWebSocketConnection(socket, head, options.maxPayloadBytes);
}
