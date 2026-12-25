// Flat one-colour icons, drawn in the quill's manner.
import type { ReactNode } from 'react';

/** A quill: the sign of a script view. The shaft runs to the tip, with the vane on one side, as on a real feather seen flat. */
export const QuillIcon = () => (
  <svg className="vt-quill" viewBox="2 112 592 592" aria-hidden="true">
    <path d="M498 138C500 200 480 250 450 298C425 338 398 368 370 392L275 405L356 424C325 478 280 522 232 542C198 556 168 550 142 538L160 525C205 440 270 350 345 280C405 225 455 185 498 138Z" />
    <path className="vt-shaft" d="M84 682C100 636 124 576 153 515C205 400 270 315 345 245C400 196 450 158 496 133" />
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
export const PersonIcon = () => (
  <Flat name="flat-icon"><circle cx="12" cy="7.5" r="5" /><path d="M3 22c0-5 4-8 9-8s9 3 9 8z" /></Flat>
);
export const FolderIcon = () => (
  <Flat name="flat-icon"><path d="M2 6a2 2 0 0 1 2-2h5l2.500 2.500H20a2 2 0 0 1 2 2H2z" /><path d="M2 10h20v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" /></Flat>
);
const Line = ({ children }: { children: ReactNode }) => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
/** A closed lock: a private chat. */
export const LockIcon = () => <Line><rect x="5" y="11" width="14" height="9.500" rx="2" /><path d="M8 11V7.500a4 4 0 0 1 8 0V11M12 15v2" /></Line>;
/** Two speech balloons: threads. */
export const ThreadsIcon = () => <Line><path d="M4.500 4h9A1.500 1.500 0 0 1 15 5.500v5a1.500 1.500 0 0 1-1.500 1.500H8l-3 2.700V12h-.5A1.500 1.500 0 0 1 3 10.500v-5A1.500 1.500 0 0 1 4.500 4z" /><path d="M18.200 9h1.300a1.500 1.500 0 0 1 1.500 1.500v5a1.500 1.500 0 0 1-1.500 1.500H19v3l-3.200-3h-4.300a1.500 1.500 0 0 1-1.300-.8" /></Line>;
/** A pencil: edit. */
export const PencilIcon = () => <Line><path d="M4 20l1-4.200L16.300 4.500a1.700 1.700 0 0 1 2.400 0l.8.8a1.700 1.700 0 0 1 0 2.400L8.200 19zM14.500 6.300l3.200 3.200" /></Line>;
/** Prompts for all assistants: a page with written lines. */
export const PromptsIcon = () => <Line><path d="M7 3.500h10A1.500 1.500 0 0 1 18.500 5v14a1.500 1.500 0 0 1-1.500 1.500H7A1.500 1.500 0 0 1 5.500 19V5A1.500 1.500 0 0 1 7 3.500zM9 8.500h6M9 12h6M9 15.500h3.500" /></Line>;
/** What the assistants cost: a coin with a dollar sign. */
export const CostsIcon = () => <Line><circle cx="12" cy="12" r="8.700" /><path d="M14.800 9.300c-.4-1-1.500-1.500-2.800-1.500-1.600 0-2.800.8-2.800 2.100 0 2.900 5.700 1.300 5.700 4.200 0 1.300-1.300 2.100-2.900 2.100-1.400 0-2.500-.6-2.900-1.600M12 6.200v11.600" /></Line>;
/** An assistant: a speech balloon with a spark in it. */
export const AssistantIcon = () => (
  <Flat name="vt-page"><path fillRule="evenodd" d="M5 3h14a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-6.500l-5 4v-4H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zm7 3l-1.300 3.200L7.500 10.500l3.200 1.300L12 15l1.300-3.200 3.200-1.300-3.200-1.300z" /></Flat>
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
export const ExportIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12.5v3A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5v-3" /><path d="M10 13V3.5" /><path d="M6.5 7L10 3.5L13.5 7" /></svg>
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
