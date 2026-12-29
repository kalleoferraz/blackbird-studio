/**
 * A chapter's index in file and folder names: `01` to `99`, and for an appendix the number of the chapter before it with
 * its own letter (`00A` before chapter 1, `03B` after chapter 3), so that names sort in the story's order. Letters run
 * A to Z over the edition. `appendixes`: the positions of the edition's appendixes.
 */
export function chapterIndexLabel(position: number, appendix: boolean, appendixes: readonly number[]): string {
  const before = appendixes.filter((p) => p < position).length;
  if (appendix) return `${String(position - before - 1).padStart(2, '0')}${String.fromCharCode(65 + before)}`;
  return String(position - before).padStart(2, '0');
}
