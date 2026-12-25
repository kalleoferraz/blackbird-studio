import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gt } from 'drizzle-orm';
import { withDb, inTransaction, type Q } from '../db/client.js';
import { isDuplicateKey } from '../auth/accounts.js';
import { newUlid } from '../db/ids.js';
import { llmModel, llmPrice } from '../db/schema.js';
import { openRouterModels } from '../llm/openrouter.js';
import { CURRENCIES, isLlmProvider, type Currency, type LlmProviderId, type Price, type Rates } from '../shared/llm.js';
import { checkId } from './access.js';
import { authenticate, requireAdmin } from './auth-routes.js';
import { HttpError, asBody, badRequest, notFound, optBool, reqString } from './http.js';

/** AI models and their prices (Bible, decision log 2026-12-25). The admin keeps the list; keys are the project owners'. */

type PriceRow = typeof llmPrice.$inferSelect;
export interface DatedPrice extends Price { id: string; validFrom: string }
export interface ModelView {
  id: string; provider: LlmProviderId; model: string; name: string; contextTokens: number | null; maxOutput: number | null; enabled: boolean;
  /** What it costs now (null: no price has begun yet), and the prices that begin later. */
  price: DatedPrice | null; later: DatedPrice[];
}

function priceView(r: PriceRow): DatedPrice {
  return {
    id: r.id, validFrom: r.validFrom.toISOString(), currency: r.currency as Currency, input: r.input, cached: r.cached, cacheWrite: r.cacheWrite, output: r.output,
    longFrom: r.longFrom, long: r.longFrom === null ? null : { input: r.longInput!, cached: r.longCached, cacheWrite: r.longCacheWrite, output: r.longOutput! }, webSearch: r.webSearch,
  };
}

/** Every model with its price at `at`, by provider and name. */
export async function listModels(q: Q, at = new Date()): Promise<ModelView[]> {
  const models = await q.select().from(llmModel).orderBy(asc(llmModel.provider), asc(llmModel.name));
  const prices = await q.select().from(llmPrice).orderBy(asc(llmPrice.validFrom), asc(llmPrice.id));
  return models.map((m) => {
    const mine = prices.filter((p) => p.modelId === m.id);
    const now = mine.filter((p) => p.validFrom <= at).at(-1);
    return {
      id: m.id, provider: m.provider as LlmProviderId, model: m.model, name: m.name, contextTokens: m.contextTokens, maxOutput: m.maxOutput, enabled: m.enabled,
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
    if (!isLlmProvider(b.provider)) throw badRequest('invalid_provider');
    const provider = b.provider;
    const model = reqString(b, 'model', 128);
    if (!/^[\w.:/@~-]+$/.test(model)) throw badRequest('invalid_model', 'The model is written as in the provider\'s documentation, for example claude-opus-5-6.');
    const name = reqString(b, 'name', 100);
    if (!Array.isArray(b.prices) || !b.prices.length || b.prices.length > 10) throw badRequest('invalid_prices', 'A model needs a price.');
    const prices = b.prices.map((p) => ({ price: readPrice(p), from: readFrom((p as { from?: unknown }).from) }));
    const now = new Date(), id = newUlid();
    try {
      await inTransaction(async (tx) => {
        await tx.insert(llmModel).values({ id, provider, model, name, contextTokens: tokens(b.contextTokens, 'contextTokens'), maxOutput: tokens(b.maxOutput, 'maxOutput'), enabled: true, createdAt: now, updatedAt: now });
        await tx.insert(llmPrice).values(prices.map((p) => priceRow(id, p.price, p.from)));
      });
    } catch (e) {
      if (isDuplicateKey(e) || isDuplicateKey((e as { cause?: unknown }).cause)) throw new HttpError(409, 'model_exists', 'This model is already in the list.');
      throw e;
    }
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
    await withDb((db) => db.update(llmModel).set(set).where(eq(llmModel.id, id)));
    const m = await oneOf(id);
    if (!m) throw notFound();
    return m;
  });

  // A new price, from now or from a later day (`from`). Earlier answers keep the price of their day.
  app.post('/api/admin/models/:id/prices', admin, async (request, reply) => {
    const id = idOf(request), b = asBody(request.body);
    const price = readPrice(b), from = readFrom(b.from);
    if (!(await oneOf(id))) throw notFound();
    await withDb((db) => db.insert(llmPrice).values(priceRow(id, price, from)));
    return reply.code(201).send(await oneOf(id));
  });

  app.delete('/api/admin/models/:id/prices/:priceId', admin, async (request) => {
    const id = idOf(request), priceId = checkId((request.params as { priceId: string }).priceId);
    const [r] = await withDb((db) => db.delete(llmPrice).where(and(eq(llmPrice.id, priceId), eq(llmPrice.modelId, id), gt(llmPrice.validFrom, new Date()))));
    if (!r.affectedRows) throw new HttpError(409, 'price_in_use', 'Only a price that has not begun can be removed.');
    return oneOf(id);
  });

  app.delete('/api/admin/models/:id', admin, async (request) => {
    const id = idOf(request);
    const [r] = await withDb((db) => db.delete(llmModel).where(eq(llmModel.id, id)));
    if (!r.affectedRows) throw notFound();
    return { ok: true };
  });
}
