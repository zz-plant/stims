// node try.mjs PORT MODE OPTS_JSON ids...   (cloud check, software drawing)
import {createRequire} from 'module'; import {readFileSync as rd} from 'fs';
const {chromium}=createRequire('/home/claude/stims/package.json')('playwright');const S='/mnt/project-files/stims/frame-cost/src/';
const [,,port,mode,opts,...ids]=process.argv;
const b=await chromium.launch({headless:true,args:['--no-sandbox','--enable-unsafe-webgpu','--ignore-gpu-blocklist','--mute-audio','--use-angle=vulkan','--enable-features=Vulkan','--disable-vulkan-surface','--disable-dawn-features=timestamp_quantization']});
const c=await b.newContext({viewport:{width:1000,height:700},deviceScaleFactor:1});await c.addInitScript(rd(S+'swap.js','utf8')+';'+rd(S+'hook.js','utf8'));
const p=await c.newPage();p.setDefaultTimeout(0);p.on('console',m=>/error|warn/.test(m.type())&&console.log('  ['+m.type()+']',m.text().slice(0,200)));
await p.goto(`http://127.0.0.1:${port}/robots.txt`);await p.evaluate(rd(S+'page-draw.js','utf8')+';0');
await p.evaluate(([i,o])=>{window.__go(i,o)},[ids,{mode,w:1366,h:768,step:6,quality:'performance',frames:8,skip:2,bursts:4,chunk:5,chunks:12,pre:3,iters:2,side:64,settle:400,boot:90000,...JSON.parse(opts)}]);
let n=0;for(let i=0;i<300;i++){await new Promise(r=>setTimeout(r,500));const [l,r,s,v]=await p.evaluate(n=>[window.__log,window.__R.slice(n),window.__size,window.__ver],n);for(const x of r)console.log(s,x.join(' '));n+=r.length;if(l==='done'){console.log(v);break}}
await b.close();
