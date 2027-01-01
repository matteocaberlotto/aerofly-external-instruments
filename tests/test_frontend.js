/* Lightweight execution smoke test: DOM/Canvas stand-ins, not a visual browser test. */
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const script=fs.readFileSync(require('node:path').join(__dirname,'../web/app.js'),'utf8');
for(const view of ['all','dual','pfd','nd','map','sys','map-sys','diag']){
 let eventSource,render;
 const elements=new Map(),storage=new Map(),drawn=new Set(),classes=new Set(),scales=[],labels=[];let depth=0,drawCalls=0,currentCanvas=null;
 const ctx=new Proxy({}, {get(t,k){
   if(k==='save')return()=>depth++;
   if(k==='restore')return()=>{depth--;assert(depth>=0)};
   if(k==='scale')return(x,y)=>{assert(Number.isFinite(x)&&Number.isFinite(y));scales.push([currentCanvas,x,y])};
   if(k==='createLinearGradient')return()=>({addColorStop(){}});
   if(k==='fillText')return(label)=>{drawCalls++;drawn.add(currentCanvas);labels.push([currentCanvas,label])};
   if(k==='fillRect'||k==='stroke')return()=>{drawCalls++;drawn.add(currentCanvas)};
   return ()=>{};
 },set(){return true}});
 function element(id){if(!elements.has(id))elements.set(id,{clientWidth:view==='dual'?511:view==='map-sys'?(id==='map'?547:475):1024,clientHeight:view==='dual'?566:view==='map-sys'?(id==='map'?532:566):500,width:0,height:0,style:{},dataset:{},classList:{add(x){if(id==='body')classes.add(x)},remove(){},toggle(){}},addEventListener(){},replaceChildren(){},appendChild(){},getContext(){currentCanvas=id;return ctx}});return elements.get(id)}
 const sandbox={document:{body:element('body'),documentElement:element('html'),getElementById:element,querySelectorAll:()=>[],createElement:()=>element('image')},
   location:{search:'?view='+view},URLSearchParams,Math,Number,JSON,Map,devicePixelRatio:1,
   localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
   performance:{now:()=>2000},fetch:async()=>({json:async()=>[]}),requestAnimationFrame:cb=>render=cb,
   EventSource:function(){eventSource=this},setInterval:()=>{},console};
 vm.createContext(sandbox);vm.runInContext(script,sandbox);
 eventSource.onmessage({data:JSON.stringify({status:'live',demo:true,detail:'demo',frame:{aircraft:'test',lat:45.5,lon:12.3,heading:44,heading_true:47,track:50,pitch:3,bank:15,ias:220,gs:250,vs:500,altitude:6500,agl:6300,mach:.4,selected_heading:65,selected_altitude:9000,nav1:112.5,course1:40,ap:true,engine_running_1:true,engine_running_2:false,engine_throttle_1:.78,engine_throttle_2:0,throttle:.39,gear:.5,flaps:.25,parking_brake:false,on_ground:true,ground_state_estimate:'airborne',angle_of_attack:4.2}})});
 render(2000);assert.equal(depth,0);if(view!=='diag')assert(drawCalls>10);assert.equal(element('status').textContent,'● DEMO');
 if(view==='dual'){
  assert(classes.has('dual'));assert(!classes.has('single'));
  assert(drawn.has('pfd'));assert(drawn.has('nd'));assert(!drawn.has('map'));assert(!drawn.has('sys'));
  for(const id of ['pfd','nd']){
   const fitScale=scales.find(a=>a[0]===id);assert(fitScale);assert.equal(fitScale[1],fitScale[2]);assert(fitScale[1]>.99&&fitScale[1]<=1);
  }
  assert.equal(element('dualNdRange').textContent,'40 NM');
  element('dualNdPlus').onclick();assert.equal(element('dualNdRange').textContent,'20 NM');assert.equal(element('ndRange').textContent,'20 NM');
  assert.equal(JSON.parse(storage.get('afei.nd.range')),20);
  element('dualNdMinus').onclick();assert.equal(element('dualNdRange').textContent,'40 NM');
 }
 if(['all','sys','map-sys'].includes(view)){
  assert(drawn.has('sys'));
  const sysLabels=labels.filter(([id])=>id==='sys').map(([,label])=>String(label));
  for(const label of ['RUNNING','NOT RUNNING','78%','0%','INTERMEDIATE','50%','25%','OFF','AIRBORNE (EST.)','4.2°','39%'])assert(sysLabels.includes(label),view+': '+label);
  assert(!sysLabels.includes('LOCKED'));assert(!sysLabels.includes('ON GROUND'));
 }
 if(view==='map-sys'){
  assert(classes.has('map-sys'));assert(!classes.has('single'));
  assert(drawn.has('map'));assert(drawn.has('sys'));assert(!drawn.has('pfd'));assert(!drawn.has('nd'));
  const fitScale=scales.find(a=>a[0]==='sys');assert(fitScale);assert.equal(fitScale[1],fitScale[2]);assert(fitScale[1]>=.98);
 }
 if(view==='sys'){
  assert(classes.has('single'));assert(!drawn.has('map'));
  for(const [state,label,now] of [['ground','GROUND (EST.)',2040],['low_agl','LOW AGL',2080]]){
   labels.length=0;
   eventSource.onmessage({data:JSON.stringify({status:'live',demo:true,frame:{aircraft:'test',on_ground:true,ground_state_estimate:state}})});
   render(now);assert(labels.some(([id,value])=>id==='sys'&&value===label));
  }
  // Missing values must not silently become zero, stopped, or gear up.
  labels.length=0;
  eventSource.onmessage({data:JSON.stringify({status:'live',demo:true,frame:{aircraft:'test',on_ground:true}})});
  render(2120);
  const missing=labels.filter(([id])=>id==='sys').map(([,label])=>String(label));
  assert(missing.includes('NO DATA'));assert(missing.includes('GROUND STATE —'));
  assert(!missing.includes('NOT RUNNING'));assert(!missing.includes('UP'));assert(!missing.includes('0%'));
 }
 labels.length=0;
 eventSource.onerror();render(2160);assert.equal(depth,0);
 if(['all','sys','map-sys'].includes(view))assert(labels.some(([id,label])=>id==='sys'&&label==='NO LIVE DATA'));

 console.log('Frontend smoke:',view,'OK');
}
