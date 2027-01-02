import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { findUserById, isAdminEmail, isDuplicateKey, normalizeEmail } from '../auth/accounts.js';
import { inTransaction, withDb } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { user, userPicture } from '../db/schema.js';
import { inspectImage } from '../images/inspect.js';
import { isAppLocale, type AppLocale } from '../shared/app-locales.js';
import { checkId } from './access.js';
import { assistantAccess } from './assistants.js';
import { authenticate, confirmPassword, mePayload } from './auth-routes.js';
import { HttpError, asBody, badRequest, notFound, optString } from './http.js';
import { projectOwner } from './owner.js';
import { monthRange } from './prompts.js';
import { costsOf, setWantsCosts, spendingOf, usageRows, type ProjectCosts, type SpendingView } from './spending.js';

/**
 * Account settings (Bible, decision log 2027-01-01): the signed-in person's own name, email, language, picture and spending.
 * The password is changed in auth-routes.ts.
 */

/** The browser sends the cropped square (384 px), so these leave ample room. */
const PICTURE_MAX_BYTES = 512 * 1024, PICTURE_MAX_SIDE = 1024;

export function registerAccountRoutes(app: FastifyInstance): void {
  const auth = { preHandler: authenticate() };

  // A new email is what the person signs in with from then on, so it asks for the password.
  app.patch('/api/me', { ...auth, bodyLimit: 4096 }, async (request) => {
    const b = asBody(request.body), account = request.account!, set: { displayName?: string; email?: string; locale?: AppLocale } = {};
    if ('displayName' in b) {
      const name = typeof b.displayName === 'string' ? b.displayName.trim() : '';
      if (!name || name.length > 100) throw badRequest('invalid_display_name', 'The name needs 1 to 100 characters.');
      set.displayName = name;
    }
    if ('email' in b) {
      const email = normalizeEmail(b.email);
      if (!email) throw badRequest('invalid_email', 'Enter a valid email.');
      if (email !== account.email) {
        // The admin is the account named by ADMIN_EMAIL: its email cannot change here, and nobody else may take it.
        if (account.isAdmin) throw badRequest('admin_email', "The admin's email is set on the server and cannot be changed here.");
        await confirmPassword(account.id, optString(b, 'currentPassword', 1000, { trim: false }) ?? '');
        // After the password, and in the words of any other taken address: it does not tell which one is the admin's.
        if (isAdminEmail(email)) throw emailTaken();
        set.email = email;
      }
    }
    if ('locale' in b) {
      if (!isAppLocale(b.locale)) throw badRequest('invalid_locale', 'Choose one of the listed languages.');
      set.locale = b.locale;
    }
    return withDb(async (db) => {
      if (Object.keys(set).length) {
        try { await db.update(user).set({ ...set, updatedAt: new Date() }).where(eq(user.id, account.id)); }
        catch (e) { if (isDuplicateKey(e)) throw emailTaken(); throw e; }
      }
      return mePayload(db, (await findUserById(db, account.id))!);
    });
  });

  // ---- picture ---------------------------------------------------------------------

  app.put('/api/me/picture', { ...auth, bodyLimit: PICTURE_MAX_BYTES }, async (request) => {
    const data = request.body, userId = request.account!.id;
    if (!Buffer.isBuffer(data) || !data.length) throw badRequest('invalid_body', 'Send the picture as application/octet-stream.');
    const seen = await inspectImage(data);
    if (!['jpeg', 'png', 'webp'].includes(seen.format) || seen.error || seen.truncated || seen.animated || !seen.width || !seen.height) throw badRequest('invalid_picture', 'The picture must be a JPEG, PNG or WebP image.');
    if (seen.width > PICTURE_MAX_SIDE || seen.height > PICTURE_MAX_SIDE) throw badRequest('picture_too_large', `The picture can have at most ${PICTURE_MAX_SIDE} pixels a side.`);
    const id = newUlid();
    return inTransaction(async (tx) => {
      // The person's row first: two uploads at once wait for each other, and one picture is left.
      await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update');
      await tx.delete(userPicture).where(eq(userPicture.userId, userId));
      await tx.insert(userPicture).values({ id, userId, mediaType: `image/${seen.format}`, data, createdAt: new Date() });
      await tx.update(user).set({ pictureId: id, updatedAt: new Date() }).where(eq(user.id, userId));
      return mePayload(tx, (await findUserById(tx, userId))!);
    });
  });

  app.delete('/api/me/picture', { ...auth, bodyLimit: 1024 }, async (request) => inTransaction(async (tx) => {
    const userId = request.account!.id;
    await tx.update(user).set({ pictureId: null, updatedAt: new Date() }).where(eq(user.id, userId));
    await tx.delete(userPicture).where(eq(userPicture.userId, userId));
    return mePayload(tx, (await findUserById(tx, userId))!);
  }));

  // Whoever is signed in and was given the ID (with a member, a note, a message) sees it. A new picture has a new ID, so the browser may keep it.
  app.get('/api/pictures/:id', auth, async (request, reply) => {
    const id = checkId((request.params as { id: string }).id);
    const row = (await withDb((db) => db.select({ type: userPicture.mediaType, data: userPicture.data }).from(userPicture).where(eq(userPicture.id, id)).limit(1)))[0];
    if (!row) throw notFound();
    return reply.header('content-type', row.type).header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=31536000, immutable').send(row.data);
  });

  // ---- spending --------------------------------------------------------------------

  app.get('/api/me/spending', auth, async (request): Promise<SpendingView> => withDb((db) => spendingOf(db, request.account!.id, (request.query as { month?: string }).month)));

  app.put('/api/me/show-costs', { ...auth, bodyLimit: 1024 }, async (request) => {
    const on = asBody(request.body).show;
    if (typeof on !== 'boolean') throw badRequest('invalid_show');
    return withDb(async (db) => { await setWantsCosts(db, request.account!.id, on); return mePayload(db, (await findUserById(db, request.account!.id))!); });
  });

  app.get('/api/projects/:id/ai-costs', auth, async (request): Promise<ProjectCosts> => withDb(async (db) => {
    const userId = request.account!.id, id = checkId((request.params as { id: string }).id);
    await assistantAccess(db, userId, id, undefined);
    if ((await projectOwner(db, id)) !== userId) throw new HttpError(403, 'owner_only', "Only the project's owner sees what the assistants cost.");
    const { month } = monthRange((request.query as { month?: string }).month);
    return { month, rows: await usageRows(db, userId, month, id), spent: await costsOf(db, userId, month, id), total: await costsOf(db, userId, undefined, id) };
  }));
}

const emailTaken = () => new HttpError(409, 'email_taken', 'Another account already uses this email.');
