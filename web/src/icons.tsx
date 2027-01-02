// Flat one-colour icons, drawn in the quill's manner.
import type { ReactNode } from 'react';
import type { CueType } from './types.ts';

/** The sign of a script view: a quill and the line it writes, gray, or for the script in focus the feather in yolk and the line in white (from Kalleo's drawing, 2026-12-26). */
export const QuillIcon = () => (
  <svg className="vt-quill" viewBox="1.55 0 24 24" aria-hidden="true">
    <path className="vt-feather" d="M3.95 22.63C3.95 22.08 4.62 20.26 5.33 18.89C5.71 18.15 5.99 17.66 6.5 16.83C7.98 14.4 10.86 10.91 12.86 9.11C13 8.99 13.21 8.8 13.32 8.7C13.81 8.25 14.88 7.36 15.88 6.56C16.1 6.38 16.1 6.36 15.93 6.43C14.39 7.04 12.72 8.19 11.12 9.75C10.54 10.32 10.1 10.78 9.58 11.38C8.92 12.14 8.22 13.02 7.71 13.74C7.67 13.8 7.59 13.91 7.54 13.98C6.6 15.32 5.8 16.78 5.51 17.68C5.45 17.85 5.44 17.78 5.44 17.34C5.44 14.59 7.11 10.99 9.83 7.89C9.95 7.76 10.08 7.61 10.13 7.55C11.23 6.21 13.65 4.13 15.02 3.35C15.08 3.31 15.16 3.26 15.2 3.23C15.32 3.14 16.23 2.65 16.68 2.42C18.8 1.36 20.96 0.69 22.88 0.51C23.02 0.5 23.04 0.5 23.1 0.55L23.16 0.61L23.13 0.8C23.03 1.51 22.6 2.69 22.14 3.52C21.06 5.45 19.81 6.43 16.98 7.56L16.82 7.63L16.95 7.63C17.09 7.63 17.53 7.59 17.77 7.54C17.84 7.53 18 7.51 18.12 7.49C18.78 7.38 19.75 7.11 20.4 6.86C20.52 6.81 20.62 6.78 20.62 6.79C20.68 6.84 20.46 7.61 20.26 8.05C19.47 9.8 18.21 10.98 16.56 11.52C16.1 11.67 15.17 11.9 14.42 12.03C13.76 12.15 13.76 12.15 14.34 12.22C15.22 12.32 16.1 12.26 17.16 12.03C17.37 11.98 16.59 12.93 15.98 13.46C15.03 14.3 14.06 14.82 12.66 15.23C8.77 16.38 7.38 17.27 5.86 19.6C5.52 20.11 5.1 20.77 4.73 21.39C4.58 21.63 4.37 21.98 4.25 22.18C4.13 22.37 4.02 22.55 4.01 22.58C3.98 22.64 3.95 22.66 3.95 22.63z" />
    <path className="vt-line" d="M14.18 23.38C17.01 22.3 18.22 20.93 17.38 19.79C16.93 19.19 15.78 18.94 14.25 19.1C11.18 19.42 7.69 20.29 5.95 21.16C5.69 21.29 5.68 21.28 5.89 21.11C7.04 20.12 9.85 18.93 12.41 18.36C16.26 17.49 18.84 17.95 19.35 19.58C19.83 21.12 17.58 22.8 14.19 23.45C13.83 23.52 13.83 23.51 14.18 23.38z" />
  </svg>
);

const Flat = ({ name, children }: { name: string; children: ReactNode }) => <svg className={name} viewBox="0 0 24 24" aria-hidden="true">{children}</svg>;

/** A page with a turned corner, the sign of a document; its lines are cut out as the quill's split is. */
export const PageIcon = () => (
  <Flat name="vt-page">
    <path fillRule="evenodd" d="M6 2h7v5.5a1.5 1.5 0 0 0 1.5 1.5H20v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM7.5 11.5v1.6h9v-1.6zM7.5 15v1.6h9V15zM7.5 18.4V20H13v-1.600z" />
    <path d="M14.4 2.3L19.7 7.6h-4.8a.5.5 0 0 1-.5-.5z" />
  </Flat>
);
/** The index: rows indented as its chapters, segments and scenes are. */
export const IndexIcon = () => (
  <Flat name="flat-icon"><circle cx="3.700" cy="4.600" r="1.900" /><rect x="7.500" y="3.200" width="14.500" height="2.800" rx="1.400" /><circle cx="8.200" cy="12" r="1.900" /><rect x="12" y="10.600" width="10" height="2.800" rx="1.400" /><circle cx="8.200" cy="19.400" r="1.900" /><rect x="12" y="18" width="10" height="2.800" rx="1.400" /></Flat>
);
/** A set of keys: two of them on a ring. */
export const KeysIcon = () => (
  <Flat name="flat-icon">
    <circle cx="7" cy="7" r="5.200" fill="none" stroke="currentColor" strokeWidth="1.600" />
    {['translate(7.500 9.500) scale(.85)', 'translate(10 7.500) rotate(-62) scale(.85)'].map((at) => <path key={at} transform={at} fillRule="evenodd" d="M0-4.400a4.400 4.400 0 0 1 1.100 8.660V9.200H4v2H1.100v2.300h3.500v2h-5.700V4.260A4.400 4.400 0 0 1 0-4.400zM0-2.200a2.200 2.200 0 1 0 0 4.400a2.200 2.200 0 0 0 0-4.400z" />)}
  </Flat>
);
export const PersonIcon = () => (
  <Flat name="flat-icon"><circle cx="12" cy="7.5" r="5" /><path d="M3 22c0-5 4-8 9-8s9 3 9 8z" /></Flat>
);
export const FolderIcon = () => (
  <Flat name="flat-icon"><path d="M2 6a2 2 0 0 1 2-2h5l2.500 2.500H20a2 2 0 0 1 2 2H2z" /><path d="M2 10h20v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" /></Flat>
);
const Line = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
/** Choosing among several: a list with two of its lines checked. */
export const ChooseIcon = () => <Line><path d="M3.500 6.500l1.800 1.800 3.200-3.600M3.500 13l1.800 1.800 3.200-3.600M12.500 6.500h8M12.500 13h8M12.500 19.300h8M4.500 19.300h2.500" /></Line>;
export const SearchIcon = () => <Line><circle cx="10.500" cy="10.500" r="6.300" /><path d="M15.200 15.200L20.500 20.500" /></Line>;
/** Prompts for all assistants: a page with written lines. */
export const PromptsIcon = () => <Line><path d="M7 3.500h10A1.500 1.500 0 0 1 18.500 5v14a1.500 1.500 0 0 1-1.500 1.500H7A1.500 1.500 0 0 1 5.500 19V5A1.500 1.500 0 0 1 7 3.500zM9 8.500h6M9 12h6M9 15.500h3.500" /></Line>;
/** What the assistants cost: a coin with a dollar sign. */
export const CostsIcon = () => <Line><circle cx="12" cy="12" r="8.700" /><path d="M14.800 9.300c-.4-1-1.500-1.500-2.800-1.500-1.600 0-2.800.8-2.800 2.100 0 2.900 5.700 1.300 5.700 4.200 0 1.300-1.300 2.100-2.900 2.100-1.400 0-2.500-.6-2.900-1.600M12 6.200v11.600" /></Line>;
/** The assistants: an outlined chat balloon, gray as the other icons, with a four-pointed star in yolk (after Kalleo's drawing, 2026-12-27). */
export const AssistantIcon = () => (
  <Flat name="vt-page assist-ic"><path fill="none" stroke="currentColor" strokeWidth="1.900" strokeLinejoin="round" d="M11.700 2.300a9.300 9.300 0 1 0 4.600 17.400L21.700 21.700l-1.900-5.200A9.300 9.300 0 0 0 11.700 2.300z" /><path className="assist-star" d="M11.70 5.20C10.64 9.35 9.45 10.54 5.30 11.60C9.45 12.66 10.64 13.85 11.70 18.00C12.76 13.85 13.95 12.66 18.10 11.60C13.95 10.54 12.76 9.35 11.70 5.20z" /></Flat>
);
/** A suggestion about a cue: the assistants' star in gray, with a plus at its lower right while it is open, a check mark once accepted, a cross once rejected. */
export const SuggestionIcon = ({ state }: { state: 'open' | 'accepted' | 'rejected' }) => (
  <svg className={`sug-ic ${state}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.900" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path fill="currentColor" stroke="none" d="M9.80 1.00C8.08 6.14 6.14 8.08 1.00 9.80C6.14 11.52 8.08 13.46 9.80 18.60C11.52 13.46 13.46 11.52 18.60 9.80C13.46 8.08 11.52 6.14 9.80 1.00z" />
    <path className="sug-sign" strokeWidth="2.800" d={{ open: 'M18.500 14.500v8M14.500 18.500h8', accepted: 'M14.300 18.800l2.900 2.900 5.300-6.500', rejected: 'M15.200 15.200l6.600 6.600M21.800 15.200l-6.600 6.600' }[state]} />
  </svg>
);
type Decision = 'open' | 'accepted' | 'rejected';
const DECISION: Record<Decision, string> = { open: 'M12 4.500v15M4.500 12h15', accepted: 'M4 12.800l5.200 5.200L20 6', rejected: 'M5.500 5.500l13 13M18.500 5.500l-13 13' };
/** The same in a list of suggestions, where the star would only repeat itself: a yolk plus, a green check mark or a red cross. */
export const DecisionIcon = ({ state }: { state: Decision }) => (
  <svg className={`sug-ic ${state}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.200" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path className="sug-sign" d={DECISION[state]} /></svg>
);
/** The sign with a number. One drawing: beside an icon, a browser moves text to a whole pixel, and the two no longer stand level. */
export const DecisionCount = ({ state, n }: { state: Decision; n: number }) => (
  <svg className={`sug-ic ${state}`} viewBox={`0 0 ${16 + String(n).length * 8.5} 16`} width={16 + String(n).length * 8.5} height="16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path className="sug-sign" strokeWidth="3.200" transform="translate(0 1.500) scale(.54167)" d={DECISION[state]} /><text x="15" y="12.650">{n}</text></svg>
);
/** An answer that was well done: an empty heart, or a full one in a soft red. */
export const HeartIcon = ({ on }: { on: boolean }) => (
  <svg className={`heart-ic${on ? ' on' : ''}`} viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.900" strokeLinejoin="round" aria-hidden="true"><path d="M12 20.300C5.600 15.700 2.900 12.500 2.900 8.900A4.900 4.900 0 0 1 12 6.400a4.900 4.900 0 0 1 9.100 2.500c0 3.600-2.700 6.800-9.100 11.400z" /></svg>
);
/** What counts in a table, the number or the percentage: a switch, with the one that counts on its knob. */
export const NumberPercentIcon = ({ relative }: { relative: boolean }) => (
  <svg className={`num-switch${relative ? ' relative' : ''}`} viewBox="0 0 34 18" width="34" height="18" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
    <rect className="track" x=".5" y=".5" width="33" height="17" rx="8.500" strokeWidth="1" /><circle className="knob" cx="9" cy="9" r="8" stroke="none" />
    <path className="number" transform="translate(4 4) scale(.41667)" d="M9.500 4L7.500 20M16.500 4l-2 16M4.500 9h16M3.500 15h16" />
    <g className="percent" transform="translate(20 4) scale(.41667)"><path d="M18.500 5L5.500 19" /><circle cx="7" cy="7.500" r="2.800" /><circle cx="17" cy="16.500" r="2.800" /></g></svg>
);
/** How many messages a talk has; one drawing, as DecisionCount. */
export const ChatCount = ({ n }: { n: number }) => (
  <svg viewBox={`0 0 ${16 + String(n).length * 8.5} 16`} width={16 + String(n).length * 8.5} height="16" fill="none" stroke="currentColor" strokeLinejoin="round" aria-hidden="true">
    <path strokeWidth="1.300" d="M3 2.900h7A1.700 1.700 0 0 1 11.700 4.600v4.600A1.700 1.700 0 0 1 10 10.900H6.700L3.900 13.400v-2.500H3A1.700 1.700 0 0 1 1.300 9.200V4.600A1.700 1.700 0 0 1 3 2.900z" /><text x="15" y="12.650">{n}</text></svg>
);
export const NoteIcon = () => (
  <Flat name="flat-icon"><path fillRule="evenodd" d="M5 3h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-6 5v-5H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM7 7.400V9h10V7.400zM7 11.200v1.600h6.500v-1.600z" /></Flat>
);
/** Three columns standing side by side. */
export const ColumnsIcon = () => (
  <Flat name="flat-icon"><rect x="2" y="4" width="5.600" height="16" rx="1.200" /><rect x="9.200" y="4" width="5.600" height="16" rx="1.200" /><rect x="16.400" y="4" width="5.600" height="16" rx="1.200" /></Flat>
);
/** A chevron to the left, or to the right, on a side panel that folds. */
export const ChevronIcon = ({ right }: { right?: boolean }) => (
  <Flat name="chevron-icon"><path d={right ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'} /></Flat>
);

/** An arrow going up out of a tray: the sign of exporting. Drawn in lines, as the balance icon is. */
export const ExportIcon = ({ size = 16 }: { size?: number }) => (
  <svg viewBox="0 0 20 20" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12.5v3A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5v-3" /><path d="M10 13V3.5" /><path d="M6.5 7L10 3.5L13.5 7" /></svg>
);

/** An arrow into a tray: import. */
export const ImportIcon = ({ size = 16 }: { size?: number }) => (
  <svg viewBox="0 0 20 20" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12.5v3A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5v-3" /><path d="M10 3.5V13" /><path d="M6.5 9.5L10 13l3.5-3.5" /></svg>
);

/** Arrows going apart from a line: a cut, the sign of splitting a cue. */
export const SplitIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3v14" /><path d="M7.5 10H2.5M4.5 7.5L2 10l2.5 2.5" /><path d="M12.5 10h5M15.5 7.5L18 10l-2.5 2.5" /></svg>
);
/** Arrows coming together at a line: the sign of merging two cues. */
export const MergeIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3v14" /><path d="M2 10h5.5M5 7.5L7.5 10 5 12.5" /><path d="M18 10h-5.5M15 7.5L12.5 10l2.5 2.5" /></svg>
);

const Eye = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
/** An open eye: an almond contour and a filled pupil. Shown while a password's characters are visible. */
export const EyeOpenIcon = () => (
  <Eye>
    <path d="M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" fill="currentColor" />
  </Eye>
);
/** The same eye struck through: the password's characters are hidden. The contour breaks around the stroke. */
export const EyeClosedIcon = () => (
  <Eye>
    <path d="M9.900 5.200A9.600 9.600 0 0 1 12 5c6.400 0 10 7 10 7a17.500 17.500 0 0 1-2.200 3.200M6.600 6.600C3.700 8.500 2 12 2 12s3.600 7 10 7a9.700 9.700 0 0 0 5.400-1.600" />
    <path d="M9.900 9.900a3 3 0 0 0 4.200 4.200z" fill="currentColor" />
    <path d="M3 3l18 18" />
  </Eye>
);

/** Simple monochrome type icons: a mouth for speech, a waveform for sfx, a note for music. */
export function TypeIcon({ type }: { type: CueType }) {
  return (
    <svg className="type-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {type === 'speech' && <><path d="M1.800 8c2.200-2.800 4.200-3.300 6.200-1.800 2-1.500 4-1 6.200 1.800-2.200 3.200-4.200 4-6.200 4S4 11.200 1.800 8Z" /><path d="M2 8h12" /></>}
      {type === 'sfx' && <path d="M2 7v2M4.500 5v6M7 2.500v11M9.500 4.500v7M12 6v4M14 7.500v1" />}
      {type === 'music' && <><path d="M6.200 12V3.500L13 2v8.500" /><circle cx="4.600" cy="12" r="1.700" /><circle cx="11.400" cy="10.500" r="1.700" /></>}
    </svg>
  );
}
