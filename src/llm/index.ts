import type { LlmProviderId } from '../shared/llm.js';
import { Anthropic } from './anthropic.js';
import { Google } from './google.js';
import { OpenAi } from './openai.js';
import { OpenRouter } from './openrouter.js';
import type { LlmClient } from './types.js';

type Factory = (provider: LlmProviderId, key: string) => LlmClient;
const real: Factory = (provider, key) => {
  switch (provider) {
    case 'anthropic': return new Anthropic(key);
    case 'openai': return new OpenAi(key);
    case 'google': return new Google(key);
    case 'openrouter': return new OpenRouter(key);
  }
};
let factory = real;
/** The client of a provider with somebody's key. */
export const llmClient: Factory = (provider, key) => factory(provider, key);
/** Tests answer in the providers' place; null puts the real ones back. */
export function setLlmFactory(f: Factory | null): void { factory = f ?? real; }
