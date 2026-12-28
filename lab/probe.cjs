// usage: node probe.cjs srcDir ticks seed|- step
const R=require('path').join(__dirname,'..'); const path=require('path');
const {ROOM,startColony,stopColony}=require(R+'/sim/world.cjs');
const {createTracker}=require(R+'/sim/inspect.cjs');
const con=globalThis.console;
(async()=>{
 const [src,t,seed,step]=process.argv.slice(2); const ticks=+t;
 const {server,errors,rooms}=await startColony({src:path.resolve(src),seed:seed==='-'?null:seed});
 const {db,env}=server.common.storage;
 const read=()=>db['rooms.objects'].find({room:{$in:rooms}});
 let o=await read(); const tr=createTracker(o); let dec={src:0,ctl:0,oth:0},last=null;
 const srcs=o.filter(x=>x.type==='source'&&x.room===ROOM), ctl=o.find(x=>x.type==='controller'&&x.room===ROOM);
 const d=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y));
 const rows=[];
 for(let i=1;i<=ticks;i++){
  await server.tick();
  const busy=[...new Set(o.filter(x=>x.type==='creep').map(x=>x.room))];
  o=await read(); const logs=busy.length?await env.hmget(env.keys.ROOM_EVENT_LOG,busy):[];
  tr.tick(o,logs.flatMap(l=>JSON.parse(l||'[]')));
  for(const e of o) if(e.type==='energy'){const n=Math.ceil(e.energy/999); dec[e.room===ROOM&&srcs.some(s=>d(s,e)<=2)?'src':e.room===ROOM&&d(ctl,e)<=4?'ctl':'oth']+=n;}
  if([2000,5000,10000,ticks].includes(i)){const q=tr.summary();con.log(`RESULT AT ${path.basename(path.resolve(src))} m${seed} t${i} ctrl ${q.used.controller} harv ${q.harvested} decay ${(100*q.used.decayed/q.harvested).toFixed(1)}% [src ${dec.src} ctl ${dec.ctl} oth ${dec.oth}] build ${q.used.buildings} creeps ${q.used.creeps} stored ${q.used.stored} ${['extension','container','tower','constructionSite'].map((t)=>t.slice(0,3)+o.filter((x)=>x.type===t).length).join(' ')} ${[...o.filter((x)=>x.type==='creep').reduce((m,x)=>{const r=x.name.split('-')[0].slice(0,4);return m.set(r,(m.get(r)||0)+1)},new Map())].map((e)=>e.join('')).join(' ')} err ${errors.length} ${errors[0]||''}`);}
  if(false){const s=tr.summary(); const c={};for(const x of o)if(x.type==='creep'){const r=x.name.split('-')[0];c[r]=(c[r]||0)+1;}
   const cu={h:s.harvested,c:s.used.controller,b:s.used.buildings,cr:s.bodies,...dec};
   const L=last||{h:0,c:0,b:0,cr:0,src:0,ctl:0,oth:0};
   const p=k=>k+':'+(cu[k]-L[k]); 
   const g=ty=>o.filter(x=>x.type===ty&&x.room===ROOM).length;
   const pile=(f)=>o.filter(x=>(x.type==='energy'||x.type==='container')&&f(x)).reduce((n,x)=>n+(x.energy||x.store&&x.store.energy||0),0);
   if(+(step||200)<ticks) con.log(i,['h','c','b','cr','src','ctl','oth'].map(p).join(' '),'| '+Object.entries(c).map(([k,v])=>k.slice(0,3)+k.slice(-1)+v).join(' '),'| ext',g('extension'),'cont',g('container'),'site',g('constructionSite'),'srcPile',pile(x=>srcs.some(s=>d(s,x)<=2)),'ctlPile',pile(x=>d(ctl,x)<=4));
   last=cu;}
 }
 stopColony(server);process.exit(0);
})().catch(e=>{con.error(e);process.exit(1)});
