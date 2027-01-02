// Ctrl+? anywhere in the app: the shortcuts of the part in use (Bible, section 13, Keyboard). The script, the
// timeline, the assistants and a cue's audio settings have the same list under their (i), too.
import { useEffect, useRef, useState } from 'react';
import { tr } from './i18n.ts';
import { partInUse, type Part } from './keys/useKeyboard.ts';
import { ASSISTANTS, AUDIO, PAGE, SCRIPT, Sheet, TIMELINE, type Section } from './TimelineHelp.tsx';

const ROWS: Section[1] = [
  [['↑', '↓'], tr('Previous or next row')],
  [['→'], tr('Open the row, or go into it')],
  [['←'], tr('Close the row, or go to the one that holds it')],
];
const DIALOGS: Section = [tr('In a dialog'), [
  [['Tab', 'Shift+Tab'], tr('Next or previous field or button')],
  [['←', '→'], tr('From button to button')],
  [['Esc'], tr('Close it')],
]];
const SHEETS: Record<Part, [string, Section[]]> = {
  script: [tr('Script: shortcuts and tips'), SCRIPT],
  timeline: [tr('Timeline: shortcuts and tips'), TIMELINE],
  audio: [tr('Audio settings: shortcuts and tips'), AUDIO],
  assistants: [tr('Assistants: shortcuts and tips'), ASSISTANTS],
  index: [tr('Index: shortcuts'), [
    [tr('Chapters, segments and scenes'), [...ROWS, [['Enter'], tr('Open the segment, or open and close the row')], [['Tab', 'Shift+Tab'], tr('Next or previous open script or document')]]],
    [tr('Mouse'), [[[tr('Drag')], tr('Move a chapter or a segment')]]], PAGE]],
  documents: [tr('Documents: shortcuts'), [
    [tr('Documents'), [...ROWS, [['Enter'], tr('Open the document, or open and close the row')], [['Tab', 'Shift+Tab'], tr('Next or previous open script or document')]]], PAGE]],
  document: [tr('Text of a document: shortcuts'), [
    [tr('While writing'), [
      [['Ctrl/Cmd+S'], tr('Save')], [['Ctrl/Cmd+B'], tr('Bold')], [['Ctrl/Cmd+I'], tr('Italic')],
      [['Tab', 'Shift+Tab'], tr('Indent a list, or next cell of a table; elsewhere the next view')],
      [['Shift+Enter'], tr('New line')], [['Esc'], tr('Leave the text, so that the other keys work')]]], PAGE]],
  characters: [tr('Characters: shortcuts'), [
    [tr('Characters'), [[['↑', '↓', '←', '→'], tr('To the character beside')], [['Enter'], tr('Open the character')]]],
    [tr('In a character'), [
      [['Tab', 'Shift+Tab'], tr('Round Edit, Voice, Library files and Remove')], [['↑', '↓'], tr('Previous or next control')],
      [['←', '→', '−', '+'], tr('Move a slider')], [['Space'], tr('Tick a box, or open a ⋯ menu')], [['Esc'], tr('Back to all characters')]]],
    [tr('Mouse'), [[[tr('Drag a character')], tr('Onto a cue: it becomes its speaker')]]], PAGE]],
  flagged: [tr('Flagged: shortcuts'), [[tr('Flagged cues'), [...ROWS, [['Enter'], tr('Go to the cue, or open and close the row')]]], PAGE]],
  library: [tr('Library: shortcuts'), [
    [tr('Files'), [...ROWS, [['Enter'], tr('Open the file, or open and close the row')], [['Tab', 'Shift+Tab'], tr('Next or previous group: Edition, Project, Characters, Trash')]]],
    [tr('While a sound is in the bar'), [[['Space'], tr('Play or pause')], [['Esc'], tr('Close it, and back to its file')]]], PAGE]],
  notes: [tr('Notes: shortcuts'), [
    [tr('Notes'), [...ROWS, [['Space', 'Enter'], tr('Check or uncheck a task')], [['Tab', 'Shift+Tab'], tr('Round the filters, the search and the notes')], [['←', '→'], tr('Between the filters')]]],
    [tr('While writing'), [[['Ctrl/Cmd+Enter'], tr('Save')], [['Esc'], tr('Close without saving')]]], PAGE]],
  menu: [tr('Shortcuts'), [[tr('In a menu'), [[['↑', '↓'], tr('Previous or next item')], [['Enter'], tr('Choose it')], [['Esc'], tr('Close it')]]], DIALOGS, PAGE]],
  other: [tr('Shortcuts'), [[tr('Whole page'), [[['Tab', 'Shift+Tab'], tr('Next or previous field or button')], [['Enter'], tr('Press it')], [['Ctrl+?'], tr('This list')]]], DIALOGS]],
};

export function ShortcutSheet() {
  const [part, setPart] = useState<Part | null>(null), from = useRef<HTMLElement | null>(null);
  const shown = useRef(part); shown.current = part;
  const close = () => { setPart(null); const el = from.current; from.current = null; if (el?.isConnected) setTimeout(() => el.focus({ preventScroll: true }), 0); };
  const shut = useRef(close); shut.current = close;
  useEffect(() => {
    // The character, not the key, which stands elsewhere on other keyboards.
    const key = (e: KeyboardEvent) => {
      if (e.key !== '?' || !e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.record-bar')) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.repeat) return;
      if (shown.current) { shut.current(); return; }
      from.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      setPart(partInUse());
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  return part && <Sheet title={SHEETS[part][0]} sections={SHEETS[part][1]} onClose={close} />;
}
