// Shapes shared by the main process and the windows.

export type ProviderId = 'anthropic' | 'openai' | 'google' | 'openrouter' | 'local';

export interface Settings {
  provider: ProviderId;
  /** The chosen model for each provider. */
  models: Partial<Record<ProviderId, string>>;
  /** Address of a local or self-hosted server that speaks the OpenAI API. */
  localUrl: string;
  speed: 'fast' | 'careful';
  /** 'risky' asks before sending, paying, deleting and so on. 'every' asks before each action. */
  ask: 'risky' | 'every';
  shortcut: string;
  startWithWindows: boolean;
  /** Off: Swoop's own windows stay out of screenshots, recordings and screen sharing. */
  visibleInRecordings: boolean;
  microphone: string;
}

export const defaults: Settings = {
  provider: 'anthropic',
  models: {},
  localUrl: 'http://localhost:11434/v1',
  speed: 'fast',
  ask: 'risky',
  shortcut: 'Control+Shift+Space',
  startWithWindows: false,
  visibleInRecordings: false,
  microphone: '',
};

export type Phase = 'idle' | 'working' | 'paused' | 'approval';

export interface BarState {
  phase: Phase;
  /** What is happening now, or the answer once idle. */
  text: string;
  tone: 'plain' | 'answer' | 'error';
  /** The person's current request. */
  task: string;
  mic: 'off' | 'missing' | 'loading' | 'on' | 'hearing';
  /** Words heard so far, before the sentence is over. */
  heard: string;
  ready: boolean;
  shortcut: string;
}

export interface Shape {
  kind: 'circle' | 'box' | 'arrow' | 'label' | 'pointer';
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
}

/** Everything sent to an overlay window. Numbers are in that window's own pixels. */
export type OverlayMessage =
  | { type: 'pointer'; x: number; y: number; effect: 'move' | 'press' | 'type' | 'scroll' }
  | { type: 'shapes'; shapes: Shape[] }
  | { type: 'caption'; text: string }
  | { type: 'clear' };

export interface VoiceStatus {
  installed: boolean;
  downloading: number | null;
  error?: string;
}
