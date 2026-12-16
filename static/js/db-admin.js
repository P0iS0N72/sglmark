/* ══ БД: ДИАГНОСТИКА, VACUUM, БЭКАП/ВОССТАНОВЛЕНИЕ + ЖУРНАЛ ОПЕРАЦИЙ ══
   Раздел «Настройки» → администрирование БД. Не ES-module: функции глобальные. */
var _storeLabels={devices:'Устройства',suz_config:'Настройки СУЗ',orders:'Заказы КМ',pool:'Остаток КМ (коды в заказах)',catalog:'Каталог товаров',
  downloads:'Последние выгрузки с весов',util_history:'Отчёты о нанесении',circ_history:'Отчёты о вводе в оборот',
  withdraw_history:'Отчёты о выводе из оборота',
  users:'Пользователи',val_sessions:'Отчёты валидации',operations_log:'Журнал операций',
  labels:'Шаблоны этикеток',printers:'Принтеры этикеток',vsd_docs:'Ветеринарные документы',party_numbers:'Партионный учёт',
  km_events:'Журнал кодов (история кода, графики)',val_sessions_trash:'Корзина отчётов валидации',db_maintenance:'Обслуживание БД (служебные)',
  shop_reports:'Отчёты магазинов (вывод из оборота)',withdraw_doc_seq:'Нумерация актов вывода из оборота',val_drafts:'Черновики валидации',orders_daily:'Заказано кодов по дням (для графика)'};
function _fmtBytes(n){
  if(n==null)return'—';
  if(n<1024)return n+' Б';
  if(n<1024*1024)return(n/1024).toFixed(1)+' КБ';
  return(n/1024/1024).toFixed(2)+' МБ';
}
function _fmtDt(iso){
  if(!iso)return'—';
  var d=new Date(iso);
  return d.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
}
async function dbLoadStats(){
  valRecSummary();
  var grid=$('dbStoresTB');
  if(grid&&!grid.querySelector('tr:not(.tbl-empty)'))grid.innerHTML='<tr class="tbl-empty"><td colspan="4" style="text-align:center;padding:16px;color:var(--text-dim)">Загрузка...</td></tr>';
  try{
    var r=await(await fetch('/api/db/stats')).json();
    if(!r.ok){toast(''+r.error,'e');return;}
    $('dbSize').textContent=_fmtBytes(r.db_size);
    $('dbHit').textContent=(r.cache_hit_pct!=null?r.cache_hit_pct+'%':'—');
    var lastActivity=null;
    r.stores.forEach(function(s){if(s.updated_at&&(!lastActivity||s.updated_at>lastActivity))lastActivity=s.updated_at;});
    $('dbLastActivity').textContent=_fmtDt(lastActivity);
    $('dbVersion').textContent=r.version;
    var rows=r.stores.map(function(s){
      var label=_storeLabels[s.key]||s.key;
      return '<tr><td class="tm" style="padding-left:16px">'+esc(label)+'</td><td class="tc">'+s.rows+'</td><td class="tc">'+_fmtBytes(s.size)+'</td><td class="tm" style="font-size:11px;text-align:right;padding-right:16px">'+_fmtDt(s.updated_at)+'</td></tr>';
    });
    if(grid)grid.innerHTML=rows.join('')||'<tr class="tbl-empty"><td colspan="4" style="text-align:center;padding:16px;color:var(--text-dim)">Нет данных</td></tr>';
  }catch(e){
    if(grid)grid.innerHTML='<tr class="tbl-empty"><td colspan="4" style="color:var(--red);padding:16px"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>'+esc(e.message)+'</td></tr>';
  }
  dbLoadMaint();
  bkLoad();
}
/* Статус автообслуживания БД (app/routers/db_admin.py, start_db_maintenance) */
var _MT_NAMES={opsLog:'журнал операций',downloads:'выгрузки с весов',valSessions:'отчёты валидации',documents:'документы ГИС МТ',orderCodes:'коды в заказах',pool:'коды в остатке',kmEvents:'история кодов',vsd:'ВСД',tmpFiles:'временные файлы'};
/* Место на диске с базой: полоса заполнения и предупреждение, если мало. */
function _dbGb(n){return ((+n||0)/1073741824).toFixed(1).replace('.',',')+' ГБ'}
function _dbDiskRow(d){
  if(!d||!d.ok)return '';
  var lv=d.level||'ok',usedPct=Math.max(0,Math.min(100,100-(+d.freePct||0)));
  var ic=lv==='error'?'is-bad':lv==='warn'?'is-warn':'is-ok';
  var badge=lv==='error'?'<span class="mt-badge is-bad">критически мало места</span>':lv==='warn'?'<span class="mt-badge is-warn">мало места</span>':'';
  return '<div class="mt-row">'
    +'<span class="mt-ic '+ic+'"><i class="ic ic-db"></i></span>'
    +'<div class="mt-b"><div class="mt-t">Место на диске '+badge+'</div>'
      +'<div class="mt-s">Свободно: <b>'+_dbGb(d.free)+'</b> из '+_dbGb(d.total)+' ('+d.freePct+'%) · база: <b>'+_dbGb(d.dbSize)+'</b>'
      +'</div>'
      +'<div class="mt-disk"><span class="mt-disk-f mt-disk-'+lv+'" style="width:'+usedPct.toFixed(1)+'%"></span></div>'
    +'</div></div>';
}
async function dbLoadMaint(){
  var box=$('dbMaintInfo');if(!box)return;
  try{
    var r=await(await fetch('/api/db/maintenance')).json();
    var cr=r.lastCleanupResult||{};
    var parts=Object.keys(_MT_NAMES).filter(function(k){return cr[k]>0}).map(function(k){return '<span class="mt-chip">'+_MT_NAMES[k]+': <b>'+cr[k]+'</b></span>'});
    var err=(r.lastResult&&r.lastResult.indexOf('error')===0);
    var cErr=cr.errors&&cr.errors.length;
    box.innerHTML=
      '<div class="mt-row">'
        +'<span class="mt-ic is-ok"><i class="ic ic-broom"></i></span>'
        +'<div class="mt-b"><div class="mt-t">Автоочистка по срокам хранения <span class="mt-badge">каждые '+(r.cleanupHours||3)+' ч</span>'+(cErr?'<span class="mt-badge is-bad">были ошибки</span>':'')+'</div>'
          +'<div class="mt-s">Последняя: <b>'+(r.lastCleanup?esc(_fmtDt(r.lastCleanup)):'ещё не выполнялась')+'</b>'+(r.nextCleanup?' · следующая: <b>'+esc(_fmtDt(r.nextCleanup))+'</b>':'')
          +' · удалено: <b>'+(cr.total||0)+'</b></div>'
          +(parts.length?'<div class="mt-chips">'+parts.join('')+'</div>':'')+'</div>'
      +'</div>'
      +'<div class="mt-row">'
        +'<span class="mt-ic '+(err?'is-bad':'is-ok')+'"><i class="ic ic-db"></i></span>'
        +'<div class="mt-b"><div class="mt-t">Сжатие и оптимизация базы <span class="mt-badge">раз в '+(r.intervalDays||2)+' дн. в '+String(r.hour||0).padStart(2,'0')+':00</span>'+(err?'<span class="mt-badge is-bad">последняя попытка не удалась</span>':'')+'</div>'
          +'<div class="mt-s">Последнее: <b>'+(r.lastRun?esc(_fmtDt(r.lastRun)):'ещё не выполнялось')+'</b>'+(r.nextRun?' · следующее: <b>'+esc(_fmtDt(r.nextRun))+'</b>':'')
          +'</div></div>'
      +'</div>'
      +_dbDiskRow(r.disk)
      +'<div class="mt-ret"><span class="mt-ret-t"><i class="ic ic-clock"></i> Сроки хранения</span>'+(r.retention||[]).map(function(x){return '<span class="mt-chip">'+esc(x.what)+' — <b>'+x.days+' дн.</b></span>'}).join('')+'</div>'
      +'<div class="mt-acts">'
        +'<button type="button" class="btn btn-p btn-sm" onclick="dbMaintRun()"><i class="ic ic-play"></i> Очистить и сжать сейчас</button>'
        +'<button type="button" class="btn btn-g btn-sm" onclick="dbVacuum(false)"><i class="ic ic-bolt"></i> Только ANALYZE</button>'
        +'<button type="button" class="btn btn-g btn-sm" onclick="dbVacuum(true)"><i class="ic ic-broom"></i> Только VACUUM</button>'
      +'</div>';
  }catch(e){box.innerHTML='<div class="mt-loading">Автообслуживание: статус недоступен</div>';}
}
/* Текст ошибки API: error, detail (403 FastAPI) или код состояния */
function _dbErrText(resp,data){
  return (data&&(data.error||data.detail))||('HTTP '+(resp?resp.status:'?'));
}
/* actor обязателен: обслуживание закрыто ролью админа (require_role), иначе 403 */
function _dbActorQS(){
  return 'actor='+encodeURIComponent(_currentUser?_currentUser.login:'');
}
async function dbMaintRun(){
  toast('Очистка и сжатие базы...','i');
  try{
    var resp=await fetch('/api/db/maintenance/run?'+_dbActorQS(),{method:'POST'});
    var r=await resp.json();
    if(r.ok){toast('Готово'+(r.cleaned&&r.cleaned.total?(': удалено записей — '+r.cleaned.total):': устаревших записей нет'),'s');dbLoadStats();}
    else toast(''+_dbErrText(resp,r),'e');
  }catch(e){toast(''+e.message,'e');}
}
async function dbVacuum(full){
  toast(full?'VACUUM — это может занять время...':'ANALYZE...','i');
  try{
    var resp=await fetch('/api/db/vacuum?full='+(full?'true':'false')+'&'+_dbActorQS(),{method:'POST'});
    var r=await resp.json();
    if(r.ok){toast('Готово','s');dbLoadStats();}
    else toast(''+_dbErrText(resp,r),'e');
  }catch(e){toast(''+e.message,'e');}
}
/* ══ РЕЗЕРВНЫЕ КОПИИ (app/core/backups.py) ══ */
function _bkKindCls(k){return k==='auto'?'is-ok':k==='restore'?'is-warn':''}
async function bkLoad(){
  var box=$('bkList');if(!box)return;
  try{
    var r=await(await fetch('/api/db/backups?'+_dbActorQS())).json();
    if(r.ok===false||!r.items){box.innerHTML='<div class="mt-loading">'+esc(r.error||r.detail||'Список недоступен')+'</div>';return}
    var note=$('bkNote');
    if(note){
      var bad=r.lastResult&&r.lastResult.indexOf('error')===0;
      note.innerHTML='Копия всей базы снимается <b>автоматически каждый день после '+String(r.autoHour).padStart(2,'0')+':00</b>. Хранятся только копии <b>за последние сутки</b> (самая свежая — всегда). Перед восстановлением программа сама сохраняет текущее состояние.'
        +' Папка: <code>'+esc(r.dir)+'</code> (в томе данных программы) — копируйте файлы и на другой носитель.'
        +(bad?'<br><b style="color:var(--red)">Последняя автоматическая копия не создана: '+esc(r.lastResult.replace(/^error:\s*/,''))+'</b>':'');
    }
    if(!r.items.length){box.innerHTML='<div class="bk-empty">Копий пока нет — первая появится автоматически, или нажмите «Создать копию сейчас».</div>';return}
    box.innerHTML=r.items.map(function(b){
      return '<div class="bk-row">'
        +'<span class="bk-ic"><i class="ic ic-db"></i></span>'
        +'<div class="bk-b"><div class="bk-t">'+esc(_fmtDt(b.created))+' <span class="mt-badge '+_bkKindCls(b.kind)+'">'+esc(b.kindText)+'</span></div>'
          +'<div class="bk-s">'+_fmtBytes(b.size)+(b.rows!=null?' · строк: '+Number(b.rows).toLocaleString('ru-RU'):'')+(b.engine?' · '+esc(b.engine):'')+'</div></div>'
        +'<div class="bk-btns">'
          +'<a class="btn btn-g btn-sm" title="Скачать файл копии" href="/api/db/backups/'+encodeURIComponent(b.name)+'/download?'+_dbActorQS()+'" download><i class="ic ic-download"></i><span>Скачать</span></a>'
          +'<button type="button" class="btn btn-s btn-sm" title="Восстановить базу из этой копии" onclick="bkRestore(\''+esc(b.name)+'\',\''+esc(_fmtDt(b.created))+'\')"><i class="ic ic-undo"></i><span>Восстановить</span></button>'
          +'<button type="button" class="btn btn-d btn-sm" title="Удалить копию" aria-label="Удалить копию" onclick="bkDelete(\''+esc(b.name)+'\')"><i class="ic ic-trash"></i></button>'
        +'</div></div>';
    }).join('');
  }catch(e){box.innerHTML='<div class="mt-loading">Список копий недоступен: '+esc(e.message)+'</div>'}
}
async function bkMake(){
  var btn=$('bkMakeBtn');if(btn)btn.disabled=true;
  toast('Создаю резервную копию…','i');
  try{
    var resp=await fetch('/api/db/backups?'+_dbActorQS(),{method:'POST'});
    var r=await resp.json();
    if(r.ok)toast('Копия создана: '+_fmtBytes(r.backup.size),'s');
    else toast(''+_dbErrText(resp,r),'e');
  }catch(e){toast(''+e.message,'e')}
  if(btn)btn.disabled=false;
  bkLoad();
}
async function bkDelete(name){
  if(!await confirmDialog('Удалить резервную копию?','Файл «'+name+'» будет удалён без возможности вернуть.'))return;
  try{
    var resp=await fetch('/api/db/backups/'+encodeURIComponent(name)+'?'+_dbActorQS(),{method:'DELETE'});
    var r=await resp.json();
    if(r.ok)toast('Копия удалена','s');else toast(''+_dbErrText(resp,r),'e');
  }catch(e){toast(''+e.message,'e')}
  bkLoad();
}
function _bkRestoredMsg(r){
  return 'База восстановлена: строк — '+Number(r.rows||0).toLocaleString('ru-RU')+'. Прежнее состояние сохранено копией «перед восстановлением».';
}
async function bkRestore(name,when){
  if(!await confirmDialog('Восстановить базу из копии от '+when+'?','Все текущие данные заменятся данными копии. Текущее состояние программа сначала сохранит отдельной копией — её можно будет вернуть.'))return;
  toast('Восстановление базы…','i');
  try{
    var resp=await fetch('/api/db/backups/'+encodeURIComponent(name)+'/restore?'+_dbActorQS(),{method:'POST'});
    var r=await resp.json();
    if(r.ok){toast(_bkRestoredMsg(r),'s',8000);dbLoadStats();bkLoad()}
    else toast(''+_dbErrText(resp,r),'e',8000);
  }catch(e){toast(''+e.message,'e')}
}
var _BK_FILE_RE=/\.(sql|json\.gz)$/i;
function dbRestoreFileChanged(){
  var inp=$('dbRestoreFile');
  var file=inp&&inp.files&&inp.files[0];
  var txt=$('dbRestoreTxt'), btn=$('dbRestoreBtn'), zone=$('dbRestoreZone');
  var hint='Перетащите файл копии (.json.gz или .sql), либо нажмите чтобы выбрать';
  if(!file){
    if(txt)txt.textContent=hint;
    if(btn)btn.disabled=true;
    if(zone)zone.classList.remove('dv');
    return;
  }
  if(!_BK_FILE_RE.test(file.name)){
    toast('Нужен файл резервной копии .json.gz или .sql','e');
    inp.value='';
    if(txt)txt.textContent=hint;
    if(btn)btn.disabled=true;
    return;
  }
  if(txt)txt.innerHTML='<i class="ic ic-file" style="vertical-align:-3px;margin-right:4px"></i><b>'+esc(file.name)+'</b> — '+_fmtBytes(file.size);
  if(btn)btn.disabled=false;
  if(zone)zone.classList.add('dv');
}
async function dbRestore(){
  var inp=$('dbRestoreFile');
  var file=inp&&inp.files&&inp.files[0];
  if(!file){toast('Выберите файл резервной копии','e');return;}
  if(!_BK_FILE_RE.test(file.name)){toast('Нужен файл резервной копии .json.gz или .sql','e');return;}
  if(!await confirmDialog('Восстановить базу из файла «'+file.name+'»? Все текущие данные будут заменены.','Текущее состояние программа сначала сохранит отдельной копией — её можно будет вернуть.')){return;}
  var fd=new FormData();fd.append('file',file);
  var url=(/\.sql$/i.test(file.name)?'/api/db/restore-sql?':'/api/db/restore-file?')+_dbActorQS();
  toast('Восстановление базы…','i');
  try{
    var resp=await fetch(url,{method:'POST',body:fd});
    var r=await resp.json();
    if(r.ok){toast(r.rows!=null?_bkRestoredMsg(r):'База восстановлена из резервной копии','s',8000);inp.value='';dbRestoreFileChanged();dbLoadStats();bkLoad();}
    else toast(''+_dbErrText(resp,r),'e',8000);
  }catch(e){toast(''+e.message,'e');}
}

/* ══ ЖУРНАЛ ОПЕРАЦИЙ ══
   Записи грузятся целиком (хранятся 10 дней), показываются по страницам. */
var _logRows=[],_logWords=[],_logPg={page:1,perPage:50};
/* Журнал операций: шапка со сводкой, фильтр по видам действий, лента по дням.
   Вид действия — по словам в названии (как пишет log_op на сервере). */
var _logKind='',_LOG_K=[
  ['fail','ic-x-circle','Ошибки',/неудачн|не заверш|не выполн|не получ|ошибк/],
  ['del','ic-trash','Удаления',/удал|очищ|сброс|отозван|корзин/],
  ['auth','ic-key','Вход и доступ',/вход|ключ|пользовател|парол|доступ/],
  ['db','ic-db','База',/\bбд\b|резервн|автоочистк|обслужив/],
  ['gis','ic-upload','ГИС МТ',/оборот|нанесени|гис мт|заказ км|км по заказу|отправл|суз|true api/],
  ['dev','ic-scale','Устройства',/вес|устройств|принтер|печат|калибров|этикет|тсд/],
  ['val','ic-clipboard-check','Отчёты',/отчёт|валидац|всд|остат|карточ/]];
function _logKindOf(l){var a=String(l.action||'').toLowerCase();
  for(var i=0;i<_LOG_K.length;i++)if(_LOG_K[i][3].test(a))return _LOG_K[i];return ['etc','ic-doc','Прочее',null]}
function _logDay(ts){var d=new Date(ts);if(isNaN(d))return '';var t=new Date();t.setHours(0,0,0,0);
  var x=new Date(d);x.setHours(0,0,0,0);var n=Math.round((t-x)/864e5);
  return n===0?'Сегодня':n===1?'Вчера':d.toLocaleDateString('ru-RU',{day:'numeric',month:'long',weekday:'long'})}
function _logTime(ts){var d=new Date(ts);return isNaN(d)?String(ts||'').slice(11,16):d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}
var _logAll=[];
async function lLogs(){
  var tb=$('logTB'),info=$('logInfo');
  if(tb&&!tb.querySelector('.lg-row,.lg-it,tr:not(.tbl-empty)'))tb.innerHTML='<div class="lg-empty"><span class="vb-spin"></span>Загрузка…</div>';
  try{
    var q=(($('logQ')&&$('logQ').value)||'').trim();
    _logAll=await(await fetch('/api/logs?limit=100000'+(q?'&q='+encodeURIComponent(q):''))).json();
    _logAll.forEach(function(l){l._k=_logKindOf(l)});
    _logWords=q.toLowerCase().split(/\s+/).filter(Boolean);
    _logPg.page=1;
    if(info)info.textContent=q?('найдено: '+_logAll.length):'';
    _logFilter();
  }catch(e){
    if(tb)tb.innerHTML='<div class="lg-empty is-bad"><i class="ic ic-x-circle"></i>'+esc(e.message)+'</div>';
  }
}
function logKind(k){_logKind=_logKind===k?'':k;_logPg.page=1;_logFilter()}
function _logFilter(){
  var lc=$('logCnt');if(lc)lc.textContent=_logAll.length?String(_logAll.length):'';
  var cnt={};_logAll.forEach(function(l){cnt[l._k[0]]=(cnt[l._k[0]]||0)+1});
  var ch=$('logChips');
  if(ch)ch.innerHTML='<button type="button" class="lg-chip'+(_logKind?'':' on')+'" onclick="logKind(\'\')">Все<em>'+_logAll.length+'</em></button>'
    +_LOG_K.concat([['etc','ic-doc','Прочее']]).filter(function(k){return cnt[k[0]]}).map(function(k){
      return '<button type="button" class="lg-chip k-'+k[0]+(_logKind===k[0]?' on':'')+'" onclick="logKind(\''+k[0]+'\')"><i class="ic '+k[1]+'"></i>'+k[2]+'<em>'+cnt[k[0]]+'</em></button>'}).join('');
  _logRows=_logKind?_logAll.filter(function(l){return l._k[0]===_logKind}):_logAll;
  _logRender();
}
function _logRender(){
  var tb=$('logTB');if(!tb)return;
  if(!_logRows.length){var q=(($('logQ')&&$('logQ').value)||'').trim();
    tb.innerHTML='<div class="lg-empty"><i class="ic ic-search"></i>'+(q?'Ничего не найдено по словам «'+esc(q)+'»':'Журнал пуст')+'</div>';
    _renderPagination('logPgBox',_logPg,1,'logGoPage');return}
  var hl=function(t){t=esc(t||'');if(!_logWords.length)return t;
    _logWords.forEach(function(w){var re=new RegExp('('+w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+')','gi');t=t.replace(re,'<mark class="log-hl">$1</mark>')});return t};
  var pg=_paginate(_logRows,_logPg),day='',h='';
  pg.slice.forEach(function(l){
    var d=_logDay(l.ts);
    if(d!==day){day=d;h+='<div class="lg-day"><span>'+esc(d)+'</span></div>'}
    var k=l._k,u=String(l.user||'—');
    h+='<div class="lg-it k-'+k[0]+'"><span class="lg-t">'+_logTime(l.ts)+'</span>'
      +'<span class="lg-u" title="'+esc(u)+'">'+hl(u)+'</span>'
      +'<span class="lg-a"><span class="lg-ic" title="'+esc(k[2])+'"><i class="ic '+k[1]+'"></i></span><b>'+hl(l.action)+'</b></span>'
      +'<span class="lg-d">'+(l.details?hl(l.details):'<i>—</i>')+'</span></div>';
  });
  tb.innerHTML=h;
  _renderPagination('logPgBox',_logPg,pg.totalPages,'logGoPage');
}
function logGoPage(p){_logPg.page=p;_logRender();var t=$('logChips');if(t)t.scrollIntoView({block:'start',behavior:'smooth'})}
var _logQT=null;
function logSearch(){clearTimeout(_logQT);_logQT=setTimeout(lLogs,300)}
async function logClear(){
  if(!await confirmDialog('Очистить весь журнал операций?')){return;}
  var actor=(_currentUser?_currentUser.login:'');
  await fetch('/api/logs?actor='+encodeURIComponent(actor),{method:'DELETE'});
  toast('Журнал очищен','s');lLogs();
}
