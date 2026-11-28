/**
 * The ImageGenerator for ElevenLabs (Image & Video, API "flows"). A generation is started with POST /v1/flows/image
 * and then read with GET /v1/flows/image/{id} until it is completed or failed; the result is downloaded from its signed
 * content URL. Reference images are sent inline as base64. Failed generations are not charged.
 */
import { HttpError } from '../server/http.js';
import { errorOf } from '../voice/elevenlabs.js';
import type { GeneratedImage, ImageGenerator, ImageModel, ImageRequest } from './image-generator.js';

const GEMINI_RATIOS = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const SEEDREAM_RATIOS = ['auto', '1:1', '3:4', '16:9', '4:3', '9:16'];
const GPT1_RATIOS = ['1:1', '3:2', '2:3'];
const GPT2_RATIOS = ['auto', '1:1', '4:5', '5:4', '3:4', '4:3', '2:3', '3:2', '1:2', '2:1', '9:16', '16:9', '21:9', '1:3', '3:1'];

/** The models the API lists (docs, Create Image Generation, Nov 2026). */
const MODELS: ImageModel[] = [
  { id: 'gemini-2.5-flash-image', name: 'Gemini 2.5 Flash Image (Nano Banana)', maxReferences: 5, aspectRatios: GEMINI_RATIOS, defaultAspectRatio: '16:9' },
  { id: 'gemini-3.1-flash-lite-image', name: 'Gemini 3.1 Flash Lite Image', maxReferences: 14, aspectRatios: GEMINI_RATIOS, defaultAspectRatio: '16:9' },
  { id: 'gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image', maxReferences: 14, aspectRatios: [...GEMINI_RATIOS, '1:4', '4:1', '1:8', '8:1'], defaultAspectRatio: '16:9' },
  { id: 'gemini-3-pro-image', name: 'Gemini 3 Pro Image', maxReferences: 10, aspectRatios: GEMINI_RATIOS, defaultAspectRatio: '16:9' },
  { id: 'bytedance-seedream-5-lite', name: 'Seedream 5 Lite', maxReferences: 10, aspectRatios: SEEDREAM_RATIOS, defaultAspectRatio: '16:9' },
  { id: 'bytedance-seedream-5-pro', name: 'Seedream 5 Pro', maxReferences: 10, aspectRatios: SEEDREAM_RATIOS, defaultAspectRatio: '16:9' },
  { id: 'gpt-image-1', name: 'GPT Image 1', maxReferences: 5, aspectRatios: GPT1_RATIOS, defaultAspectRatio: '1:1' },
  { id: 'gpt-image-1.5', name: 'GPT Image 1.5', maxReferences: 5, aspectRatios: GPT1_RATIOS, defaultAspectRatio: '1:1' },
  { id: 'gpt-image-2', name: 'GPT Image 2', maxReferences: 10, aspectRatios: GPT2_RATIOS, defaultAspectRatio: '16:9' },
];

const REFERENCE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const POLL_MS = 2500;
const MAX_WAIT_MS = 5 * 60_000;

const FAILURES: Record<string, string> = {
  timeout: 'the model took too long', model_error: 'the model failed', moderated: 'the prompt or an image was refused by moderation',
  invalid_parameters: 'the request was not valid for this model', dependency_failed: 'a service it depends on failed',
  charging_failed: 'the credits could not be charged', internal_error: 'an internal error at ElevenLabs',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ElevenLabsImageGenerator implements ImageGenerator {
  readonly provider = 'ElevenLabs';
  constructor(private apiUrl: string, private key: string) {}

  models(): ImageModel[] { return MODELS; }
  referenceTypes(): string[] { return REFERENCE_TYPES; }

  private async call(method: string, path: string, what: string, json?: unknown): Promise<Record<string, any>> {
    let res: Response;
    try {
      res = await fetch(this.apiUrl + path, {
        method,
        headers: { 'xi-api-key': this.key, ...(json !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: json !== undefined ? JSON.stringify(json) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      const timeout = (e as Error).name === 'TimeoutError';
      throw new HttpError(504, timeout ? 'image_timeout' : 'image_unreachable', timeout ? `ElevenLabs took too long (${what}).` : `ElevenLabs could not be reached at ${this.apiUrl} (${what}).`);
    }
    let body: unknown = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw errorOf(res.status, body, what);
    return (body ?? {}) as Record<string, any>;
  }

  async generate(r: ImageRequest): Promise<GeneratedImage> {
    const model = MODELS.find((m) => m.id === r.model);
    if (!model) throw new HttpError(400, 'image_model', `Unknown image model: ${r.model}.`);
    if (r.references.length > model.maxReferences) throw new HttpError(400, 'image_references', `${model.name} takes at most ${model.maxReferences} reference images.`);
    const ratio = r.aspectRatio && model.aspectRatios.includes(r.aspectRatio) ? r.aspectRatio : null;
    const started = await this.call('POST', '/v1/flows/image', 'starting an image', {
      model_id: model.id,
      prompt: r.prompt,
      ...(ratio ? { aspect_ratio: ratio } : {}),
      ...(r.references.length ? {
        images: r.references.map((x) => ({ type: 'inline_base64', content_base64: Buffer.from(x.data).toString('base64'), mime_type: x.mimeType })),
      } : {}),
    });
    const id = String(started.id ?? '');
    if (!id) throw new HttpError(502, 'image_service_error', 'ElevenLabs did not return a generation ID.');

    const until = Date.now() + MAX_WAIT_MS;
    for (;;) {
      await sleep(POLL_MS);
      const s = await this.call('GET', `/v1/flows/image/${encodeURIComponent(id)}`, 'reading the image');
      if (s.status === 'completed') {
        const res = await fetch(String(s.content_url), { signal: AbortSignal.timeout(120_000) }); // a signed URL: no key is sent
        if (!res.ok) throw new HttpError(502, 'image_service_error', `The generated image could not be downloaded (${res.status}).`);
        return { data: Buffer.from(await res.arrayBuffer()), mimeType: String(s.content_mime_type ?? res.headers.get('content-type') ?? 'image/png'), model: model.id, providerId: id };
      }
      if (s.status === 'failed') {
        const why = FAILURES[String(s.failure_reason)] ?? String(s.failure_reason ?? 'unknown');
        throw new HttpError(s.failure_reason === 'moderated' || s.failure_reason === 'invalid_parameters' ? 400 : 502, 'image_failed',
          `The image could not be generated: ${why}.${s.error_message ? ' ' + s.error_message : ''} Failed generations are not charged.`);
      }
      if (Date.now() > until) throw new HttpError(504, 'image_timeout', `The image is still not ready after ${MAX_WAIT_MS / 60_000} minutes (generation ${id}).`);
    }
  }
}
