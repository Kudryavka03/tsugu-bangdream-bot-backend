'use strict';
const $ = id => document.getElementById(id);
const fmt = new Intl.NumberFormat('zh-CN');
const num = value => fmt.format(value);
const cn = time => new Date(time + 28800000).toISOString();
const clock = time => cn(time).slice(11,16);
const date = time => cn(time).slice(5,10).replace('-','/');
const short = time => date(time)+' '+clock(time);
const hour = 3600000;
const blue = '#3768eb', pink = '#ec5480', green = '#078e79', grid = '#e3eaf5', slate = '#70809a';
const modes = {story:'剧情活动',versus:'竞演活动',mission_live:'任务活动',live_try:'试炼活动',challenge:'挑战活动',medley:'组曲活动',festival:'团队 LIVE FES'};
const sourceNames = {star:'StarView',hhwx:'HHWX',best:'Bestdori'};
const requested = Number(new URLSearchParams(location.search).get('tier'));
let selected = requested || 1000, view=new URLSearchParams(location.search).get('view')==='history'?'history':'curve', zoom='all', extent='full';
let board, state, offset=0, loading=false, chartState=null;
const now = () => Date.now()+offset;
const point = (a,b) => a.toFixed(2)+','+b.toFixed(2);
const path = (data,x,y) => data.map((d,i)=>(i?'L':'M')+point(x(d.time),y(d.ep))).join(' ');
const txt = (x,y,value,align='middle',fill=slate,size=11,weight=400) =>
  '<text x="'+x+'" y="'+y+'" text-anchor="'+align+'" fill="'+fill+'" font-size="'+size+'" font-weight="'+weight+'">'+value+'</text>';
const line = (x,y,a,b,color=grid,dash='') =>
  '<line x1="'+x+'" y1="'+y+'" x2="'+a+'" y2="'+b+'" stroke="'+color+'" stroke-dasharray="'+dash+'"/>';
const dot = (x,y,color,r=4) => '<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+color+'" stroke="white" stroke-width="2"/>';
function set(id,value){ $(id).textContent=value; }
function message(value){
  $('message').hidden=!value;
  set('message',value || '');
}
function syncText(text,warn=false){
  set('syncText',text);
  $('sync').classList.toggle('pending',warn);
}
function eventClock(){
  if(!state?.event) return;
  const ev=state.event, t=now();
  if(t>=ev.endAt){
    board=null;
    $('dashboard').hidden=true;
    $('event').hidden=true;
    message('活动已结束，等待下一期活动开放。');
    return;
  }
  const pct=Math.max(0,Math.min(100,100*(t-ev.startAt)/(ev.endAt-ev.startAt)));
  const minutes=Math.ceil((ev.endAt-t)/60000);
  const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60);
  $('bar').style.width=pct+'%';
  set('percent',pct.toFixed(1)+'%');
  set('timeLeft','剩余 '+(days?days+' 天 ':'')+hours+' 小时 '+minutes%60+' 分');
}
function hero(){
  const ev=state.event;
  $('event').hidden=!ev;
  if(!ev)return;
  set('title',ev.name);
  set('eventNo','EVENT '+ev.id);
  set('mode',modes[ev.mode] || ev.mode);
  set('dates',short(ev.startAt)+'  —  '+short(ev.endAt)+(ev.scheduleEstimated?' · 排期暂估':''));
  const art=$('art');
  if(art.dataset.event!==String(ev.id)){
    art.hidden=true;
    art.dataset.event=ev.id;
    art.onload=()=>{art.hidden=false;};
    art.onerror=()=>{art.hidden=true;delete art.dataset.event;};
    art.src='/api/artwork?server='+state.server+'&id='+ev.id;
  }
  eventClock();
}
function miniature(points){
  const data=points.slice(-288);
  if(data.length<2)return '';
  let a=Math.min(...data.map(p=>p.ep)), b=Math.max(...data.map(p=>p.ep));
  const x=t=>1+(t-data[0].time)/(data.at(-1).time-data[0].time)*61;
  const y=v=>b>a?24-(v-a)/(b-a)*20:13;
  const d=path(data,x,y);
  return '<svg viewBox="0 0 64 28" preserveAspectRatio="none" aria-hidden="true"><path d="'+d+' L62 27H1Z" fill="currentColor" opacity=".11"/><path d="'+d+'" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>';
}
function choose(tier){
  selected=tier;
  const url=new URL(location.href);
  url.searchParams.set('tier',tier);
  if(view==='history')url.searchParams.set('view','history');
  else url.searchParams.delete('view');
  history.replaceState(null,'',url);
  detail();
}
function menu(){
  const root=$('tiers');
  root.replaceChildren();
  if(!board.tiers.some(v=>v.tier===selected))selected=board.tiers[0].tier;
  for(const t of state.tiers){
    const row=board.tiers.find(v=>v.tier===t);
    const btn=document.createElement('button');
    btn.className='rank';
    btn.disabled=!row;
    btn.dataset.tier=t;
    btn.innerHTML='<strong>T'+t+'</strong>'+(row?miniature(row.actual):'<span></span>')+'<b>'+(row?num(row.prediction):'暂无')+'</b>';
    btn.setAttribute('aria-label','T'+t+(row?'，预测结榜 '+num(row.prediction)+' PT':' 暂无数据'));
    btn.onclick=()=>choose(t);
    root.append(btn);
  }
}
function difference(before,after){
  const delta=after-before;
  return delta===0?'不变':(delta>0?'上调 ':'下调 ')+num(Math.abs(delta))+' PT';
}
function detail(){
  if(!board)return;
  const row=board.tiers.find(v=>v.tier===selected);
  if(!row)return;
  for(const b of $('tiers').children) b.setAttribute('aria-pressed',Number(b.dataset.tier)===selected);
  for(const b of $('chartMode').children) b.setAttribute('aria-pressed',b.dataset.view===view);
  for(const b of $('zoom').children) b.setAttribute('aria-pressed',b.dataset.zoom===zoom);
  const changes=view==='history';
  $('zoom').hidden=changes;
  $('historyZoom').hidden=!changes;
  for(const b of $('historyZoom').children)b.setAttribute('aria-pressed',b.dataset.extent===extent);
  set('selectedTier','T'+selected);
  set('current',num(row.current));
  set('final',num(row.prediction));
  set('speed',row.speed1h==null?'—':(row.speed1h>=0?'+':'')+num(row.speed1h));
  set('range',(row.low/10000).toFixed(1)+' – '+(row.high/10000).toFixed(1));
  set('source','实测来源  '+(sourceNames[row.source]||row.source)+' · '+clock(row.observedUntil));
  set('updated','预测更新  '+short(board.asOf));
  const prev=row.history.at(-2),last=row.history.at(-1);
  $('revision').hidden=!changes||!prev;
  if(changes&&prev)set('revision',clock(prev.time)+'  '+num(prev.ep)+'  →  '+clock(last.time)+'  '+num(last.ep)+'　'+difference(prev.ep,last.ep));
  draw();
}
function draw(){
  const plot=$('plot'),svg=$('chart');
  const w=plot.clientWidth,h=plot.clientHeight;
  if(!board||!w||!h)return;
  const row=board.tiers.find(t=>t.tier===selected);
  if(!row)return;
  $('tip').hidden=true;
  chartState=null;
  const changes=view==='history', trend=(changes||zoom==='all')?row.history:[];
  let start=board.startAt, end=board.endAt;
  // Keep exactly one common point. Never join an old prediction to the past.
  let past=row.actual, future=[past.at(-1),...row.cutoffs.filter(p=>p.time>row.observedUntil)];
  if(changes){
    past=[];future=[];
    if(extent==='past')end=board.asOf;
  } else if(zoom==='day'){
    end=row.observedUntil;start=Math.max(start,end-24*hour);
    past=past.filter(p=>p.time>=start);future=[];
  } else if(zoom==='end'){
    start=Math.max(start,end-24*hour);
    past=past.filter(p=>p.time>=start);future=future.filter(p=>p.time>=start);
  }
  const points=changes?trend:[...past,...future.slice(past.length&&future.length?1:0)];
  $('legend').innerHTML=(past.length?'<span><i></i>实测 PT</span>':'')+
    (future.length?'<span><i class="pink"></i>预测 PT</span>':'')+
    (trend.length?'<span><i class="green"></i>预测终值变化</span>':'');
  $('noData').hidden=points.length>1;
  if(points.length<2){
    svg.replaceChildren();
    set('noData',changes?'首份预测已记录，等待下一轮更新。':'该时段暂无足够数据。');
    return;
  }
  const small=w<530;
  const l=small?49:59, r=w-(small?12:22),top=26,base=h-31;
  const hi=Math.max(...points.map(p=>p.ep),...trend.map(p=>p.ep));
  const lo=(!changes && zoom==='all')?0:Math.min(...points.map(p=>p.ep));
  const span=Math.max(hi-lo,hi*.003,1);
  const size=Math.pow(10,Math.floor(Math.log10(span/4)));
  const step=[1,1.5,2,2.5,3,4,5,6,8,10].map(k=>k*size).find(k=>k>=span/4)||10*size;
  const min=Math.max(0,Math.floor((lo-(lo?span*.07:0))/step)*step);
  const max=Math.ceil((hi+span*.035)/step)*step;
  const x=t=>l+(r-l)*(t-start)/(end-start);
  const y=v=>base-(base-top)*(v-min)/(max-min);
  const unit=v=>v>=10000?Number((v/10000).toFixed(Math.max(0,Math.min(3,Math.ceil(Math.log10(10000/step))+1))))+'万':num(Math.round(v));
  const gradient=(id,c)=>'<linearGradient id="'+id+'" x1="0" y1="0" x2="0" y2="1"><stop stop-color="'+c+'" stop-opacity=".19"/><stop offset="1" stop-color="'+c+'" stop-opacity=".015"/></linearGradient>';
  let html='<defs>'+gradient('observed',blue)+gradient('predicted',pink)+'</defs>';
  for(let i=0;i<=Math.round((max-min)/step);i++){
    const v=min+step*i,cy=y(v);
    html+=line(l,cy,r,cy,grid,i?'4 4':'')+txt(l-8,cy+4,unit(v),'end');
  }
  const across=end-start>36*hour;
  const showDates=!across && date(start)!==date(end);
  const maxTicks=across?Math.min(9,Math.floor((end-start)/(24*hour))):9;
  const ticks=changes&&extent==='full'?(small?4:10):Math.min(maxTicks,Math.max(2,Math.floor((r-l)/(showDates?104:76))));
  const progress=t=>100*(t-board.startAt)/(board.endAt-board.startAt);
  for(let i=0;i<=ticks;i++){
    const t=start+(end-start)*i/ticks;
    const label=changes?Number(progress(t).toFixed(1))+'%':across?date(t):showDates?short(t):clock(t);
    html+=txt(x(t),base+21,label,!i?'start':i===ticks?'end':'middle');
  }
  const stroke=(data,c,id,dash)=>{
    if(data.length<2)return '';
    const d=path(data,x,y);
    const area=d+'L'+point(x(data.at(-1).time),base)+' L'+point(x(data[0].time),base)+'Z';
    return '<path d="'+area+'" fill="url(#'+id+')"/><path d="'+d+'" fill="none" stroke="'+c+'" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="'+dash+'"/>';
  };
  html+=stroke(past,blue,'observed','')+stroke(future,pink,'predicted',changes?'':'6 6');
  if(trend.length){
    const latest=trend.at(-1);
    if(changes){
      const xx=x(latest.time);
      html+=line(xx,top,xx,base,'#79c1af','3 4');
      if(r-xx>120)html+=txt(xx+10,base-10,'进度 '+progress(latest.time).toFixed(1)+'%','start',green);
    }
    let d='';
    for(let i=0;i<trend.length;i++){
      const p=trend[i];
      const gap=!i||Math.floor((p.time-board.startAt)/(hour/2))-Math.floor((trend[i-1].time-board.startAt)/(hour/2))>1;
      d+=(gap?'M':'L')+point(x(p.time),y(p.ep));
    }
    html+='<path d="'+d+'" fill="none" stroke="'+green+'" stroke-width="'+(changes?2.5:2)+'" stroke-linejoin="round"/>';
    if(changes)for(const p of trend)html+='<circle cx="'+x(p.time)+'" cy="'+y(p.ep)+'" r="1.8" fill="'+green+'"/>';
    if(!changes)html+=dot(x(latest.time),y(latest.ep),green,4);
  }
  const tag=(p,c,label)=>{
    const xx=x(p.time),yy=y(p.ep), width=label.length*7.3+17;
    const a=Math.min(r-width+5,Math.max(l,xx-width/2));
    const adjacent=p===past.at(-1)&&future.length>0&&
      x(future.at(-1).time)-xx<width+12&&Math.abs(y(future.at(-1).ep)-yy)<32;
    const b=adjacent?yy+10:yy-34;
    return dot(xx,yy,c,5)+'<rect x="'+a+'" y="'+b+'" width="'+width+'" height="24" rx="7" fill="'+c+'"/>'+txt(a+width/2,b+16,label,'middle','white',12,700);
  };
  if(past.length && !changes){
    const p=past.at(-1);
    html+=line(x(p.time),top,x(p.time),base,'#90adfa','3 5');
    html+=tag(p,blue,num(p.ep));
  }
  if(future.length)html+=tag(future.at(-1),pink,num(future.at(-1).ep));
  if(changes)html+=tag(trend.at(-1),green,num(trend.at(-1).ep));
  svg.setAttribute('viewBox','0 0 '+w+' '+h);
  svg.innerHTML=html+'<g id="guide"></g>';
  chartState={x,y,w,h,l,r,top,base,points,trend,progress,index:changes?points.length-1:Math.max(0,past.length-1),changes,until:row.observedUntil};
  plot.setAttribute('aria-label','T'+selected+'，当前 '+num(row.current)+'，预测结榜 '+num(row.prediction)+' PT。可用左右方向键查询。');
}
function showIndex(index,historyPoint=false){
  const s=chartState;if(!s)return;
  const isHistory=s.changes||historyPoint;
  const data=isHistory?s.trend:s.points;
  s.index=Math.min(data.length-1,Math.max(0,index));
  const p=data[s.index],cx=s.x(p.time),cy=s.y(p.ep);
  const actual=!isHistory&&p.time<=s.until;
  $('guide').innerHTML=line(cx,s.top,cx,s.base,slate,'3 4')+dot(cx,cy,isHistory?green:actual?blue:pink,5);
  const tip=$('tip');
  tip.hidden=false;
  const label=isHistory?'预测终值':actual?'实测':'预测';
  const delta=isHistory&&s.index>0?'较上次'+difference(data[s.index-1].ep,p.ep):'';
  tip.innerHTML=short(p.time)+' · '+s.progress(p.time).toFixed(1)+'%<strong>'+label+' '+num(p.ep)+' PT</strong>'+delta;
  tip.style.left=Math.max(0,(cx+tip.offsetWidth+18>s.w?cx-tip.offsetWidth-12:cx+12))+'px';
  tip.style.top=Math.max(0,Math.min(cy-tip.offsetHeight/2,s.h-tip.offsetHeight-15))+'px';
}
function inspect(e){
  const s=chartState;if(!s)return;
  const box=$('plot').getBoundingClientRect();
  const px=e.clientX-box.left,py=e.clientY-box.top;
  if(s.changes&&(px<s.x(s.trend[0].time)-9||px>s.x(s.trend.at(-1).time)+9)){hideTip();return;}
  if(!s.changes&&s.trend.length){
    const i=s.trend.reduce((a,p,b)=>Math.abs(s.x(p.time)-px)<Math.abs(s.x(s.trend[a].time)-px)?b:a,0);
    const p=s.trend[i];
    if(Math.abs(s.x(p.time)-px)<15&&Math.abs(s.y(p.ep)-py)<28){showIndex(i,true);return;}
  }
  let low=0,high=s.points.length-1;
  while(low<high){
    const i=(low+high)>>1;
    if(s.x(s.points[i].time)<px) low=i+1; else high=i;
  }
  if(low&&px-s.x(s.points[low-1].time)<s.x(s.points[low].time)-px)low--;
  showIndex(low);
}
function hideTip(){ $('tip').hidden=true;$('guide')?.replaceChildren(); }
$('plot').onpointermove=inspect;
$('plot').onpointerdown=inspect;
$('plot').onpointerleave=hideTip;
$('plot').onblur=hideTip;
$('plot').onkeydown=e=>{
  if(!chartState)return;
  if(e.key==='Escape')hideTip();
  if(['ArrowRight','ArrowLeft'].includes(e.key)){
    e.preventDefault();showIndex(chartState.index+(e.key==='ArrowRight'?1:-1));
  }
};
for(const btn of $('chartMode').children)btn.onclick=()=>{view=btn.dataset.view;choose(selected);};
for(const btn of $('zoom').children)btn.onclick=()=>{zoom=btn.dataset.zoom;detail();};
for(const btn of $('historyZoom').children)btn.onclick=()=>{extent=btn.dataset.extent;detail();};
$('help').onclick=()=>$('about').showModal();
$('close').onclick=()=>$('about').close();
new ResizeObserver(draw).observe($('plot'));

async function get(url){
  const res=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(9000)});
  if(!res.ok)throw new Error('HTTP '+res.status);
  return res.json();
}
async function refresh(force=false){
  if(loading)return;
  loading=true;
  if(force)$('refresh').disabled=true;
  try{
    state=await get('/api/current?server=3');
    offset=state.now-Date.now();
    hero();
    set('next',state.offline?'离线快照':state.nextUpdate?'下次更新 '+clock(state.nextUpdate)+' · 北京时间':'每 30 分钟更新');
    if(!state.asOf||state.event?.id!==board?.id){
      board=null;
      $('dashboard').hidden=true;
    }
    if(state.status!=='ready'){
      const msg={idle:'目前没有进行中的国服活动。',early:'正在采集开场数据，活动满 24 小时后开始预测。',updating:'正在更新本期档线…',unavailable:'本期暂无有效预测，服务会自动重试。'};
      message(msg[state.status]||msg.unavailable);
      syncText('等待数据',true);
      return;
    }
    if(force||board?.asOf!==state.asOf){
      const fresh=await get('/api/board?server=3&id='+state.event.id);
      if(fresh.server!==3||fresh.id!==state.event.id||!fresh.tiers?.length)throw new Error('Board mismatch');
      board=fresh;
      $('dashboard').hidden=false;
      menu();detail();
    }
    message(state.failed?'本轮同步未完成，暂时展示上次有效预测。':'');
    syncText(state.offline?'离线快照':state.refreshing?'更新中':clock(board.asOf)+' 已更新',state.failed||state.offline);
  }catch{
    if(board&&(now()>=board.endAt||now()-board.asOf>75*60000)){
      board=null;
      $('dashboard').hidden=true;
    }
    syncText('同步失败',true);
    message(board?'网络暂时不可用，正在展示上次预测。':'无法获取当前档线，请稍后刷新。');
  }finally{
    $('refresh').disabled=false;loading=false;
  }
}
$('refresh').onclick=()=>refresh(true);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
setInterval(()=>{eventClock();if(!document.hidden)refresh();},30000);
refresh();
