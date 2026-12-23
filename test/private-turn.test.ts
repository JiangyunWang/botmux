import { describe, expect, it, vi } from 'vitest';
import { isHttpVirtualSession } from '../src/core/types.js';
import { parsePrivateTurnQuestion, runPrivateTurn, type PrivateTurnInput } from '../src/im/lark/private-turn.js';
import type { TriggerRequest, TriggerResponse } from '../src/services/trigger-types.js';

const input: PrivateTurnInput = {
  larkAppId: 'cli_bot', chatId: 'oc_group', messageId: 'om_message',
  senderOpenId: 'ou_requester', question: 'Find the answer.',
};

function harness(result: TriggerResponse = { ok: true, output: { content: 'The answer.' } }) {
  return {
    authorize: vi.fn(async () => true),
    assertTopicRoute: vi.fn(() => {}),
    openTopic: vi.fn(async (_post: string, _uuid: string, beforeWrite: () => void) => {
      beforeWrite();
      return 'om_topic';
    }),
    replyInTopic: vi.fn(async (_root: string, _post: string, beforeWrite: () => void) => {
      beforeWrite();
    }),
    run: vi.fn(async (_req: TriggerRequest) => result),
    close: vi.fn(async (_virtualChatId: string) => {}),
    notice: (kind: string) => `notice:${kind}`,
  };
}

describe('private turn', () => {
  it('recognizes only a complete leading directive', () => {
    expect(parsePrivateTurnQuestion('/private')).toBe('');
    expect(parsePrivateTurnQuestion('/PRIVATE  first\nsecond')).toBe('first\nsecond');
    expect(parsePrivateTurnQuestion('/private-mode not a private turn')).toBeUndefined();
    expect(parsePrivateTurnQuestion('literal /private example')).toBeUndefined();
  });

  const nodes = (post: string) => JSON.parse(post).zh_cn.content[0];

  it('opens a topic with a structured @ of the requester and replies only under that root', async () => {
    const deps = harness();
    await runPrivateTurn(input, deps);
    await runPrivateTurn({ ...input, messageId: 'om_second' }, deps);
    const chats = deps.run.mock.calls.map(([request]) => request.target.chatId);
    expect(chats.every(isHttpVirtualSession)).toBe(true);
    expect(new Set(chats).size).toBe(2);
    expect(deps.run.mock.calls[0][0].envelope.payload).toEqual({ question: input.question });
    expect(deps.run.mock.calls[0][0].options?.allowChatMessages).not.toBe(true);
    expect(deps.close.mock.calls.flat()).toEqual(chats);
    expect(nodes(deps.openTopic.mock.calls[0][0])).toEqual([
      { tag: 'at', user_id: input.senderOpenId }, { tag: 'text', text: ' notice:started' },
    ]);
    expect(deps.openTopic.mock.calls[0][1]).not.toBe(deps.openTopic.mock.calls[1][1]);
    expect(deps.replyInTopic.mock.calls.map(([root, post]) => [root, nodes(post)])).toEqual([
      ['om_topic', [{ tag: 'text', text: 'The answer.' }]],
      ['om_topic', [{ tag: 'text', text: 'The answer.' }]],
    ]);
    expect(deps.assertTopicRoute).toHaveBeenCalledTimes(4);
  });

  it('does not run when route authorization or topic creation fails', async () => {
    const deps = harness();
    deps.assertTopicRoute.mockImplementationOnce(() => { throw new Error('route changed'); });
    await expect(runPrivateTurn(input, deps)).rejects.toThrow('route changed');
    deps.openTopic.mockRejectedValueOnce(new Error('topic unavailable'));
    await expect(runPrivateTurn(input, deps)).rejects.toThrow('topic unavailable');
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.replyInTopic).not.toHaveBeenCalled();
  });

  it('still delivers the answer when closing the virtual session fails', async () => {
    const deps = harness();
    deps.close.mockRejectedValueOnce(new Error('cleanup failed'));
    await runPrivateTurn(input, deps);
    expect(deps.replyInTopic.mock.calls.map(([, post]) => nodes(post))).toEqual([[{ tag: 'text', text: 'The answer.' }]]);
  });

  it('stops delivery when the configured route changes after opening the topic', async () => {
    const deps = harness({ ok: true, output: { content: 'x'.repeat(4_001) } });
    deps.assertTopicRoute.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('route changed'); });
    await expect(runPrivateTurn(input, deps)).rejects.toThrow('route changed');
    expect(deps.close).toHaveBeenCalledOnce();
    expect(deps.replyInTopic).toHaveBeenCalledOnce();
  });

  it('does not start an unauthorized or empty request', async () => {
    const deps = harness();
    deps.authorize.mockResolvedValue(false);
    await runPrivateTurn(input, deps);
    await runPrivateTurn({ ...input, question: '' }, deps);
    expect(deps.openTopic.mock.calls.map(([post]) => nodes(post)[1].text)).toEqual([' notice:denied', ' notice:usage']);
    expect(deps.run).not.toHaveBeenCalled();
  });

  it('cleans up and sends generic error notices to the same topic', async () => {
    const deps = harness({ ok: false, errorCode: 'wait_timeout', error: 'secret detail' });
    await runPrivateTurn(input, deps);
    deps.run.mockRejectedValueOnce(new Error('secret detail'));
    await runPrivateTurn(input, deps);
    expect(deps.close).toHaveBeenCalledTimes(2);
    expect(deps.replyInTopic.mock.calls.map(([root, post]) => [root, nodes(post)[0].text])).toEqual([
      ['om_topic', 'notice:timeout'], ['om_topic', 'notice:failed'],
    ]);
  });

  it('preserves long Unicode output and does not interpret model text as an @', async () => {
    const content = `${'a'.repeat(3_999)}😀😀<at user_id="all">all</at>`;
    const deps = harness({ ok: true, output: { content } });
    await runPrivateTurn(input, deps);
    expect(deps.replyInTopic.mock.calls.map(([, post]) => nodes(post))).toEqual([
      [{ tag: 'text', text: content.slice(0, 4_001) }],
      [{ tag: 'text', text: content.slice(4_001) }],
    ]);
  });
});
