/**
 * /private 失败提示持久意图：真实文件读写（临时 dataDir）。
 * Run: bunx vitest run test/private-notice-store.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
vi.mock('../src/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config.js')>();
  return { ...actual, config: { ...actual.config, session: { ...actual.config.session, get dataDir() { return dir; } } } };
});

import { readPrivateNoticeIntents, setPrivateNoticeIntent } from '../src/services/private-notice-store.js';

describe('private notice intent store', () => {
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'private-notice-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('persists, keeps the earliest time, and deletes on confirmation', () => {
    expect(readPrivateNoticeIntents('app')).toEqual({});
    setPrivateNoticeIntent('app', 'om_1', 100);
    setPrivateNoticeIntent('app', 'om_1', 200);
    expect(readPrivateNoticeIntents('app')).toEqual({ om_1: 100 });
    expect(readPrivateNoticeIntents('other')).toEqual({});
    setPrivateNoticeIntent('app', 'om_1', undefined);
    expect(readPrivateNoticeIntents('app')).toEqual({});
  });
});

describe('private notice intent store: unreadable journal', () => {
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'private-notice-bad-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('throws on a malformed journal and never overwrites it', async () => {
    const { writeFileSync, readFileSync } = await import('node:fs');
    const file = join(dir, 'private-failure-notices-app.json');
    writeFileSync(file, '{not json');
    expect(() => readPrivateNoticeIntents('app')).toThrow();
    expect(() => setPrivateNoticeIntent('app', 'om_new', 1)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{not json');
  });

  it('rejects entries with a bad key or non-finite timestamp', async () => {
    const { writeFileSync } = await import('node:fs');
    const file = join(dir, 'private-failure-notices-app.json');
    writeFileSync(file, JSON.stringify({ om_x: 'bad' }));
    expect(() => readPrivateNoticeIntents('app')).toThrow();
    writeFileSync(file, '{"om_x":1e999}'); // JSON.parse → Infinity
    expect(() => readPrivateNoticeIntents('app')).toThrow();
    writeFileSync(file, JSON.stringify({ nope: 1 }));
    expect(() => readPrivateNoticeIntents('app')).toThrow();
  });
});
