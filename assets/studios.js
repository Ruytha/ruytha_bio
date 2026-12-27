document.documentElement.classList.add('js');
// stagger the children of each [data-r] block, reveal it once it scrolls in
document.querySelectorAll('[data-r]').forEach(function(g){[].forEach.call(g.children,function(c,i){c.style.setProperty('--n',i)})});
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{rootMargin:'0px 0px -12% 0px'});
document.querySelectorAll('[data-r]').forEach(function(g){io.observe(g)});

// Software menu: closes on Escape, a click outside, or when the keyboard moves on
(function(){var d=document.querySelector('.drop');if(!d)return;
  addEventListener('click',function(e){if(!d.contains(e.target))d.open=false});
  d.addEventListener('focusout',function(e){if(e.relatedTarget&&!d.contains(e.relatedTarget))d.open=false});
  addEventListener('keydown',function(e){if(e.key==='Escape'&&d.open){d.open=false;d.querySelector('summary').focus()}})})();

// phone menu
(function(){var b=document.querySelector('.menu-btn'),m=document.getElementById('mnav');if(!b||!m)return;
  [].forEach.call(m.querySelectorAll('.w>*'),function(a,i){a.style.setProperty('--n',i)});
  function set(on){b.setAttribute('aria-expanded',on);b.setAttribute('aria-label',on?'Close menu':'Menu');m.hidden=!on}
  b.addEventListener('click',function(){set(m.hidden)});
  addEventListener('keydown',function(e){if(e.key==='Escape'&&!m.hidden){set(false);b.focus()}});
  matchMedia('(min-width: 721px)').addEventListener('change',function(q){if(q.matches)set(false)})})();

// brief builder: writes the email, opens it in the visitor's mail app, nothing is sent from here
(function(){var f=document.getElementById('brief');if(!f)return;var out=document.getElementById('briefText'),st=document.getElementById('briefStatus');
  function kind(){return f.querySelector('input[name=kind]:checked').value}
  function text(){var k=kind(),w=f.elements.when.value.trim(),a=f.elements.about.value.trim();
    return 'Hi Ruytha! I\'d like to work with Ruytha Studios on '+k+'.'+(w?'\nTimeline: '+w+'.':'')+(a?'\n\n'+a:'')}
  function upd(){out.textContent=text()}
  f.addEventListener('input',upd);upd();
  f.addEventListener('submit',function(e){e.preventDefault();var t=text();
    // also copy it, in case this device has no mail app to open
    if(navigator.clipboard)navigator.clipboard.writeText(t).catch(function(){});
    st.textContent='Opening your email app. If nothing opens, the message is copied: paste it into an email to studios@ruytha.dev.';
    location.href='mailto:studios@ruytha.dev?subject='+encodeURIComponent('Project brief: '+kind())+'&body='+encodeURIComponent(t)})})();

// studio reel: plays muted on loop, pauses off screen, never autoplays with reduced motion
(function(){var v=document.querySelector('.reel-video'),b=document.querySelector('.reel-toggle');if(!v||!b)return;
  var wanted=!matchMedia('(prefers-reduced-motion: reduce)').matches;
  function sync(){var on=!v.paused;b.textContent=on?'Pause':'Play';b.setAttribute('aria-pressed',String(!on));b.setAttribute('aria-label',(on?'Pause':'Play')+' the background reel')}
  function play(){var p=v.play();if(p&&p.catch)p.catch(sync)}
  b.addEventListener('click',function(){wanted=v.paused;wanted?play():v.pause()});
  v.addEventListener('play',sync);v.addEventListener('pause',sync);
  new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting&&wanted)play();else if(!e.isIntersecting)v.pause()})},{threshold:.25}).observe(v);
  document.addEventListener('visibilitychange',function(){if(!document.hidden&&wanted&&v.getBoundingClientRect().top<innerHeight)play()});
  sync()})();

// intro clip: plays muted while it's on screen, never with reduced motion
(function(){var v=document.querySelector('.intro video');if(!v||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){var p=v.play();if(p&&p.catch)p.catch(function(){})}else v.pause()})},{threshold:.4}).observe(v)})();

// the contour lines, live: they drift slowly on their own.
// Without WebGL2, or with reduced motion, the still picture in studios.css stays instead.
(()=>{
  const calm=matchMedia('(prefers-reduced-motion:reduce)');
  const cv=document.createElement('canvas');cv.className='contours';cv.setAttribute('aria-hidden','true');
  const gl=cv.getContext('webgl2',{alpha:false,antialias:false,powerPreference:'low-power'});
  if(!gl)return;
  const vs=`#version 300 es
in vec2 p;void main(){gl_Position=vec4(p,0,1);}`;
  const fs=`#version 300 es
precision highp float;
uniform vec2 size;uniform float dpr,time,scroll,mood;out vec4 o;   // mood: 1 on the new look page, where shape and colour wander too
float land(vec2 p){
  p+=46.*vec2(sin(p.y*.0071+time*.11)+sin(p.x*.0043-p.y*.0052+2.),sin(p.x*.0064-time*.09)+sin(p.x*.0049+p.y*.0038+4.));
  float t=time*.16;
  return sin(dot(p,vec2(.0092,.0031))+t)+sin(dot(p,vec2(-.0044,.0098))-t*.8+1.7)
    +.8*sin(dot(p,vec2(.0121,-.0083))+t*.6+4.1)+.7*sin(dot(p,vec2(.0067,.0149))-t*1.1+2.6)
    +.6*sin(dot(p,vec2(-.0171,.0052))+t*.9+.4)+.45*sin(dot(p,vec2(.0139,.0163))+t*.7+5.2);
}
void main(){
  vec2 px=vec2(gl_FragCoord.x,size.y-gl_FragCoord.y)/dpr;
  float h=land(px*(1.+.12*mood*sin(time*.045))+vec2(0,scroll))*(1.75+.5*mood*sin(time*.06));
  float slope=max(length(vec2(dFdx(h),dFdy(h)))*dpr,.0025);
  float n=round(h),away=abs(h-n)/slope;
  bool bold=mod(n,2.)<.5;
  float line=1.-smoothstep(-.5/dpr,.5/dpr,away-(bold?1.25:.55));
  float tone=bold?.204:.161;
  float hue=time*.012+(px.x+px.y)*.00012;   // once round the colours in about a minute and a half
  vec3 c=.5+.5*cos(6.2832*(hue+vec3(0,.33,.67)));
  float haze=.5+.5*sin(px.x*.0021+time*.07+1.5*sin(px.y*.0026-time*.05));
  vec3 ground=vec3(.0392)+mood*c*.045*haze,ink=tone*mix(vec3(1),.55+1.1*c,mood);
  o=vec4(mix(ground,ink,line),1);
}`;
  const pr=gl.createProgram();
  for(const[t,src]of[[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){const s=gl.createShader(t);gl.shaderSource(s,src);gl.compileShader(s);gl.attachShader(pr,s)}
  gl.linkProgram(pr);
  if(!gl.getProgramParameter(pr,gl.LINK_STATUS))return;
  gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
  const a=gl.getAttribLocation(pr,'p');gl.enableVertexAttribArray(a);gl.vertexAttribPointer(a,2,gl.FLOAT,false,0,0);
  const u={};for(const n of['size','dpr','time','scroll','mood'])u[n]=gl.getUniformLocation(pr,n);

  gl.uniform1f(u.mood,document.body.classList.contains('me')?1:0);

  let raf=0,last=0,time=40,scrolled=0;
  const fit=()=>{const d=Math.min(devicePixelRatio||1,1.5);cv.width=Math.round(innerWidth*d);cv.height=Math.round(innerHeight*d);
    gl.viewport(0,0,cv.width,cv.height);gl.uniform2f(u.size,cv.width,cv.height);gl.uniform1f(u.dpr,cv.width/innerWidth)};
  const frame=now=>{
    raf=requestAnimationFrame(frame);
    if(now-scrolled>500&&now-last<30)return;       // the drift is slow: about 30 frames a second is plenty until the page scrolls
    const dt=Math.min((now-last)/1000,.1);last=now;time+=dt;
    gl.uniform1f(u.time,time);gl.uniform1f(u.scroll,scrollY*.35);
    gl.drawArrays(gl.TRIANGLES,0,3);
  };
  const start=()=>{if(raf||calm.matches)return;if(!cv.isConnected)document.body.prepend(cv);fit();document.documentElement.classList.add('live-lines');last=performance.now();raf=requestAnimationFrame(frame)};
  const stop=()=>{cancelAnimationFrame(raf);raf=0;document.documentElement.classList.remove('live-lines')};
  addEventListener('resize',()=>{if(raf)fit()});
  addEventListener('scroll',()=>{scrolled=performance.now()},{passive:true});
  calm.addEventListener('change',()=>calm.matches?stop():start());
  cv.addEventListener('webglcontextlost',stop);
  start();
})();
