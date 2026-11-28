/**
 * Image generation from a prompt (and optional reference images). Everything in the app goes through this interface,
 * so the service behind it can be swapped; ElevenLabs is the first implementation (`./elevenlabs.ts`).
 */

export interface ImageModel {
  id: string;
  name: string;
  /** How many reference images the model accepts (0: none). */
  maxReferences: number;
  aspectRatios: string[];
  defaultAspectRatio: string;
}

/** A reference image sent with the prompt: the model draws from it or edits it. */
export interface ImageReference { data: Uint8Array; mimeType: string; name: string }

export interface ImageRequest {
  prompt: string;
  model: string;
  /** One of the model's aspect ratios; null or missing: the model's default. */
  aspectRatio?: string | null;
  references: ImageReference[];
}

export interface GeneratedImage { data: Buffer; mimeType: string; model: string; /** The service's own ID of the generation, for support. */ providerId: string | null }

export interface ImageGenerator {
  /** A short name of the service, shown to the user ("ElevenLabs"). */
  readonly provider: string;
  models(): ImageModel[];
  /** MIME types a reference image may have. */
  referenceTypes(): string[];
  /** Generates one image; resolves when it is ready (the call may take a minute or more). */
  generate(request: ImageRequest): Promise<GeneratedImage>;
}
