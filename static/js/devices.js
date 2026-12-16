/* ══ DEVICES (устройства/весы) ══
 * Обычный скрипт (не ES-module) — функции остаются глобальными.
 * Использует общие devs/selDev/eDev из app.js. */
async function lDevs(){
  try{
    var url='/api/devices';
    if(_currentUser&&_currentUser.role==='operator'){
      var allowed=(_currentUser.devices||[]);
      if(!allowed.length){devs=[];rDevs();pDevSel();return;}
      url='/api/devices?allowed='+allowed.join(',');
    }
    devs=await(await fetch(url)).json();rDevs();pDevSel();
  }catch(e){}
}
/* Карточка устройства (весы и принтеры — один вид). Индикатор связи —
   .dot с id ds-…/lps-…, проверка меняет только его класс. Последний
   статус хранится в _dvcSt и переживает перерисовку списка. */
var _dvcSt={};
function _dvcCard(o){
  var st=_dvcSt[o.stId]||'dot-x';
  return '<div class="dvc'+(o.sel?' sel':'')+'"'+(o.onclick?' onclick="'+o.onclick+'"':'')+'>'
    +'<div class="dvc-h"><span class="dvc-ic dvc-ic-'+o.kind+'"><i class="ic ic-'+o.icon+'"></i></span>'
      +'<div class="dvc-t"><div class="dvc-n" title="'+esc(o.name)+'">'+esc(o.name)+'</div><span class="dot '+st+'" id="'+o.stId+'"></span></div></div>'
    +'<div class="dvc-mid" title="'+esc(o.sub)+'"><span class="dvc-k">IP</span><b class="dvc-ip tm">'+esc(o.ip)+'<i>:'+esc(String(o.port))+'</i></b></div>'
    +(o.chips&&o.chips.length?'<div class="dvc-chips">'+o.chips.map(function(c){return '<span>'+c+'</span>'}).join('')+'</div>':'')
    +'<div class="tile-bar" onclick="event.stopPropagation()">'+o.acts+'</div>'
  +'</div>';
}
function _tileBtn(icon,label,onclick,cls){
  return '<button type="button" class="tile-b'+(cls?' '+cls:'')+'" onclick="'+onclick+'" title="'+label+'"><i class="ic ic-'+icon+'"></i><span>'+label+'</span></button>';
}
/* Сводка над списком (всего / в сети / не в сети); пересчёт по
   MutationObserver при любой смене статуса. */
function _dvcSum(gridId,sumId){
  var g=$(gridId),el=$(sumId);if(!g||!el)return;
  var dots=g.querySelectorAll('.dot'),on=0,off=0,chk=0;
  dots.forEach(function(d){if(d.id)_dvcSt[d.id]=(d.className.match(/dot-[gryx]/)||['dot-x'])[0];
    if(d.classList.contains('dot-g'))on++;else if(d.classList.contains('dot-r'))off++;else if(d.classList.contains('dot-y'))chk++});
  el.innerHTML=dots.length?('<span class="dvc-sc">Всего <b>'+dots.length+'</b></span>'
    +'<span class="dvc-sc is-on">В сети <b>'+on+'</b></span>'
    +'<span class="dvc-sc is-off">Не в сети <b>'+off+'</b></span>'
    +(chk?'<span class="dvc-sc is-chk">Проверка… <b>'+chk+'</b></span>':'')):'';
}
function _dvcWatch(gridId,sumId){
  var g=$(gridId);if(!g||g._dvcW||!window.MutationObserver)return;g._dvcW=1;
  var t=null;new MutationObserver(function(){clearTimeout(t);t=setTimeout(function(){_dvcSum(gridId,sumId)},30)})
    .observe(g,{subtree:true,childList:true,attributes:true,attributeFilter:['class']});
}
function rDevs(){
  const g=$('devGrid');
  _dvcWatch('devGrid','devSum');
  if(!devs.length){g.innerHTML='<div class="empty"><div class="empty-i"><i class="ic ic-scale"></i></div><div class="empty-t">Нет весов</div></div>';return}
  g.innerHTML=devs.map(function(d){return _dvcCard({kind:'scale',icon:'scale',name:d.name,sub:'Весы МАССА-К',
    ip:d.ip,port:d.port,sel:selDev&&selDev.id===d.id,onclick:"dm(2,'"+d.id+"')",stId:'ds-'+d.id,
    acts:_tileBtn('link','Проверить',"tConn('"+d.id+"')")+_tileBtn('pencil','Изменить',"dm(2,'"+d.id+"')")+_tileBtn('trash','Удалить',"dDel('"+d.id+"')",'is-del')})}).join('');
}
/* Проверка связи со всеми весами при открытии «Устройства → Весы» (devTab в app.js). */
function devPingAll(){
  devs.forEach(function(d){
    var el=$('ds-'+d.id);if(!el)return;
    el.className='dot dot-y';
    fetch('/api/devices/'+d.id+'/connect').then(function(r){return r.json()}).then(function(r){
      var e=$('ds-'+d.id);if(!e)return;
      e.className=r.ok?'dot dot-g':'dot dot-r';
    }).catch(function(){
      var e=$('ds-'+d.id);if(e)e.className='dot dot-r';
    });
  });
}
function pDevSel(){const o='<option value="">— выберите —</option>'+devs.map(d=>`<option value="${d.id}" ${selDev?.id===d.id?'selected':''}>${esc(d.name)}</option>`).join('');['uDev','dlDev'].forEach(id=>{const e=$(id);if(e)e.innerHTML=o})}
async function tConn(id){const d=$('ds-'+id);d.className='dot dot-y';try{const r=await(await fetch(`/api/devices/${id}/connect`)).json();d.className=r.ok?'dot dot-g':'dot dot-r';toast(r.ok?'Подключено':'Нет ответа',r.ok?'s':'e')}catch{d.className='dot dot-r'}}
function dm(mode,id){if(mode===0){$('devModal').classList.remove('open');return}if(mode===1){eDev=null;$('dmT').textContent='Добавить весы';$('dN').value='';$('dI').value='';$('dP').value='5001'}else{const d=devs.find(x=>x.id===id);if(!d)return;eDev=id;$('dmT').textContent='Редактировать';$('dN').value=d.name;$('dI').value=d.ip;$('dP').value=d.port}$('devModal').classList.add('open')}
async function dSave(){
  const n=$('dN').value.trim().replace(/\s+/g,' '),i=$('dI').value.trim(),p=+$('dP').value||5001;
  if(!n||!i){toast('Заполните название и IP','e');return}
  if(!isValidIp(i)){toast('Неверный IP-адрес. Пример: 192.168.0.10','e');$('dI').focus();return}
  if(p<1||p>65535){toast('Порт должен быть от 1 до 65535','e');return}
  if(devs.some(d=>d.id!==eDev&&String(d.name||'').trim().toLowerCase()===n.toLowerCase())){toast('Весы с названием «'+n+'» уже есть','e');$('dN').focus();return}
  const actor=(_currentUser?_currentUser.login:'');
  try{
    const resp=await fetch((eDev?`/api/devices/${eDev}`:'/api/devices')+`?actor=${encodeURIComponent(actor)}`,{method:eDev?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:n,ip:i,port:p})});
    if(!resp.ok){toast(''+(await apiErrText(resp)),'e');return}
  }catch(e){toast(''+(e.message||e),'e');return}
  dm(0);await lDevs();toast('Сохранено','s')
}
async function dDel(id){if(!await confirmDialog('Удалить устройство?'))return;const actor=(_currentUser?_currentUser.login:'');await fetch(`/api/devices/${id}?actor=${encodeURIComponent(actor)}`,{method:'DELETE'});if(selDev?.id===id)selDev=null;await lDevs()}

/* ── ТСД и смартфоны с приложением SglMark («Настройки → Устройства → ТСД») ──
   Устройство отмечается само при каждом запросе к /api/tsd/* (app/core/tsd_devices.py):
   имя, пользователь, версия, модель, сколько отчётов не передано. «В сети» —
   выходило на связь за последние 3 минуты (на главном экране приложение
   опрашивает сервер раз в минуту). Список обновляется каждые 30 с. */
var tsdDevs=[],tsdApk='',tsdNow=0,tsdTimer=null;
async function lTsd(){
  var a=$('tsdApkLink');if(a)a.href=location.origin+'/tsd/sglmark-tsd.apk';
  try{
    var r=await(await fetch('/api/tsd-devices?actor='+encodeURIComponent(_currentUser?_currentUser.login:''))).json();
    if(r&&r.ok){tsdDevs=r.items||[];tsdApk=r.apkVersion||'';tsdNow=Date.parse(r.serverTime)||Date.now()}
  }catch(e){}
  var t=$('tsdApkTxt');if(t)t.textContent='Скачать приложение'+(tsdApk?' '+tsdApk:'');
  rTsd();
  clearTimeout(tsdTimer);
  tsdTimer=setTimeout(function(){var g=$('tsdGrid');if(g&&g.offsetParent!==null)lTsd()},30000);
}
function _tsdVerCmp(a,b){a=String(a||'').split('.');b=String(b||'').split('.');
  for(var i=0;i<Math.max(a.length,b.length);i++){var x=+a[i]||0,y=+b[i]||0;if(x!==y)return x>y?1:-1}return 0}
function _tsdAgo(iso){
  var t=Date.parse(iso);if(!t)return '—';
  var s=Math.max(0,Math.round((tsdNow-t)/1000));
  if(s<60)return 'только что';
  if(s<3600)return Math.floor(s/60)+' мин назад';
  if(s<86400)return Math.floor(s/3600)+' ч назад';
  var d=new Date(t);return ('0'+d.getDate()).slice(-2)+'.'+('0'+(d.getMonth()+1)).slice(-2)+' '+('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2);
}
function rTsd(){
  var g=$('tsdGrid');if(!g)return;
  _dvcWatch('tsdGrid','tsdSum');
  if(!tsdDevs.length){
    g.innerHTML='<div class="tsd-empty"><div class="tsd-empty-ic"><i class="ic ic-tsd"></i></div><b>Устройств пока нет</b>'
      +'<span>ТСД и смартфоны с приложением SglMark появятся здесь сами после первого подключения</span></div>';
    $('tsdSum').innerHTML='';return}
  var RL={operator:'Оператор',shop:'Магазин',admin:'Администратор'};
  g.innerHTML='<div class="tsdl"><div class="tsdl-h"><span>Устройство</span><span>Пользователь</span><span>Связь</span><span>Не передано</span><span>Версия</span><span></span></div>'
  +tsdDevs.map(function(d){
    var on=tsdNow-(Date.parse(d.last_seen)||0)<180000,id=esc(d.id);
    var ver=!d.version?'<span class="tsdr-v old" title="Без самообновления — установите приложение вручную">старая</span>'
      :_tsdVerCmp(d.version,tsdApk)<0?'<span class="tsdr-v old" title="Обновится до '+esc(tsdApk)+' при выходе на связь">'+esc(d.version)+' → '+esc(tsdApk)+'</span>'
      :'<span class="tsdr-v" title="Актуальная версия">'+esc(d.version)+'</span>';
    var sub=[d.model,d.ip].filter(Boolean).map(esc).join(' · ')||'—';
    var pend=d.pending?'<span class="tsdr-p bad" title="Отчётов ждут передачи'+(d.open?'; в работе: '+d.open:'')+'">'+d.pending+' не передано</span>'
      :'<span class="tsdr-p"'+(d.open?' title="В работе: '+d.open+'"':'')+'>'+(d.open?d.open+' в работе':'всё передано')+'</span>';
    return '<div class="tsdr '+(on?'on':'off')+'" onclick="tsdName(1,\''+id+'\')">'
      +'<div class="tsdr-ic"><i class="ic ic-tsd"></i><span class="tsdr-led"></span></div>'
      +'<div class="tsdr-n"><b title="'+esc(d.name||'')+'">'+esc(d.name||'Без имени')
        +(d.renamed&&d.ownName!==d.name?'<span class="tsdr-new" title="Сейчас на устройстве: '+esc(d.ownName||'—')+'">имя применится</span>':'')+'</b>'
        +'<span title="'+sub+'">'+sub+'</span></div>'
      +'<div class="tsdr-m">'
        +'<div class="tsdr-c"><b title="'+esc(d.login)+'">'+esc(d.user_name||d.login)+'</b><span>'+esc(RL[d.role]||d.role||'')+'</span></div>'
        +'<div class="tsdr-c"><b title="'+esc(d.last_seen)+'"><span class="dot '+(on?'dot-g':'dot-r')+'" id="tsds-'+id+'"></span>'+esc(on?'в сети':_tsdAgo(d.last_seen))+'</b>'
          +'<span>'+(d.last_sync?'передача '+esc(_tsdAgo(d.last_sync)):'передач не было')+'</span></div>'
        +pend+ver
      +'</div>'
      +'<div class="tsdr-a" onclick="event.stopPropagation()">'
        +'<button type="button" title="Переименовать" onclick="tsdName(1,\''+id+'\')"><i class="ic ic-pencil"></i></button>'
        +'<button type="button" class="del" title="Убрать из списка" onclick="tsdDel(\''+id+'\')"><i class="ic ic-trash"></i></button></div>'
    +'</div>'}).join('')+'</div>';
}
async function tsdDel(id){
  var d=tsdDevs.find(function(x){return x.id===id});
  if(!await confirmDialog('Убрать «'+((d&&d.name)||'устройство')+'» из списка?\nПри следующем выходе на связь оно появится снова, но с именем, заданным на самом устройстве.',{okText:'Убрать'}))return;
  try{await fetch('/api/tsd-devices/'+encodeURIComponent(id)+'?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),{method:'DELETE'})}catch(e){}
  lTsd();
}
/* Переименование: имя от администратора главнее имени с устройства — приложение
   получит его в /api/tsd/bootstrap (опрос раз в минуту) и переименуется само;
   им же подписываются его отчёты. Пустое имя — вернуть имя, заданное на устройстве. */
var tsdNameId='';
function tsdName(mode,id){
  if(!mode){$('tsdNameModal').classList.remove('open');return}
  var d=tsdDevs.find(function(x){return x.id===id});if(!d)return;
  tsdNameId=id;$('tsdNameInp').value=d.renamed?d.name:(d.ownName||d.name||'');
  $('tsdNameHint').textContent='Сейчас на устройстве: '+(d.ownName||'—')+'. Новое имя устройство получит при следующем выходе на связь'
    +(d.version?'':' (старая версия приложения не переименуется — обновите её)')+'.';
  $('tsdNameModal').classList.add('open');
  setTimeout(function(){var i=$('tsdNameInp');i.focus();i.select()},50);
}
async function tsdNameSave(){
  var n=$('tsdNameInp').value.trim().replace(/\s+/g,' ');
  try{
    var r=await(await fetch('/api/tsd-devices/'+encodeURIComponent(tsdNameId)+'/name?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:n})})).json();
    if(!r||!r.ok)throw new Error((r&&r.detail)||'ошибка');
    toast(n?'Имя сохранено — устройство получит его при выходе на связь':'Имя сброшено','s');
  }catch(e){toast('Не удалось сохранить: '+e.message,'e');return}
  tsdName(0);lTsd();
}
document.addEventListener('keydown',function(e){
  var m=$('tsdNameModal');if(!m||!m.classList.contains('open'))return;
  if(e.key==='Enter'){e.preventDefault();tsdNameSave()}else if(e.key==='Escape'){e.preventDefault();tsdName(0)}
});
