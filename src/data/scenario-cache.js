// Derived results only. Quota errors and browser eviction fall back to computing.
export class ScenarioCache {
  touch(){this.touched=Math.max(Date.now(),(this.touched || 0)+.001);return this.touched;}
  constructor(namespace,{indexedDB=globalThis.indexedDB,keyRange=globalThis.IDBKeyRange,limit=128*1024*1024,databaseName='traffic-lab-scenarios'}={}) {
    this.namespace=namespace;this.limit=limit;this.keyRange=keyRange;this.saved=new Set();
    this.database=indexedDB ? new Promise(resolve=>{
      const request=indexedDB.open(databaseName,2);
      request.onupgradeneeded=()=>{
        const db=request.result;
        if(db.objectStoreNames.contains('states'))db.deleteObjectStore('states');
        if(db.objectStoreNames.contains('meta'))db.deleteObjectStore('meta');
        db.createObjectStore('states',{keyPath:'key'}).createIndex('scenarioTime',['namespace','scenario','time']);
        db.createObjectStore('meta',{keyPath:'key'});
      };
      request.onsuccess=()=>{request.result.onversionchange=()=>request.result.close();resolve(request.result);};
      request.onerror=request.onblocked=()=>resolve(null);
    }).catch(()=>null) : Promise.resolve(null);
  }
  async get(scenario,target) {
    const db=await this.database;if(!db||!this.keyRange)return null;
    try{return await new Promise(resolve=>{
      const tx=db.transaction('states','readonly');
      const range=this.keyRange.bound([this.namespace,scenario,0],[this.namespace,scenario,target]);
      const request=tx.objectStore('states').index('scenarioTime').openCursor(range,'prev');
      request.onerror=()=>resolve(null);
      request.onsuccess=()=>{
        const row=request.result?.value;if(!row)return resolve(null);
        try{const store=db.transaction('meta','readwrite').objectStore('meta');store.put({key:row.key,bytes:row.bytes,touched:this.touch(),namespace:this.namespace});}catch{}
        resolve(row.state);
      };
      tx.onabort=()=>resolve(null);
    });}catch{return null;}
  }
  async put(scenario,states) {
    const db=await this.database;if(!db)return;
    const times=[...states.keys()].sort((a,b)=>a-b),latest=times.at(-1),rows=[];
    for(const time of times) {
      if(time%900&&time!==latest)continue;
      const key=this.namespace+':'+scenario+':'+time;
      if(this.saved.has(key))continue;
      const state=states.get(time),bytes=Object.values(state).reduce((sum,value)=>sum+(ArrayBuffer.isView(value)?value.byteLength:8),0);
      if(bytes>this.limit/2)continue;
      rows.push({key,namespace:this.namespace,scenario,time,state,bytes,touched:this.touch()});
    }
    if(!rows.length)return;
    try {
      const success=await new Promise(resolve=>{
        const tx=db.transaction(['states','meta'],'readwrite');
        for(const row of rows){tx.objectStore('states').put(row);tx.objectStore('meta').put({key:row.key,namespace:this.namespace,bytes:row.bytes,touched:row.touched});}
        tx.oncomplete=()=>resolve(true);tx.onabort=tx.onerror=()=>resolve(false);
      });
      if(!success)return;
      for(const row of rows)this.saved.add(row.key);
      await new Promise(resolve=>{
        const tx=db.transaction(['states','meta'],'readwrite'),meta=tx.objectStore('meta'),request=meta.getAll();
        request.onsuccess=()=>{
          let bytes=0;
          for(const row of request.result.sort((a,b)=>b.touched-a.touched)){
            if(row.namespace===this.namespace)bytes+=row.bytes;
            if(row.namespace!==this.namespace||bytes>this.limit){tx.objectStore('states').delete(row.key);meta.delete(row.key);this.saved.delete(row.key);}
          }
        };
        tx.oncomplete=tx.onabort=tx.onerror=resolve;
      });
    }catch{}
  }
}
