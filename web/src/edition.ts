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
}
