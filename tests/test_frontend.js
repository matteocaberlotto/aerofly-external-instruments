/* Lightweight execution smoke test: DOM/Canvas stand-ins, not a visual browser test. */
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const script=fs.readFileSync(require('node:path').join(__dirname,'../web/app.js'),'utf8');
for(const view of ['all','dual','pfd','nd','map','diag']){
 let eventSource,render;
 const elements=new Map(),storage=new Map(),drawn=new Set(),classes=new Set(),scales=[];let depth=0,drawCalls=0,currentCanvas=null;
 const ctx=new Proxy({}, {get(t,k){
   if(k==='save')return()=>depth++;
   if(k==='restore')return()=>{depth--;assert(depth>=0)};
   if(k==='scale')return(x,y)=>{assert(Number.isFinite(x)&&Number.isFinite(y));scales.push([currentCanvas,x,y])};
   if(k==='createLinearGradient')return()=>({addColorStop(){}});
   if(k==='fillText'||k==='fillRect'||k==='stroke')return()=>{drawCalls++;drawn.add(currentCanvas)};
   return ()=>{};
 },set(){return true}});
 function element(id){if(!elements.has(id))elements.set(id,{clientWidth:view==='dual'?511:1024,clientHeight:view==='dual'?566:500,width:0,height:0,style:{},dataset:{},classList:{add(x){if(id==='body')classes.add(x)},remove(){},toggle(){}},addEventListener(){},replaceChildren(){},appendChild(){},getContext(){currentCanvas=id;return ctx}});return elements.get(id)}
 const sandbox={document:{body:element('body'),documentElement:element('html'),getElementById:element,querySelectorAll:()=>[],createElement:()=>element('image')},
   location:{search:'?view='+view},URLSearchParams,Math,Number,JSON,Map,devicePixelRatio:1,
   localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
   performance:{now:()=>2000},fetch:async()=>({json:async()=>[]}),requestAnimationFrame:cb=>render=cb,
   EventSource:function(){eventSource=this},setInterval:()=>{},console};
 vm.createContext(sandbox);vm.runInContext(script,sandbox);
 eventSource.onmessage({data:JSON.stringify({status:'live',demo:true,detail:'demo',frame:{aircraft:'test',lat:45.5,lon:12.3,heading:44,heading_true:47,track:50,pitch:3,bank:15,ias:220,gs:250,vs:500,altitude:6500,agl:6300,mach:.4,selected_heading:65,selected_altitude:9000,nav1:112.5,course1:40,ap:true}})});
 render(2000);assert.equal(depth,0);if(view!=='diag')assert(drawCalls>10);assert.equal(element('status').textContent,'● DEMO');
 if(view==='dual'){
  assert(classes.has('dual'));assert(!classes.has('single'));
  assert(drawn.has('pfd'));assert(drawn.has('nd'));assert(!drawn.has('map'));
  for(const id of ['pfd','nd']){
   const fitScale=scales.find(a=>a[0]===id);assert(fitScale);assert.equal(fitScale[1],fitScale[2]);assert(fitScale[1]>.99&&fitScale[1]<=1);
  }
  assert.equal(element('dualNdRange').textContent,'40 NM');
  element('dualNdPlus').onclick();assert.equal(element('dualNdRange').textContent,'20 NM');assert.equal(element('ndRange').textContent,'20 NM');
  assert.equal(JSON.parse(storage.get('afei.nd.range')),20);
  element('dualNdMinus').onclick();assert.equal(element('dualNdRange').textContent,'40 NM');
 }
 eventSource.onerror();render(2040);assert.equal(depth,0);
 console.log('Frontend smoke:',view,'OK');
}
