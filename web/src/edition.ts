import { createContext, useContext } from 'react';
import type { Edition } from './types.ts';
/**
 * The edition a project's script is shown in. The browser keeps the last choice per project, so opening an
 * edition from Project Overview shows that edition in the script.
 */
const key = (projectId: string) => `edition:${projectId}`;

export function chosenEdition(projectId: string): string | null {
  try { return localStorage.getItem(key(projectId)); } catch { return null; }
}

export function chooseEdition(projectId: string, editionId: string): void {
  try { localStorage.setItem(key(projectId), editionId); } catch { /* storage refused: the default edition shows */ }
  window.dispatchEvent(new CustomEvent('edition-changed', { detail: { projectId, editionId } }));
}

/** `?edition=<id>` (or `&edition=` after another parameter) for the requests that work on one edition; empty for the default. */
export function editionParam(projectId: string, joiner: '?' | '&' = '?'): string {
  const id = chosenEdition(projectId);
  return id ? `${joiner}edition=${encodeURIComponent(id)}` : '';
}

/** The edition the script shows (null before it is known): set by the Script View. */
export const EditionCtx = createContext<Edition | null>(null);
export const useEdition = () => useContext(EditionCtx);
