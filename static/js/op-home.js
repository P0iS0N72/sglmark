/* ══ ГЛАВНАЯ ОПЕРАТОРА ══
   У оператора нет бокового меню: работа идёт в полноэкранном режиме, а
   разделы открываются крупными плитками с главной (см. _applyRole в auth.js). */

function opHome(){
  if(_currentUser&&_currentUser.role==='operator')nav('home');
  else if(_currentUser&&_currentUser.role==='shop')nav('shop-home');
  else nav('dash');
}

/* ПОЛНЫЙ ЭКРАН У ОПЕРАТОРА — ВСЕГДА.
   Браузер разворачивает только в ответ на действие пользователя (клик,
   клавиша, скан), поэтому полный экран возвращается при каждом действии. */
function _opWantFullscreen(){
  return document.documentElement.classList.contains('op-kiosk')&&!!_currentUser&&_currentUser.role==='operator';
}
/* С запасными вариантами для браузеров, где Fullscreen API ещё с
   префиксом (старые Chromium/Яндекс, Safari). */
function _opIsFullscreen(){
  if(document.fullscreenElement||document.webkitFullscreenElement||document.msFullscreenElement)return true;
  /* Окно уже во весь экран (--start-fullscreen, F11) — не разворачиваем
     повторно, иначе мигание и сообщение «Нажмите Esc…». */
  try{return window.innerWidth>=screen.width-1&&window.innerHeight>=screen.height-1}catch(e){return false}
}
function opEnsureFullscreen(){
  if(!_opWantFullscreen()||_opIsFullscreen())return;
  var de=document.documentElement;
  try{
    if(de.requestFullscreen){var pr=de.requestFullscreen();if(pr&&pr.catch)pr.catch(function(){})}
    else if(de.webkitRequestFullscreen)de.webkitRequestFullscreen();
    else if(de.msRequestFullscreen)de.msRequestFullscreen();
  }catch(e){}
}
['pointerdown','keydown','touchstart','click'].forEach(function(ev){
  document.addEventListener(ev,opEnsureFullscreen,true);
});

function opGo(sec){
  opEnsureFullscreen();
  nav(sec);
}

var _ophClockT=null;
function _ophTick(){
  var d=new Date();
  var c=$('ophClock');if(c)c.textContent=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
  var dt=$('ophDate');
  if(dt)dt.textContent=d.toLocaleDateString('ru-RU',{day:'numeric',month:'long'});
  var wd=$('ophWeekday');
  if(wd)wd.textContent=d.toLocaleDateString('ru-RU',{weekday:'long'});
}

/* Цифры на плитках — свои выгрузки/отчёты за сегодня; при ошибке запроса
   плитка остаётся без цифры. */
function _ophToday(iso){
  var t=new Date();var s=t.getFullYear()+'-'+String(t.getMonth()+1).padStart(2,'0')+'-'+String(t.getDate()).padStart(2,'0');
  if(!iso)return false;
  var d=new Date(iso);if(isNaN(d))return String(iso).substring(0,10)===s;
  return d.getFullYear()===t.getFullYear()&&d.getMonth()===t.getMonth()&&d.getDate()===t.getDate();
}
function _ophStat(id,txt){var el=$(id);if(!el)return;el.textContent=txt||'';el.style.display=txt?'':'none'}
async function opHomeRender(){
  _ophTick();
  /* Без доступа к весам прячем группу «Весы» и «Мои выгрузки»,
     без принтеров — упоминание печати в подписи плитки остатка. */
  var hasScales=!!(_currentUser&&(_currentUser.devices||[]).length);
  /* Терминалы «Тензо-М» — отдельный доступ (Пользователи → Тензо-М). */
  var hasTerms=!!(_currentUser&&(_currentUser.terminals||[]).length);
  var gs=$('ophGroupScales');if(gs)gs.style.display=(hasScales||hasTerms)?'':'none';
  ['ophRowUp','ophRowDown'].forEach(function(id){var e=$(id);if(e)e.style.display=hasScales?'':'none'});
  var rw=$('ophRowWeigh');if(rw)rw.style.display=hasTerms?'':'none';
  var hd=$('ophRowHistDl');if(hd)hd.style.display=hasScales?'':'none';
  var hasPrinters=!!(_currentUser&&(_currentUser.printers||[]).length);
  var ss=$('ophStockSub');if(ss)ss.textContent=hasPrinters?(hasScales?'Печать этикеток и выдача кодов на весы':'Печать этикеток'):(hasScales?'Выдача кодов на весы':'Коды маркировки в остатке');
  var grp=document.querySelector('.oph-groups');if(grp)grp.classList.toggle('oph-one',!hasScales&&!hasTerms);
  if(!_ophClockT)_ophClockT=setInterval(_ophTick,15000);
  var uid=_currentUser?_currentUser.id:'';
  try{
    var dl=await(await fetch('/api/downloads?user_id='+encodeURIComponent(uid))).json();
    var n=(dl||[]).filter(function(d){return (d.fileType||0)>0&&_ophToday(d.createdAt)}).length;
    _ophStat('ophStatDl',n?('Сегодня: '+n):'Сегодня выгрузок не было');
  }catch(e){_ophStat('ophStatDl','')}
  try{
    var vs=await(await fetch('/api/val-sessions?user_id='+encodeURIComponent(uid))).json();
    var today=(vs||[]).filter(function(s){return _ophToday(s.date)});
    var km=today.reduce(function(a,s){return a+(+s.okCount||0)},0);
    var all=(vs||[]).length;
    _ophStat('ophStatRep',all?('Всего: '+all+(today.length?' · сегодня: '+today.length:'')):'Отчётов пока нет');
    _ophStat('ophStatVal',km?('Проверено сегодня: '+km+' КМ'):'Сегодня ещё не проверяли');
  }catch(e){_ophStat('ophStatRep','');_ophStat('ophStatVal','')}
  try{
    var q='/api/pool/summary?userId='+encodeURIComponent(uid)+'&role='+encodeURIComponent((_currentUser&&_currentUser.role)||'');
    var sm=await(await fetch(q)).json();
    var rows=Array.isArray(sm)?sm:(sm.rows||sm.items||[]);
    var tot=rows.reduce(function(a,r){return a+(+(r.available!==undefined?r.available:(r.count||0))||0)},0);
    var goods=rows.filter(function(r){return +(r.available!==undefined?r.available:(r.count||0))>0}).length;
    _ophStat('ophStatStock',tot?('Доступно: '+tot.toLocaleString('ru-RU')+' КМ · товаров: '+goods):'');
  }catch(e){_ophStat('ophStatStock','')}
}

/* ══ КРУПНОЕ УВЕДОМЛЕНИЕ ОПЕРАТОРУ ══
   Итог операции на весь экран на 2,2 с — видно издалека, у весов.
   Только в режиме оператора, если не передан all. */
function opFlash(title,sub,kind,all){
  /* all — показать и администратору (сохранение отчёта, выгрузка с весов) */
  if(!all&&!document.documentElement.classList.contains('op-kiosk'))return;
  var el=document.getElementById('opFlash');
  if(!el){
    el=document.createElement('div');el.id='opFlash';el.className='op-flash';
    el.innerHTML='<div class="op-flash-box"><span class="op-flash-ic"><i class="ic"></i></span><div class="op-flash-t"></div><div class="op-flash-s"></div></div>';
    el.addEventListener('click',function(){el.classList.remove('show')});
    document.body.appendChild(el);
  }
  kind=kind||'ok';
  el.className='op-flash op-flash-'+kind;
  el.querySelector('.op-flash-ic .ic').className='ic '+(kind==='ok'?'ic-check':kind==='err'?'ic-x-circle':'ic-bell');
  el.querySelector('.op-flash-t').textContent=title||'';
  el.querySelector('.op-flash-s').textContent=sub||'';
  void el.offsetWidth;el.classList.add('show');
  clearTimeout(el._t);el._t=setTimeout(function(){el.classList.remove('show')},kind==='err'?3500:2200);
}
