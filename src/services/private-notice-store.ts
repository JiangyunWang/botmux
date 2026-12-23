/**
 * /private 失败提示的持久意图：消息 id → 首次记录时间（毫秒）。
 * 开跑前写入，答案发完或失败提示确认投递后删除；daemon 重启时续投；超过 TTL 视为终态。只存消息 id，不存问题或答案。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.js';
import { atomicWriteFileSync } from '../utils/atomic-write.js';

function storePath(larkAppId: string): string {
  return join(config.session.dataDir, `private-failure-notices-${larkAppId}.json`);
}

/** 只有文件不存在算空；读不了或格式坏时抛错，绝不拿空快照覆盖掉已有的待投意图。 */
export function readPrivateNoticeIntents(larkAppId: string): Record<string, number> {
  let text: string;
  try {
    text = readFileSync(storePath(larkAppId), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('private notice journal is malformed');
  for (const [id, at] of Object.entries(raw)) {
    if (!/^om_\w+$/.test(id) || typeof at !== 'number' || !Number.isFinite(at)) {
      throw new Error('private notice journal is malformed');
    }
  }
  return raw as Record<string, number>;
}

/** at=undefined 删除；已有记录时保留最早时间。 */
export function setPrivateNoticeIntent(larkAppId: string, messageId: string, at: number | undefined): void {
  const intents = readPrivateNoticeIntents(larkAppId);
  if (at === undefined) delete intents[messageId];
  else intents[messageId] ??= at;
  // 每个 bot 只有自己的 daemon 写自己的文件，进程内同步读改写不会交错。
  atomicWriteFileSync(storePath(larkAppId), JSON.stringify(intents), { durable: true });
}
