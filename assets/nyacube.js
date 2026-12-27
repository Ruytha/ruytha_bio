// NyaCube page: the picture for each Blender series, and the demo clip.
(function(){var pic=document.querySelector('.nc-pic'),row=document.querySelector('.nc-row');if(!pic||!row)return;
  var num=pic.querySelector('b'),what=pic.querySelector('.nc-what'),btns=[].slice.call(row.querySelectorAll('button')),turn=0;
  function src(v){return btns[0].querySelector('img').getAttribute('src').replace(/[^/]+$/,v+'.webp?v=2')}
  function show(b){var v=b.dataset.v,mine=++turn,img=new Image();
    btns.forEach(function(x){x.setAttribute('aria-pressed',String(x===b))});
    // only the row moves, never the page
    row.scrollTo({left:b.offsetLeft-row.offsetLeft-(row.clientWidth-b.offsetWidth)/2,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    img.alt='';img.className='new';img.src=src(v);
    (img.decode?img.decode():Promise.resolve()).catch(function(){}).then(function(){if(mine!==turn)return;
      var old=pic.querySelectorAll('img');
      pic.style.setProperty('--tone',b.dataset.tone);pic.style.setProperty('--ink',b.dataset.ink);
      old[old.length-1].after(img);
      setTimeout(function(){[].forEach.call(old,function(o){o.remove()})},750);
      num.replaceChildren.apply(num,v.split('').map(function(c,i){var s=document.createElement('span');s.textContent=c;s.style.setProperty('--n',i);return s}));
      what.textContent=b.dataset.t})}
  row.addEventListener('click',function(e){var b=e.target.closest('button');if(b)show(b)});
  row.addEventListener('keydown',function(e){var d={ArrowRight:1,ArrowLeft:-1}[e.key];if(!d)return;
    var n=btns[btns.indexOf(document.activeElement)+d];if(n){e.preventDefault();n.focus({preventScroll:true});show(n)}})})();

// plays while it's on screen; waits for a press with reduced motion
(function(){var v=document.querySelector('.nc-demo video'),b=document.querySelector('.nc-play');if(!v||!b)return;
  var wanted=!matchMedia('(prefers-reduced-motion: reduce)').matches;
  function sync(){b.textContent=v.paused?'Play':'Pause';b.setAttribute('aria-label',(v.paused?'Play':'Pause')+' the demo')}
  function play(){var p=v.play();if(p&&p.catch)p.catch(sync)}
  b.addEventListener('click',function(){wanted=v.paused;wanted?play():v.pause()});
  v.addEventListener('play',sync);v.addEventListener('pause',sync);
  new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting&&wanted)play();else if(!e.isIntersecting)v.pause()})},{threshold:.35}).observe(v);
  sync()})();
