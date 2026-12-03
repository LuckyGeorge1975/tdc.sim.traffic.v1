// Coarsen existing cells, never junctions or changes of road characteristics.
// Original geometry weights remain the bridge between map clicks and model cells.
export function aggregateFlowGraph(graph, targetLength) {
  if (!Number.isFinite(targetLength) || targetLength <= 0) throw Error('Ungültige Abschnittslänge.');
  const {cells, links, predecessors} = graph;
  const pairEdges = new Set(graph.pairs.map(([a,b])=>`${a}:${b}`));
  const same = (a,b) => ['road','kind','lanes','maxLanes','assumedLanes','waveSpeed'].every(key => a[key] === b[key])
    && Math.abs(a.speed-b.speed) < 1e-8 && Math.abs(a.capacity-b.capacity) < 1e-10;
  const follows = (a,b) => pairEdges.has(`${a}:${b}`) && links[a].length === 1 && predecessors[b].length === 1 && same(cells[a],cells[b]);
  const groups = [], seen = new Uint8Array(cells.length), mapping = new Int32Array(cells.length);
  const trace = first => {
    let id = first, group = [], length = 0;
    while (!seen[id]) {
      const cell = cells[id];
      if (group.length && length+cell.length > targetLength+1e-6) {groups.push(group);group=[];length=0;}
      seen[id]=1;group.push(id);length+=cell.length;
      const next = links[id][0];
      if (next === undefined || !follows(id,next)) break;
      id=next;
    }
    if (group.length) groups.push(group);
  };
  cells.forEach(c => {if (!seen[c.id] && (predecessors[c.id].length !== 1 || !follows(predecessors[c.id][0],c.id))) trace(c.id);});
  cells.forEach(c => {if (!seen[c.id]) trace(c.id);});
  const combined = groups.map((group,id) => {
    group.forEach(old => {mapping[old]=id;});
    const sum = key => group.reduce((n,old) => n+cells[old][key],0);
    return {...cells[group[0]], id, length:sum('length'), travelTime:sum('travelTime'),
      storage:sum('storage'), maxStorage:sum('maxStorage'), members:[...new Set(group.flatMap(old=>cells[old].members))]};
  });
  const remap = list => [...new Set(list.map(id=>mapping[id]))];
  const newLinks = combined.map(()=>[]), newPredecessors = combined.map(()=>[]);
  const connect = (a,b) => {if (!newLinks[a].includes(b)) {newLinks[a].push(b);newPredecessors[b].push(a);}};
  // Only boundaries between groups survive. A genuine directed cycle retains its closing edge.
  const internal = new Set(groups.flatMap(group=>group.slice(1).map((id,i)=>`${group[i]}:${id}`)));
  cells.forEach(c=>links[c.id].forEach(next=>{if (!internal.has(`${c.id}:${next}`)) connect(mapping[c.id],mapping[next]);}));
  const locations = Object.fromEntries(Object.entries(graph.locations).map(([id,parts])=>{
    const result=[];
    for (const part of parts) {
      const cell=mapping[part.cell];
      if (result.at(-1)?.cell === cell) result.at(-1).weight+=part.weight;
      else result.push({...part,cell});
    }
    return [id,result];
  }));
  return {...graph, cells:combined, locations, links:newLinks, predecessors:newPredecessors,
    step:combined.length ? Math.min(5,...combined.map(c=>.95*Math.min(c.length/c.speed,c.length/c.waveSpeed))) : 1,
    sources:remap(graph.sources), sinks:remap(graph.sinks),
    pairs:graph.pairs.filter(([a,b])=>!internal.has(`${a}:${b}`)).map(([a,b])=>[mapping[a],mapping[b]]),
    junctions:graph.junctions.map(j=>({...j,outputs:remap(j.outputs),rows:j.rows.map(row=>({...row,input:mapping[row.input],
      turns:row.turns.map(turn=>({...turn,target:mapping[turn.target]}))}))})),
    parameters:{...graph.parameters,aggregateLength:targetLength},
    aggregation:{originalCells:cells.length,combinedCells:combined.length,targetLength}};
}
