/* ══ UPLOAD (загрузка КМ в весы) ══
 * Источники: остаток КМ (pool, app/routers/pool.py) или файл Excel (только админ).
 * Использует общие $/esc/toast/_currentUser/devs/selFile/sid/wsM/ords (из app.js). */
function uToggle(){
  /* Оператору — только «Из остатка»; зажимаем и здесь, в обход UI тоже. */
  if(_currentUser&&_currentUser.role!=='admin'&&$('uSrc').value!=='pool'){$('uSrc').value='pool';}
  var src=$('uSrc').value;
  $('uPoolC').style.display=src==='pool'?'':'none';
  $('uFileC').style.display=src==='file'?'':'none';
  if(src==='pool')uLoadPool();
}
/* Товары с кодами в остатке; перезагружаем каждый раз — остаток мог измениться. */
async function uLoadPool(){
  var sel=$('uPoolGtin');if(!sel)return;
  sel.innerHTML='<option value="">Загрузка...</option>';
  try{
    var q='userId='+encodeURIComponent(_currentUser?_currentUser.id:'')+'&role='+encodeURIComponent(_currentUser?_currentUser.role:'');
    var list=await(await fetch('/api/pool/summary?'+q)).json();
    _uPoolList=Array.isArray(list)?list:[];
    sel.innerHTML=_uPoolList.length
      ?_uPoolList.map(function(p){return '<option value="'+esc(p.gtin)+'">'+esc(p.name)+' — доступно '+p.count+' шт.</option>'}).join('')
      :'<option value="">Остаток пока пуст</option>';
  }catch(e){sel.innerHTML='<option value="">Ошибка загрузки остатка</option>';_uPoolList=[]}
  uPoolGtinChanged();
}
var _uPoolList=[];
/* Товар и количество выбираются только в «Остатке КМ» (кнопка «На весы»). */
var _uPick=null;
function uPickSet(p,qty){
  _uPick=p?{gtin:p.gtin,name:p.name||p.gtin,qty:+qty||0,count:+p.count||0}:null;
  var sel=$('uPoolGtin'),q=$('uPoolQty');
  if(_uPick){if(sel)sel.value=_uPick.gtin;if(q)q.value=_uPick.qty}
  uPickRender();
  scStatsUpd();
}
function uPickRender(){
  var box=$('uPickBox');if(!box)return;
  if(!_uPick){
    box.innerHTML='<div class="up-empty"><span class="up-empty-ic"><i class="ic ic-stack"></i></span><div class="up-empty-t"><b>Товар не выбран</b><span>Выберите товар и количество в «Остатке КМ» — кнопка «На весы».</span></div>'
      +'<button type="button" class="btn btn-g" onclick="nav(\'stock\')"><i class="ic ic-stack"></i> Открыть остаток</button></div>';
    return;
  }
  box.innerHTML='<div class="up-pick"><div class="up-pick-q"><b>'+_uPick.qty.toLocaleString('ru-RU')+'</b><span>шт.</span></div>'
    +'<div class="up-pick-t"><div class="up-pick-n">'+esc(_uPick.name)+'</div><div class="up-pick-g">GTIN '+esc(_uPick.gtin)+'</div></div>'
    +'<button type="button" class="up-pick-x" onclick="nav(\'stock\')" title="Выбрать другой товар в остатке" aria-label="Изменить"><i class="ic ic-pencil"></i></button></div>';
}
function uPoolGtinChanged(){
  var sel=$('uPoolGtin');var qtyInp=$('uPoolQty');var hint=$('uPoolAvail');
  var p=_uPoolList.find(function(x){return x.gtin===sel.value});
  if(hint)hint.textContent=p?('Доступно: '+p.count+' шт.'):'';
  if(qtyInp)qtyInp.max=p?p.count:'';
}
function uPop(){
  /* При каждом входе — чистое состояние (устройство, лог, прогресс). */
  $('uDev').value='';
  _uPick=null;uPickRender();
  $('uBtn').disabled=false;
  sProg('uBar','uPT','uPP',0,'Ожидание...');
  $('uLog').innerHTML='<span class="l-i">— Ожидание —</span>';
  /* «Из Excel» оператору недоступен: мимо остатка обходятся FIFO, списание
     и списки доступа. */
  var isAdminU=_currentUser&&_currentUser.role==='admin';
  var s=$('uSrc');
  if(s){
    var fileOpt=s.querySelector('option[value="file"]');
    if(fileOpt){fileOpt.hidden=!isAdminU;fileOpt.disabled=!isAdminU;}
    if(!isAdminU)s.value='pool';
  }
  uToggle();
  setTimeout(function(){syncLogCardHeight('uParamsCard','uLogCard');},0);
}
/* Высота лога = высоте карточки «Параметры», выставляется из JS: иначе grid
   растягивает строку под растущий лог (min-height:0 не мешает разрастаться). */
function syncLogCardHeight(paramsId,logId){
  var p=$(paramsId),l=$(logId);if(!p||!l)return;
  var h=p.offsetHeight+'px';
  if(l.style.height!==h)l.style.height=h;
}
/* ResizeObserver пересчитывает высоту лога при любом изменении «Параметров». */
function _watchLogCardHeight(paramsId,logId){
  var p=$(paramsId);
  if(!p||!window.ResizeObserver)return;
  /* Запись высоты — в rAF, иначе «ResizeObserver loop completed with
     undelivered notifications»; pending не копит лишние кадры. */
  var pending=false;
  var ro=new ResizeObserver(function(){
    if(pending)return;
    pending=true;
    requestAnimationFrame(function(){
      pending=false;
      syncLogCardHeight(paramsId,logId);
    });
  });
  ro.observe(p);
}
if(typeof window!=='undefined'){
  window.addEventListener('load',function(){
    _watchLogCardHeight('uParamsCard','uLogCard');
    _watchLogCardHeight('dlParamsCard','dlLogCard');
  });
}
window.addEventListener('resize',function(){
  if($('s-upload')?.classList.contains('active'))syncLogCardHeight('uParamsCard','uLogCard');
  if($('s-download')?.classList.contains('active'))syncLogCardHeight('dlParamsCard','dlLogCard');
});

function uSetFile(f){if(!f)return;selFile=f;$('dTxt').innerHTML='<i class="ic ic-file" style="vertical-align:-3px;margin-right:4px"></i>'+esc(f.name)}
async function uStart(){const did=$('uDev').value,ft=$('uFT').value,src=$('uSrc').value;if(!did){toast('Устройство!','e');return}
  try{var st=await(await fetch(`/api/devices/${did}/status`)).json();if(st.busy){toast('Весы заняты другим пользователем, попробуйте позже','e');return}}catch{}
  clr('uLog');sProg('uBar','uPT','uPP',0,'...');$('uBtn').disabled=true;wsM='up';
if(src==='pool'){
    if(!_uPick){toast('Выберите товар в «Остатке КМ»','e');$('uBtn').disabled=false;wsM=null;return;}
    var gtin=_uPick.gtin;
    var qty=_uPick.qty;
    if(!gtin){toast('Выберите товар','e');$('uBtn').disabled=false;wsM=null;return;}
    if(qty<=0){toast('Укажите количество','e');$('uBtn').disabled=false;wsM=null;return;}
    /* Бронь кодов. Списываются на сервере перед отправкой на весы и назад не
       возвращаются даже при обрыве (весы могли принять часть). Нехватка — отказ целиком. */
    var pr=await(await fetch('/api/pool/reserve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({gtin:gtin,quantity:qty,actor:(_currentUser?_currentUser.login:''),userId:(_currentUser?_currentUser.id:''),role:(_currentUser?_currentUser.role:'')})})).json();
    if(!pr.ok){toast(''+(pr.error||'Не удалось получить коды из остатка'),'e');$('uBtn').disabled=false;wsM=null;uLoadPool();return;}
    var r;
    try{
      r=await(await fetch(`/api/devices/${did}/upload_codes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({file_type:+ft,codes:pr.codes,session_id:sid,user_login:(_currentUser?_currentUser.login:''),reservation_id:pr.reservationId})})).json();
    }catch(e){r={ok:false}}
    if(!r.ok){
      /* Задача на сервере не запустилась — снимаем бронь явно (иначе TTL 10 минут). */
      try{await fetch('/api/pool/release',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reservationId:pr.reservationId,actor:(_currentUser?_currentUser.login:'')})})}catch(e2){}
      toast('Загрузка не запустилась — коды остались в остатке','e');$('uBtn').disabled=false;wsM=null;uLoadPool();
    }
  }
else{if(!selFile){toast('Файл!','e');$('uBtn').disabled=false;wsM=null;return}const fd=new FormData();fd.append('file',selFile);fd.append('file_type',ft);fd.append('session_id',sid);fd.append('user_login',(_currentUser?_currentUser.login:''));const r=await(await fetch(`/api/devices/${did}/upload`,{method:'POST',body:fd})).json();if(!r.ok){toast(r.error||'Ошибка загрузки','e');$('uBtn').disabled=false;wsM=null}}}

