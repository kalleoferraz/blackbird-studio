/** What the server and the web app both know about documents. */
export const DEFAULT_GROUPS = ['Research', 'Ideas'];

/**
 * In a document's text a library file is `file:<id>` and another document `doc:<id>`, as the target of a link or image;
 * a link to a heading of a document is `doc:<id>?h=<heading>`.
 */
export const DOCUMENT_LINK = /\]\((file|doc):([0-9A-Za-z#]+)(?=\)|\?|\s+["'])/g;

/** The ids of the library files a text links to. */
export const fileIdsIn = (text: string): string[] => [...new Set([...text.matchAll(DOCUMENT_LINK)].filter((m) => m[1] === 'file').map((m) => m[2]!))];

/** Rewrites every document and file link; `to` gives the new target, or null to leave the link as it is. */
export const mapLinks = (text: string, to: (kind: 'file' | 'doc', id: string) => string | null): string =>
  text.replace(DOCUMENT_LINK, (all, kind: 'file' | 'doc', id: string) => { const next = to(kind, id); return next === null ? all : `](${next}`; });

/** A citation in a document's text, `[@key]`: it names a source of the media project by its key. */
export const CITATION = /(?<!\\)\[@([^\s[\]\\|](?:[^[\]\\|\n]{0,22}[^\s[\]\\|])?)\](?!\()/g;
/** Whether a source's key can be written as a citation. */
export const citable = (key: string): boolean => new RegExp(`^${CITATION.source}$`).test(`[@${key}]`);
/** Keys are matched ignoring case and accents. */
export const foldKey = (key: string): string => key.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

const CODE = /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))|(`+)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\2(?!`)/gm;

/** Applies `fn` to the text outside code blocks and code spans, where citations count. */
function outsideCode(text: string, fn: (part: string) => string): string {
  let out = '', last = 0;
  for (const m of text.matchAll(CODE)) {
    out += fn(text.slice(last, m.index)) + m[0];
    last = m.index! + m[0].length;
  }
  return out + fn(text.slice(last));
}

/** The keys a text cites, folded. */
export function citedKeys(text: string): Set<string> {
  const out = new Set<string>();
  outsideCode(text, (part) => { for (const m of part.matchAll(CITATION)) out.add(foldKey(m[1]!)); return part; });
  return out;
}

/** The text with the citations of one key replaced. */
export const replaceCitations = (text: string, key: string, by: string): string =>
  outsideCode(text, (part) => part.replace(CITATION, (all, found: string) => (foldKey(found) === foldKey(key) ? by : all)));
/** The text with the citations of one key written with another. */
export const renameCitations = (text: string, from: string, to: string): string => replaceCitations(text, from, `[@${to}]`);

// ---- references to documents ------------------------------------------------------------

/** The key of a reference to a document: made from its group and title, so it follows both. */
export const documentKey = (group: string, title: string): string => `${group}_${title}`;
/** What a reference to a document is stored under (its shown key is made when read). */
export const storedDocumentKey = (documentId: string): string => `§${documentId.slice(-20)}`;

export const HEADING_MAX = 200;
/** A heading's words as shown, without Markdown marks. */
export const plainHeading = (markdown: string): string => markdown
  .replace(/<[^>]*>/g, '').replace(CITATION, '').replace(/!?\[((?:\\.|[^\]\\])*)\]\([^)]*\)/g, '$1').replace(/`+|\*+|~~/g, '')
  .replace(/(^|\W)_+(?=\S)/g, '$1').replace(/(?<=\S)_+(?=\W|$)/g, '').replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\s+/g, ' ').trim().slice(0, HEADING_MAX).trim();
/** Headings are matched ignoring case, accents and Markdown marks. */
export const headingKey = (heading: string): string => foldKey(heading.replace(/[*_`~\\]/g, '').replace(/\s+/g, ' '));

const FENCE = /^[ \t]*(```|~~~)[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gm;
export const HEADING_LINE = /^ {0,3}#{1,3}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm;

/** The H1, H2 and H3 headings of a text, each once. */
export function headingsOf(text: string): string[] {
  const out = new Map<string, string>();
  for (const m of text.replace(FENCE, '').matchAll(HEADING_LINE)) {
    const h = plainHeading(m[1]!);
    if (h && !out.has(headingKey(h))) out.set(headingKey(h), h);
  }
  return [...out.values()];
}

export interface OutlineEntry { level: 1 | 2 | 3; text: string }
/** A document's outline: every H1, H2 and H3 in the order of the text. */
export function outlineOf(text: string): OutlineEntry[] {
  return [...text.replace(FENCE, '').matchAll(HEADING_LINE)].flatMap((m) => {
    const words = plainHeading(m[1]!);
    return words ? [{ level: /#+/.exec(m[0])![0].length as 1 | 2 | 3, text: words }] : [];
  });
}

const encodeHeading = (h: string) => encodeURIComponent(h).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const decodeHeading = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };
/** The target of a link to a document, or to one of its headings. */
export const documentTarget = (documentId: string, heading?: string | null): string => `doc:${documentId}${heading ? `?h=${encodeHeading(heading)}` : ''}`;

export interface DocumentLink { documentId: string; heading: string | null }
/** The documents and headings a text links to, each once. */
export function documentLinksOf(text: string): DocumentLink[] {
  const out = new Map<string, DocumentLink>();
  outsideCode(text, (part) => {
    for (const m of part.matchAll(/\]\(doc:([0-9A-Z]{26})(?:\?h=([^\s)]*))?(?=\)|\s+["'])/g)) {
      const link = { documentId: m[1]!, heading: m[2] ? decodeHeading(m[2]) : null };
      out.set(`${link.documentId} ${headingKey(link.heading ?? '')}`, link);
    }
    return part;
  });
  return [...out.values()];
}

/** The colours text in a document can have, written as `<span style="color:red">…</span>`. */
export const FONT_COLORS = ['red', 'orange', 'green', 'blue', 'purple', 'gray'] as const;
