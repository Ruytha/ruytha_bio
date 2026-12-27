// cuelight stage: each button shows that part of the song
(function(){var c=document.querySelector('.cues'),t=document.querySelector('.cue-say');if(!c||!t)return;
  var say={breakdown:'Slow blue breathing.',build:'White chases, hits on the kick.',full:'Colour and lasers.'};
  c.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;
    c.querySelectorAll('button').forEach(function(x){x.setAttribute('aria-pressed',String(x===b))});
    document.querySelectorAll('.stage-pics img').forEach(function(i){i.classList.toggle('on',i.dataset.look===b.dataset.look)});
    t.textContent=say[b.dataset.look]})})();
