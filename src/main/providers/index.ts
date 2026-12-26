import type { ProviderId, Settings } from '../../shared/types.ts';
import { AnthropicConversation, listAnthropic } from './anthropic.ts';
import { ChatConversation } from './chat.ts';
import { listOpenAI, OpenAIConversation } from './openai.ts';
import type { Conversation, ConversationSetup } from './types.ts';

const addresses: Partial<Record<ProviderId, string>> = {
  google: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  openrouter: 'https://openrouter.ai/api/v1',
};

/** Used until the person picks something else. A local server has no sensible default. */
export const defaultModels: Partial<Record<ProviderId, string>> = {
  anthropic: 'claude-opus-5-6',
  openai: 'gpt-6.1-terra',
  google: 'gemini-flash-latest',
  openrouter: 'anthropic/claude-opus-5.6',
};

export const modelFor = (s: Settings) => s.models[s.provider] || defaultModels[s.provider] || '';
export const needsKey = (p: ProviderId) => p !== 'local';
const addressFor = (s: Settings) => (s.provider === 'local' ? s.localUrl : addresses[s.provider]);

export function converse(s: Settings, apiKey: string, rest: Pick<ConversationSetup, 'system' | 'tools'>): Conversation {
  const setup: ConversationSetup = { ...rest, apiKey, model: modelFor(s), effort: s.speed === 'fast' ? 'low' : 'medium', baseURL: addressFor(s) };
  if (s.provider === 'anthropic') return new AnthropicConversation(setup);
  if (s.provider === 'openai') return new OpenAIConversation(setup);
  return new ChatConversation(setup);
}

const NOT_FOR_THIS = /embed|tts|whisper|audio|realtime|image|dall-e|moderation|transcribe|search|sora|imagen|veo|aqa|guard|instruct|babbage|davinci/i;

export async function listModels(s: Settings, apiKey: string): Promise<string[]> {
  if (s.provider === 'anthropic') return listAnthropic(apiKey);
  const ids = await listOpenAI(apiKey, addressFor(s) ?? 'https://api.openai.com/v1');
  return ids.filter((id) => !NOT_FOR_THIS.test(id)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
}

/** Turns a provider's error into something a person can act on. */
export function explain(error: unknown): string {
  const e = error as { status?: number; message?: string; code?: string; name?: string };
  if (e.status === 401 || e.status === 403) return 'The AI did not accept your key. Check it in Settings.';
  if (e.status === 404) return 'That AI model was not found. Pick another one in Settings.';
  if (e.status === 402 || /credit|quota|billing/i.test(e.message ?? '')) return 'Your AI account is out of credit.';
  if (e.status === 429) return 'The AI is getting too many requests from your account. Try again in a minute.';
  if (e.status && e.status >= 500) return 'The AI service has a problem right now. Try again in a moment.';
  if (/ECONNREFUSED|ENOTFOUND|fetch failed|connection error|timed? ?out/i.test(`${e.code} ${e.message}`)) return 'Swoop could not reach the AI. Check your internet connection or the server address.';
  return e.message ? `Something went wrong: ${e.message.slice(0, 200)}` : 'Something went wrong.';
}
