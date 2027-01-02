'use strict';
const $=id=>document.getElementById(id);
const TAU=Math.PI*2, R=Math.PI/180, WHITE='#e6f4fb', MUTED='#8ca9ba', CYAN='#55e1f6', GREEN='#74f0b0', MAG='#ff83d8', AMBER='#ffc168';
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const wrap=x=>(x%360+360)%360, diff=(a,b)=>wrap(a-b+180)-180;
const fmt=(x,n=0)=>finite(x)?x.toFixed(n):'—';
const signed=x=>finite(x)?(x>0?'+':'')+Math.round(x):'—';
const hdg=x=>finite(x)?String(Math.round(wrap(x))%360||360).padStart(3,'0'):'---';
const params=new URLSearchParams(location.search);
const view=['all','dual','pfd','nd','map','sys','map-sys','diag'].includes(params.get('view'))?params.get('view'):'all';
if(view==='dual'||view==='map-sys')document.body.classList.add(view);
else if(view!=='all'){document.body.classList.add('single');$(view+'Panel').classList.add('selected')}
document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('active',a.dataset.view===view));
$('full').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen()}catch{}};
function pref(k, fallback){try{return JSON.parse(localStorage.getItem('afei.'+k))??fallback}catch{return fallback}}
function save(k,v){try{localStorage.setItem('afei.'+k,JSON.stringify(v))}catch{}}
let packet={status:'waiting',detail:'Waiting for server',frame:{}}, arrival=0, trackHistory=[], lastTrack=null;
let allPOIs=[], near=[], lastNear=0, lastAircraft='';
const ranges=[5,10,20,40,80,160,320];
let rIndex=ranges.indexOf(pref('nd.range',40)); if(rIndex<0)rIndex=3;
function setRange(x){rIndex=clamp(x,0,ranges.length-1);const label=ranges[rIndex]+' NM';$('ndRange').textContent=label;$('dualNdRange').textContent=label;save('nd.range',ranges[rIndex])}
setRange(rIndex);
$('ndMinus').onclick=()=>setRange(rIndex+1);$('ndPlus').onclick=()=>setRange(rIndex-1);$('ndRange').onclick=()=>setRange((rIndex+1)%ranges.length);
$('dualNdMinus').onclick=$('ndMinus').onclick;$('dualNdPlus').onclick=$('ndPlus').onclick;$('dualNdRange').onclick=$('ndRange').onclick;
let zoom=clamp(Number(pref('map.zoom',9))||9,3,15), follow=true, basemap=pref('map.basemap',false)===true, center=null, tileCache=new Map();
function toggleTiles(){ $('tiles').textContent='Basemap: '+(basemap?'on':'off');$('tiles').classList.toggle('active',basemap);$('osmCredit').hidden=!basemap;if(!basemap){$('tileLayer').replaceChildren();tileCache.clear();}}
toggleTiles();
$('tiles').onclick=()=>{basemap=!basemap;save('map.basemap',basemap);toggleTiles()};
function setZoom(z){zoom=clamp(z,3,15);save('map.zoom',zoom)}
$('mapMinus').onclick=()=>setZoom(zoom-1);$('mapPlus').onclick=()=>setZoom(zoom+1);
$('follow').classList.add('active');
$('follow').onclick=()=>{follow=!follow;$('follow').classList.toggle('active',follow);if(follow&&validPosition(packet.frame))center=[packet.frame.lat,packet.frame.lon]};
$('map').addEventListener('wheel',e=>{e.preventDefault();setZoom(zoom+(e.deltaY<0?1:-1))},{passive:false});
let drag=null;
$('map').addEventListener('pointerdown',e=>{if(!center)return;drag={x:e.clientX,y:e.clientY};$('map').setPointerCapture(e.pointerId);follow=false;$('follow').classList.remove('active')});
$('map').addEventListener('pointermove',e=>{if(!drag||!center)return;const p=project(center[0],center[1],zoom);center=unproject(p.x-(e.clientX-drag.x),p.y-(e.clientY-drag.y),zoom);drag={x:e.clientX,y:e.clientY}});
for(const event of ['pointerup','pointercancel','lostpointercapture'])$('map').addEventListener(event,()=>drag=null);
function validPosition(d){return finite(d.lat)&&finite(d.lon)}
function bearing(lat1,lon1,lat2,lon2){
 const a=lat1*R,b=lat2*R,l=diff(lon2,lon1)*R;
 const h=Math.sin((b-a)/2)**2+Math.cos(a)*Math.cos(b)*Math.sin(l/2)**2;
 return [3440.065*2*Math.asin(Math.sqrt(clamp(h,0,1))),wrap(Math.atan2(Math.sin(l)*Math.cos(b),Math.cos(a)*Math.sin(b)-Math.sin(a)*Math.cos(b)*Math.cos(l))/R)];
}
function nearby(lat,lon,maxNM=500){
 const dlat=maxNM/60,dlon=Math.min(180,dlat/Math.max(.05,Math.cos(lat*R)));
 return allPOIs.filter(p=>Math.abs(p.lat-lat)<=dlat&&Math.abs(diff(p.lon,lon))<=dlon).map(p=>{const [dist,brg]=bearing(lat,lon,p.lat,p.lon);return {...p,dist,brg}}).filter(p=>p.dist<=maxNM).sort((a,b)=>a.dist-b.dist).slice(0,800);
}
fetch('/api/pois').then(r=>r.json()).then(p=>{allPOIs=p;lastNear=0}).catch(()=>{});
// Saved Navigation-menu plan, explicitly distinct from active FMC legs.
let route={status:'waiting',points:[]};
async function refreshRoute(){
 try{
  const result=await (await fetch('/api/route')).json();
  if(!result||!Array.isArray(result.points))throw Error('Invalid route response');
  route={...result,points:result.points.filter(p=>p&&typeof p.id==='string'&&validPosition(p)&&Math.abs(p.lat)<=90&&Math.abs(p.lon)<=180).slice(0,500)};
 }catch{route={status:'unavailable',points:[]}}
}
if(['all','dual','nd','map','map-sys'].includes(view)){refreshRoute();setInterval(refreshRoute,3000)}
function activeRoutePoints(){
 // A server restart may switch demo/live mode before the next route poll.
 // Never display the other mode's route even during that short interval.
 return (packet.demo===true&&route.status==='demo')||(packet.demo===false&&route.status==='saved')?route.points:[];
}
function routeLabel(){
 if(route.status==='demo'&&packet.demo!==true||route.status==='saved'&&packet.demo!==false)return 'ROUTE —';
 if(route.status==='demo')return 'DEMO ROUTE';
 if(route.status==='saved')return 'SAVED ROUTE';
 if(route.status==='no_route')return 'NO SAVED ROUTE';
 if(route.status==='disabled')return 'ROUTE OFF';
 return 'ROUTE —';
}
function estimateNext(d,points=activeRoutePoints()){
 if(!validPosition(d)||points.length<2)return null;
 // Local aircraft-centred coordinates, distances in NM. Pick the nearest
 // compatible saved leg, never claim knowledge of the actual FMC active leg.
 const positions=points.map(p=>{const [dist,brg]=bearing(d.lat,d.lon,p.lat,p.lon);return {dist,brg,x:dist*Math.sin(brg*R),y:dist*Math.cos(brg*R)}});
 let best=null;
 for(let i=0;i<positions.length-1;i++){
  const a=positions[i],b=positions[i+1],dx=b.x-a.x,dy=b.y-a.y,len2=dx*dx+dy*dy;
  if(len2<.0001)continue;
  const t=-(a.x*dx+a.y*dy)/len2;
  if(t>1.02||t<-.25)continue;
  const localCourse=wrap(Math.atan2(dx,dy)/R);
  if(finite(d.track_true)&&finite(d.gs)&&d.gs>30&&Math.abs(diff(localCourse,d.track_true))>100)continue;
  const p=clamp(t,0,1),dist=Math.hypot(a.x+p*dx,a.y+p*dy);
  if(dist>15)continue;
  if(!best||dist<best.score-.05||(Math.abs(dist-best.score)<=.05&&i>best.i))best={score:dist,i};
 }
 if(!best)return null;
 let index=best.i+1;
 if(positions[index].dist<.4){if(index+1>=points.length)return null;index++}
 const p=positions[index],minutes=finite(d.gs)&&d.gs>10&&(!finite(d.track_true)||Math.abs(diff(p.brg,d.track_true))<90)?p.dist/d.gs*60:null;
 return {index,id:points[index].id,dist:p.dist,minutes,gap:points[index].gap_before===true};
}
function etaText(minutes){
 if(!finite(minutes))return 'ETE —';
 if(minutes>=600)return 'ETE >10h';
 const n=Math.max(0,Math.round(minutes));
 return 'ETE '+(n>=60?Math.floor(n/60)+'h '+String(n%60).padStart(2,'0')+'m':n+'m');
}
function routePoint(c,p,x,y,selected,label=true){
 const r=selected?7:5;
 polygon(c,[[x,y-r],[x+r,y],[x,y+r],[x-r,y]],'#09121c',MAG,selected?2.2:1.5);
 if(!label)return;
 // Outline label makes names readable over both map tiles and dark ND.
 c.font='650 11px "Segoe UI",system-ui,sans-serif';c.textAlign='left';c.textBaseline='middle';
 c.lineWidth=3;c.strokeStyle='#07101a';c.strokeText(p.id.slice(0,14),x+8,y-9);
 text(c,p.id.slice(0,14),x+8,y-9,11,MAG,'left',650);
}
function routeLeg(c,x1,y1,x2,y2,gap,width){
 c.save();c.setLineDash(gap?[7,6]:[]);line(c,x1,y1,x2,y2,MAG,width);c.restore();
}
function windIndicator(c,d,x,y){
 const mag=finite(d.wind_from_mag),direction=mag?d.wind_from_mag:d.wind_from_true;
 text(c,mag?'WIND MAG':'WIND TRUE',x,y,10,MUTED,'left',650);
 if(!finite(d.wind_speed)){text(c,'— KT',x,y+17,15,MUTED,'left',650);return}
 const calm=d.wind_speed<.2;
 text(c,calm?'CALM':hdg(direction)+'° / '+Math.round(d.wind_speed)+' KT',x,y+17,15,CYAN,'left',650);
 // Direction is meteorological FROM; arrow points where air is moving TO.
 const angle=mag&&finite(d.heading)?d.wind_from_mag-d.heading:finite(d.wind_from_true)&&finite(d.heading_true)?d.wind_from_true-d.heading_true:null;
 if(!calm&&finite(angle)){
  c.save();c.translate(x+129,y+14);c.rotate((angle+180)*R);
  line(c,0,13,0,-12,CYAN,1.8);polygon(c,[[0,-15],[-5,-6],[5,-6]],CYAN);c.restore();
 }
}
const events=new EventSource('/api/events');
events.onmessage=e=>{
 try{
  packet=JSON.parse(e.data);arrival=performance.now();const d=packet.frame||{};
  $('aircraft').textContent=d.aircraft||'—';
  $('status').textContent=packet.demo&&packet.status==='live'?'● DEMO':packet.status==='live'?'● LIVE':packet.status.toUpperCase();
  $('status').className=packet.status==='live'?(packet.demo?'demo':'live'):'';
  $('detail').textContent=packet.detail+(finite(d.hz)?'  ·  '+d.hz.toFixed(1)+' Hz':'')+(packet.demo?'  ·  SYNTHETIC DATA':'');
  if(packet.status==='live'&&validPosition(d)){
   const last=trackHistory.at(-1), now=performance.now();
   if(lastAircraft!==d.aircraft||(last&&bearing(last[0],last[1],d.lat,d.lon)[0]>5)){trackHistory=[];lastTrack=null;lastNear=0}
   lastAircraft=d.aircraft;
   if(!lastTrack||now-lastTrack>1000){trackHistory.push([d.lat,d.lon]);if(trackHistory.length>1800)trackHistory.shift();lastTrack=now}
   if(follow||!center)center=[d.lat,d.lon];
   if(now-lastNear>1000){near=nearby(d.lat,d.lon);lastNear=now}
  }
 }catch{}
};
events.onerror=()=>{packet={...packet,status:'offline',detail:'Instrument server disconnected'};$('status').textContent='OFFLINE';$('status').className='';$('detail').textContent=packet.detail};
const isLive=()=>packet.status==='live'&&performance.now()-arrival<2000;
function canvasSize(id){
 let c=$(id);if(!c.clientWidth||!c.clientHeight)return null;
 const w=c.clientWidth,h=c.clientHeight,dpr=Math.min(devicePixelRatio||1,2);
 if(c.width!==Math.round(w*dpr)||c.height!==Math.round(h*dpr)){c.width=Math.round(w*dpr);c.height=Math.round(h*dpr)}
 let ctx=c.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);return [ctx,w,h];
}
function text(ctx,s,x,y,size=16,color=WHITE,align='center',weight=500){
 ctx.font=weight+' '+size+'px "Segoe UI",system-ui,sans-serif';ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='middle';ctx.fillText(String(s),x,y)
}
function line(ctx,x1,y1,x2,y2,color=WHITE,width=1.5){ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke()}
function rect(ctx,x,y,w,h,fill,stroke=null,width=1){if(fill){ctx.fillStyle=fill;ctx.fillRect(x,y,w,h)}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.strokeRect(x,y,w,h)}}
function polygon(ctx,pts,fill,stroke=null,width=1.5){ctx.beginPath();pts.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();if(fill){ctx.fillStyle=fill;ctx.fill()}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke()}}
function clip(ctx,x,y,w,h){ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip()}
function roundRect(ctx,x,y,w,h,r,fill,stroke){ctx.beginPath();ctx.roundRect(x,y,w,h,r);if(fill){ctx.fillStyle=fill;ctx.fill()}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=1.2;ctx.stroke()}}
function fit(ctx,w,h,baseW,baseH){let s=Math.min(w/baseW,h/baseH);ctx.translate((w-baseW*s)/2,(h-baseH*s)/2);ctx.scale(s,s)}
function offline(ctx,w,h){rect(ctx,0,0,w,h,'#05090d');text(ctx,'NO LIVE DATA',w/2,h/2-9,Math.min(25,w/15),AMBER,'center',700);text(ctx,packet.status==='schema'?'Unsupported bridge schema':'Waiting for AeroflyReader',w/2,h/2+19,Math.min(14,w/28),MUTED)}
function readout(ctx,x,y,w,h,value,color=WHITE){roundRect(ctx,x,y,w,h,3,'#040a0f',color);text(ctx,value,x+w/2,y+h/2,26,color,'center',650)}
function speedTape(c,x,y,w,h,d){
 const v=d.ias;rect(c,x,y,w,h,'#172a36','#45616f');text(c,'IAS',x+w/2,y-13,12,MUTED);if(!finite(v)){readout(c,x-4,y+h/2-19,w+8,38,'---',AMBER);return}
 const mid=y+h/2, scale=3.0;
 c.save();clip(c,x,y,w,h);
 if(finite(d.vs0)&&d.vs0>0){const sy=mid+(v-d.vs0)*scale;rect(c,x+w-5,sy,5,Math.max(0,y+h-sy),'#f18a5c')}
 if(finite(d.vne)&&d.vne>0){const sy=mid+(v-d.vne)*scale;rect(c,x+w-5,y,5,Math.max(0,sy-y),'#f18a5c')}
 for(let a=Math.max(0,Math.floor((v-h/(2*scale))/5)*5);a<v+h/(2*scale)+5;a+=5){
  const py=mid+(v-a)*scale;line(c,x+w-(a%10===0?13:7),py,x+w,py,WHITE,1);
  if(a%10===0)text(c,a,x+w-19,py,16,WHITE,'right');
 }c.restore();
 polygon(c,[[x+w,mid-7],[x+w+9,mid],[x+w,mid+7]],CYAN);readout(c,x-3,mid-20,w-2,40,Math.round(v),CYAN);
 text(c,'KT',x+w/2,y+h+14,12,MUTED)
}
function altTape(c,x,y,w,h,d){
 const v=d.altitude;rect(c,x,y,w,h,'#172a36','#45616f');text(c,'ALT',x+w/2,y-13,12,MUTED);
 const mid=y+h/2,scale=.24;
 if(!finite(v)){readout(c,x,mid-19,w,38,'---',AMBER);return}
 c.save();clip(c,x,y,w,h);
 for(let a=Math.floor((v-h/(2*scale))/100)*100;a<v+h/(2*scale)+100;a+=100){
  const py=mid+(v-a)*scale;line(c,x,py,x+(a%200===0?13:7),py,WHITE,1);
  if(a%200===0)text(c,a,x+18,py,15,WHITE,'left')
 }c.restore();
 if(finite(d.selected_altitude)){
  const py=clamp(mid+(v-d.selected_altitude)*scale,y+7,y+h-7);
  polygon(c,[[x,py],[x-8,py-6],[x-8,py+6]],MAG);
  text(c,fmt(d.selected_altitude),x+w/2,y-33,16,MAG,'center',650)
 }
 polygon(c,[[x,mid-7],[x-9,mid],[x,mid+7]],CYAN);readout(c,x+3,mid-20,w-2,40,Math.round(v),CYAN);text(c,'FT MSL',x+w/2,y+h+14,12,MUTED)
}
function verticalSpeed(c,x,y,w,h,d){
 const mid=y+h/2, map=v=>mid-Math.sign(v)*Math.sqrt(Math.min(6000,Math.abs(v))/6000)*(h/2-12);
 rect(c,x,y,w,h,'#0b1720','#304653');text(c,'V/S',x+w/2,y-13,12,MUTED);
 for(const a of [-6000,-2000,-1000,0,1000,2000,6000]){const yy=map(a);line(c,x,yy,x+8,yy,MUTED,1);if(a!==0)text(c,Math.abs(a)/1000,x+w-4,yy,12,MUTED,'right')}
 if(finite(d.vs)){const yy=map(d.vs);line(c,x+w-3,mid,x+3,yy,GREEN,2.4);polygon(c,[[x+2,yy],[x+10,yy-5],[x+10,yy+5]],GREEN)}
 text(c,signed(d.vs),x+w/2,y+h+14,13,GREEN,'center',700)
}
function useCompact(w,h){return view==='dual'&&w/h<1.3}
function pfd(){
 const s=canvasSize('pfd');if(!s)return;const [c,w,h]=s;if(!isLive())return offline(c,w,h);
 const d=packet.frame,compact=useCompact(w,h),bw=compact?512:760,bh=compact?560:500;
 fit(c,w,h,bw,bh);
 rect(c,0,0,bw,bh,'#050a0f');
 // Distinct status strip: actual AP state only, no simulated FMA.
 const stripX=compact?8:106,stripW=compact?496:548,stripL=stripX+(compact?12:18),stripR=stripX+stripW-(compact?12:18);
 roundRect(c,stripX,9,stripW,42,4,'#101d26','#263c49');
 text(c,'AUTOPILOT',stripL,21,10,MUTED,'left',650);text(c,d.ap===true?'ENGAGED':d.ap===false?'OFF':'UNKNOWN',stripL,38,14,d.ap===true?GREEN:MUTED,'left',700);
 text(c,'TRK MAG',bw/2,21,10,MUTED);text(c,finite(d.track)?hdg(d.track)+'°':'—',bw/2,38,16,finite(d.track)?GREEN:MUTED,'center',700);
 text(c,'MACH',stripR,21,10,MUTED,'right');text(c,finite(d.mach)?'M '+d.mach.toFixed(2):'—',stripR,38,16,CYAN,'right',700);
 const x=compact?94:150,y=compact?91:80,aw=compact?270:390,ah=compact?356:322,cx=x+aw/2,cy=y+ah/2;
 c.save();clip(c,x,y,aw,ah);
 if(finite(d.pitch)&&finite(d.bank)){
  c.translate(cx,cy);c.rotate(-d.bank*R);c.translate(0,d.pitch*5.2);
  const sky=c.createLinearGradient(0,-420,0,0);sky.addColorStop(0,'#1d4e80');sky.addColorStop(1,'#328ac9');
  const ground=c.createLinearGradient(0,0,0,430);ground.addColorStop(0,'#92613b');ground.addColorStop(1,'#533a29');
  rect(c,-1400,-1400,2800,1400,sky);rect(c,-1400,0,2800,1400,ground);line(c,-1400,0,1400,0,WHITE,2);
  for(let p=-90;p<=90;p+=5){if(!p)continue;const yy=-p*5.2,L=p%10===0?48:24;
   line(c,-L,yy,L,yy,WHITE,p%10===0?1.8:1);
   if(p%10===0){text(c,Math.abs(p),-L-8,yy,13,WHITE,'right');text(c,Math.abs(p),L+8,yy,13,WHITE,'left')}
  }c.restore();
  // Fixed bank scale plus moving roll pointer.
  c.save();clip(c,x,y,aw,ah);
  const r=compact?116:136;for(const a of [-60,-45,-30,-20,-10,0,10,20,30,45,60]){
   const ar=a*R, len=a%30===0?12:7;
   line(c,cx+Math.sin(ar)*r,cy-Math.cos(ar)*r,cx+Math.sin(ar)*(r-len),cy-Math.cos(ar)*(r-len),WHITE,1.6)
  }
  const roll=clamp(-d.bank,-65,65)*R;
  c.save();c.translate(cx,cy);c.rotate(roll);polygon(c,[[0,-r+18],[-7,-r+30],[7,-r+30]],CYAN);c.restore();
  // Fixed aircraft reference (own original design).
  line(c,cx-77,cy,cx-23,cy, '#111920',7);line(c,cx+23,cy,cx+77,cy,'#111920',7);
  line(c,cx-77,cy,cx-23,cy,AMBER,3);line(c,cx+23,cy,cx+77,cy,AMBER,3);
  line(c,cx-23,cy,cx-23,cy+10,AMBER,3);line(c,cx+23,cy,cx+23,cy+10,AMBER,3);
  c.beginPath();c.arc(cx,cy,3,0,TAU);c.fillStyle=AMBER;c.fill();c.restore();
 }else{rect(c,x,y,aw,ah,'#111e27');text(c,'ATTITUDE UNAVAILABLE',cx,cy,20,AMBER);c.restore()}
 rect(c,x,y,aw,ah,null,'#496372',1.5);
 if(compact){
  speedTape(c,8,y,74,ah,d);altTape(c,376,y,88,ah,d);verticalSpeed(c,472,y,35,ah,d);
 }else{
  speedTape(c,50,y,83,ah,d);altTape(c,560,y,95,ah,d);verticalSpeed(c,674,y,44,ah,d);
 }
 text(c,'AGL '+fmt(d.agl)+' FT',cx,y+ah+15,13,MUTED);
 const hx=compact?94:153,hy=compact?486:439,hw=compact?270:386,hh=40;rect(c,hx,hy,hw,hh,'#152630','#415c6b');
 if(finite(d.heading)){
  c.save();clip(c,hx,hy,hw,hh);const scale=6;
  for(let a=Math.floor((d.heading-35)/5)*5;a<=d.heading+35;a+=5){let px=cx+(a-d.heading)*scale;line(c,px,hy,px,hy+(a%10===0?10:5),WHITE);if(a%10===0)text(c,hdg(a),px,hy+23,13,WHITE)}
  c.restore();readout(c,cx-37,hy-8,74,36,hdg(d.heading),CYAN);
 }else{text(c,'HDG ---',cx,hy+20,17,AMBER)}
 if(compact){
  text(c,'GS '+fmt(d.gs)+' KT',8,544,15,WHITE,'left');text(c,'MAG',cx,544,10,MUTED);text(c,'V/S '+signed(d.vs),504,544,13,GREEN,'right');
 }else{
  text(c,'GS '+fmt(d.gs)+' KT',50,461,15,WHITE,'left');text(c,'MAG',cx,490,10,MUTED);text(c,'V/S '+signed(d.vs),718,461,13,GREEN,'right');
 }
}
function aircraftSymbol(c,x,y,angle=0,color=WHITE,sz=1){
 c.save();c.translate(x,y);c.rotate(angle*R);c.scale(sz,sz);
 polygon(c,[[0,-19],[3,-5],[18,5],[18,8],[3,4],[3,16],[7,19],[-7,19],[-3,16],[-3,4],[-18,8],[-18,5],[-3,-5]],color,'#07101a',1);c.restore();
}
function pointSymbol(c,p,x,y,color=CYAN,label=true){
 if(p.kind.includes('airport')){c.beginPath();c.arc(x,y,5,0,TAU);c.strokeStyle=color;c.lineWidth=1.5;c.stroke();line(c,x-4,y+3,x+4,y-3,color,1.4)}
 else if(/VOR|DME|NDB/i.test(p.kind)){polygon(c,[[x-5,y],[x-3,y-5],[x+3,y-5],[x+5,y],[x+3,y+5],[x-3,y+5]],null,color,1.5)}
 else{polygon(c,[[x,y-6],[x+5,y],[x,y+6],[x-5,y]],null,color,1.5)}
 if(label)text(c,p.id,x+9,y-9,11,color,'left',650);
}
function nd(){
 const s=canvasSize('nd');if(!s)return;const [c,w,h]=s;if(!isLive())return offline(c,w,h);
 const d=packet.frame,range=ranges[rIndex],compact=useCompact(w,h),bw=compact?512:700,bh=compact?560:500;
 fit(c,w,h,bw,bh);
 rect(c,0,0,bw,bh,'#050a0f');
 const cx=bw/2,cy=compact?282:251,r=compact?185:155;
 const left=compact?10:22,right=bw-left;
 text(c,'GS',left,21,11,MUTED,'left');text(c,fmt(d.gs)+' KT',left,42,19,WHITE,'left',650);
 text(c,'HDG MAG',cx,17,11,MUTED);readout(c,cx-47,29,94,34,hdg(d.heading),CYAN);
 text(c,'TRK',right,21,11,MUTED,'right');text(c,hdg(d.track)+'°',right,42,19,GREEN,'right',650);
 windIndicator(c,d,left,63);
 const routePoints=activeRoutePoints(),next=estimateNext(d,routePoints);
 text(c,routeLabel(),right,63,10,routePoints.length?MAG:MUTED,'right',650);
 if(next){
  text(c,(next.gap?'NEXT KNOWN ':'NEXT EST. ')+next.id.slice(0,10),right,79,12,MAG,'right',700);
  text(c,next.dist.toFixed(1)+' NM  '+etaText(next.minutes),right,95,11,WHITE,'right');
 }else if(routePoints.length){text(c,routePoints.length+' WPTS',right,79,12,MAG,'right')}
 if(!finite(d.heading)){text(c,'HEADING UNAVAILABLE',cx,cy,20,AMBER);return}
 // Range circles and compass ring.
 c.save();c.translate(cx,cy);
 for(const rr of [r/2,r]){
  c.beginPath();c.arc(0,0,rr,0,TAU);c.strokeStyle=rr===r?'#5e8294':'#395263';c.lineWidth=rr===r?1.5:1;c.setLineDash(rr===r?[]:[4,6]);c.stroke();c.setLineDash([]);
  text(c,fmt(range*rr/r),9,-rr+14,11,MUTED,'left')
 }
 for(let a=0;a<360;a+=5){
  const ang=diff(a,d.heading)*R,outer=r+12,len=a%30===0?12:a%10===0?8:4;
  line(c,Math.sin(ang)*outer,-Math.cos(ang)*outer,Math.sin(ang)*(outer-len),-Math.cos(ang)*(outer-len),WHITE,a%30===0?1.8:1);
  if(a%30===0){const rr=r+27, lab=({0:'N',90:'E',180:'S',270:'W'})[a]??String(a/10).padStart(2,'0');text(c,lab,Math.sin(ang)*rr,-Math.cos(ang)*rr,14,WHITE,'center',700)}
 }
 polygon(c,[[0,-r-15],[-7,-r-26],[7,-r-26]],CYAN);
 if(finite(d.track)){
  const a=diff(d.track,d.heading)*R;c.save();c.rotate(a);c.setLineDash([6,6]);line(c,0,-23,0,-r+4,GREEN,1.8);c.setLineDash([]);polygon(c,[[0,-r+1],[-5,-r+12],[5,-r+12]],GREEN);c.restore()
 }
 // True geographical bearings use true heading, not the magnetic rose.
 if(finite(d.heading_true)&&validPosition(d)){
   const occupied=[];let count=0;
   for(const p of near){
    if(p.dist>range||count>=24)break;
    const a=diff(p.brg,d.heading_true)*R,rr=p.dist/range*r;
    const px=Math.sin(a)*rr,py=-Math.cos(a)*rr;
    const label=rr>20&&!occupied.some(q=>Math.abs(q[0]-px)<50&&Math.abs(q[1]-py)<19);
    pointSymbol(c,p,px,py,p.kind.includes('airport')?CYAN:'#c4b8ff',label);
    if(label)occupied.push([px,py]);count++;
   }
   if(routePoints.length){
    const pts=routePoints.map(p=>{const [dist,brg]=bearing(d.lat,d.lon,p.lat,p.lon),a=diff(brg,d.heading_true)*R,rr=dist/range*r;return {p,dist,x:Math.sin(a)*rr,y:-Math.cos(a)*rr}});
    c.save();c.beginPath();c.arc(0,0,r-1,0,TAU);c.clip();
    for(let i=1;i<pts.length;i++){
     const a=pts[i-1],b=pts[i];routeLeg(c,a.x,a.y,b.x,b.y,b.p.gap_before===true,1.8);
    }
    const labels=[];
    // Keep labels clear of ownship and each other; prioritize the estimated next fix.
    const order=[...(next?[next.index]:[]),...pts.map((_,i)=>i).filter(i=>i!==next?.index)];
    for(const i of order){
     const p=pts[i],rr=Math.hypot(p.x,p.y);
     if(p.dist>range||rr<16)continue;
     const show=rr>(next?.index===i?20:29)&&!labels.some(q=>Math.abs(q.x-p.x)<64&&Math.abs(q.y-p.y)<17);
     routePoint(c,p.p,p.x,p.y,next?.index===i,show);if(show)labels.push(p);
    }
    c.restore();
   }
 }
 aircraftSymbol(c,0,0,0,WHITE,1.05);c.restore();
 // Course readout is selected CRS, no fake CDI or station lock.
 const cardX=compact?8:13,cardY=compact?500:418,cardW=compact?148:205,cardH=compact?55:64,card2X=bw-cardX-cardW;
 const labelY=cardY+(compact?12:13),frequencyY=cardY+(compact?29:31),courseY=cardY+(compact?46:50);
 roundRect(c,cardX,cardY,cardW,cardH,5,'#0c1820','#29424e');
 text(c,'NAV 1',cardX+11,labelY,11,MUTED,'left');text(c,finite(d.nav1)?d.nav1.toFixed(2)+' MHz':'---',cardX+11,frequencyY,15,CYAN,'left',650);
 text(c,'CRS '+hdg(d.course1)+'°',cardX+11,courseY,12,WHITE,'left');
 roundRect(c,card2X,cardY,cardW,cardH,5,'#0c1820','#29424e');
 text(c,'NAV 2',card2X+11,labelY,11,MUTED,'left');text(c,finite(d.nav2)?d.nav2.toFixed(2)+' MHz':'---',card2X+11,frequencyY,15,CYAN,'left',650);
 text(c,'CRS '+hdg(d.course2)+'°',card2X+11,courseY,12,WHITE,'left');
 text(c,range+' NM  •  HDG UP',cx,compact?518:454,13,MUTED);
 const unresolved=routePoints.length&&Array.isArray(route.unresolved)?route.unresolved.length:0;
 if(unresolved)text(c,routePoints.some(p=>p.gap_before===true)?'DASHED = DIRECT':'PROCEDURE UNRESOLVED',cx,compact?542:477,10,MAG,'center',650);
}

// Systems Display: only real AeroFlyReader data. No N1/EGT, per-leg locks,
// or control-surface positions fabricated from unrelated variables.
const ratioPercent=v=>finite(v)?Math.round(v*100)+'%':'—';
function gearState(v){
 if(!finite(v))return {label:'NO DATA',color:MUTED};
 if(v<=.005)return {label:'UP',color:CYAN};
 if(v>=.995)return {label:'DOWN',color:CYAN};
 return {label:'INTERMEDIATE',color:AMBER};
}
function engineState(v){
 if(v===true)return {label:'RUNNING',color:GREEN};
 if(v===false)return {label:'NOT RUNNING',color:MUTED};
 return {label:'NO DATA',color:MUTED};
}
function parkingState(v){
 return v===true?{label:'ON',color:AMBER}:v===false?{label:'OFF',color:CYAN}:{label:'—',color:MUTED};
}
function groundState(v){
 if(v==='airborne')return {label:'AIRBORNE (EST.)',color:GREEN};
 if(v==='ground')return {label:'GROUND (EST.)',color:CYAN};
 if(v==='low_agl')return {label:'LOW AGL',color:AMBER};
 return {label:'GROUND STATE —',color:MUTED};
}
function ratioBar(c,x,y,w,h,v,color=CYAN){
 roundRect(c,x,y,w,h,4,'#1a2e3a','#344b58');
 if(finite(v)&&v>0){const fillW=clamp(v,0,1)*w;
  // Very small nonzero values are still accurate, not expanded to a minimum.
  c.save();clip(c,x,y,w,h);rect(c,x,y,fillW,h,color);c.restore();
 }
 for(const p of [.25,.5,.75])line(c,x+p*w,y+2,x+p*w,y+h-2,'#76929d',.8);
}
function dial(c,cx,cy,r,v){
 const start=150*R,end=390*R;
 c.lineCap='round';c.lineWidth=7;c.strokeStyle='#263a46';
 c.beginPath();c.arc(cx,cy,r,start,end);c.stroke();
 if(finite(v)){
  c.strokeStyle=CYAN;c.beginPath();c.arc(cx,cy,r,start,start+clamp(v,0,1)*(end-start));c.stroke();
  const a=start+clamp(v,0,1)*(end-start);
  line(c,cx,cy,cx+Math.cos(a)*(r-10),cy+Math.sin(a)*(r-10),WHITE,2);
  c.beginPath();c.arc(cx,cy,3,0,TAU);c.fillStyle=WHITE;c.fill();
 }
 c.lineCap='butt';
 for(const f of [0,.5,1]){
  const a=start+f*(end-start);
  line(c,cx+Math.cos(a)*(r+6),cy+Math.sin(a)*(r+6),cx+Math.cos(a)*(r+10),cy+Math.sin(a)*(r+10),MUTED,1);
 }
 text(c,'0',cx-Math.cos(30*R)*(r+8)-5,cy+Math.sin(30*R)*(r+8)+8,10,MUTED);
 text(c,'100',cx+Math.cos(30*R)*(r+8)+9,cy+Math.sin(30*R)*(r+8)+8,10,MUTED);
}
function engineCard(c,x,y,w,h,n,running,throttle){
 roundRect(c,x,y,w,h,6,'#0e1a22','#2d4350');
 const st=engineState(running);
 text(c,'ENG '+n,x+12,y+17,13,WHITE,'left',700);
 text(c,st.label,x+w-12,y+17,11,st.color,'right',700);
 line(c,x+12,y+31,x+w-12,y+31,'#263b47',1);
 const r=Math.min(w*.265,h*.26),cx=x+w/2,cy=y+Math.round(h*.49);
 dial(c,cx,cy,r,throttle);
 // Value below the dial centre, separated from the needle.
 text(c,ratioPercent(throttle),cx,y+h-38,29,finite(throttle)?CYAN:MUTED,'center',700);
 text(c,'THROTTLE LEVER',cx,y+h-15,11,MUTED,'center',650);
}
function metricCard(c,x,y,w,h,title,value,color=WHITE){
 roundRect(c,x,y,w,h,5,'#0e1a22','#2d4350');
 text(c,title,x+w/2,y+17,11,MUTED,'center',650);
 text(c,value,x+w/2,y+h*.63,23,color,'center',700);
}
function configCard(c,x,y,w,h,d){
 roundRect(c,x,y,w,h,6,'#0e1a22','#2d4350');
 const p=16,right=x+w-p;
 const row=h/2,gy=y+row*.22,fy=y+row*1.22;
 const st=gearState(d.gear);
 text(c,'GEAR POSITION',x+p,gy,13,WHITE,'left',700);
 text(c,st.label,right,gy,13,st.color,'right',700);
 text(c,'GLOBAL',x+p,gy+20,10,MUTED,'left');
 text(c,ratioPercent(d.gear),right,gy+20,14,st.color,'right',650);
 ratioBar(c,x+p,gy+32,w-p*2,11,d.gear,st.color);
 line(c,x+p,y+row,right,y+row,'#2d4350',1);
 text(c,'FLAPS',x+p,fy,13,WHITE,'left',700);
 text(c,ratioPercent(d.flaps),right,fy,20,finite(d.flaps)?CYAN:MUTED,'right',700);
 text(c,'EXTENSION',x+p,fy+20,10,MUTED,'left');
 ratioBar(c,x+p,fy+32,w-p*2,11,d.flaps);
}
function systems(){
 const s=canvasSize('sys');if(!s)return;const [c,w,h]=s;if(!isLive())return offline(c,w,h);
 const d=packet.frame,wide=w/h>=1.25,bw=wide?800:460,bh=wide?500:560;
 fit(c,w,h,bw,bh);rect(c,0,0,bw,bh,'#050a0f');
 const ground=groundState(d.ground_state_estimate);
 text(c,'SYSTEMS',12,20,19,CYAN,'left',700);
 text(c,ground.label,bw-12,20,13,ground.color,'right',700);
 line(c,12,39,bw-12,39,'#344b58',1.2);
 const park=parkingState(d.parking_brake),aoa=finite(d.angle_of_attack)?d.angle_of_attack.toFixed(1)+'°':'—';
 if(wide){
  text(c,'ENGINE CHANNELS',12,56,11,MUTED,'left',700);
  text(c,'FLIGHT CONFIGURATION',428,56,11,MUTED,'left',700);
  engineCard(c,12,72,194,249,1,d.engine_running_1,d.engine_throttle_1);
  engineCard(c,218,72,194,249,2,d.engine_running_2,d.engine_throttle_2);
  configCard(c,428,72,360,249,d);
  metricCard(c,12,340,250,104,'PARK BRAKE',park.label,park.color);
  metricCard(c,275,340,250,104,'ANGLE OF ATTACK',aoa,finite(d.angle_of_attack)?CYAN:MUTED);
  metricCard(c,538,340,250,104,'OVERALL THROTTLE',ratioPercent(d.throttle),finite(d.throttle)?CYAN:MUTED);
  text(c,'Position indications only  •  engine channels reported by the reader',bw/2,476,12,MUTED)
 }else{
  text(c,'ENGINE CHANNELS',12,55,11,MUTED,'left',700);
  engineCard(c,12,68,212,182,1,d.engine_running_1,d.engine_throttle_1);
  engineCard(c,236,68,212,182,2,d.engine_running_2,d.engine_throttle_2);
  text(c,'FLIGHT CONFIGURATION',12,267,11,MUTED,'left',700);
  configCard(c,12,280,436,166,d);
  metricCard(c,12,460,137,77,'PARK BRAKE',park.label,park.color);
  metricCard(c,161,460,137,77,'AOA',aoa,finite(d.angle_of_attack)?CYAN:MUTED);
  metricCard(c,310,460,138,77,'THROTTLE',ratioPercent(d.throttle),finite(d.throttle)?CYAN:MUTED);
  text(c,'Position indications only • reader channels 1 / 2',bw/2,550,10,MUTED)
 }
}

function project(lat,lon,z){const size=256*2**z, a=clamp(lat,-85.05112878,85.05112878)*R;return {x:(lon+180)/360*size,y:(1-Math.asinh(Math.tan(a))/Math.PI)/2*size}}
function unproject(x,y,z){const size=256*2**z;return [Math.atan(Math.sinh(Math.PI*(1-2*clamp(y,0,size)/size)))/R,wrap(x/size*360)-180]}
function pxDelta(a,b,z){const size=256*2**z;return ((a-b+size/2)%size+size)%size-size/2}
function syncTiles(centerPixel,w,h){
 if(!basemap)return;const left=centerPixel.x-w/2,top=centerPixel.y-h/2,tx0=Math.floor(left/256),ty0=Math.floor(top/256),tx1=Math.floor((left+w)/256),ty1=Math.floor((top+h)/256),n=2**zoom;
 const used=new Set();
 for(let tx=tx0;tx<=tx1;tx++)for(let ty=ty0;ty<=ty1;ty++){
  if(ty<0||ty>=n)continue;const ix=(tx%n+n)%n,key=zoom+'/'+tx+'/'+ty;used.add(key);let im=tileCache.get(key);
  if(!im){im=document.createElement('img');im.alt='';im.draggable=false;im.referrerPolicy='strict-origin-when-cross-origin';im.src='https://tile.openstreetmap.org/'+zoom+'/'+ix+'/'+ty+'.png';im.onerror=()=>{im.style.visibility='hidden'};$('tileLayer').appendChild(im);tileCache.set(key,im)}
  im.style.transform='translate('+Math.round(tx*256-left)+'px,'+Math.round(ty*256-top)+'px)';
 }
 for(const [key,im] of tileCache)if(!used.has(key)){im.remove();tileCache.delete(key)}
}
let lastMapPOI=0,mapPOIs=[],lastMapCenter=null,lastMapZoom=null;
function movingMap(){
 const s=canvasSize('map');if(!s)return;const [c,w,h]=s;const d=packet.frame||{};
 if(!center){offline(c,w,h);$('mapInfo').textContent='Waiting for GPS position';return}
 const cp=project(center[0],center[1],zoom);
 if(basemap)syncTiles(cp,w,h);else{
  rect(c,0,0,w,h,'#12232b');
  c.strokeStyle='#253d48';c.lineWidth=1;
  for(let x=(((-cp.x+w/2)%72)+72)%72;x<w;x+=72)line(c,x,0,x,h,'#253d48',1);
  for(let y=(((-cp.y+h/2)%72)+72)%72;y<h;y+=72)line(c,0,y,w,y,'#253d48',1)
 }
 const xy=(lat,lon)=>{const pp=project(lat,lon,zoom);return [w/2+pxDelta(pp.x,cp.x,zoom),h/2+pp.y-cp.y]};
 // Geographic POIs. Recompute only on meaningful map movement.
 const now=performance.now(), nmPerPixel=21600*Math.cos(center[0]*R)/(256*2**zoom), diagonal=Math.hypot(w,h)*nmPerPixel;
 if(!lastMapCenter||lastMapZoom!==zoom||now-lastMapPOI>1200){
  mapPOIs=nearby(center[0],center[1],Math.max(3,diagonal*.85));lastMapPOI=now;lastMapCenter=[...center];lastMapZoom=zoom
 }
 const placed=[];let shown=0;
 for(const p of mapPOIs){
  if(shown>=120)break;
  const [x,y]=xy(p.lat,p.lon);if(x<12||x>w-12||y<12||y>h-15)continue;
  const showLabel=!placed.some(q=>Math.abs(q[0]-x)<48&&Math.abs(q[1]-y)<20);
  if(zoom<7&&!p.kind.includes('large_airport'))continue;
  pointSymbol(c,p,x,y,p.kind.includes('airport')?'#8ce9ff':'#d6b3ff',showLabel);
  if(showLabel)placed.push([x,y]);shown++;
 }
 // Trail is deliberately based on sampled actual/synthetic GPS positions.
 c.beginPath();let prev=null;for(const p of trackHistory){const [x,y]=xy(p[0],p[1]);if(!prev||Math.abs(x-prev[0])>w*1.5)c.moveTo(x,y);else c.lineTo(x,y);prev=[x,y]}c.strokeStyle='#f6d46e';c.lineWidth=2;c.stroke();
 const routePoints=activeRoutePoints();
 if(routePoints.length){
  const next=isLive()?estimateNext(d,routePoints):null;
  let last=null;
  for(const p of routePoints){
   const q=xy(p.lat,p.lon);
   if(last&&Math.abs(q[0]-last[0])<=128*2**zoom)routeLeg(c,last[0],last[1],q[0],q[1],p.gap_before===true,2.2);
   last=q;
  }
  const aircraftXY=validPosition(d)?xy(d.lat,d.lon):null,labels=[];
  const order=[...(next?[next.index]:[]),...routePoints.map((_,i)=>i).filter(i=>i!==next?.index)];
  for(const i of order){
   const p=routePoints[i],[x,y]=xy(p.lat,p.lon);
   if(x<=8||x>=w-12||y<=10||y>=h-15)continue;
   const show=(!aircraftXY||Math.hypot(x-aircraftXY[0],y-aircraftXY[1])>27)&&!labels.some(q=>Math.abs(q[0]-x)<64&&Math.abs(q[1]-y)<17);
   routePoint(c,p,x,y,next?.index===i,show);if(show)labels.push([x,y]);
  }
 }
 if(validPosition(d)){
  const [x,y]=xy(d.lat,d.lon);
  if(finite(d.heading_true))aircraftSymbol(c,x,y,d.heading_true,isLive()?WHITE:AMBER,1);
  else{c.beginPath();c.arc(x,y,6,0,TAU);c.fillStyle=isLive()?WHITE:AMBER;c.fill()}
 }
 // Map north arrow and distance scale.
 line(c,w-27,45,w-27,15,WHITE,2);polygon(c,[[w-27,9],[w-33,20],[w-21,20]],WHITE);text(c,'N',w-27,53,11,WHITE);
 const target=nmPerPixel*88, magnitude=10**Math.floor(Math.log10(Math.max(.00001,target))), units=[1,2,5,10].map(v=>v*magnitude),distance=units.filter(v=>v<=target).at(-1)||magnitude;
 const length=distance/nmPerPixel;line(c,12,h-21,12+length,h-21,WHITE,2);line(c,12,h-25,12,h-17,WHITE);line(c,12+length,h-25,12+length,h-17,WHITE);
 text(c,Number(distance.toPrecision(2))+' NM',12+length/2,h-32,11,WHITE);
 if(!isLive()){roundRect(c,w/2-85,h/2-15,170,30,4,'#10151de8',AMBER);text(c,'POSITION STALE',w/2,h/2,13,AMBER,'center',700)}
 $('mapInfo').textContent=(follow?'FOLLOW':'PAN')+'  ·  '+(validPosition(d)?d.lat.toFixed(4)+'°, '+d.lon.toFixed(4)+'°':'—')+'  ·  '+(d.nearest?'NEAR '+d.nearest+'  ·  ':'')+shown+' POIs'+(routePoints.length?'  ·  '+routeLabel()+(Array.isArray(route.unresolved)&&route.unresolved.length?(routePoints.some(p=>p.gap_before===true)?' (dashed = direct)':' (procedure unresolved)'):''):'')+(!basemap?'  ·  schematic':'');
}
if(view==='diag'){
 async function diagnostic(){try{const r=await fetch('/api/diagnostic');const data=await r.json();$('diagStatus').textContent=data.status.toUpperCase()+' — '+data.detail+(data.demo?' (synthetic demo)':'');$('norm').textContent=JSON.stringify({...data.frame,saved_route:data.route},null,2);$('raw').textContent=JSON.stringify(data.raw,null,2)}catch{$('diagStatus').textContent='Server disconnected'}}
 diagnostic();setInterval(diagnostic,750);
}
let tick=0;
function render(now){
 if(now-tick>30){
  tick=now;
  if(performance.now()-arrival>2000&&packet.status==='live'){$('status').textContent='STALE';$('status').className=''}
  if(view==='all'||view==='dual'||view==='pfd')pfd();
  if(view==='all'||view==='dual'||view==='nd')nd();
  if(view==='all'||view==='map'||view==='map-sys')movingMap();
  if(view==='all'||view==='sys'||view==='map-sys')systems();
 }
 requestAnimationFrame(render);
}
requestAnimationFrame(render);
