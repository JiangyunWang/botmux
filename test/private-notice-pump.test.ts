/**
 * /private 失败提示定时泵：真实持久意图文件 + 假时钟。daemon 一直在跑、飞书恢复后，
 * 泵在下一个周期补发提示并清掉意图；超过 24 小时的意图作为终态丢弃。
 * Run: bunx vitest run test/private-notice-pump.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
const replyMessage = vi.fn();

vi.mock('@larksuiteoapi/node-sdk', () => {
  class FakeClient { constructor(public opts: Record<string, unknown>) {} }
  return { Client: FakeClient };
});
vi.mock('../src/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config.js')>();
  return { ...actual, config: { ...actual.config, session: { ...actual.config.session, get dataDir() { return dir; } } } };
});
vi.mock('../src/im/lark/client.js', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, replyMessage: (...args: any[]) => replyMessage(...args) };
});

import { registerBot, __testOnly_resetBotRegistry } from '../src/bot-registry.js';
import { startPrivateNoticePump, privateFailureNoticeUuid, resumePrivateFailureNotices, runPrivateTurnWithNotice } from '../src/im/lark/event-dispatcher.js';
import { readPrivateNoticeIntents, setPrivateNoticeIntent } from '../src/services/private-notice-store.js';

const APP = 'pump_app';

describe('private failure notice pump', () => {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'private-pump-'));
    __testOnly_resetBotRegistry();
    registerBot({ larkAppId: APP, larkAppSecret: 's', cliId: 'claude-code', allowedUsers: ['ou_owner'] });
    replyMessage.mockReset();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps retrying while the daemon runs and clears the intent once delivery is confirmed', async () => {
    setPrivateNoticeIntent(APP, 'om_pending', Date.now());
    replyMessage.mockRejectedValueOnce(new Error('lark down')).mockResolvedValue('om_notice');
    const stop = startPrivateNoticePump(APP, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(replyMessage).toHaveBeenCalledTimes(1);
    expect(readPrivateNoticeIntents(APP)).toHaveProperty('om_pending');
    await vi.advanceTimersByTimeAsync(1000);
    expect(replyMessage).toHaveBeenCalledTimes(2);
    expect(replyMessage.mock.calls[1][5]).toBe(privateFailureNoticeUuid('om_pending'));
    expect(readPrivateNoticeIntents(APP)).toEqual({});
    await vi.advanceTimersByTimeAsync(3000);
    expect(replyMessage).toHaveBeenCalledTimes(2);
    stop();
  });

  it('drops an intent older than 24h as terminal without sending', async () => {
    setPrivateNoticeIntent(APP, 'om_old', Date.now() - 25 * 60 * 60 * 1000);
    const stop = startPrivateNoticePump(APP, 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(replyMessage).not.toHaveBeenCalled();
    expect(readPrivateNoticeIntents(APP)).toEqual({});
    stop();
  });

  it('records the intent before running, stays silent while running, and clears it on success', async () => {
    let finish!: () => void;
    const turn = runPrivateTurnWithNotice(APP, 'om_running', () => new Promise<void>(r => { finish = r; }));
    // 此刻崩溃也有据可查：意图已经在盘上。
    expect(readPrivateNoticeIntents(APP)).toHaveProperty('om_running');
    await vi.advanceTimersByTimeAsync(0);
    await resumePrivateFailureNotices(APP, []);
    expect(replyMessage).not.toHaveBeenCalled();
    finish();
    await turn;
    expect(readPrivateNoticeIntents(APP)).toEqual({});
    expect(replyMessage).not.toHaveBeenCalled();
  });

  it('does not resend a notice that was settled while an earlier one was being sent', async () => {
    setPrivateNoticeIntent(APP, 'om_first', Date.now());
    setPrivateNoticeIntent(APP, 'om_second', Date.now());
    replyMessage.mockImplementation(async (_app: string, id: string) => {
      if (id === 'om_first') setPrivateNoticeIntent(APP, 'om_second', undefined);
      return 'om_notice';
    });
    await resumePrivateFailureNotices(APP, []);
    expect(replyMessage.mock.calls.map(c => c[1])).toEqual(['om_first']);
    expect(readPrivateNoticeIntents(APP)).toEqual({});
  });
});
