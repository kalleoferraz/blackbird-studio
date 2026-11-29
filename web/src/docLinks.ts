import { mapLinks } from '../../src/shared/documents.ts';
import { assetUrl } from './api.ts';

/** In the editor, links by id become addresses the browser understands. */
export const toEditor = (projectId: string, text: string) => mapLinks(text, (kind, id) => (kind === 'file' ? assetUrl(id) : `#/p/${projectId}/d/${id}`));

/** And back to links by id, as they are stored. */
export const toStored = (projectId: string, text: string) => text
  .replace(/\]\([^)\s]+/g, (target) => target.replace(/\\&(?![#\w]+;)/g, '&')) // the editor writes & in an address as \&
  .replace(/\]\(\/api\/assets\/([0-9A-Z]{26})\/file(?=\)|\s+["'])/g, '](file:$1')
  .replace(new RegExp(`\\]\\(#/p/${projectId}/d/([0-9A-Z]{26})(?=\\)|\\?|\\s+["'])`, 'g'), '](doc:$1');

/** Where a link in a document may lead: the web, mail, a file of the library or another document. */
export const safeLink = (href: string) => /^(https?:|mailto:)/i.test(href) || /^file:[0-9A-Z]{26}$/.test(href) || /^(doc:|#\/p\/[0-9A-Z]{26}\/d\/)[0-9A-Z]{26}(\?h=[^\s()]*)?$/.test(href) || /^\/api\/assets\/[0-9A-Z]{26}\/file$/.test(href);
