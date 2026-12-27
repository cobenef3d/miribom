import type { ComponentChildren } from 'preact';

const PATHS = {
  back: 'M15 5l-7 7 7 7', undo: 'M9 7L4.5 11.5 9 16M5 11.5h9a5 5 0 010 10h-3', redo: 'M15 7l4.5 4.5L15 16M19 11.5h-9a5 5 0 000 10h3', save: 'M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19.5h14',
  camera: 'M4 8.5h3.6L9.2 6h5.6l1.6 2.5H20v10H4zM12 16.4a3.3 3.3 0 100-6.6 3.3 3.3 0 000 6.6z', upload: 'M12 16V5m0 0L7.5 9.5M12 5l4.5 4.5M5 19.5h14', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 6v12M6 12h12', minus: 'M6 12h12',
  split: 'M12 3.5v17M8.5 7H4.5v10h4M15.5 7h4v10h-4', eye: 'M3 12s3.4-5.8 9-5.8S21 12 21 12s-3.4 5.8-9 5.8S3 12 3 12zM12 14.6a2.6 2.6 0 100-5.2 2.6 2.6 0 000 5.2z', reset: 'M5 12a7 7 0 107-7 7 7 0 00-5.4 2.5M6 4v4h4', swap: 'M7 7h11l-3-3M17 17H6l3 3', check: 'M5 12.5l4.5 4.5L19 7.5', up: 'M6 14.5l6-6 6 6', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', person: 'M12 12.5a4 4 0 100-8 4 4 0 000 8zM4.5 20c.8-3.6 3.7-5.5 7.5-5.5s6.7 1.9 7.5 5.5',
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ n, s = 20 }: { n: IconName; s?: number }) => <svg class="ic" width={s} height={s} viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[n]} /></svg>;

export const IconButton = ({ n, label, onClick, disabled, cls = '', pressed }: { n: IconName; label: string; onClick: () => void; disabled?: boolean; cls?: string; pressed?: boolean }) =>
  <button type="button" class={`ib ${cls}`} aria-label={label} title={label} onClick={onClick} disabled={disabled} aria-pressed={pressed}><Icon n={n} /></button>;

/** Segmented control: one of several, with a sliding glass thumb. */
export function Segment<T extends string | number>({ items, value, onPick, label, cls = '' }: { items: { v: T; name: ComponentChildren; aria?: string }[]; value: T; onPick: (v: T) => void; label: string; cls?: string }) {
  const i = Math.max(0, items.findIndex((x) => x.v === value));
  return <div class={`seg ${cls}`} role="group" aria-label={label} style={{ '--n': items.length, '--i': i }}><i class="thumb" aria-hidden="true" />{items.map((x) => <button key={x.v} type="button" aria-pressed={x.v === value} aria-label={x.aria} onClick={() => onPick(x.v)}>{x.name}</button>)}</div>;
}
