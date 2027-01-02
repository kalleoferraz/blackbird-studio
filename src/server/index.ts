import { ensureOriginalEditions } from './editions.js';
import { buildApp } from './app.js';
import { makeLocaleFiles } from './locales.js';
import { watchCommit } from './env.js';
import { bootstrapAccounts } from '../auth/accounts.js';
import { sessionConfigured } from '../auth/session.js';
import { runMigrations } from '../db/migrate.js';
import { resetIfRequested } from '../db/reset.js';
import { startAudioJobs } from '../audio/jobs.js';
import { startPrompts } from '../llm/jobs.js';
import { normalizeAllManagedFolders, removeEmptyVoiceSampleFolders } from '../library/managed.js';
import { forgetOldSteps } from './undo.js';
import { startTrashSweep } from '../library/trash.js';
import { placeAllStorylineTakes } from '../library/storyline-sync.js';

const app = buildApp();

try {
  // Apply pending database migrations before accepting requests. Without database settings
  // (a local run with no .env) the app starts anyway, since the health check must still answer.
  if (process.env.DB_HOST) {
    // One-time wipe of data and library when RESET_ALL_DATA is set to a new tag (see src/db/reset.ts).
    const finishReset = await resetIfRequested(app.log);
    await runMigrations();
    finishReset?.();
    app.log.info('Database migrations are up to date');
    // Where the commit can be read, it is noted for the published app (env.ts).
    await watchCommit(app.log);
    await bootstrapAccounts(app.log);
    // Media projects made before editions get their original edition (2026-12-04).
    await ensureOriginalEditions(app.log);
    // Libraries made before the managed folders were spelled Characters and Storyline are renamed here.
    await normalizeAllManagedFolders(app.log);
    // Voice Samples folders are made with the first sample; the empty ones made with every character go (2026-12-04).
    await removeEmptyVoiceSampleFolders(app.log);
    // Takes into their scene folders and under the current names (2026-12-01); later changes keep them there.
    await placeAllStorylineTakes(app.log);
    await startTrashSweep(app.log, forgetOldSteps);
    // MP3 playback copies: put back what a restart interrupted and run the queue.
    await startAudioJobs(app.log);
    // AI prompts: mark what a restart cut off and answer what still waits.
    await startPrompts(app.log);
  } else {
    app.log.warn('DB_HOST is not set: skipping database migrations');
  }
  // The texts of the interface that the admin changed, put into this version's.
  await makeLocaleFiles(app.log);
  if (!sessionConfigured()) {
    app.log.error('SESSION_SECRET is missing or shorter than 32 characters: login is disabled');
  }
  await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
