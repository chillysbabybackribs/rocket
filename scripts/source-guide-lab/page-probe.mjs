// Trusted observer; never activates page controls or reads form values.
export const observe = `(()=>{
 document.getElementById('__guide_outline')?.remove();
 const els=[...document.querySelectorAll('button,a,input:not([type=password]),select,textarea,[role=button],[role=menuitem],[aria-label],[title],h1,h2,h3,p,li')];
 const targets=[];window.__guideTargets=new Map();
 for(const e of els){if(targets.length>=180)break;const r=e.getBoundingClientRect();if(r.width<4||r.height<4||r.bottom<0||r.right<0||r.top>innerHeight||r.left>innerWidth)continue;const label=(e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||e.getAttribute('placeholder')||'').trim().slice(0,180);if(!label)continue;const id='t'+targets.length;window.__guideTargets.set(id,e);targets.push({id,label,tag:e.tagName,x:Math.max(0,r.x)/innerWidth*100,y:Math.max(0,r.y)/innerHeight*100,width:Math.min(r.width,innerWidth-Math.max(0,r.x))/innerWidth*100,height:Math.min(r.height,innerHeight-Math.max(0,r.y))/innerHeight*100})}
 window.__guideEvents?.abort();window.__guideEvents=new AbortController();for(const event of ['pointerdown','keydown','input'])addEventListener(event,()=>{window.__guideEpoch=null;document.getElementById('__guide_outline')?.remove()},{once:true,capture:true,signal:window.__guideEvents.signal});window.__guideEpoch=crypto.randomUUID();return {epoch:window.__guideEpoch,url:location.href,title:document.title,width:innerWidth,height:innerHeight,scrollX,scrollY,targets,text:document.body.innerText.slice(0,18000)}
})()`
export function highlight(choice,observation){return `(()=>{
 const c=${JSON.stringify(choice)},o=${JSON.stringify(observation)};
 document.getElementById('__guide_outline')?.remove();
 if(location.href!==o.url||innerWidth!==o.width||innerHeight!==o.height||window.__guideEpoch!==o.epoch)return {ok:false,reason:'The page changed. Ask again to inspect its current state.'};
 let r;if(c.targetId){const e=window.__guideTargets?.get(c.targetId);if(!e?.isConnected)return {ok:false,reason:'This control is no longer available. Ask again.'};e.scrollIntoView({behavior:'smooth',block:'nearest',inline:'nearest'});r=e.getBoundingClientRect()}
 else {if(Math.abs(scrollX-o.scrollX)>2||Math.abs(scrollY-o.scrollY)>2)return {ok:false,reason:'The page moved. Ask again before using this visual target.'};r={x:c.x/100*innerWidth,y:c.y/100*innerHeight,width:c.width/100*innerWidth,height:c.height/100*innerHeight}}
 if(!r.width||!r.height)return {ok:true};
 const h=document.createElement('div');h.id='__guide_outline';Object.assign(h.style,{position:'fixed',left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px',outline:'3px solid #f1b08c',outlineOffset:'3px',borderRadius:'6px',pointerEvents:'none',zIndex:'2147483647',boxShadow:'0 0 0 6px #f1b08c22'});document.documentElement.append(h);
 const clear=()=>h.remove();addEventListener('scroll',clear,{once:true,capture:true});addEventListener('resize',clear,{once:true});setTimeout(clear,16000);return {ok:true}
})()`}
