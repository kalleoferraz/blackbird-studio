import type { Credit, Currency, LlmProviderId, Usage } from '../shared/llm.js';

/**
 * One way to talk to every AI provider (Bible, decision log 2026-12-25). Each adapter translates this to its provider's
 * API and the answer back; nothing else in the app knows which provider answers.
 */

/** A part of the instructions. `cache`: up to here the text stays the same between prompts and is worth keeping in the provider's cache. */
export interface SystemPart { text: string; cache?: boolean; /** What it is, for showing it to people; not sent. */ title?: string }

export interface ToolCall { id: string; name: string; args: unknown }
/** A tool the model may call; `schema` is a JSON Schema object. */
export interface Tool { name: string; description: string; schema: Record<string, unknown> }

/**
 * A turn as the provider wrote it, given back unchanged within one prompt: the providers sign their hidden reasoning and
 * refuse a tool's result without it. Only the adapter that wrote it reads it.
 */
export interface RawTurn { provider: LlmProviderId; content: unknown }

export type Turn =
  /** `parts`: the same text in pieces, some of them marked for the cache. */
  | { role: 'user'; text: string; parts?: SystemPart[] }
  | { role: 'assistant'; text: string; calls?: ToolCall[]; raw?: RawTurn }
  /** The results of all calls of the turn before, in their order. */
  | { role: 'tool'; results: { id: string; name: string; text: string; failed?: boolean }[] };

export interface AskRequest {
  model: string;
  system: SystemPart[];
  turns: Turn[];
  tools?: Tool[];
  /** The most tokens the answer may take, hidden reasoning included. */
  maxOutput: number;
  /** The form the answer must have: a JSON Schema in which every property is required. */
  format?: { name: string; schema: Record<string, unknown> };
  /** Prompts with the same key share their beginning (OpenAI routes them to the same cache by it). */
  cacheKey?: string;
  /** Called with each piece of the answer's text as it arrives. */
  onText?: (piece: string) => void;
  /** Called once, when the answer begins: from then on the prompt's beginning is in the provider's cache. */
  onBegin?: () => void;
  /** Called with the body exactly as it goes to the provider (no key in it). */
  onSent?: (body: unknown) => void;
  signal?: AbortSignal;
}

export interface Answer {
  text: string;
  calls: ToolCall[];
  /** `end`: finished; `tools`: waits for the results of `calls`; `length`: cut off at maxOutput or the context's end; `refused`: the provider declined. */
  stop: 'end' | 'tools' | 'length' | 'refused';
  usage: Usage;
  /** What the provider itself says it charged (OpenRouter); otherwise the price list decides. */
  charged?: { currency: Currency; amount: number };
  raw: RawTurn;
  /** The whole answer as the provider gave it, its stream put together. */
  received?: unknown;
}

export interface LlmClient {
  /** Throws an HttpError when the key does not work. Costs nothing. */
  check(): Promise<void>;
  /** What is left to spend; missing where the provider does not tell it to a key. Costs nothing. */
  credit?(): Promise<Credit>;
  ask(request: AskRequest): Promise<Answer>;
  /** The size of a prompt in tokens; null when the provider cannot count. Costs nothing. */
  count(request: Pick<AskRequest, 'model' | 'system' | 'turns' | 'tools'>): Promise<number | null>;
}
