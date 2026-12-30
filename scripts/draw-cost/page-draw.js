window.__R=[];window.__log='';window.__ver='';window.__plug=null;
/* o: mode gpu|cpu, w, h, step, quality, frames, skip, bursts, chunk, chunks, pre, iters (work in one reference pass), settle, boot */
window.__go=async(ids,o)=>{const sl=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>performance.now(),med=a=>{const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2};
const gpu=o.mode==='gpu',want=gpu?'webgpu':'webgl';let W,R,f,P=null;
localStorage.setItem('stims:milkdrop:ui','{"transitionMode":"cut"}');o.quality?localStorage.setItem('stims:quality-preset',o.quality):localStorage.removeItem('stims:quality-preset');
const boot=async()=>{P=null;f?.remove();f=document.createElement('iframe');f.width=o.w;f.height=o.h;f.style.border=0;document.body.replaceChildren(f);
f.src=`/?preset=krash-snowflake-halo&agent=true&renderer=${want}&lockQualityStep=${o.step}`;const t=now();let b='';
while(!(f.contentWindow.__STIMS_AGENT_RENDER_FRAMES__&&(b=f.contentWindow.stims?.agent?.state?.().backend)===want)){if(now()-t>o.boot)throw Error('boot: drew with '+(b||'nothing'));await sl(200)}
await sl(1500);W=f.contentWindow;R=W.__STIMS_AGENT_RENDER_FRAMES__;window.__ver=[...W.document.querySelectorAll('script[type=module][src]')].map(s=>s.src.split('/').pop()).join(',')};
/* A fixed fragment shader: keeps the card busy while a burst of frames queues up behind it, and shows clock speed, heat and other work on the card. */
const plug=dev=>{const m=dev.createShaderModule({code:`@vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{return vec4f(f32(i32(i&1u)*4-1),f32(i32(i>>1u)*4-1),0,1);}
@fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f{var a=p.xyx*.013;for(var i=0;i<${o.iters};i++){a=fract(a.yzx*1.37+a.zxy*a.xyz+vec3f(.11,.23,.37));}return vec4f(a,1);}`});
const pl=dev.createRenderPipeline({layout:'auto',vertex:{module:m,entryPoint:'v'},fragment:{module:m,entryPoint:'f',targets:[{format:'rgba8unorm'}]},primitive:{topology:'triangle-list'}});
const side=o.side??1024,tx=dev.createTexture({size:[side,side],format:'rgba8unorm',usage:20}),max=4096,qs=dev.createQuerySet({type:'timestamp',count:max});
return {dev,pl,view:tx.createView(),max,qs,rb:dev.createBuffer({size:max*8,usage:0x204}),mb:dev.createBuffer({size:max*8,usage:9}),each:0}};
const burst=async frames=>{const need=P.cpu*frames*1.3+3,n=P.each?Math.min(90,Math.max(8,Math.ceil(need/P.each))):8;const t={dev:P.dev,qs:P.qs,max:P.max,n:0};W.__ts=t;
{const e=P.dev.createCommandEncoder();for(let i=0;i<n;i++){const p=e.beginRenderPass({colorAttachments:[{view:P.view,loadOp:'clear',storeOp:'store'}]});p.setPipeline(P.pl);p.draw(3);p.end()}P.dev.queue.submit([e.finish()])}
const ends=[],c0=now();for(let i=0;i<frames;i++){R({frames:1,deltaMs:33.33,beatPulse:true});ends.push(t.n)}const cpu=(now()-c0)/frames;W.__ts=null;const used=t.n,e=P.dev.createCommandEncoder();
if(used>=P.max-1)throw Error('too many passes');e.resolveQuerySet(P.qs,0,used,P.rb,0);e.copyBufferToBuffer(P.rb,0,P.mb,0,used*8);P.dev.queue.submit([e.finish()]);await P.mb.mapAsync(1,0,used*8);const T=[...new BigUint64Array(P.mb.getMappedRange(0,used*8).slice(0))];P.mb.unmap();
const z=T.reduce((a,b)=>b&&b<a?b:a,T[0]),ms=T.map(x=>x&&x-z<60000000000n?Number(x-z)/1e6:NaN),plugEnd=k=>ms[2*k+1],each=(plugEnd(n-1)-plugEnd(1))/(n-2);
if(ends[0]===2*n)throw Error('no passes seen');const last=k=>{let m=0;for(let i=(k?ends[k-1]:2*n)+1;i<ends[k];i+=2)if(ms[i]>m)m=ms[i];return m};
const from=last(o.skip-1),to=last(frames-1),iv=[];for(let i=2*n;i<used;i+=2){const a=Math.max(from,ms[i]),b=Math.min(to,ms[i+1]);if(ms[i+1]>=ms[i]&&b>a)iv.push([a,b])}iv.sort((a,b)=>a[0]-b[0]);let busy=0,end=-1;for(const [a,b] of iv){if(b>end){busy+=b-Math.max(a,end);end=b}}
P.cpu=cpu;if(each>0)P.each=each;return {g:busy/(frames-o.skip),wall:(to-from)/(frames-o.skip),cpu,each,passes:(ends[frames-1]-ends[0])/2/(frames-1),n}};
const ref=()=>{const a=new Float64Array(64),q={x:.3,y:.7,z:.1};const t=now();for(let i=0;i<4e5;i++){const k=i&63;q.x=Math.sin(q.x+a[k])*.5+q.y;q.y=q.z*.9+a[(k+7)&63]*.1;q.z=Math.abs(q.x)%1;a[k]=q.z}return now()-t};
for(const id of ids){let row;const t0=now();try{if(!W){window.__log='boot';await boot()}window.__log='run';
let z=7;W.Math.random=()=>{z=z*16807%2147483647;return z/2147483647};
const t1=now();W.postMessage({type:'toil:load_preset',presetId:id},'*');while(W.document.querySelector('#stims-main')?.getAttribute('data-active-preset-id')!==id){if(now()-t1>20000)throw Error('did not load');await sl(30)}await sl(o.settle);
if(W.stims.agent.state().backend!==want)throw Error('drew with '+W.stims.agent.state().backend);W.__STIMS_AGENT_FREEZE_RENDERING__?.();
if(gpu){for(let i=0;i<3;i++){R({frames:o.pre,deltaMs:33.33,beatPulse:true});await sl(o.settle/4)}
const dev=W.__stage?.d;if(!dev)throw Error('nothing drew to the stage');if(!P||P.dev!==dev){P={...plug(dev),cpu:1};for(let i=0;i<3;i++)await burst(o.skip+2)}
const B=[];for(let i=0;i<o.bursts;i++){B.push(await burst(o.frames));const [a,b]=B.slice(-2);if(i>=2&&Math.abs(a.g-b.g)<=.05*Math.max(a.g,b.g))break;await sl(40)}
const L=B.slice(-5),g=med(L.map(b=>b.g));row=[id,g,(Math.max(...L.map(b=>b.g))-Math.min(...L.map(b=>b.g)))/g,med(L.map(b=>b.wall)),med(L.map(b=>b.cpu)),med(L.map(b=>b.each)),med(L.map(b=>b.passes)),B.length];window.__size=W.__stage.t.width+'x'+W.__stage.t.height}
else{const gl=[...W.__gls].filter(g=>!g.isContextLost()).sort((a,b)=>b.canvas.width*b.canvas.height-a.canvas.width*a.canvas.height)[0];if(!gl)throw Error('no WebGL context');
for(let i=0;i<3;i++){R({frames:o.pre,deltaMs:33.33,beatPulse:true});gl.finish();await sl(o.settle/4)}
const B=[],F=[ref()];for(let i=0;i<o.bursts;i++){const c=[];for(let j=0;j<o.chunks;j++){const t=now();R({frames:o.chunk,deltaMs:33.33,beatPulse:true});gl.readPixels(0,0,1,1,6408,5121,new Uint8Array(4));c.push((now()-t)/o.chunk);if(j%4===3)await sl(0)}c.sort((a,b)=>a-b);const k=c.slice(1,-2);B.push([k.reduce((a,b)=>a+b,0)/k.length,c[c.length-2]]);F.push(ref());const [a,b]=B.slice(-2);if(i&&Math.abs(a[0]-b[0])<=.05*Math.max(a[0],b[0]))break;await sl(20)}
const L=B.slice(-2),c=(L[0][0]+L[1][0])/2;row=[id,c,Math.abs(L[0][0]-L[1][0])/c,Math.max(...L.map(b=>b[1])),0,Math.min(...F),0,B.length];window.__size=gl.drawingBufferWidth+'x'+gl.drawingBufferHeight}
row=row.map((v,i)=>i&&i<7?+v.toFixed(4):v);row.push(Math.round(now()-t0));if(!(row[1]>0))throw Error('read '+row[1]);if(W.stims.agent.state().backend!==want)throw Error('left '+want)}
catch(e){row=[id,'E',String(e.message||e).replace(/\s+/g,' ').slice(0,60)];W=null}
window.__R.push(row)}f?.remove();window.__log='done'};
