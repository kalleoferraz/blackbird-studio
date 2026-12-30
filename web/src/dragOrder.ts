import { useRef, useState, type DragEvent } from 'react';
import type { Side } from './landing.ts';

const TYPE = 'application/x-index-row'; // Safari and Firefox start a drag only when it carries data

/**
 * Dragging the rows of a two-level list (chapters and segments, groups and documents). A parent is dropped before or after
 * another parent, wherever on it or its children the pointer is; a child before or after another child, or into a parent.
 * The place where the row would land is marked (`land-before`, `land-after`, `land-into`).
 */
export function useDragOrder(onDrop: (moved: { kind: 'parent' | 'child'; id: string }, target: string, side: Side) => void) {
  const drag = useRef<{ kind: 'parent' | 'child'; id: string } | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; side: Side } | null>(null);
  const end = () => { drag.current = null; setMoving(null); setOver(null); };
  const half = (e: DragEvent): Side => { const r = e.currentTarget.getBoundingClientRect(); return e.clientY > r.top + r.height / 2 ? 'after' : 'before'; };

  /** For the row that is dragged. */
  const source = (kind: 'parent' | 'child', id: string, enabled: boolean) => ({
    draggable: enabled,
    onDragStart: (e: DragEvent) => { drag.current = { kind, id }; e.dataTransfer.setData(TYPE, id); e.dataTransfer.effectAllowed = 'move'; setMoving(id); },
    onDragEnd: end,
  });
  /** For the block of a parent with its children, and for the block of a child. */
  const target = (kind: 'parent' | 'child', id: string) => {
    const side = (e: DragEvent): Side | null => { const d = drag.current; return !d || (kind === 'child' && d.kind === 'parent') ? null : d.kind === kind ? half(e) : 'into'; };
    return {
      onDragOver: (e: DragEvent) => {
        const s = side(e);
        if (!s) return; // the parent's block answers
        e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move';
        const next = drag.current!.id === id ? null : { id, side: s };
        setOver((o) => (o?.id === next?.id && o?.side === next?.side ? o : next));
      },
      onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o?.id === id ? null : o)); },
      onDrop: (e: DragEvent) => {
        const s = side(e), d = drag.current;
        if (!s || !d) return;
        e.preventDefault(); e.stopPropagation(); end();
        if (d.id !== id) onDrop(d, id, s);
      },
    };
  };
  const mark = (id: string) => (over?.id === id ? ` land-${over.side}` : '') + (moving === id ? ' dragging' : '');
  return { source, target, mark };
}
