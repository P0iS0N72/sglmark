/* ══ ЧЕРНОВИК ОТЧЁТА ВАЛИДАЦИИ НА СЕРВЕРЕ ══
 * Скан проверяется в браузере; снимок отчёта с debounce уходит на сервер
 * (app/routers/val_drafts.py), чтобы пережить F5/перезапуск/зависание ПК.
 * Без связи — копия в localStorage и автоповтор отправки.
 * Сервер в ответ сообщает о кодах, уже провалидированных в других отчётах. */
var _vdId=null,_vdSig='',_vdTimer=null,_vdRetry=null,_vdBusy=false,_vdAgain=false;
var _vdBaseOk=0,_vdChecked={},_vdPending=[],_vdFailSince=0,_vdWasOffline=false;
/* Снимок уходит не чаще раза в 1,2 с: при тысячах кодов сериализация
   отчёта на каждый скан тормозила оператора. */
var _VD_DEBOUNCE_MS=1200,_VD_RETRY_MS=4000;

function _vdLogin(){return (typeof _currentUser!=='undefined'&&_currentUser&&_currentUser.login)||''}
function _vdLsKey(){return 'sgm_valdraft_'+_vdLogin()}
/* Рабочее место — постоянный id этого браузера: под одной учёткой работают
   на разных ПК, черновик восстанавливается только там, где его начали. */
var _vdDev='';
function _vdDevice(){
  if(_vdDev)return _vdDev;
  try{_vdDev=localStorage.getItem('sgm_device_id')||''}catch(e){}
  if(!_vdDev){_vdDev='pc-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);try{localStorage.setItem('sgm_device_id',_vdDev)}catch(e){}}
  return _vdDev;
}
function _vdNewId(){return 'vd-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8)}
function _vdOkCount(){return Object.keys(_valOk).length}
function _vdSigNow(){
  return [_valReport.length,_vdOkCount(),_valFails.length,_valDups,_valSavedSessId||'',_valDlId||'',_valProdDate||''].join('|');
}
/* Снимок отчёта. Для отчёта по выгрузке строки не шлём — они есть на
   сервере в самой выгрузке, достаточно отметок. */
function _vdState(){
  return {v:1,mode:_valMode,dlId:_valDlId||'',dlName:_valDlName||'',taskId:_valTaskId||'',
    savedSessId:_valSavedSessId||null,prodDate:_valProdDate||'',unitMode:!!_valUnitMode,
    dups:_valDups,fails:_valFails.slice(-500),okMap:Object.assign({},_valOk),total:_valReport.length,
    rows:_valDlId?null:_valReport.map(function(r){return{code:r.code||'',name:r.name||'',weight:r.weight||0,gtin:r.gtin||'',goodsType:r.goodsType||''}}),
    at:new Date().toISOString()};
}
/* Новый отчёт — прежний черновик остаётся на сервере как есть. */
/* Коды, уже лежащие в отчёте на момент открытия, не проверяются на дубли:
   проверяются только досканированные (иначе открытый сохранённый отчёт
   «находил» свои же коды в других отчётах). */
function _vdNewSession(){
  clearTimeout(_vdTimer);_vdTimer=null;_vdId=null;_vdChecked={};_vdPending=[];
  for(var i in _valOk){var r=_valReport[i];var c=(r&&r.code)||(typeof _valOk[i]==='string'?_valOk[i]:'');if(c)_vdChecked[c]=1}
  _vdBaseOk=_vdOkCount();
  _vdSig=_vdSigNow();_vdBadge();
}
/* Отчёт сохранён — черновик больше не нужен. */
function _vdDone(){
  var id=_vdId;_vdId=null;_vdPending=[];_vdSig=_vdSigNow();clearTimeout(_vdTimer);_vdTimer=null;
  try{localStorage.removeItem(_vdLsKey())}catch(e){}
  _vdBadge();
  if(id)fetch('/api/val-drafts/'+encodeURIComponent(id),{method:'DELETE'}).catch(function(){});
}
/* Вызывается из valUI() после любого изменения отчёта. */
function _vdTouch(){
  if(!_vdLogin())return;
  var sig=_vdSigNow();
  if(sig===_vdSig)return;
  _vdSig=sig;
  var okN=_vdOkCount();
  if(!okN){                      /* нет проверенных кодов — черновик не нужен */
    if(_vdId)_vdDone();
    return;
  }
  for(var i in _valOk){
    var r=_valReport[i];var c=(r&&r.code)||(typeof _valOk[i]==='string'?_valOk[i]:'');
    if(c&&!_vdChecked[c]){_vdChecked[c]=1;_vdPending.push(c)}
  }
  /* Черновик заводится только при реальном изменении состава: новые коды
     или удалённые строки. Повторные сканы и ошибки (например, админ ищет
     сканером код в открытом сохранённом отчёте) черновик не создают —
     иначе потом «восстанавливать» было бы нечего. */
  if(!_vdId&&!_vdPending.length&&okN===_vdBaseOk)return;
  if(!_vdId)_vdId=_vdNewId();
  /* Таймер не перезапускаем: при непрерывном сканировании снимок всё равно
     уходит раз в _VD_DEBOUNCE_MS, а не откладывается до паузы. */
  if(!_vdTimer)_vdTimer=setTimeout(function(){_vdTimer=null;_vdPush()},_VD_DEBOUNCE_MS);
}
function _vdLocalSave(st){
  try{localStorage.setItem(_vdLsKey(),JSON.stringify({id:_vdId,login:_vdLogin(),updatedAt:new Date().toISOString(),pending:_vdPending.length,state:st||_vdState()}))}catch(e){}
}
async function _vdPush(){
  if(!_vdId)return;
  if(_vdBusy){_vdAgain=true;return}
  _vdBusy=true;_vdAgain=false;
  var id=_vdId,sent=_vdPending.slice(),st=_vdState();
  _vdLocalSave(st);   /* копия на случай обрыва связи */
  try{
    var resp=await fetch('/api/val-drafts/'+encodeURIComponent(id),{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({login:_vdLogin(),device:_vdDevice(),state:st,newCodes:sent})});
    var r=await resp.json();
    if(!r.ok)throw new Error(r.error||('HTTP '+resp.status));
    if(r.closed){if(_vdId===id)_vdId=null;_vdPending=[];_vdFailSince=0;try{localStorage.removeItem(_vdLsKey())}catch(e){}return}
    _vdPending=_vdPending.filter(function(c){return sent.indexOf(c)<0});
    if(_vdWasOffline){toast('Связь с сервером восстановлена — сканы сохранены','s');_vdWasOffline=false}
    _vdFailSince=0;clearTimeout(_vdRetry);
    if(r.dups&&r.dups.length)_vdShowDups(r.dups);
    if(_vdId===id&&!_vdPending.length)_vdLocalSave(st);
  }catch(e){
    if(!_vdFailSince)_vdFailSince=Date.now();
    _vdWasOffline=true;
    clearTimeout(_vdRetry);_vdRetry=setTimeout(_vdPush,_VD_RETRY_MS);
  }finally{
    _vdBusy=false;_vdBadge();
    if(_vdAgain)setTimeout(_vdPush,0);
  }
}
/* Значок «нет связи» — поверх всего, включая полноэкранный режим. */
function _vdBadge(){
  var b=document.getElementById('vdBadge');
  var show=!!(_vdFailSince&&_vdId);
  if(!show){if(b)b.style.display='none';return}
  if(!b){b=document.createElement('div');b.id='vdBadge';b.className='vd-badge';document.body.appendChild(b)}
  var n=_vdPending.length;
  b.innerHTML='<i class="ic ic-satellite"></i><span><b>Нет связи с сервером.</b> '
    +(n?'Не сохранено сканов: <b>'+n+'</b> — ':'Изменения не сохранены — ')+'сканируйте дальше, отправка повторится сама.</span>';
  b.style.display='flex';
}
/* Код уже провалидирован в другом отчёте — предупреждение «вдогонку»:
   сам скан уже принят. */
/* Предупреждения копятся 1,5 с и выводятся одним сообщением на отчёт-источник. */
var _vdDupBuf=[],_vdDupT=null;
function _vdShowDups(list){
  _vdDupBuf=_vdDupBuf.concat(list);
  clearTimeout(_vdDupT);_vdDupT=setTimeout(function(){var l=_vdDupBuf;_vdDupBuf=[];_vdFlushDups(l)},1500);
}
function _vdFlushDups(list){
  var groups={},order=[];
  list.forEach(function(d){
    var k=(d.where||'другой отчёт')+'|'+(d.login||'');
    if(!groups[k]){groups[k]={d:d,codes:[]};order.push(k)}
    groups[k].codes.push(d.code||'');
  });
  order.forEach(function(k){
    var g=groups[k],d=g.d,n=g.codes.length;
    var what=n===1?'Код …'+String(g.codes[0]).slice(18,31)+' уже провалидирован':n+' КМ уже провалидированы';
    var msg=''+what+': '+(d.where||'другой отчёт')+(d.login?' ('+d.login+')':'')+(d.at?', '+d.at:'');
    toast(msg,'e',8000);
    if(typeof _valFsHist!=='undefined'){
      _valFsHist.unshift({kind:'dup',text:msg.replace(/^⚠\s*/,''),time:new Date().toTimeString().substring(0,8)});
      _valFsHist=_valFsHist.slice(0,12);
      _valFsUpdate();
    }
  });
}

/* ── Восстановление ── */
/* Локальная копия, не успевшая уйти на сервер, — сначала досылаем её. */
async function _vdSyncLocal(){
  var ls=null;try{ls=JSON.parse(localStorage.getItem(_vdLsKey())||'null')}catch(e){}
  if(!ls||!ls.id||!ls.state||ls.login!==_vdLogin())return null;
  if(ls.id===_vdId)return null;
  try{
    var r=await(await fetch('/api/val-drafts/'+encodeURIComponent(ls.id),{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({login:ls.login,device:_vdDevice(),state:ls.state,newCodes:[]})})).json();
    if(r.ok){try{localStorage.removeItem(_vdLsKey())}catch(e){}return null}
  }catch(e){}
  return ls;   /* сервер недоступен — восстановить можно из локальной копии */
}
function _vdOkOf(st){var n=0,o=(st&&st.okMap)||{};for(var k in o)if(o[k])n++;return n}
/* При входе в «Валидацию»: есть незавершённый отчёт — предлагаем вернуть. */
async function vdOfferRestore(){
  if(!_vdLogin())return;
  if(_vdOkCount())return;
  var local=await _vdSyncLocal();
  var item=null,st=null,more=0;
  if(local){item={id:local.id,updatedAt:local.updatedAt,n:_vdOkOf(local.state),label:''};st=local.state}
  else{
    try{
      var r=await(await fetch('/api/val-drafts?login='+encodeURIComponent(_vdLogin())+'&device='+encodeURIComponent(_vdDevice()))).json();
      var items=((r&&r.items)||[]).filter(function(x){return x.n>0&&x.id!==_vdId});
      if(!items.length)return;
      item=items[0];more=items.length-1;
    }catch(e){return}
  }
  if(!item||!item.n)return;
  if(_vdOkCount())return;
  var when=_dtFull(item.updatedAt);
  var ok=await confirmDialog((item.label?('«'+item.label+'»\n'):'')+'Проверено кодов: '+item.n+' · последнее изменение: '+when
    +'\nОтчёт не был сохранён (перезагрузка страницы, браузера или ПК). Продолжить с того же места?'
    +(more?'\n«Удалить» удалит и остальные несохранённые отчёты ('+more+').':''),{
    title:'Найден несохранённый отчёт валидации',
    okText:'Восстановить',okClass:'btn-p',cancelText:'Удалить',cancelClass:'btn-d',icon:'ic-undo',escResult:null});
  if(ok===null)return;            /* Esc — ничего не делаем, спросим при следующем входе */
  if(!ok){                        /* «Удалить» — без повторного вопроса */
    /* удаляем все несохранённые отчёты пользователя — иначе при следующем
       входе спрашивалось бы про следующий из них */
    try{localStorage.removeItem(_vdLsKey())}catch(e){}
    try{
      await fetch('/api/val-drafts/'+encodeURIComponent(item.id),{method:'DELETE'});
      await fetch('/api/val-drafts?login='+encodeURIComponent(_vdLogin())+'&device='+encodeURIComponent(_vdDevice()),{method:'DELETE'});
      toast('Несохранённый отчёт удалён','i');
    }catch(e){toast('Не удалось удалить — нет связи с сервером','e')}
    return;
  }
  if(!st){
    try{var g=await(await fetch('/api/val-drafts/'+encodeURIComponent(item.id))).json();if(!g.ok){toast(''+(g.error||'Черновик не загружен'),'e');return}st=g.state}
    catch(e){toast(''+e.message,'e');return}
  }
  await _vdRestore(item.id,st);
}
async function _vdRestore(id,st){
  var rows=st.rows;
  if(st.dlId){
    try{var d=await(await fetch('/api/downloads/'+encodeURIComponent(st.dlId))).json();rows=d.records||[]}
    catch(e){toast('Не удалось загрузить выгрузку отчёта: '+e.message,'e');return}
  }
  _valReport=(rows||[]).map(function(r){
    var gtin=r.gtin||((r.code||'').match(/^01(\d{14})/)||[])[1]||'';
    return{code:r.code||'',name:r.name||'',weight:r.weight||0,gtin:gtin,goodsType:r.goodsType||''};
  });
  _valOk={};var om=st.okMap||{};
  Object.keys(om).forEach(function(k){if(om[k]&&+k<_valReport.length)_valOk[+k]=om[k]});
  _valFails=(st.fails||[]).slice();_valDups=st.dups||0;_valScanned=[];
  _valDlId=st.dlId||'';_valDlName=st.dlName||'';_valTaskId=st.taskId||'';_valSavedSessId=st.savedSessId||null;
  _valGismtInvalid={};_valSetProdDate(st.prodDate||'');
  valModeSwitch(_valDlId?'dl':'standalone',true);
  _valUnitMode=!!st.unitMode;
  if(_valDlId){var sel=$('valDl');if(sel&&Array.prototype.some.call(sel.options,function(o){return o.value===String(_valDlId)}))sel.value=_valDlId}
  /* черновик продолжается тот же — коды уже на сервере */
  _valFirstOk=true;
  _vdId=id;_vdChecked={};_vdPending=[];
  for(var i in _valOk){var r=_valReport[i];if(r&&r.code)_vdChecked[r.code]=1}
  _vdSig=_vdSigNow();
  $('valCard').style.display='';$('valTable').style.display='';
  if($('valResult'))$('valResult').innerHTML='';
  valUI();
  _valFsResetStatus();
  _valBindInput(_valDlId?valCheck:valCheckStandalone);
  if(_valIsOperator())valFsToggle(true);
  toast('Отчёт восстановлен: '+_vdOkCount()+' КМ','s');
}
/* Закрыли вкладку/браузер — последний шанс отправить снимок. */
window.addEventListener('pagehide',function(){
  if(!_vdId)return;
  _vdLocalSave();
  try{
    var blob=new Blob([JSON.stringify({login:_vdLogin(),device:_vdDevice(),state:_vdState(),newCodes:[]})],{type:'application/json'});
    fetch('/api/val-drafts/'+encodeURIComponent(_vdId),{method:'PUT',body:blob,keepalive:true,headers:{'Content-Type':'application/json'}}).catch(function(){});
  }catch(e){}
});

/* ══ НОВАЯ ВАЛИДАЦИЯ — С ЧИСТОГО ЛИСТА ══
 * HTTP-кэш из страницы не очистить, но файлы версионируются (?v=…).
 * Чистим историю сигналов, уведомления, Cache Storage; если на сервере
 * новая версия, а сканов ещё нет — перезагружаем и возвращаемся в «Валидацию». */
var _vfBusy=false;
function _vfReload(resume,msg){
  try{sessionStorage.setItem('sgm_resume',resume||'validation')}catch(e){}
  toast(msg,'i');
  setTimeout(function(){location.reload()},300);
}
function _vfVer(sel,re){var el=document.querySelector(sel);var m=el&&re.exec(el.getAttribute('src')||el.getAttribute('href')||'');return m?m[1]:''}
function _vfLoaded(){
  return [_vfVer('script[src*="app-core.min.js"]',/v=([0-9a-zA-Z]+)/),_vfVer('script[src*="app-ui.min.js"]',/v=([0-9a-zA-Z]+)/),
          _vfVer('link[href*="app.min.css"]',/v=([0-9a-zA-Z]+)/)].join('|');
}
async function _valFreshStart(resume){
  try{if(typeof _valFsHist!=='undefined')_valFsHist=[]}catch(e){}
  document.querySelectorAll('#toastArea .toast').forEach(function(t){t.remove()});
  try{if(window.caches&&caches.keys)caches.keys().then(function(ks){ks.forEach(function(k){caches.delete(k)})}).catch(function(){})}catch(e){}
  if(_vfBusy)return;_vfBusy=true;
  try{
    var html=await(await fetch('/?_='+Date.now(),{cache:'no-store'})).text();
    var g=function(re){var m=re.exec(html);return m?m[1]:''};
    var srv=[g(/app-core\.min\.js\?v=([0-9a-zA-Z]+)/),g(/app-ui\.min\.js\?v=([0-9a-zA-Z]+)/),g(/app\.min\.css\?v=([0-9a-zA-Z]+)/)].join('|');
    if(!srv.replace(/\|/g,'')||srv===_vfLoaded())return;
    /* защита от бесконечной перезагрузки, если версия «не встаёт» */
    var tried='';try{tried=sessionStorage.getItem('sgm_reload_ver')||''}catch(e){}
    if(tried===srv)return;
    if(Object.keys(_valOk).length)return;          /* уже сканируют — не перезагружаем */
    try{sessionStorage.setItem('sgm_reload_ver',srv)}catch(e){}
    _vfReload(resume,'Вышло обновление программы — перезагружаю…');
  }catch(e){}finally{_vfBusy=false}
}
/* После перезагрузки из-за обновления — сразу обратно в «Валидацию». */
function _vfResume(){
  var r='';try{r=sessionStorage.getItem('sgm_resume')||'';sessionStorage.removeItem('sgm_resume')}catch(e){}
  if(!r)return false;
  var p=r.split(':');
  nav('validation');
  if(p[1]==='dl'&&p[2]){
    setTimeout(function(){
      valModeSwitch('dl',true);
      var sel=$('valDl');
      if(sel&&Array.prototype.some.call(sel.options,function(o){return o.value===p[2]})){sel.value=p[2];valLoad()}
    },400);
  }
  return true;
}
