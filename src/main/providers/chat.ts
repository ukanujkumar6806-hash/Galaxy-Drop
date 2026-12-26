import OpenAI from 'openai';
import { parse } from './openai.ts';
import type { Conversation, ConversationSetup, Part, ToolCall, ToolResult, TurnEnd, TurnOptions } from './types.ts';
import { TurnCut } from './types.ts';

type Message = OpenAI.Chat.ChatCompletionMessageParam;
type StreamedCall = { id: string; type: 'function'; function: { name: string; arguments: string }; [extra: string]: unknown };

const part = (p: Part) =>
  p.type === 'text' ? ({ type: 'text', text: p.text } as const) : ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${p.jpeg}` } } as const);

/** Gemini, OpenRouter, Ollama, LM Studio and anything else that speaks Chat Completions. */
export class ChatConversation implements Conversation {
  private readonly client: OpenAI;
  private readonly setup: ConversationSetup;
  private readonly messages: Message[];

  constructor(setup: ConversationSetup) {
    this.setup = setup;
    this.client = new OpenAI({ apiKey: setup.apiKey || 'none', baseURL: setup.baseURL, maxRetries: 2, timeout: 180_000 });
    this.messages = [{ role: 'system', content: setup.system }];
  }

  user(parts: Part[]) {
    this.messages.push({ role: 'user', content: parts.map(part) });
  }

  results(results: ToolResult[], then: Part[]) {
    for (const r of results) this.messages.push({ role: 'tool', tool_call_id: r.id, content: r.error ? `Failed: ${r.text}` : r.text });
    // Tool messages can only hold text here, so the picture follows as the next message.
    if (then.length > 0) this.user(then);
  }

  async turn({ signal, onText, onCall }: TurnOptions): Promise<TurnEnd> {
    const { model, tools } = this.setup;
    const stream = await this.client.chat.completions.create(
      {
        model,
        messages: this.messages,
        stream: true,
        tools: tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.schema as unknown as Record<string, unknown> } })),
      },
      { signal },
    );
    let text = '';
    const open = new Map<number, StreamedCall>();
    const calls: ToolCall[] = [];
    const finish = (index: number) => {
      const c = open.get(index);
      if (!c || calls.some((done) => done.id === c.id)) return;
      const call = { id: c.id, name: c.function.name, input: parse(c.function.arguments) };
      calls.push(call);
      onCall(call);
    };
    let reason: string | null = null;
    for await (const chunk of stream) {
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.delta?.content) {
        text += choice.delta.content;
        onText(choice.delta.content);
      }
      for (const [k, d] of (choice.delta?.tool_calls ?? []).entries()) {
        const index = d.index ?? k;
        let c = open.get(index);
        // Some servers reuse index 0 for every call and only change the id.
        if (c && d.id && d.id !== c.id && d.function?.name) {
          finish(index);
          open.set(open.size + 1000, c);
          c = undefined;
        }
        if (!c) {
          for (const earlier of open.keys()) finish(earlier);
          const { index: _, function: f, ...rest } = d;
          // Keep fields we don't know: Gemini needs its thought signature back.
          c = { ...rest, id: d.id || `call_${Date.now()}_${open.size}`, type: 'function', function: { name: f?.name ?? '', arguments: f?.arguments ?? '' } };
          open.set(index, c);
          continue;
        }
        const { index: _, function: f, id: __, type: ___, ...extra } = d;
        Object.assign(c, extra);
        if (f?.arguments) c.function.arguments += f.arguments;
      }
      if (choice.finish_reason) reason = choice.finish_reason;
    }
    if (!reason) throw new TurnCut('the connection dropped');
    if (reason === 'length' && open.size > 0) throw new TurnCut('the reply stopped early');
    if (reason === 'content_filter') return { text: '', calls: [], stop: 'refused' };
    for (const index of open.keys()) finish(index);
    const written = calls.map((call) => [...open.values()].find((c) => c.id === call.id)!);
    this.messages.push({ role: 'assistant', content: text || null, ...(written.length > 0 && { tool_calls: written }) });
    if (calls.length > 0) return { text, calls, stop: 'calls' };
    return { text, calls, stop: reason === 'length' ? 'cut' : 'done' };
  }
}
