import Anthropic from '@anthropic-ai/sdk';
import type { Conversation, ConversationSetup, Part, ToolResult, TurnEnd, TurnOptions } from './types.ts';
import { TurnCut } from './types.ts';

type Block = Anthropic.Beta.Messages.BetaContentBlockParam;
type Message = Anthropic.Beta.Messages.BetaMessageParam;

/** Version 5 and later, plus the 4.6 to 4.8 models, think adaptively and take an effort level. */
const isCurrent = (model: string) => /^claude-(?:opus|sonnet|haiku|fable|mythos)-(?:[5-9]|4-[678])(?:-|$)/.test(model);
/** Haiku has no server-side fallback, and older models never decline this way. */
const hasFallback = (model: string) => /^claude-(?:opus|sonnet|fable|mythos)-[5-9](?:-|$)/.test(model);

const block = (p: Part) =>
  p.type === 'text'
    ? ({ type: 'text', text: p.text } as const)
    : ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: p.jpeg } } as const);

export class AnthropicConversation implements Conversation {
  private readonly client: Anthropic;
  private readonly setup: ConversationSetup;
  private readonly messages: Message[] = [];

  constructor(setup: ConversationSetup) {
    this.setup = setup;
    this.client = new Anthropic({ apiKey: setup.apiKey, authToken: null, baseURL: setup.baseURL, maxRetries: 2, timeout: 120_000 });
  }

  user(parts: Part[]) {
    this.messages.push({ role: 'user', content: parts.map(block) });
  }

  results(results: ToolResult[], then: Part[]) {
    // The screenshot goes inside the last result, so the server can clear old
    // ones by itself when a conversation grows long.
    this.messages.push({
      role: 'user',
      content: results.map((r, i) => ({
        type: 'tool_result' as const,
        tool_use_id: r.id,
        is_error: r.error ?? false,
        content: [{ type: 'text' as const, text: r.text }, ...(i === results.length - 1 ? then.map(block) : [])],
      })),
    });
  }

  async turn({ signal, onText, onCall }: TurnOptions): Promise<TurnEnd> {
    const { model, system, tools, effort } = this.setup;
    const betas = ['context-management-2025-06-27'];
    if (hasFallback(model)) betas.push('server-side-fallback-2026-07-01');
    const stream = this.client.beta.messages.stream(
      {
        model,
        max_tokens: 32_000,
        betas,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        cache_control: { type: 'ephemeral' },
        // Inputs are small, and each call runs as soon as it is complete, so the
        // API's own buffering and validation is worth more than earlier fragments.
        tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
        messages: this.messages,
        context_management: {
          edits: [
            {
              type: 'clear_tool_uses_20250919',
              trigger: { type: 'input_tokens', value: 150_000 },
              keep: { type: 'tool_uses', value: 15 },
              clear_at_least: { type: 'input_tokens', value: 50_000 },
            },
          ],
        },
        ...(isCurrent(model) && { thinking: { type: 'adaptive' as const }, output_config: { effort } }),
        ...(hasFallback(model) && { fallbacks: 'default' as const }),
      },
      { signal },
    );

    let handedOut = 0;
    let text = '';
    for await (const event of stream) {
      if (event.type === 'content_block_start' && (event.content_block.type as string) === 'fallback') {
        // Another model takes over from here and does not know the earlier
        // calls ran. If any did, start the turn again from the current screen.
        if (handedOut > 0) {
          stream.abort();
          throw new TurnCut('switched models part way');
        }
        text = '';
      } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        text += event.delta.text;
        onText(event.delta.text);
      } else if (event.type === 'content_block_stop') {
        const done = stream.currentMessage?.content[event.index];
        if (done?.type === 'tool_use') {
          handedOut++;
          onCall({ id: done.id, name: done.name, input: done.input });
        }
      }
    }
    const message = await stream.finalMessage();
    if (message.stop_reason === 'refusal') return { text: '', calls: [], stop: 'refused' };

    const content = forHistory(message.content as unknown as Block[]);
    const calls = content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : []));
    if (calls.length > 0 && message.stop_reason !== 'tool_use') {
      throw new TurnCut(`the reply stopped early (${message.stop_reason})`);
    }
    if (content.length > 0) this.messages.push({ role: 'assistant', content });
    if (calls.length > 0) return { text, calls, stop: 'calls' };
    return { text, calls, stop: message.stop_reason === 'max_tokens' ? 'cut' : 'done' };
  }
}

/** After a switch to a fallback model, what the first model left unfinished must not be sent back. */
export function forHistory(content: Block[]): Block[] {
  const last = content.findLastIndex((b) => (b.type as string) === 'fallback');
  return content.filter((b, i) => i >= last || b.type === 'text' || (b.type as string) === 'fallback');
}

export async function listAnthropic(apiKey: string, baseURL?: string): Promise<string[]> {
  const client = new Anthropic({ apiKey, authToken: null, baseURL, timeout: 15_000, maxRetries: 1 });
  const ids: string[] = [];
  for await (const m of client.models.list()) ids.push(m.id);
  return ids;
}
