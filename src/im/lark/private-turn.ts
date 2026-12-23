import { createHash, randomUUID } from 'node:crypto';
import { logger } from '../../utils/logger.js';
import type { TriggerRequest, TriggerResponse } from '../../services/trigger-types.js';

export interface PrivateTurnInput {
  larkAppId: string;
  chatId: string;
  messageId: string;
  senderOpenId: string;
  senderUnionId?: string;
  question: string;
}

type PrivateTurnNotice = 'usage' | 'denied' | 'started' | 'failed' | 'timeout';

interface PrivateTurnDeps {
  authorize: (input: PrivateTurnInput) => Promise<boolean>;
  assertTopicRoute: () => void;
  openTopic: (post: string, uuid: string, beforeWrite: () => void) => Promise<string>;
  replyInTopic: (root: string, post: string, beforeWrite: () => void) => Promise<unknown>;
  run: (request: TriggerRequest) => Promise<TriggerResponse>;
  close: (virtualChatId: string) => Promise<unknown>;
  notice: (kind: PrivateTurnNotice) => string;
}

export function parsePrivateTurnQuestion(text: string): string | undefined {
  const match = /^\/private(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match ? (match[1]?.trim() ?? '') : undefined;
}

function topicPost(text: string, mention?: string): string {
  return JSON.stringify({ zh_cn: { content: [[
    ...(mention ? [{ tag: 'at', user_id: mention }] : []),
    { tag: 'text', text: mention ? ` ${text}` : text },
  ]] } });
}

// The model never sees a real chat target. A new topic is opened only in the
// configured destination; authorization is checked again on each wire write.
export async function runPrivateTurn(input: PrivateTurnInput, deps: PrivateTurnDeps): Promise<void> {
  const seed = !input.question ? 'usage' : await deps.authorize(input) ? 'started' : 'denied';
  const uuid = createHash('sha256').update(`private-topic:${input.messageId}`).digest('hex').slice(0, 32);
  const root = await deps.openTopic(topicPost(deps.notice(seed), input.senderOpenId), uuid, deps.assertTopicRoute);
  if (seed !== 'started') return;
  const send = (text: string) => deps.replyInTopic(root, topicPost(text), deps.assertTopicRoute);

  const virtualChatId = `http_wait_${randomUUID()}`;
  let result: TriggerResponse | undefined;
  try {
    result = await deps.run({
      source: { type: 'headless' },
      target: { kind: 'turn', chatId: virtualChatId },
      envelope: { format: 'json', sourceName: 'Private reply', trusted: false, payload: { question: input.question } },
      instruction: 'Answer the question in the request envelope payload. Deliver the answer as your final assistant output only; do not send or publish it to any IM channel.',
      presentation: { thinking: 'hidden', topicMessage: null },
      options: { waitForFinalOutput: true, timeoutMs: 10 * 60_000 },
    });
  } catch {
    // Runtime errors may contain the prompt. Do not expose them in notifications.
  } finally {
    // 清理失败不能丢掉已经产出的答案。
    await deps.close(virtualChatId).catch(() => logger.warn('[private-turn] virtual session cleanup failed'));
  }
  const output = result?.ok ? result.output?.content?.trim() : undefined;
  if (!output) {
    await send(deps.notice(result?.errorCode === 'wait_timeout' ? 'timeout' : 'failed'));
    return;
  }

  // Leave room for JSON escaping and the card envelope; do not split surrogate pairs.
  let chunk = '';
  let length = 0;
  for (const char of output) {
    if (length === 4_000) {
      await send(chunk);
      chunk = '';
      length = 0;
    }
    chunk += char;
    length++;
  }
  if (chunk) await send(chunk);
}
