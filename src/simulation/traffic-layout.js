// Lane identities run left to right. A roadway shift never changes that identity.
export const laneLabel = (index, {regular, maximum = regular}) => index >= regular
  ? `Seitenstreifen${maximum-regular > 1 ? ' '+(index-regular+1) : ''}` : `Spur ${regular-index}`;
export function trafficLayout({regular, maximum = regular, open = regular, kind = 'workzone', side = 'left', shift = 'none', shoulderEnabled = false}) {
  if (!Number.isInteger(regular) || regular < 1 || !Number.isInteger(maximum) || maximum < regular
    || !Number.isInteger(open) || open < 0 || open > maximum
    || !['workzone', 'shoulder-end'].includes(kind) || !['left', 'right'].includes(side)
    || !['none', 'left', 'right'].includes(shift) || kind === 'shoulder-end' && maximum === regular) throw Error('Ungültige Verkehrsführung.');
  if (kind === 'shoulder-end') { open = regular; side = 'right'; shoulderEnabled = true; }
  const approach = shoulderEnabled || open > regular ? maximum : regular;
  const outlets = Array.from({length: open}, (_, i) => side === 'left' ? approach-open+i : i);
  const targets = Array.from({length: approach}, (_, i) => open ? Math.max(outlets[0], Math.min(outlets.at(-1), i)) : null);
  const groups = outlets.map(continuing => ({continuing, origins: targets.flatMap((target, i) => target === continuing ? [i] : [])}));
  return {regular, maximum, approach, open, kind, side, shift, shoulderEnabled: approach > regular, outlets, targets, groups,
    closed: targets.flatMap((target, i) => target !== i ? [i] : [])};
}

export function roadwayOffset(shift, fraction) {
  const t = Math.max(0, Math.min(1, (fraction-.87)/.13));
  if (!t) return 0;
  return (shift === 'left' ? -1 : shift === 'right' ? 1 : 0)*.4*t*t*(3-2*t);
}

// Schematic spacing, not a measured worksite length. Each stage removes one lane.
export function mergeStages(layout, strategy = 'zipper') {
  if (!['early', 'late', 'zipper'].includes(strategy)) throw Error('Ungültiges Einfädelverfahren.');
  const count = layout.open ? layout.approach-layout.open : 0;
  return Array.from({length: count}, (_, index) => {
    const closing = layout.side === 'left' ? index : layout.approach-1-index;
    const continuing = closing+(layout.side === 'left' ? 1 : -1);
    const closure = .86-(count-1-index)*.60/count;
    return {index, closing, continuing, closure,
      gate: closure-.14/count,end:closure,
      earlyGate: Math.max(closure-.64/count,index ? (.86-(count-index)*.60/count)+.04 : .04),
      earlyEnd: Math.max(closure-.43/count,index ? (.86-(count-index)*.60/count)+.1 : .1)};
  });
}
