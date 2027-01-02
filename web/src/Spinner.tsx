// The blackbird spinner: the logo, whose yolk ring turns with a round head and a fading tail, while the bird sits still and blinks.
import { tr } from './i18n.ts';
import type { CSSProperties } from 'react';
import bird from './spinner-bird.svg';

/** The spinner's picture, to have it at hand before the server goes away for an update. */
export const spinnerPicture = bird;
const SIZES = { page: 120, panel: 64, small: 26 } as const;

/** Shown while something loads. `page` fills the space it is in; `small` stands in a line or a menu; `text` says what is waited for. */
export function Spinner({ size = 'panel', px, text }: { size?: keyof typeof SIZES; px?: number; text?: string }) {
  return (
    <div className={`spinner sp-${size}`} role="status" aria-label={text ?? tr('Loading')} style={{ '--sp': `${px ?? SIZES[size]}px` } as CSSProperties}>
      <span className="sp-badge" aria-hidden="true"><img src={bird} alt="" draggable={false} /><span className="sp-ring" /></span>
      {text && <span className="muted small">{text}</span>}
    </div>
  );
}
