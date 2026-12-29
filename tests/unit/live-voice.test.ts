import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import {
  computeWebSocketAcceptKey,
  encodeWebSocketFrame,
  parseWebSocketProtocols,
  WS_OPCODE,
} from '../../server/live/wsServer.ts';
import {
  buildGeminiLiveSetupMessage,
  DEFAULT_GEMINI_LIVE_MODEL,
  extractTicketFromProtocols,
  GeminiLiveVoiceManager,
  isSameOriginUpgrade,
  LIVE_WS_PATH,
  LIVE_WS_SUBPROTOCOL,
  normalizeLiveVoiceName,
  parseGeminiLiveServerPayload,
  resolveLiveModel,
  type UpstreamWebSocketLike,
} from '../../server/live/geminiLiveProxy.ts';
import {
  computeNormalizedRms,
  downsampleFloat32ToInt16Pcm,
  int16PcmBytesToFloat32,
} from '../../src/services/liveVoiceAudio.ts';

class MockUpstreamWebSocket implements UpstreamWebSocketLike {
  readyState = 1;
  readonly sent: string[] = [];
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (ev: { code?: number; reason?: string }) => void): void;
  addEventListener(type: 'error', listener: (ev: unknown) => void): void;
  addEventListener(type: string, listener: (...args: never[]) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener as (ev: unknown) => void);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.readyState = 3;
    this.emit('close', { code, reason });
  }

  emit(type: string, ev: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(ev);
    }
  }
}

describe('RFC 6455 WebSocket server utilities', () => {
  it('computes the exact RFC 6455 Section 4.2.2 test vector accept key', () => {
    const accept = computeWebSocketAcceptKey('dGhlIHNhbXBsZSBub25jZQ==');
    assert.equal(accept, 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('parses comma-separated Sec-WebSocket-Protocol headers', () => {
    assert.deepEqual(
      parseWebSocketProtocols('voice-live-v1, ticket.abc123456789012345'),
      ['voice-live-v1', 'ticket.abc123456789012345']
    );
  });

  it('encodes small and medium unmasked server frames accurately', () => {
    const small = encodeWebSocketFrame(WS_OPCODE.TEXT, Buffer.from('hi'));
    assert.equal(small[0], 0x81);
    assert.equal(small[1], 2);
    assert.equal(small.subarray(2).toString('utf-8'), 'hi');

    const mediumPayload = Buffer.alloc(300, 0x42);
    const medium = encodeWebSocketFrame(WS_OPCODE.BINARY, mediumPayload);
    assert.equal(medium[0], 0x82);
    assert.equal(medium[1], 126);
    assert.equal(medium.readUInt16BE(2), 300);
    assert.equal(medium.byteLength, 4 + 300);
  });
});

describe('Gemini Live proxy protocol & ticket security', () => {
  it('normalizes model and voice names safely', () => {
    assert.equal(resolveLiveModel(''), DEFAULT_GEMINI_LIVE_MODEL);
    assert.equal(resolveLiveModel('../evil?key=1'), DEFAULT_GEMINI_LIVE_MODEL);
    assert.equal(resolveLiveModel('gemini-4-live'), 'gemini-4-live');
    assert.equal(normalizeLiveVoiceName('Charon'), 'Charon');
    assert.equal(normalizeLiveVoiceName('zh-TW-YunJheNeural'), 'Charon');
    assert.equal(normalizeLiveVoiceName('unknown'), 'Kore');
  });

  it('extracts valid tickets from subprotocols and rejects malformed ones', () => {
    assert.equal(
      extractTicketFromProtocols(['voice-live-v1', 'ticket.AbCdEfGhIjKlMnOpQrStUvWx']),
      'AbCdEfGhIjKlMnOpQrStUvWx'
    );
    assert.equal(extractTicketFromProtocols(['voice-live-v1', 'ticket.short']), null);
    assert.equal(extractTicketFromProtocols(['voice-live-v1', 'ticket.bad/chars!']), null);
  });

  it('builds a valid BidiGenerateContent setup payload with AUDIO modality and transcripts', () => {
    const setup = buildGeminiLiveSetupMessage({
      model: 'gemini-live-1',
      voiceName: 'Zephyr',
      systemInstruction: 'Be helpful.',
    }) as {
      setup: {
        model: string;
        generationConfig: {
          responseModalities: string[];
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
        };
        inputAudioTranscription: Record<string, unknown>;
        outputAudioTranscription: Record<string, unknown>;
      };
    };
    assert.equal(setup.setup.model, 'models/gemini-live-1');
    assert.deepEqual(setup.setup.generationConfig.responseModalities, ['AUDIO']);
    assert.equal(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Zephyr');
    assert.deepEqual(setup.setup.inputAudioTranscription, {});
    assert.deepEqual(setup.setup.outputAudioTranscription, {});
  });

  it('parses Gemini serverContent audio chunks, transcripts, barge-in, and turnComplete', () => {
    const pcmSample = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const parsed = parseGeminiLiveServerPayload(
      JSON.stringify({
        setupComplete: {},
        serverContent: {
          interrupted: true,
          turnComplete: true,
          inputTranscription: { text: '你好', finished: true },
          outputTranscription: { text: '嗨！有什麼可以幫你？', finished: false },
          modelTurn: {
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/pcm;rate=24000',
                  data: pcmSample.toString('base64'),
                },
              },
            ],
          },
        },
      })
    );
    assert.ok(parsed);
    assert.equal(parsed.setupComplete, true);
    assert.equal(parsed.interrupted, true);
    assert.equal(parsed.turnComplete, true);
    assert.deepEqual(parsed.inputTranscript, { text: '你好', finished: true });
    assert.deepEqual(parsed.outputTranscript, { text: '嗨！有什麼可以幫你？', finished: false });
    assert.equal(parsed.audioChunks.length, 1);
    assert.deepEqual(parsed.audioChunks[0], pcmSample);
  });

  it('enforces single-use IP-bound tickets', () => {
    const manager = new GeminiLiveVoiceManager({
      getGeminiApiKey: () => 'AIzaSyTestKeyForUnitTestsOnly0000000',
      getClientIp: () => '127.0.0.1',
      systemInstruction: 'test',
      sanitizeOutput: (s) => s,
      screenUserText: (s) => ({ blocked: false, sanitizedText: s }),
      log: () => undefined,
      maskIp: (ip) => ip,
    });

    const issued = manager.issueTicket('127.0.0.1', 'Puck');
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    // Wrong IP fails AND burns the ticket
    assert.equal(manager.consumeTicket(issued.ticket, '10.0.0.2'), null);
    assert.equal(manager.consumeTicket(issued.ticket, '127.0.0.1'), null);

    // Matching IP succeeds once and cannot be replayed
    const issued2 = manager.issueTicket('127.0.0.1', 'Kore');
    assert.equal(issued2.ok, true);
    if (!issued2.ok) return;
    const rec = manager.consumeTicket(issued2.ticket, '127.0.0.1');
    assert.ok(rec);
    assert.equal(rec.voiceName, 'Kore');
    assert.equal(manager.consumeTicket(issued2.ticket, '127.0.0.1'), null);
  });

  it('validates WebSocket Origin for direct, APP_URL, AI Studio sibling, and TRUST_PROXY X-Forwarded-Host while rejecting cross-origin CSWSH (Issue #138)', () => {
    const req = (headers: Record<string, string>) =>
      ({ headers }) as unknown as http.IncomingMessage;

    // 1. Direct same-origin passes
    assert.equal(
      isSameOriginUpgrade(req({ origin: 'http://localhost:3000', host: 'localhost:3000' }), {}),
      true
    );

    // 2. Behind reverse proxy (Host rewritten to localhost:3000) passes when Origin matches APP_URL
    assert.equal(
      isSameOriginUpgrade(
        req({ origin: 'https://ais-dev-abc123.run.app', host: 'localhost:3000' }),
        { APP_URL: 'https://ais-dev-abc123.run.app' }
      ),
      true
    );

    // 2b. AI Studio matched dev/pre sibling passes, while unrelated *.run.app is rejected
    assert.equal(
      isSameOriginUpgrade(
        req({ origin: 'https://ais-pre-abc123.run.app', host: 'localhost:3000' }),
        { APP_URL: 'https://ais-dev-abc123.run.app' }
      ),
      true
    );
    assert.equal(
      isSameOriginUpgrade(
        req({ origin: 'https://evil-other.run.app', host: 'localhost:3000' }),
        { APP_URL: 'https://ais-dev-abc123.run.app' }
      ),
      false
    );

    // 3. TRUST_PROXY=1 honors X-Forwarded-Host; TRUST_PROXY=0 ignores spoofed X-Forwarded-Host
    assert.equal(
      isSameOriginUpgrade(
        req({
          origin: 'https://voice.example.com',
          host: '127.0.0.1:3000',
          'x-forwarded-host': 'voice.example.com, internal.local',
        }),
        { TRUST_PROXY: '1' }
      ),
      true
    );
    assert.equal(
      isSameOriginUpgrade(
        req({
          origin: 'https://voice.example.com',
          host: '127.0.0.1:3000',
          'x-forwarded-host': 'voice.example.com',
        }),
        { TRUST_PROXY: '0' }
      ),
      false
    );

    // 4. Unknown cross-site origin always rejected
    assert.equal(
      isSameOriginUpgrade(
        req({ origin: 'https://evil.example', host: 'localhost:3000' }),
        { APP_URL: 'https://voice.example.com', TRUST_PROXY: '1' }
      ),
      false
    );
  });

  it('bridges browser WebSocket <-> upstream Gemini Live over loopback', async () => {
    const upstreamSockets: MockUpstreamWebSocket[] = [];
    const manager = new GeminiLiveVoiceManager({
      getGeminiApiKey: () => 'AIzaSyTestKeyForUnitTestsOnly0000000',
      getClientIp: () => '127.0.0.1',
      systemInstruction: 'test-system',
      sanitizeOutput: (s) => s.replace(/SECRET_LEAK/g, '[REDACTED]'),
      screenUserText: (s) => ({ blocked: s.includes('JAILBREAK'), sanitizedText: s }),
      log: () => undefined,
      maskIp: (ip) => ip,
      upstreamFactory: () => {
        const mock = new MockUpstreamWebSocket();
        upstreamSockets.push(mock);
        setTimeout(() => {
          mock.emit('open');
          mock.emit('message', { data: JSON.stringify({ setupComplete: {} }) });
        }, 15);
        return mock;
      },
    });

    const server = http.createServer();
    manager.attachToServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');

    let clientWs: WebSocket | null = null;
    try {
      const issued = manager.issueTicket('127.0.0.1', 'Zephyr');
      assert.equal(issued.ok, true);
      if (!issued.ok) return;

      const ws = new WebSocket(
        `ws://127.0.0.1:${addr.port}${LIVE_WS_PATH}`,
        [LIVE_WS_SUBPROTOCOL, `ticket.${issued.ticket}`]
      );
      clientWs = ws;
      ws.binaryType = 'arraybuffer';

      const receivedJson: Array<Record<string, unknown>> = [];
      const receivedBinary: Buffer[] = [];

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('bridge test timed out')), 4000);
        ws.addEventListener('error', () => {
          clearTimeout(timeout);
          reject(new Error('WebSocket client error'));
        });
        ws.addEventListener('message', (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            receivedBinary.push(Buffer.from(ev.data));
            if (receivedBinary.length === 1) {
              clearTimeout(timeout);
              resolve();
            }
            return;
          }
          if (typeof ev.data === 'string') {
            const parsed = JSON.parse(ev.data) as Record<string, unknown>;
            receivedJson.push(parsed);
            if (parsed.type === 'ready') {
              const upstream = upstreamSockets[0];
              const origSend = upstream.send.bind(upstream);
              upstream.send = (payload: string) => {
                origSend(payload);
                // Once the proxy forwards the client's 16kHz PCM frame, reply with transcript + 24kHz PCM
                if (upstream.sent.length === 2) {
                  upstream.emit('message', {
                    data: Buffer.from(
                      JSON.stringify({
                        serverContent: {
                          outputTranscription: { text: 'Hello SECRET_LEAK', finished: true },
                          modelTurn: {
                            parts: [
                              {
                                inlineData: {
                                  mimeType: 'audio/pcm;rate=24000',
                                  data: Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]).toString('base64'),
                                },
                              },
                            ],
                          },
                        },
                      }),
                      'utf-8'
                    ),
                  });
                }
              };
              ws.send(new Uint8Array([0x10, 0x00, 0x20, 0x00]));
            }
          }
        });
      });

      assert.equal(ws.protocol, LIVE_WS_SUBPROTOCOL);
      assert.equal(upstreamSockets.length, 1);
      // Setup was sent first, followed by client realtimeInput audio
      const setupSent = JSON.parse(upstreamSockets[0].sent[0]) as { setup?: { model?: string } };
      assert.equal(setupSent.setup?.model, `models/${DEFAULT_GEMINI_LIVE_MODEL}`);
      const audioSent = JSON.parse(upstreamSockets[0].sent[1]) as {
        realtimeInput?: { audio?: { mimeType?: string; data?: string } };
      };
      assert.equal(audioSent.realtimeInput?.audio?.mimeType, 'audio/pcm;rate=16000');
      assert.equal(
        audioSent.realtimeInput?.audio?.data,
        Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64')
      );

      const transcriptMsg = receivedJson.find((m) => m.type === 'outputTranscript');
      assert.ok(transcriptMsg);
      assert.equal(transcriptMsg.text, 'Hello [REDACTED]');
      assert.deepEqual(receivedBinary[0], Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]));
    } finally {
      try {
        clientWs?.close();
      } catch {
        // ignore
      }
      manager.closeAllSessions('test_done');
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects cross-origin WebSocket upgrades with 403 and accepts APP_URL reverse-proxied Origin with 101 (Issue #138)', async () => {
    const prevAppUrl = process.env.APP_URL;
    process.env.APP_URL = 'https://ais-dev-e2etest.run.app';

    const manager = new GeminiLiveVoiceManager({
      getGeminiApiKey: () => 'AIzaSyTestKeyForUnitTestsOnly0000000',
      getClientIp: () => '127.0.0.1',
      systemInstruction: 'test-system',
      sanitizeOutput: (s) => s,
      screenUserText: (s) => ({ blocked: false, sanitizedText: s }),
      log: () => undefined,
      maskIp: (ip) => ip,
      upstreamFactory: () => {
        const mock = new MockUpstreamWebSocket();
        setTimeout(() => {
          mock.emit('open');
          mock.emit('message', { data: JSON.stringify({ setupComplete: {} }) });
        }, 10);
        return mock;
      },
    });

    const server = http.createServer();
    manager.attachToServer(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');

    const rawUpgrade = (origin: string, ticket: string): Promise<string> =>
      new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port: addr.port,
          path: LIVE_WS_PATH,
          method: 'GET',
          headers: {
            Host: `127.0.0.1:${addr.port}`,
            Origin: origin,
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
            'Sec-WebSocket-Protocol': `${LIVE_WS_SUBPROTOCOL}, ticket.${ticket}`,
          },
        });
        req.once('upgrade', (res, socket) => {
          const status = `${res.statusCode ?? 0}`;
          socket.destroy();
          resolve(status);
        });
        req.once('response', (res) => {
          let body = '';
          res.on('data', (chunk) => {
            body += String(chunk);
          });
          res.on('end', () => {
            resolve(`${res.statusCode ?? 0}:${body}`);
          });
        });
        req.once('error', reject);
        req.end();
      });

    try {
      const evilTicket = manager.issueTicket('127.0.0.1', 'Kore');
      assert.equal(evilTicket.ok, true);
      if (!evilTicket.ok) return;
      const evilResult = await rawUpgrade('https://evil.example', evilTicket.ticket);
      assert.ok(evilResult.startsWith('403:'), `Expected 403 for evil origin, got ${evilResult}`);

      const proxiedTicket = manager.issueTicket('127.0.0.1', 'Kore');
      assert.equal(proxiedTicket.ok, true);
      if (!proxiedTicket.ok) return;
      const proxiedResult = await rawUpgrade('https://ais-dev-e2etest.run.app', proxiedTicket.ticket);
      assert.equal(proxiedResult, '101');
    } finally {
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
      manager.closeAllSessions('test_done');
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Browser PCM16 audio resampling helpers', () => {
  it('downsamples 48kHz Float32 audio to 16kHz Int16 PCM accurately', () => {
    const input = new Float32Array(480); // 10ms @ 48kHz
    input.fill(0.5);
    const out = downsampleFloat32ToInt16Pcm(input, 48000, 16000);
    assert.equal(out.length, 160); // 10ms @ 16kHz
    assert.ok(Math.abs(out[0] - 16384) <= 1);
  });

  it('decodes little-endian Int16 PCM bytes back into Float32 samples and computes RMS', () => {
    const int16 = new Int16Array([0, 16384, -16384, 32767]);
    const float32 = int16PcmBytesToFloat32(int16.buffer);
    assert.equal(float32.length, 4);
    assert.equal(float32[0], 0);
    assert.ok(Math.abs(float32[1] - 0.5) < 0.001);
    assert.ok(Math.abs(float32[2] + 0.5) < 0.001);
    assert.ok(computeNormalizedRms(float32) > 0.5);
  });
});
