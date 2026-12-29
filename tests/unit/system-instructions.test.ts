import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_POLICY_SENTINEL } from '../../promptGuard.js';
import {
  BOT_SYSTEM_INSTRUCTION,
  LIVE_SYSTEM_INSTRUCTION,
  STT_SYSTEM_INSTRUCTION,
} from '../../server/systemInstructions.ts';

describe('System instructions separation & anti-hallucination boundaries (Issue #141)', () => {
  it('separates LIVE_SYSTEM_INSTRUCTION from BOT_SYSTEM_INSTRUCTION with accurate architecture and anti-hallucination rules', () => {
    assert.notEqual(LIVE_SYSTEM_INSTRUCTION, BOT_SYSTEM_INSTRUCTION);
    assert.ok(LIVE_SYSTEM_INSTRUCTION.includes(SYSTEM_POLICY_SENTINEL));
    assert.ok(LIVE_SYSTEM_INSTRUCTION.includes('Gemini Live API'));
    assert.ok(LIVE_SYSTEM_INSTRUCTION.includes('不經過 Python、Edge-TTS 或 ffmpeg'));
    assert.ok(LIVE_SYSTEM_INSTRUCTION.includes('即時語音模式無法直接讀檔'));
    assert.ok(LIVE_SYSTEM_INSTRUCTION.includes('禁止幻覺'));
  });

  it('keeps BOT_SYSTEM_INSTRUCTION and STT_SYSTEM_INSTRUCTION security invariants intact', () => {
    assert.ok(BOT_SYSTEM_INSTRUCTION.includes(SYSTEM_POLICY_SENTINEL));
    assert.ok(BOT_SYSTEM_INSTRUCTION.includes('<user_message>'));
    assert.ok(STT_SYSTEM_INSTRUCTION.includes('verbatim Speech-to-Text'));
  });
});
