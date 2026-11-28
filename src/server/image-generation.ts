import type { FastifyInstance } from 'fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { withDb } from '../db/client.js';
import { asset } from '../db/schema.js';
import { imageGenerator, type ImageReference } from '../imagegen/index.js';
import { accessTo, checkId } from './access.js';
import { authenticate } from './auth-routes.js';
import { HttpError, asBody, badRequest, optString, reqString } from './http.js';
import { readAll } from './voices.js';

const MIME_OF: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', gif: 'image/gif', svg: 'image/svg+xml' };
const mimeOf = (path: string) => MIME_OF[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;

/** Image generation (the ImageGenerator interface; ElevenLabs behind it): the models, the library's images, and generating. */
export function registerImageGenerationRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  app.get('/api/image-generation', auth, async () => {
    try {
      const g = await imageGenerator();
      return { configured: true, provider: g.provider, models: g.models(), referenceTypes: g.referenceTypes() };
    } catch (e) {
      if (e instanceof HttpError && e.status === 409) return { configured: false, message: e.message, provider: null, models: [], referenceTypes: [] };
      throw e;
    }
  });

  /** The project's images that can be sent as references (the copy sent is the reduced one when its type is accepted). */
  app.get('/api/projects/:id/images', auth, async (request) => {
    const projectId = checkId((request.params as { id: string }).id);
    return withDb(async (db) => {
      await accessTo(db, request.account!.id, projectId);
      const rows = await db.select({ id: asset.id, path: asset.path, lightweightPath: asset.lightweightPath }).from(asset)
        .where(and(eq(asset.projectId, projectId), eq(asset.mediaKind, 'image'), eq(asset.status, 'ready'), eq(asset.fileState, 'ok')));
      rows.sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
      return { images: rows.map((r) => ({ id: r.id, path: r.path, name: r.path.slice(r.path.lastIndexOf('/') + 1), mimeType: mimeOf(r.lightweightPath ?? r.path), masterMimeType: mimeOf(r.path) })) };
    });
  });

  /** Generates one image; answers it as base64, nothing is stored (the client stores it, e.g. as a character's picture). */
  app.post('/api/projects/:id/images/generate', { ...auth, bodyLimit: 32768 }, async (request) => {
    const projectId = checkId((request.params as { id: string }).id);
    const body = asBody(request.body);
    const prompt = reqString(body, 'prompt', 8000);
    const model = reqString(body, 'model', 100);
    const aspectRatio = optString(body, 'aspectRatio', 10, { allowNull: true }) ?? null;
    const ids = body.referenceAssetIds ?? [];
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((x) => typeof x === 'string')) throw badRequest('invalid_references');
    const g = await imageGenerator();
    const accepted = new Set(g.referenceTypes());
    const references: ImageReference[] = await withDb(async (db) => {
      await accessTo(db, request.account!.id, projectId, { edit: true });
      if (!ids.length) return [];
      const rows = await db.select().from(asset).where(and(eq(asset.projectId, projectId), inArray(asset.id, (ids as string[]).map(checkId))));
      if (rows.length !== new Set(ids).size) throw new HttpError(404, 'not_found', 'A reference image is no longer in the library.');
      const out: ImageReference[] = [];
      for (const id of ids as string[]) {
        const a = rows.find((r) => r.id === id)!;
        if (a.mediaKind !== 'image') throw badRequest('invalid_references', `${a.path} is not an image.`);
        // The reduced copy is enough for a reference and keeps the request small; the master when the copy's type is not accepted.
        const path = a.lightweightPath && accepted.has(mimeOf(a.lightweightPath)) ? a.lightweightPath : a.path;
        const mimeType = mimeOf(path);
        if (!accepted.has(mimeType)) throw badRequest('invalid_references', `${a.path}: ${g.provider} takes JPEG, PNG, WebP or HEIC images as references.`);
        const data = await readAll(projectId, path);
        if (data.length > MAX_REFERENCE_BYTES) throw badRequest('invalid_references', `${a.path} is too large to send as a reference.`);
        out.push({ data, mimeType, name: path.slice(path.lastIndexOf('/') + 1) });
      }
      return out;
    });
    request.log.info({ projectId, model, references: references.length }, 'generating an image');
    const img = await g.generate({ prompt, model, aspectRatio, references });
    return { mimeType: img.mimeType, dataBase64: img.data.toString('base64'), model: img.model, providerId: img.providerId };
  });
}
