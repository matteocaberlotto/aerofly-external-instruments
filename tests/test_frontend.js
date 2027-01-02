/* Lightweight execution smoke test: DOM/Canvas stand-ins, not a visual browser test. */
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const script=fs.readFileSync(require('node:path').join(__dirname,'../web/app.js'),'utf8');
const css=fs.readFileSync(require('node:path').join(__dirname,'../web/style.css'),'utf8');
assert.match(css,/\.single #diagPanel\.selected\s*\{\s*display:flex\s*\}/);
for(const view of ['all','dual','pfd','nd','map','sys','map-sys','diag']){
 let eventSource,render;
 const elements=new Map(),storage=new Map(),drawn=new Set(),classes=new Set(),selectedPanels=new Set(),scales=[],labels=[],dashes=[];let depth=0,drawCalls=0,currentCanvas=null;
 const ctx=new Proxy({}, {get(t,k){
   if(k==='save')return()=>depth++;
   if(k==='restore')return()=>{depth--;assert(depth>=0)};
   if(k==='scale')return(x,y)=>{assert(Number.isFinite(x)&&Number.isFinite(y));scales.push([currentCanvas,x,y])};
   if(k==='setLineDash')return(v)=>dashes.push([currentCanvas,Array.from(v)]);
   if(k==='createLinearGradient')return()=>({addColorStop(){}});
   if(k==='fillText')return(label)=>{drawCalls++;drawn.add(currentCanvas);labels.push([currentCanvas,label])};
   if(k==='fillRect'||k==='stroke')return()=>{drawCalls++;drawn.add(currentCanvas)};
   return ()=>{};
 },set(){return true}});
 function element(id){if(!elements.has(id))elements.set(id,{clientWidth:view==='dual'?511:view==='map-sys'?(id==='map'?547:475):1024,clientHeight:view==='dual'?566:view==='map-sys'?(id==='map'?532:566):500,width:0,height:0,style:{},dataset:{},classList:{add(x){if(id==='body')classes.add(x);if(x==='selected')selectedPanels.add(id)},remove(){},toggle(){}},addEventListener(){},replaceChildren(){},appendChild(){},getContext(){currentCanvas=id;return ctx}});return elements.get(id)}
 const sandbox={document:{body:element('body'),documentElement:element('html'),getElementById:element,querySelectorAll:()=>[],createElement:()=>element('image')},
   location:{search:'?view='+view},URLSearchParams,Math,Number,JSON,Map,devicePixelRatio:1,
   localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},
   performance:{now:()=>2000},fetch:async(url)=>({json:async()=>url==='/api/diagnostic'?{status:'live',detail:'test',frame:{selected_heading:90},raw:{autopilot_heading:0},route:{status:'saved',points:[],unresolved:[{id:'I04LY'}]}}:[]}),requestAnimationFrame:cb=>render=cb,
   EventSource:function(){eventSource=this},setInterval:()=>{},console};
 vm.createContext(sandbox);vm.runInContext(script,sandbox);
 vm.runInContext(`route={status:'demo',points:[{id:'WPTA',lat:45.45,lon:12.25},{id:'WPTB',lat:45.6,lon:12.4},{id:'WPTC',lat:45.7,lon:12.55}]}`,sandbox);
 assert.equal(vm.runInContext(`estimateNext({lat:45.5,lon:12.3,gs:250,track_true:40},route.points).id`,sandbox),'WPTB');
 assert.equal(vm.runInContext(`estimateNext({lat:10,lon:10,gs:250,track_true:40},route.points)`,sandbox),null);
 eventSource.onmessage({data:JSON.stringify({status:'live',demo:true,detail:'demo',frame:{aircraft:'test',lat:45.5,lon:12.3,heading:44,heading_true:47,track:50,track_true:53,wind_speed:18,wind_from_true:303,wind_from_mag:300,pitch:3,bank:15,ias:220,gs:250,vs:500,altitude:6500,agl:6300,mach:.4,selected_heading:65,selected_altitude:9000,nav1:112.5,course1:40,ap:true,engine_running_1:true,engine_running_2:false,engine_throttle_1:.78,engine_throttle_2:0,throttle:.39,gear:.5,flaps:.25,parking_brake:false,on_ground:true,ground_state_estimate:'airborne',angle_of_attack:4.2}})});
 render(2000);assert.equal(depth,0);if(view!=='diag')assert(drawCalls>10);assert.equal(element('status').textContent,'● DEMO');
 if(['all','dual','nd'].includes(view)){
   const ndLabels=labels.filter(([id])=>id==='nd').map(([,label])=>String(label));
   for(const label of ['WIND MAG','300° / 18 KT','DEMO ROUTE','NEXT EST. WPTB','WPTB'])assert(ndLabels.includes(label),view+': '+label);
 }
 if(['all','map','map-sys'].includes(view))assert(element('mapInfo').textContent.includes('DEMO ROUTE'));
 if(['all','dual','pfd'].includes(view)){
   const pfdLabels=labels.filter(([id])=>id==='pfd').map(([,label])=>String(label));
   assert(pfdLabels.includes('TRK MAG'));assert(!pfdLabels.includes('SELECTED HDG'));assert(!pfdLabels.includes('065°'));
 }
 assert(!labels.some(([id,label])=>id==='nd'&&label==='HDG 065°'));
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
 if(['nd','map','map-sys','all','dual'].includes(view)){
  vm.runInContext(`route.points[1].gap_before=true;route.unresolved=[{id:'I04LY',reason:'no_coordinates'}]`,sandbox);
  labels.length=0;dashes.length=0;render(2040);
  if(['nd','all','dual'].includes(view)){
   assert(labels.some(([id,label])=>id==='nd'&&label==='NEXT KNOWN WPTB'));
   assert(labels.some(([id,label])=>id==='nd'&&label==='DASHED = DIRECT'));
   assert(dashes.some(([id,ds])=>id==='nd'&&ds.join(',')==='7,6'));
  }
  if(['all','map','map-sys'].includes(view)){
   assert(dashes.some(([id,ds])=>id==='map'&&ds.join(',')==='7,6'));
   assert(element('mapInfo').textContent.includes('dashed = direct'));
  }
 }
 if(view==='nd'){
  // Do not leak a stale synthetic route after a live server restart;
  // no wind must render as unavailable rather than calm.
  labels.length=0;
  eventSource.onmessage({data:JSON.stringify({status:'live',demo:false,frame:{aircraft:'test',lat:45.5,lon:12.3,heading:44,heading_true:47,gs:250}})});
  render(2120);
  const values=labels.filter(([id])=>id==='nd').map(([,label])=>String(label));
  assert(values.includes('— KT'));assert(values.includes('ROUTE —'));
  assert(!values.includes('CALM'));assert(!values.includes('WPTB'));
 }
 labels.length=0;
 eventSource.onerror();render(2160);assert.equal(depth,0);
 if(['all','sys','map-sys'].includes(view))assert(labels.some(([id,label])=>id==='sys'&&label==='NO LIVE DATA'));

 if(view==='diag'){
  assert(selectedPanels.has('diagPanel'));assert(classes.has('single'));
  // Let the async diagnostic fetch settle before checking both columns.
  setImmediate(()=>{
   assert(element('norm').textContent.includes('I04LY'));
   assert(element('raw').textContent.includes('autopilot_heading'));
   assert(element('diagStatus').textContent.includes('LIVE'));
   console.log('Diagnostic columns: OK');
  });
 }
 console.log('Frontend smoke:',view,'OK');
}
