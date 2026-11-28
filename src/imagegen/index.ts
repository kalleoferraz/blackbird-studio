import { HttpError } from '../server/http.js';
import { voiceConfig } from '../voice/settings.js';
import { ElevenLabsImageGenerator } from './elevenlabs.js';
import type { ImageGenerator } from './image-generator.js';

export type { GeneratedImage, ImageGenerator, ImageModel, ImageReference, ImageRequest } from './image-generator.js';

/**
 * The app's image generator. Today it is ElevenLabs, with the API URL and key from the admin area (the same settings
 * as the voices); another service only needs another implementation of ImageGenerator chosen here.
 */
export async function imageGenerator(): Promise<ImageGenerator> {
  const c = await voiceConfig();
  if (!c.key) {
    throw new HttpError(409, 'image_not_configured', c.keyUnreadable
      ? 'The saved ElevenLabs API key can no longer be read; the admin must enter it again.'
      : 'Image generation is off: no ElevenLabs API key is set in the admin area.');
  }
  return new ElevenLabsImageGenerator(c.apiUrl, c.key);
}
