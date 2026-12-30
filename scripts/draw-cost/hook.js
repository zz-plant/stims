(()=>{const w=window;w.__ts=null;const C=w.GPUCommandEncoder?.prototype,V=w.GPUDevice?.prototype;
if(C&&V){const of=new WeakMap,mk=V.createCommandEncoder;V.createCommandEncoder=function(d){const e=mk.call(this,d);of.set(e,this);return e};
for(const k of ['beginRenderPass','beginComputePass']){const o=C[k];C[k]=function(d){const t=w.__ts;if(t&&of.get(this)===t.dev&&t.n+2<=t.max){d={...(d??{}),timestampWrites:{querySet:t.qs,beginningOfPassWriteIndex:t.n,endOfPassWriteIndex:t.n+1}};t.n+=2}return o.call(this,d)}}}
const g=HTMLCanvasElement.prototype.getContext;w.__gls=[];HTMLCanvasElement.prototype.getContext=function(k,...a){const c=g.call(this,k,...a);if(c&&/^webgl/.test(k)&&!w.__gls.includes(c))w.__gls.push(c);return c}})()
