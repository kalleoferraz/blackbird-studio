export type Format = 'bold' | 'italic' | 'strike' | 'text' | 'h1' | 'h2' | 'h3' | 'bullets' | 'numbers' | 'quote' | 'indent' | 'outdent' | 'table' | 'divider' | 'undo' | 'redo';

/** What the document view asks of the formatted editor. Links are given in stored form (`file:<id>`, `doc:<id>`, web addresses). */
export interface EditorHandle {
  run: (format: Format) => void;
  selection: () => { text: string; href: string };
  /** Links the selection (or inserts `text` as a link); an empty address removes the link. */
  link: (href: string, text: string) => void;
  file: (id: string, name: string, image: boolean) => void;
  /** Colors the selected text; null removes the color. */
  color: (color: string | null) => void;
  /** Puts a citation of a source after the selection. */
  cite: (key: string) => void;
}
