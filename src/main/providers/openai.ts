import OpenAI from 'openai';
import type { Conversation, ConversationSetup, Part, ToolCall, ToolResult, TurnEnd, TurnOptions } from './types.ts';
import { TurnCut } from './types.ts';

type Item = OpenAI.Responses.ResponseInputItem;

const part = (p: Part) =>
  p.type === 'text'
    ? ({ type: 'input_text', text: p.text } as const)
    : ({ type: 'input_image', image_url: `data:image/jpeg;base64,${p.jpeg}`, detail: 'high' } as const);

export const parse = (json: string): unknown => {
  try {
    return JSON.parse(json || '{}');
  } catch {
    return json; // Fails validation later, and the model is told.
  }
};

/** OpenAI itself, through the Responses API. */
export class OpenAIConversation implements Conversation {
  private readonly client: OpenAI;
  private readonly setup: ConversationSetup;
  private readonly input: Item[] = [];

  constructor(setup: ConversationSetup) {
    this.setup = setup;
    this.client = new OpenAI({ apiKey: setup.apiKey, baseURL: setup.baseURL ?? 'https://api.openai.com/v1', maxRetries: 2, timeout: 120_000 });
  }

  user(parts: Part[]) {
    this.input.push({ role: 'user', content: parts.map(part) });
  }

  results(results: ToolResult[], then: Part[]) {
    results.forEach((r, i) => {
      const text = r.error ? `Failed: ${r.text}` : r.text;
      this.input.push({
        type: 'function_call_output',
        call_id: r.id,
        output: i === results.length - 1 ? [{ type: 'input_text', text }, ...then.map(part)] : text,
      });
    });
  }

  async turn({ signal, onText, onCall }: TurnOptions): Promise<TurnEnd> {
    const { model, system, tools, effort } = this.setup;
    const thinks = /^(gpt-[5-9]|o\d)/.test(model) && !/chat/.test(model);
    const stream = await this.client.responses.create(
      {
        model,
        instructions: system,
        input: this.input,
        tools: tools.map((t) => ({ type: 'function' as const, name: t.name, description: t.description, parameters: t.schema as unknown as Record<string, unknown>, strict: false })),
        parallel_tool_calls: true,
        store: false,
        stream: true,
        ...(thinks && { reasoning: { effort }, include: ['reasoning.encrypted_content' as const] }),
      },
      { signal },
    );
    let text = '';
    const calls: ToolCall[] = [];
    for await (const event of stream) {
      if (event.type === 'response.output_text.delta') {
        text += event.delta;
        onText(event.delta);
      } else if (event.type === 'response.output_item.done' && event.item.type === 'function_call') {
        const call = { id: event.item.call_id, name: event.item.name, input: parse(event.item.arguments) };
        calls.push(call);
        onCall(call);
      } else if (event.type === 'response.completed') {
        this.input.push(...(event.response.output as Item[]));
        return { text, calls, stop: calls.length > 0 ? 'calls' : 'done' };
      } else if (event.type === 'response.incomplete') {
        if (calls.length > 0) throw new TurnCut('the reply stopped early');
        return { text, calls, stop: event.response.incomplete_details?.reason === 'content_filter' ? 'refused' : 'cut' };
      } else if (event.type === 'response.failed') {
        throw new Error(event.response.error?.message ?? 'OpenAI could not finish the reply.');
      } else if (event.type === 'error') {
        throw new Error(event.message);
      }
    }
    throw new TurnCut('the connection dropped');
  }
}

export async function listOpenAI(apiKey: string, baseURL?: string): Promise<string[]> {
  const client = new OpenAI({ apiKey: apiKey || 'none', baseURL, timeout: 15_000, maxRetries: 1 });
  const ids: string[] = [];
  for await (const m of client.models.list()) ids.push(m.id.replace(/^models\//, ''));
  return ids;
}
