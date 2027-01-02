import { registerEditionLinkRoutes } from './edition-links.js';
import { registerEditionRoutes } from './edition-routes.js';
import Fastify, { type FastifyInstance } from 'fastify';
import { registerAccountRoutes } from './account.js';
import { registerAdminRoutes } from './admin-routes.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerCharacterRoutes } from './characters.js';
import { registerErrorHandler } from './http.js';
import { registerIntegrationRoutes } from './integrations.js';
import { registerLocaleRoutes } from './locales.js';
import { registerLibraryRoutes } from './library.js';
import { registerModelRoutes } from './models.js';
import { registerAssistantRoutes } from './assistants.js';
import { registerChatRoutes } from './chats.js';
import { registerSuggestionRoutes } from './suggestions.js';
import { registerEnvRoutes } from './env.js';
import { registerThreadRoutes } from './threads.js';
import { registerNoteRoutes } from './notes.js';
import { registerReferenceRoutes } from './references.js';
import { registerDocumentRoutes } from './documents.js';
import { registerProjectRoutes } from './projects.js';
import { registerSnapshotRoutes } from './snapshots.js';
import { registerStoryRoutes } from './story.js';
import { registerTransferRoutes } from './transfer.js';
import { registerUndoRoutes } from './undo.js';
import { registerUi } from './ui.js';
import { registerVoiceRoutes } from './voices.js';

export function buildApp(): FastifyInstance {
  // The host sits behind a proxy: trust it for the client address (login rate limit). A forged
  // X-Forwarded-For can dodge the per-address limit, but not the per-account one.
  const app = Fastify({ logger: true, trustProxy: true });

  // GET / is the app itself (registerUi). The host's health check also does GET / on 127.0.0.1:<port> and needs a 200.

  app.get('/health', async () => ({
    status: 'ok',
    node: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    time: new Date().toISOString(),
  }));

  registerErrorHandler(app);
  registerAuthRoutes(app);
  registerAccountRoutes(app);
  registerAdminRoutes(app);
  registerLocaleRoutes(app);
  registerModelRoutes(app);
  registerIntegrationRoutes(app);
  registerTransferRoutes(app);
  registerProjectRoutes(app);
  registerUndoRoutes(app);
  registerStoryRoutes(app);
  registerEditionRoutes(app);
  registerEditionLinkRoutes(app);
  registerCharacterRoutes(app);
  registerVoiceRoutes(app);
  registerLibraryRoutes(app);
  registerNoteRoutes(app);
  registerReferenceRoutes(app);
  registerDocumentRoutes(app);
  registerAssistantRoutes(app);
  registerChatRoutes(app);
  registerSuggestionRoutes(app);
  registerThreadRoutes(app);
  registerEnvRoutes(app);
  registerSnapshotRoutes(app);
  registerUi(app);

  return app;
}
