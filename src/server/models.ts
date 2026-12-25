import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, gt, lte } from 'drizzle-orm';
import { withDb, inTransaction, type Q, type Tx } from '../db/client.js';
import { newUlid } from '../db/ids.js';
import { llmModel, llmPrice } from '../db/schema.js';
import { openRouterModels } from '../llm/openrouter.js';
import { CURRENCIES, isLlmProvider, type Currency, type LlmProviderId, type Price, type Rates } from '../shared/llm.js';
import { checkId } from './access.js';
import { authenticate, requireAdmin } from './auth-routes.js';
import { HttpError, asBody, badRequest, notFound, optBool, reqString } from './http.js';

/** AI models and their prices (Bible, decision log 2026-12-25). The admin keeps them in one sheet and offers some of them; keys are the project owners'. */

type PriceRow = typeof llmPrice.$inferSelect;
export interface DatedPrice extends Price { id: string; validFrom: string }
export interface ModelView {
  id: string; provider: LlmProviderId; model: string; name: string; contextTokens: number | null; maxOutput: number | null;
  /** Whether the admin offers it; the others are only known, with their prices. */
  added: boolean; enabled: boolean;
  /** When its price, name or sizes last changed. */
  lastUpdate: string | null;
  /** What it costs now (null: no price has begun yet), and the prices that begin later. */
  price: DatedPrice | null; later: DatedPrice[];
}

function priceView(r: PriceRow): DatedPrice {
  return {
    id: r.id, validFrom: r.validFrom.toISOString(), currency: r.currency as Currency, input: r.input, cached: r.cached, cacheWrite: r.cacheWrite, output: r.output,
    longFrom: r.longFrom, long: r.longFrom === null ? null : { input: r.longInput!, cached: r.longCached, cacheWrite: r.longCacheWrite, output: r.longOutput! }, webSearch: r.webSearch,
  };
}

/** The models the admin offers, or with `all` every known one, with their price at `at`, by provider and name. */
export async function listModels(q: Q, at = new Date(), all = false): Promise<ModelView[]> {
  const models = await q.select().from(llmModel).where(all ? undefined : eq(llmModel.added, true)).orderBy(asc(llmModel.provider), asc(llmModel.name));
  const prices = await q.select().from(llmPrice).orderBy(asc(llmPrice.validFrom), asc(llmPrice.id));
  return models.map((m) => {
    const mine = prices.filter((p) => p.modelId === m.id);
    const now = mine.filter((p) => p.validFrom <= at).at(-1);
    return {
      id: m.id, provider: m.provider as LlmProviderId, model: m.model, name: m.name, contextTokens: m.contextTokens, maxOutput: m.maxOutput, added: m.added, enabled: m.enabled, lastUpdate: m.pricedAt?.toISOString() ?? null,
      price: now ? priceView(now) : null, later: mine.filter((p) => p.validFrom > at).map(priceView),
    };
  });
}

const amount = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100_000) throw badRequest('invalid_price', `The price for ${what} must be a number from 0 to 100,000.`);
  return Math.round(v * 1e6) / 1e6;
};
const orNull = (v: unknown, what: string) => (v === undefined || v === null ? null : amount(v, what));
function readRates(v: unknown, which = ''): Rates {
  const b = asBody(v);
  return { input: amount(b.input, `${which}input`), cached: orNull(b.cached, `${which}cached input`), cacheWrite: orNull(b.cacheWrite, `${which}cache writes`), output: amount(b.output, `${which}output`) };
}
export function readPrice(v: unknown): Price {
  const b = asBody(v);
  const currency = b.currency ?? 'USD';
  if (!(CURRENCIES as readonly unknown[]).includes(currency)) throw badRequest('invalid_currency');
  const long = b.longFrom !== undefined && b.longFrom !== null;
  if (long && (!Number.isInteger(b.longFrom) || (b.longFrom as number) < 1 || (b.longFrom as number) > 100_000_000)) throw badRequest('invalid_longFrom', 'The size of a long prompt must be a whole number of tokens.');
  return { currency: currency as Currency, ...readRates(b), longFrom: long ? (b.longFrom as number) : null, long: long ? readRates(b.long, 'long prompts, ') : null, webSearch: orNull(b.webSearch, 'web searches') };
}
const priceRow = (modelId: string, p: Price, validFrom: Date) => ({
  id: newUlid(), modelId, validFrom, currency: p.currency, input: p.input, cached: p.cached, cacheWrite: p.cacheWrite, output: p.output,
  longFrom: p.longFrom, longInput: p.long?.input ?? null, longCached: p.long?.cached ?? null, longCacheWrite: p.long?.cacheWrite ?? null, longOutput: p.long?.output ?? null, webSearch: p.webSearch,
});
/** When a price begins: now, or a later moment. The past is closed, since answers were charged by it. */
function readFrom(v: unknown): Date {
  const now = new Date();
  if (v === undefined || v === null || v === '') return now;
  const d = typeof v === 'string' ? new Date(v) : new Date(NaN);
  if (Number.isNaN(d.getTime()) || d.getTime() > now.getTime() + 5 * 365 * 86_400_000) throw badRequest('invalid_validFrom', 'The day the price begins is not valid.');
  return d < now ? now : d;
}
const tokens = (v: unknown, key: string): number | null => {
  if (v === undefined || v === null) return null;
  if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 100_000_000) throw badRequest(`invalid_${key}`, 'A size must be a whole number of tokens.');
  return v as number;
};

const readModel = (b: Record<string, unknown>): { provider: LlmProviderId; model: string } => {
  if (!isLlmProvider(b.provider)) throw badRequest('invalid_provider');
  const model = reqString(b, 'model', 128);
  if (!/^[\w.:/@~-]+$/.test(model)) throw badRequest('invalid_model', 'The model is written as in the provider\'s documentation, for example claude-opus-5-6.');
  return { provider: b.provider, model };
};
const RATE_KEYS = ['input', 'cached', 'cacheWrite', 'output'] as const;
export function samePrice(a: Price, b: Price): boolean {
  const rates = (x: Rates | null, y: Rates | null) => (!x || !y ? !x && !y : RATE_KEYS.every((k) => x[k] === y[k]));
  return a.currency === b.currency && rates(a, b) && a.longFrom === b.longFrom && rates(a.long, b.long) && a.webSearch === b.webSearch;
}
/** Sets a price from a moment on, unless it is the one that holds then already. */
async function setPrice(tx: Tx, modelId: string, p: Price, from: Date): Promise<void> {
  const at = (await tx.select().from(llmPrice).where(and(eq(llmPrice.modelId, modelId), lte(llmPrice.validFrom, from))).orderBy(desc(llmPrice.validFrom), desc(llmPrice.id)).limit(1))[0];
  if (at && samePrice(priceView(at), p)) return;
  await tx.insert(llmPrice).values(priceRow(modelId, p, from));
  await tx.update(llmModel).set({ pricedAt: new Date() }).where(eq(llmModel.id, modelId));
}

type Fields = Pick<typeof llmModel.$inferSelect, 'name' | 'contextTokens' | 'maxOutput'>;
/** The day of the last update, when one of these values is another than before. */
const updated = (was: Fields, now: Partial<Fields>): { pricedAt?: Date } => ((Object.keys(now) as (keyof Fields)[]).some((k) => now[k] !== undefined && now[k] !== was[k]) ? { pricedAt: new Date() } : {});

export function registerModelRoutes(app: FastifyInstance): void {
  const admin = { preHandler: [authenticate(), requireAdmin], bodyLimit: 8192 };
  const idOf = (request: { params: unknown }) => checkId((request.params as { id: string }).id);
  const oneOf = async (id: string) => (await withDb((db) => listModels(db))).find((m) => m.id === id);

  app.get('/api/admin/models', admin, async () => ({ models: await withDb((db) => listModels(db)) }));

  // OpenRouter's public list with its prices, for the form; `q`: part of the name.
  app.get('/api/admin/models/openrouter', admin, async (request) => {
    const words = String((request.query as { q?: string }).q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const all = await openRouterModels();
    return { models: all.filter((m) => words.every((w) => `${m.model} ${m.name}`.toLowerCase().includes(w))).slice(0, 20) };
  });

  app.post('/api/admin/models', admin, async (request, reply) => {
    const b = asBody(request.body);
    const { provider, model } = readModel(b);
    const name = reqString(b, 'name', 100);
    if (!Array.isArray(b.prices) || !b.prices.length || b.prices.length > 10) throw badRequest('invalid_prices', 'A model needs a price.');
    const prices = b.prices.map((p) => ({ price: readPrice(p), from: readFrom((p as { from?: unknown }).from) }));
    const now = new Date(), values = { name, contextTokens: tokens(b.contextTokens, 'contextTokens'), maxOutput: tokens(b.maxOutput, 'maxOutput'), added: true, enabled: true, updatedAt: now };
    const id = await inTransaction(async (tx) => {
      // A model of the sheet is there already, with its prices: it is offered from now on, as the form says.
      const known = (await tx.select().from(llmModel).where(and(eq(llmModel.provider, provider), eq(llmModel.model, model))).limit(1).for('update'))[0];
      if (known?.added) throw new HttpError(409, 'model_exists', 'This model is already in the list.');
      const id = known?.id ?? newUlid();
      if (known) { await tx.update(llmModel).set({ ...values, ...updated(known, { name, contextTokens: values.contextTokens, maxOutput: values.maxOutput }) }).where(eq(llmModel.id, id)); await tx.delete(llmPrice).where(and(eq(llmPrice.modelId, id), gt(llmPrice.validFrom, now))); }
      else await tx.insert(llmModel).values({ id, provider, model, ...values, createdAt: now });
      for (const p of prices.sort((x, y) => x.from.getTime() - y.from.getTime())) await setPrice(tx, id, p.price, p.from);
      return id;
    });
    return reply.code(201).send(await oneOf(id));
  });

  app.patch('/api/admin/models/:id', admin, async (request) => {
    const id = idOf(request), b = asBody(request.body);
    const enabled = optBool(b, 'enabled');
    const set: Partial<typeof llmModel.$inferInsert> = { updatedAt: new Date() };
    if ('name' in b) set.name = reqString(b, 'name', 100);
    if ('contextTokens' in b) set.contextTokens = tokens(b.contextTokens, 'contextTokens');
    if ('maxOutput' in b) set.maxOutput = tokens(b.maxOutput, 'maxOutput');
    if (enabled !== undefined) set.enabled = enabled;
    await inTransaction(async (tx) => {
      const was = (await tx.select().from(llmModel).where(eq(llmModel.id, id)).limit(1))[0];
      if (was) await tx.update(llmModel).set({ ...set, ...updated(was, { name: set.name, contextTokens: set.contextTokens, maxOutput: set.maxOutput }) }).where(eq(llmModel.id, id));
    });
    const m = await oneOf(id);
    if (!m) throw notFound();
    return m;
  });

  // A new price, from now or from a later day (`from`). Earlier answers keep the price of their day.
  app.post('/api/admin/models/:id/prices', admin, async (request, reply) => {
    const id = idOf(request), b = asBody(request.body);
    const price = readPrice(b), from = readFrom(b.from);
    if (!(await oneOf(id))) throw notFound();
    await inTransaction((tx) => setPrice(tx, id, price, from));
    return reply.code(201).send(await oneOf(id));
  });

  const dropLater = async (request: { params: unknown }) => {
    const id = idOf(request), priceId = checkId((request.params as { priceId: string }).priceId);
    const [r] = await withDb((db) => db.delete(llmPrice).where(and(eq(llmPrice.id, priceId), eq(llmPrice.modelId, id), gt(llmPrice.validFrom, new Date()))));
    if (!r.affectedRows) throw new HttpError(409, 'price_in_use', 'Only a price that has not begun can be removed.');
    return id;
  };
  app.delete('/api/admin/models/:id/prices/:priceId', admin, async (request) => oneOf(await dropLater(request)));

  // No longer offered. It stays in the sheet with its prices, and comes back as it was when it is added again.
  app.delete('/api/admin/models/:id', admin, async (request) => {
    const id = idOf(request);
    const [r] = await withDb((db) => db.update(llmModel).set({ added: false, enabled: false, updatedAt: new Date() }).where(and(eq(llmModel.id, id), eq(llmModel.added, true))));
    if (!r.affectedRows) throw notFound();
    return { ok: true };
  });

  // ---- the sheet: every known model, offered or not -------------------------------------------------

  const sheet = async () => ({ models: await withDb((db) => listModels(db, new Date(), true)) });
  app.get('/api/admin/model-sheet', admin, sheet);

  /** Saves the changed rows together; changed prices begin at once. */
  app.put('/api/admin/model-sheet', { ...admin, bodyLimit: 512 * 1024 }, async (request) => {
    const b = asBody(request.body), now = new Date();
    if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 500) throw badRequest('invalid_rows');
    const rows = b.rows;
    await inTransaction(async (tx) => {
      for (const x of rows) {
        const row = asBody(x), label = String(row.name || row.model || 'New model').slice(0, 100);
        try {
          const fields = { name: reqString(row, 'name', 100), contextTokens: tokens(row.contextTokens, 'contextTokens'), maxOutput: tokens(row.maxOutput, 'maxOutput') };
          const price = readPrice(row.price);
          if (row.id === undefined) {
            const id = newUlid(), { provider, model } = readModel(row);
            if ((await tx.select({ id: llmModel.id }).from(llmModel).where(and(eq(llmModel.provider, provider), eq(llmModel.model, model))).limit(1)).length) throw new HttpError(409, 'model_exists', 'This model is already in the sheet.');
            await tx.insert(llmModel).values({ id, provider, model, ...fields, added: false, enabled: false, createdAt: now, updatedAt: now });
            await setPrice(tx, id, price, now);
          } else {
            const id = checkId(row.id);
            const was = (await tx.select().from(llmModel).where(eq(llmModel.id, id)).limit(1))[0];
            if (!was) throw notFound();
            await tx.update(llmModel).set({ ...fields, ...updated(was, fields), updatedAt: now }).where(eq(llmModel.id, id));
            await setPrice(tx, id, price, now);
          }
        } catch (e) { throw e instanceof HttpError ? new HttpError(e.status, e.code, `${label}: ${e.message}`) : e; }
      }
    });
    return sheet();
  });

  app.delete('/api/admin/model-sheet/:id/prices/:priceId', admin, async (request) => { await dropLater(request); return sheet(); });

  app.delete('/api/admin/model-sheet/:id', admin, async (request) => {
    const id = idOf(request);
    const [r] = await withDb((db) => db.delete(llmModel).where(and(eq(llmModel.id, id), eq(llmModel.added, false))));
    if (!r.affectedRows) throw new HttpError(409, 'model_offered', 'A model that is offered is first removed from the list of AI models.');
    return sheet();
  });
}
