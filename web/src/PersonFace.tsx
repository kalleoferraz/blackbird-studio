// A person of the app (not a character of the story): their round profile picture, else their initials.
import { useEffect, useState } from 'react';
import { Initials } from './characterArt.tsx';

/** `tiny` stands in a line of text, `big` in Account settings. The name is read from beside it, so the face itself is silent. */
export function PersonFace({ name, pictureId, size = 'tiny' }: { name: string; pictureId: string | null | undefined; size?: 'tiny' | 'big' }) {
  const [failed, setFailed] = useState(false); // offline, or the picture is gone: the initials stand in
  useEffect(() => setFailed(false), [pictureId]);
  return <span className={`avatar person ${size}`} aria-hidden="true">
    {pictureId && !failed ? <img src={`/api/pictures/${pictureId}`} alt="" onError={() => setFailed(true)} /> : <Initials name={name} colour="var(--text)" />}
  </span>;
}
