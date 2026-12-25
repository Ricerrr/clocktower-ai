function voiceMessage(m,text){
 return m.clip?'<button type="button" class="clip" data-clip="'+esc(m.clip)+'">▶　语音留言</button>':esc(text);
}
(()=>{
 const dialog=document.createElement('dialog');
 dialog.className='voice-box';
 dialog.innerHTML='<h2></h2><p></p><audio controls hidden></audio><input type="file" accept="audio/*" hidden><div><button class="btn">取消</button><button class="btn">选录音</button><button class="btn btn-accent">录音</button><button class="btn btn-accent" hidden>发送</button></div>';
 document.body.append(dialog);
 const [cancel,choose,mic,send]=dialog.querySelectorAll('button'),file=dialog.querySelector('input'),preview=dialog.querySelector('audio'),tip=dialog.querySelector('p');
 let stream,rec,timer,session=0,target,game,payload,player;
 const closeMic=()=>{clearInterval(timer);stream?.getTracks().forEach(t=>t.stop());stream=null};
 dialog.onclose=()=>{session++;closeMic();preview.pause();preview.removeAttribute('src');payload=null;rec=null};
 cancel.onclick=()=>dialog.close();
 choose.onclick=()=>file.click();
 function ready(blob,s){
  if(s!==session)return;
  if(!blob.size||blob.size>1048576||!blob.type.startsWith('audio/')){tip.textContent='请选择 1 MB 以内的音频';return}
  const reader=new FileReader();
  reader.onload=()=>{
   if(s!==session)return;
   payload=reader.result.replace(/;codecs=[^;]+;/,';');
   preview.src=payload;preview.hidden=false;send.hidden=false;
   tip.textContent='试听后发送 · 最长保留 1 小时';
  };
  reader.readAsDataURL(blob);
 }
 file.onchange=()=>{if(file.files[0])ready(file.files[0],session)};
 mic.onclick=async()=>{
  if(rec?.state==='recording'){rec.stop();return}
  const s=session;
  mic.disabled=choose.disabled=true;send.hidden=preview.hidden=true;preview.pause();
  try{
   const tracks=await navigator.mediaDevices.getUserMedia({audio:true});
   if(s!==session){tracks.getTracks().forEach(t=>t.stop());return}
   stream=tracks;
   const chunks=[],r=rec=new MediaRecorder(stream,{audioBitsPerSecond:40000});
   r.ondataavailable=e=>chunks.push(e.data);
   r.onstop=()=>{
    if(session!==s)return;
    closeMic();mic.textContent='重录';choose.disabled=false;
    ready(new Blob(chunks,{type:r.mimeType.split(';')[0]}),s)
   };
   r.start();mic.disabled=false;mic.textContent='停止';
   let left=30;tip.textContent='录音中 · 30 秒';
   timer=setInterval(()=>{tip.textContent='录音中 · '+--left+' 秒';if(left<=0&&r.state==='recording')r.stop()},1000)
  }catch(e){if(session===s){closeMic();mic.disabled=choose.disabled=false;tip.textContent='无法录音，请检查麦克风权限或选择音频文件'}}
 };
 send.onclick=async()=>{
  if(!payload||state.gameId!==game)return;
  send.disabled=true;
  try{
   await api('/api/games/'+game+'/voice','POST',{...auth(),audio:payload,to:target});
   dialog.close();toast('语音已发送');await refreshView()
  }catch(e){tip.textContent=e.message}finally{send.disabled=false}
 };
 for(const quick of [true,false]){
  const b=document.createElement('button');
  b.type='button';b.id=quick?'talkQuick':'talkChat';b.className='btn talk';b.title='语音留言';b.setAttribute('aria-label',b.title);
  b.innerHTML='<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg>';
  $(quick?'quickInput':'chatInput').before(b);
  b.onclick=()=>{
   const key=quick?'public':state.chatTo;
   if(key==='st')return toast('说书人暂时只接收文字问题');
   target=key==='public'?'all':key==='evil'?'evil':key.slice(2);
   game=state.gameId;
   dialog.querySelector('h2').textContent='语音 · '+(quick?'公聊':$('chatPeerTitle').textContent);
   file.value='';send.hidden=preview.hidden=true;mic.textContent='录音';
   mic.disabled=!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder;
   choose.disabled=false;tip.textContent=mic.disabled?'当前浏览器需 HTTPS 才能录音，可选择本地音频。':'点击录音，最长 30 秒，可试听或取消。';
   dialog.showModal()
  };
 }
 document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-clip]');if(!b)return;
  if(player){const old=player;player=null;old.pause();old.btn.textContent='▶　语音留言';if(old.btn===b)return}
  const a=player=new Audio();a.btn=b;
  const reset=()=>{b.textContent='▶　语音留言';if(player===a)player=null};
  b.textContent='加载中…';a.onended=reset;
  try{
   const result=await api('/api/games/'+state.gameId+'/voice','POST',{...auth(),clip:b.dataset.clip});
   if(player!==a)return;
   a.src=result.audio;await a.play();b.textContent='■　停止播放'
  }catch(err){reset();toast(err.message)}
 });
})();
