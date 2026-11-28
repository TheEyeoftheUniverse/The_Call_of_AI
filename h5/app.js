(()=>{
const mapping=JSON.parse(document.getElementById('mapping-data').textContent);
const graph=JSON.parse(document.getElementById('sample-data').textContent);
window.__MAPPING__=mapping;
const screen=document.getElementById('screen');
// The fixed 9:16 stage uniformly scales the 1584 × 2816 design.
const storyLabelLayout={"x": 11.553030303030305, "y": 6.034125228635837, "w": 18.813131313131315, "h": 4.9502318261091505, "fontSize": 2.9152525252525257};
const NS='http://www.w3.org/2000/svg';
for(const item of mapping.items){
 if(['node','routes','selection-indicator'].includes(item.kind)||item.id==='room-nameplate'||item.hidden)continue;
 const t=item.target;const pos=item.id==='story-label'?storyLabelLayout:(t.local||t);const parent=document.getElementById(t.parent);
 if(!parent)throw Error(`Missing parent: ${t.parent}`);
 let el;
 if(['header-icon','send'].includes(item.kind)){el=document.createElement('button');el.type='button';el.setAttribute('aria-label',item.label);}
 else if(item.kind==='input'){el=document.createElement('input');el.type='text';el.placeholder=item.placeholder;el.setAttribute('aria-label',item.label);el.autocomplete='off';}
 else{el=document.createElement(item.kind==='story'?'section':'div');}
 el.id=item.id;el.classList.add('component',item.kind);
 Object.assign(el.style,{left:pos.x+'%',top:pos.y+'%',width:pos.w+'%',height:pos.h+'%'});
 if(item.zIndex!==undefined)el.style.zIndex=item.zIndex;
 if(item.blendMode)el.style.mixBlendMode=item.blendMode;
 if(item.id==='story-label')el.style.fontSize=storyLabelLayout.fontSize+'cqw';
 if(item.kind==='nameplate')el.style.fontSize=`${t.h*mapping.canvas.height/mapping.canvas.width*.52}cqw`;
 if(item.anchor==='center')el.style.transform='translate(-50%,-50%)';
 if(item.fit)el.style.backgroundSize=item.fit;
 if(item.source.asset){if(item.kind==='header-icon'){const img=new Image();img.src=item.source.asset;img.alt='';el.append(img);}else el.style.backgroundImage=`url("${item.source.asset}")`;}
 if(item.kind==='header-icon'&&item.position==='on-plate'){
  // 整块羊皮牌都是点击区（主开发者 2026-11-28 报障）：按钮铺满牌面，
  // 图标仍按原 local 位置/尺寸渲染，视觉不变。
  Object.assign(el.style,{left:'0%',top:'0%',width:'100%',height:'100%'});
  const img=el.querySelector('img');
  if(img)Object.assign(img.style,{position:'absolute',left:pos.x+'%',top:pos.y+'%',width:pos.w+'%',height:pos.h+'%'});
 }
 if(item.kind==='map'){el.style.setProperty('--map-texture',el.style.backgroundImage);el.style.backgroundImage='none';}
 if(item.kind==='content-background'){
  el.style.background=item.fill;el.setAttribute('aria-hidden','true');
 }
 if(item.text)el.textContent=item.text;
 if(item.kind==='header-icon'){el.disabled=true;el.title=item.label+'（占位，尚未接入）';}
 if(item.kind==='prose'){el.setAttribute('role','log');el.setAttribute('aria-live','polite');el.setAttribute('aria-label','故事与对话');el.tabIndex=0;}
 if(['decoration','page-frame','selection-indicator'].includes(item.kind))el.setAttribute('aria-hidden','true');
 parent.append(el);
}

// 输入框挂到 stage 层（原本在底栏里，被底栏的层叠上下文困在外框之下）：
// 平时在触手外框之下（999 < 1000），获得焦点时浮到外框之上（1002），失焦/发送后回去。
(()=>{const inp=document.getElementById('action-input'),t=model0('action-input');if(!inp||!t)return;
 Object.assign(inp.style,{left:t.x+'%',top:t.y+'%',width:t.w+'%',height:t.h+'%',zIndex:999});screen.append(inp);
 inp.addEventListener('focus',()=>{inp.style.zIndex=1002;});inp.addEventListener('blur',()=>{inp.style.zIndex=999;});})();
function model0(id){const it=mapping.items.find(i=>i.id===id);return it&&it.target;}
const map=document.getElementById('map-inner');
const mapWorld=document.createElement('div');mapWorld.className='map-world';map.append(mapWorld);
const MAP_U=170,MAP_W=1520.64,MAP_H=476.16,DESIGN_W=1584;
const dpx=value=>(value/DESIGN_W*100)+'cqw';
const prose=document.getElementById('story-copy');
const input=document.getElementById('action-input');
const send=document.getElementById('send-button');
const model=Object.fromEntries(mapping.items.map(item=>[item.id,item]));
const locations=Object.entries(graph.locations);
const cols=locations.map(([,room])=>room.map_position[0]);
const rows=locations.map(([,room])=>room.map_position[1]);
const maxCol=Math.max(0,...cols),maxRow=Math.max(0,...rows);
const worldWidth=(maxCol+1.2)*MAP_U,worldHeight=(maxRow+1.2)*MAP_U;
mapWorld.style.width=dpx(worldWidth);mapWorld.style.height=dpx(worldHeight);
mapWorld.style.backgroundImage=map.style.getPropertyValue('--map-texture');
mapWorld.style.backgroundSize=dpx(worldWidth)+' '+dpx(worldHeight);
const points=Object.fromEntries(locations.map(([key,room])=>[key,{
 x:(room.map_position[0]+0.6)*MAP_U,
 y:(room.map_position[1]+0.6)*MAP_U
}]));
let mapOffset={x:0,y:0},lastCentered='';
function setMapOffset(x,y){
 const view=map.getBoundingClientRect(),scale=screen.getBoundingClientRect().width/DESIGN_W;
 const ww=worldWidth*scale,wh=worldHeight*scale;
 mapOffset.x=ww<=view.width?(view.width-ww)/2:Math.max(view.width-ww,Math.min(0,x));
 mapOffset.y=wh<=view.height?(view.height-wh)/2:Math.max(view.height-wh,Math.min(0,y));
 mapWorld.style.transform=`translate(${mapOffset.x}px,${mapOffset.y}px)`;
}
function centerMap(key){
 const point=points[key];if(!point)return;
 const view=map.getBoundingClientRect(),scale=screen.getBoundingClientRect().width/DESIGN_W;
 setMapOffset(view.width/2-point.x*scale,view.height/2-point.y*scale);
 lastCentered=key;
}
// Recompute after entering the game view: hidden panels have a zero rect.
new ResizeObserver(()=>{
 const view=map.getBoundingClientRect();
 if(view.width>0&&view.height>0)centerMap(graph.current_location);
}).observe(map);
let pan=null,dragged=false;
map.addEventListener('pointerdown',event=>{if(event.button!==undefined&&event.button!==0)return;pan={id:event.pointerId,x:event.clientX,y:event.clientY,startX:mapOffset.x,startY:mapOffset.y};dragged=false;if(event.target.setPointerCapture)event.target.setPointerCapture(event.pointerId);});
map.addEventListener('pointermove',event=>{if(!pan||pan.id!==event.pointerId)return;const dx=event.clientX-pan.x,dy=event.clientY-pan.y;if(Math.hypot(dx,dy)>6)dragged=true;if(dragged)setMapOffset(pan.startX+dx,pan.startY+dy);});
function endPan(event){if(pan&&pan.id===event.pointerId){pan=null;setTimeout(()=>{dragged=false;},0);}}
map.addEventListener('pointerup',endPan);map.addEventListener('pointercancel',endPan);
map.addEventListener('click',event=>{if(dragged){event.preventDefault();event.stopImmediatePropagation();dragged=false;}},true);
const reachable=key=>graph.edges.some(edge=>!edge.locked&&
 ((edge.from===graph.current_location&&edge.to===key)||(edge.to===graph.current_location&&edge.from===key)));
function appendLine(speaker,line){
 const p=document.createElement('p');p.className=speaker==='你'?'player':'host';
 p.textContent=line;prose.append(p);prose.scrollTop=prose.scrollHeight;
}
function component(item,id){
 const el=document.createElement('div');el.id=id;el.className='component '+item.kind;
 const size=item.target.local;
 Object.assign(el.style,{width:size.w+'%',height:size.h+'%',backgroundImage:`url("${item.source.asset}")`,transform:'translate(-50%,-50%)'});
 return el;
}
const routes=document.createElementNS(NS,'svg');routes.id='routes';routes.classList.add('component','routes');
routes.setAttribute('viewBox',`0 0 ${worldWidth} ${worldHeight}`);
Object.assign(routes.style,{left:0,top:0,width:dpx(worldWidth),height:dpx(worldHeight)});
for(const edge of graph.edges){
 const a=points[edge.from],b=points[edge.to];const line=document.createElementNS(NS,'line');
 Object.entries({x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:'#d3b471','stroke-width':3,'stroke-dasharray':'9 8','stroke-linecap':'round'}).forEach(([key,value])=>line.setAttribute(key,value));
 if(edge.locked)line.classList.add('locked');routes.append(line);
}
mapWorld.append(routes);
const ring=component(model['selection-ring'],'selection-ring');
ring.style.zIndex=2;ring.style.mixBlendMode='screen';ring.setAttribute('aria-hidden','true');mapWorld.append(ring);
const plate=component(model['room-nameplate'],'room-nameplate');
plate.style.width=dpx(model['room-nameplate'].target.local.w*MAP_W/100);plate.style.height=dpx(model['room-nameplate'].target.local.h*MAP_H/100);
ring.style.width=dpx(model['selection-ring'].target.local.w*MAP_W/100);ring.style.height=dpx(model['selection-ring'].target.local.h*MAP_H/100);
plate.style.fontSize=(model['room-nameplate'].target.h*2816/1584*.52)+'cqw';mapWorld.append(plate);
const buttons={};
for(const [key,room] of locations){
 const node=document.createElement('button');node.type='button';node.className='component node';
 const size=model['node-1'].target.local;
 Object.assign(node.style,{left:dpx(points[key].x),top:dpx(points[key].y),width:dpx(size.w*MAP_W/100),height:dpx(size.h*MAP_H/100),transform:'translate(-50%,-50%)',backgroundImage:'url("assets/node-circle.webp")'});
 node.addEventListener('click',()=>{
  if(!reachable(key))return;
  graph.current_location=key;room.visited=true;render();
  prose.replaceChildren();appendLine('主持人',room.blurb);
 });buttons[key]=node;mapWorld.append(node);
}
function render(){
 const key=graph.current_location,room=graph.locations[key],point=points[key];
 for(const el of [ring,plate]){el.style.left=dpx(point.x);el.style.top=dpx(point.y);}
 // Keep the baseline plate offset: below the node, with its approved slight overlap.
 plate.style.top=dpx(point.y+(model['room-nameplate'].target.local.y-model['node-1'].target.local.y)*MAP_H/100);
 plate.textContent=room.display_name;
 for(const [id,loc] of locations){
  const node=buttons[id],current=id===key,known=current||loc.visited;
  node.textContent=current?'':known?loc.display_name:'?';
  node.setAttribute('aria-label',known?loc.display_name:'未探索地点');
  node.setAttribute('aria-current',current?'location':'false');
  node.setAttribute('aria-disabled',String(!reachable(id)));
  node.classList.toggle('unreachable',!current&&!reachable(id));
 }
 if(lastCentered!==key)centerMap(key);
}
let composing=false;
input.addEventListener('compositionstart',()=>{composing=true;});
input.addEventListener('compositionend',()=>{composing=false;});
function submit(){
 const line=input.value.trim();if(!line||composing)return;
 appendLine('你',line);input.value='';
 appendLine('主持人','你仔细观察着周围，暂时没有新的动静。可以沿地图继续探索。（本地占位回复）');input.focus();
}
send.addEventListener('click',submit);
input.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing&&!composing){event.preventDefault();submit();}});
render();appendLine('主持人',graph.locations[graph.current_location].blurb);
})();
