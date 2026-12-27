// the light behind the head: it follows the pointer, and rests up and to the left.
// a click slides the head's shadow right off, so the light sweeps across the face; another click brings it back
(function(){var o=document.querySelector('.open'),l=document.querySelector('.lamp'),s=document.getElementById('shade');if(!o||!l||!s)return;
  var still=matchMedia('(prefers-reduced-motion: reduce)'),REST=[-.55,-.62],to=REST,at=still.matches?REST.slice():[-1,.35],raf=0,last=0,
    lit=0,k=0,reach=46,wide=46,dir=REST;   // k: 0 backlit, 1 lit from the front. reach: how much edge shows
  function paint(){l.style.setProperty('--x',at[0].toFixed(3));l.style.setProperty('--y',at[1].toFixed(3));
    var e=k*k*(3-2*k),off=e*3400,z=1+e*1.6;   // the shadow grows as it leaves, so its edge crosses the face as one smooth curve
    s.setAttribute('transform','translate('+(-at[0]*reach-dir[0]*off+695*(1-z)).toFixed(1)+' '+(-at[1]*reach-dir[1]*off+695*(1-z)).toFixed(1)+') scale('+z.toFixed(3)+')')}
  function step(now){var dt=last?Math.min(50,now-last):16;last=now;raf=0;
    var dx=to[0]-at[0],dy=to[1]-at[1],near=Math.abs(dx)+Math.abs(dy)<.003;
    if(near)at=to.slice();else{at[0]+=dx*.09;at[1]+=dy*.09}
    var dr=wide-reach;reach=Math.abs(dr)<.3?wide:reach+dr*.12;
    k=lit?Math.min(1,k+dt/1100):Math.max(0,k-dt/1100);
    if(!near||reach!==wide||k!==lit)raf=requestAnimationFrame(step);else last=0;
    paint()}
  function run(){if(still.matches){at=to.slice();reach=wide;k=lit;paint();return}if(!raf)raf=requestAnimationFrame(step)}
  o.addEventListener('pointermove',function(e){if(still.matches)return;var r=l.getBoundingClientRect(),x=(e.clientX-r.left-r.width/2)/(r.width*.7),y=(e.clientY-r.top-r.height/2)/(r.height*.7),d=Math.max(1,Math.hypot(x,y));to=[x/d,y/d];run()});
  o.addEventListener('pointerleave',function(){to=REST;run()});
  l.addEventListener('pointerenter',function(e){if(e.pointerType==='mouse'){wide=84;run()}});
  l.addEventListener('pointerleave',function(){wide=46;run()});
  l.addEventListener('click',function(){
    if(k===0){var h=Math.hypot(at[0],at[1]);dir=h>.15?[at[0]/h,at[1]/h]:[-.66,-.75]}   // sweep in from where the light is
    lit=lit?0:1;l.setAttribute('aria-pressed',String(!!lit));run()});
  paint();run()})();
