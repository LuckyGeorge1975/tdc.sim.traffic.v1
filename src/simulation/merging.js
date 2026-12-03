export const MERGE_STRATEGIES = {
  late: {label: 'Spätes Einfädeln', start: .72, end: .86},
  zipper: {label: 'Reißverschluss', start: .72, end: .86},
  early: {label: 'Frühes Einfädeln', start: .22, end: .43},
};

// Shares assume the same vehicle count per approach lane, ordered left to right.
export function laneComposition(lanes, heavyShare) {
  if (!Number.isInteger(lanes) || lanes < 1 || !Number.isFinite(heavyShare) || heavyShare < 0 || heavyShare > 1) throw Error('Ungültige Spurbelegung.');
  const truckLanes = heavyShare*lanes;
  return Array.from({length: lanes}, (_, index) => {
    const trucks = Math.max(0, Math.min(1, truckLanes-(lanes-1-index)));
    return {index, trucks, cars: 1-trucks};
  });
}

export function chooseMergeOrigin(strategy, candidates, {continuing, last = -1, burst = 0, born}) {
  if (!MERGE_STRATEGIES[strategy]) throw Error('Ungültiges Einfädelverfahren.');
  if (!candidates.length) return null;
  if (strategy === 'zipper') return candidates.find(i => i > last) ?? candidates[0];
  if (strategy === 'late' && candidates.includes(continuing)) {
    if (burst < 3 || candidates.length === 1) return continuing;
    candidates = candidates.filter(i => i !== continuing);
  }
  return candidates.reduce((a, b) => born(a) <= born(b) ? a : b);
}
