import type { Tool } from '../agent/tools.ts';

export type Part = { type: 'text'; text: string } | { type: 'image'; jpeg: string };
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}
export interface ToolResult {
  id: string;
  text: string;
  error?: boolean;
}
export interface TurnOptions {
  signal: AbortSignal;
  onText(delta: string): void;
  /** Fires the moment a call is fully written, while the model may still be writing the next. */
  onCall(call: ToolCall): void;
}
export interface TurnEnd {
  text: string;
  calls: ToolCall[];
  stop: 'done' | 'calls' | 'refused' | 'cut';
}

/**
 * One conversation with a model. The history only ever grows: a turn that is
 * cut short is never added, and nothing already sent is edited. Current Claude
 * models check this, and every provider caches better for it.
 */
export interface Conversation {
  user(parts: Part[]): void;
  /** Results for the last turn's calls, then what the screen shows now. */
  results(results: ToolResult[], then: Part[]): void;
  turn(options: TurnOptions): Promise<TurnEnd>;
}

export interface ConversationSetup {
  system: string;
  tools: Tool[];
  model: string;
  effort: 'low' | 'medium';
  apiKey: string;
  baseURL?: string;
}

/** The turn broke off after some calls had already been handed out. */
export class TurnCut extends Error {}
