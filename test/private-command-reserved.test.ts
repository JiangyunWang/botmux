/**
 * /private 由 dispatcher 在常规路由前消费，必须登记为内置命令，插件不能再认领同名命令。
 * Run: bunx vitest run test/private-command-reserved.test.ts
 */
import { describe, it, expect } from 'vitest';
import { isBuiltinSlashCommandName } from '../src/core/command-schema.js';

describe('/private is a reserved built-in slash command', () => {
  it('is reported as built-in (case-insensitive) so plugin commands cannot claim it', () => {
    expect(isBuiltinSlashCommandName('/private')).toBe(true);
    expect(isBuiltinSlashCommandName('/PRIVATE')).toBe(true);
  });
});
