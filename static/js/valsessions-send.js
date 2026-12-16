/* ══ АВТОВЫГРУЗКА С ВЕСОВ ПОСЛЕ ВАЛИДАЦИИ ══
   Товар с переменным весом: КМ загрузили в весы → взвесили и провалидировали
   → выгрузка с тех же весов (сервер находит их по журналу загрузки кодов).
   Один раз на отчёт; не для отчётов, открытых из выгрузки. */
var _valAutoDlDone={};
function _valAutoDownload(sess){
  try{
    /* Повторное сохранение того же отчёта (досканировали) — снова спрашиваем
       сервер: он сам решит, есть ли невыгруженные коды. Пока идёт выгрузка — ждём. */
    if(sess.dlId||_valAutoDlDone[sess.id]==='run')return;
    var rows=(sess.report||[]).filter(function(r){return r.scanned});
    if(!rows.length)return;
    var g=rows[0].gtin||'';
    var gt=rows[0].goodsType||_goodsTypeOf(g)||(sess.method==='standalone'?'weight':'');
    if(gt!=='weight')return;
    _valAutoDlDone[sess.id]='run';
    fetch('/api/val-auto-download',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      codes:rows.map(function(r){return r.scanned||r.code}),production_date:sess.productionDate||'',
      user_id:sess.user_id||'',user_login:sess.user_login||''})})
    .then(function(r){return r.json()}).then(function(r){
      if(!r.ok)_valAutoDlDone[sess.id]=1;
      if(r.skip)return;   /* выгружать не нужно: коды не из весов или уже выгружены */
      if(!r.ok){toast('ℹ️ Автовыгрузка с весов: '+(r.error||'не запущена')+' — выгрузите вручную','i',6000);return}
      toast('Выгрузка с весов «'+r.device+'» запущена','i');
      _valAutoDlPoll(r.token,Date.now(),sess.id);
    }).catch(function(){_valAutoDlDone[sess.id]=1});
  }catch(e){}
}
function _valAutoDlPoll(token,t0,sid){
  setTimeout(function(){
    fetch('/api/val-auto-download/'+token).then(function(r){return r.json()}).then(function(r){
      if(!r.ok)return;
      if(r.status!=='done'){if(Date.now()-t0<5*60*1000)_valAutoDlPoll(token,t0,sid);else _valAutoDlDone[sid]=1;return}
      _valAutoDlDone[sid]=1;
      if(r.success&&r.downloadId){
        toast('Выгрузка с весов «'+r.device+'» завершена: '+(r.msg||''),'s',5000);
        lDlHist();
      }else toast('Выгрузка с весов «'+(r.device||'')+'» не удалась: '+(r.msg||'')+' — выгрузите вручную','e',8000);
    }).catch(function(){if(Date.now()-t0<5*60*1000)_valAutoDlPoll(token,t0,sid);else _valAutoDlDone[sid]=1});
  },3000);
}

function valShowSaved(){nav('hist-valrep');lValSessions()}

function ccValPopSel(){
  var sel=$('ccValSel');if(!sel)return Promise.resolve();
  return fetch('/api/val-sessions').then(function(r){return r.json()}).then(function(sessions){
    sel.innerHTML='<option value="">— выберите отчёт —</option>'
      +sessions.map(function(s,i){
        var dt=(s.date||'').substring(0,10);
        var nm=s.dlName||s.dlId||'';
        /* dlName уже содержит "YYYY-MM-DD HH:MM — " — вырезаем, чтобы не дублировать. */
        var _dtMatch=nm.match(/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}\s—\s(.*)$/);
        if(_dtMatch)nm=_dtMatch[1];
        var ok=s.okCount||0;
        /* Наименование присылает сервер (_session_gtin_name). */
        var prodNm=s.name||'';
        /* Штучные — количество; весовые — вес, если не нулевой (s.totalWgtKg —
           строка "0.000", truthy даже при нуле). */
        var gt=s.goodsType==='unit'?' · фикс. вес':s.goodsType==='weight'?' · перем. вес':'';
        var qty=(parseFloat(s.totalWgtKg)>0?(' · '+_valKg(s.totalWgtKg)+' кг'):'')+gt;
        return '<option value="'+i+'">'+esc(dt)+' — '+esc(nm)+(prodNm?' — '+esc(prodNm):'')+' ('+ok+' ок'+qty+')</option>';
      }).join('');
    sel._sessions=sessions;
  }).catch(function(){sel.innerHTML='<option value="">Нет отчётов</option>';});
}

async function ccValSelChanged(){
  var sel=$('ccValSel');
  var sessions=sel._sessions||[];
  var idx=parseInt(sel.value);
  var info=$('ccValInfo');
  if(isNaN(idx)||!sessions[idx]){if(info)info.style.display='none';return;}
  var s=sessions[idx];
  /* Состав нужен для префилла товарной группы (valEnsureFull). */
  s=await valEnsureFull(s);
  var cnt=$('ccValCount');if(cnt)cnt.textContent=s.okCount||0;
  var prodNm=s.name||(s.report&&s.report.length&&s.report[0].name)||'';
  var nmEl=$('ccValName');if(nmEl)nmEl.textContent=prodNm||'—';
  var wgtWrap=$('ccValWgtWrap'),wgtEl=$('ccValWgt');
  if(wgtWrap&&wgtEl){
    if(parseFloat(s.totalWgtKg)>0){wgtEl.textContent=_valKg(s.totalWgtKg);wgtWrap.style.display='';}
    else{wgtWrap.style.display='none';}
  }
  if(info)info.style.display='';
  /* Фолбэк: значение, сохранённое в сессии на момент валидации */
  if(s.productGroup){var pg=$('ccPG');if(pg)pg.value=s.productGroup;}
  /* Дата производства: «из выгрузки» — из самой выгрузки (её могли
     поменять после сохранения), без выгрузки — из отчёта. */
  if(s.dlId){
    try{const d=await(await fetch(`/api/downloads/${s.dlId}`)).json();_fillProdDateFromSource($('ccProdDate'),d.productionDate||'')}catch(e){_fillProdDateFromSource($('ccProdDate'),s.productionDate||'')}
  }else if(s.productionDate){
    _fillProdDateFromSource($('ccProdDate'),s.productionDate);
  }
  /* Товарная группа — приоритетно из каталога по первому коду (мог обновиться). */
  var rep=s.report||[];
  var first=rep.find(function(r){return r.scanned});
  if(first&&first.code){
    var gm=first.code.match(/^01(\d{14})/);
    if(gm){
      var gtin=gm[1];
      var card=cat.find(function(c){return c.gtin===gtin});
      if(card){
        if(card.tnved){var tn=$('ccTnved');if(tn)tn.value=card.tnved;}
        if(card.declaration){var dc=$('ccDecl');if(dc)dc.value=card.declaration;}
        if(card.declarationDate){var dd=$('ccDeclDate');if(dd)dd.value=card.declarationDate;}
        if(card.inn){var pi=$('ccProdInn');if(pi)pi.value=card.inn;}
        if(card.productGroup){var pg2=$('ccPG');if(pg2)pg2.value=card.productGroup;}
      }
      /* GTIN нужен для автоподстановки ВСД (ccVsdAuto в circulation.js). */
      if(typeof _ccCurrentGtin!=='undefined'){_ccCurrentGtin=gtin;}
      if(typeof _ccPreferVsd!=='undefined'){_ccPreferVsd=s.vsdUuid||'';_ccVsdSess=String(s.id);_ccVsdTaken=[]}
      if(typeof _ccCurrentKg!=='undefined'){
        _ccCurrentCount=+s.okCount||0;
        _ccCurrentKg=parseFloat(s.totalWgtKg)||_ccCurrentCount*_cardUnitG(gtin)/1000;
      }
    }
  }
  /* ВСД, назначенный отчёту сервером: один ВСД — один отчёт; занятые другими
     отчётами в список выбора не попадают, «-» — ВСД убран из отчёта. */
  if(typeof _ccPreferVsd!=='undefined'&&s.id!==undefined){
    try{var vr=await(await fetch('/api/val-sessions/'+encodeURIComponent(String(s.id))+'/vsd')).json(),av=vr&&vr.vsd;
      if(av){_ccVsdTaken=av.taken||[];if(av.removed)_ccPreferVsd='-';else if(av.found)_ccPreferVsd=av.uuid||_ccPreferVsd}}catch(e){}
  }
  ccVsdAuto();
}

async function valDownloadSess(i){
  var s=_valSessions[i];if(!s)return;
  if(!(_currentUser&&_currentUser.role==='admin')){toast('Скачивать отчёты валидации может только администратор','e');return}
  s=await valEnsureFull(s);          // состав партии в списке не приходит
  /* Полный код + вес в граммах, без служебных строк. Код без esc() —
     это текстовый файл. Колонка веса — только при весовом товаре. */
  var rep=(s.report||[]).filter(function(r){return r.scanned});
  var hasWeight=rep.some(function(r){return (r.weight||0)>0});
  var rows=['\ufeff\u041a\u043e\u0434'+(hasWeight?';\u041c\u0430\u0441\u0441\u0430_\u0433':'')];
  rep.forEach(function(r){rows.push(r.scanned+(hasWeight?';'+(r.weight||0):''))});
  var dt=(s.date||'').substring(0,10);
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([rows.join('\n')],{type:'text/csv;charset=utf-8'}));
  a.download='validation_'+dt+'_'+s.okCount+'ok.csv';a.click()
}

async function valOpenSess(i){
  var s=_valSessions[i];if(!s)return;
  /* Оператору переданный в ГИС МТ отчёт — только просмотр (сервер его и не примет). */
  if(_currentUser&&_currentUser.role!=='admin'&&s.locked){valViewSess(i);return}
  /* Подгружаем состав партии (valEnsureFull) до восстановления состояния. */
  s=await valEnsureFull(s);
  /* Состав не пришёл — сообщаем, а не показываем пустую таблицу. */
  if(!s.report||!s.report.length){
    toast(s._fullFailed?'Не удалось загрузить состав отчёта — повторите попытку'
                       :'В этом отчёте нет сохранённых кодов','e');
    return;
  }
  /* Восстанавливаем всё состояние ДО nav() */
  _valDlId=s.dlId;_valDlName=s.dlName||'';
  _valFails=(s.fails||[]).slice();
  _valScanned=(s.scanned||[]).slice();
  _valDups=s.dupCount||0;
  _valReport=(s.report||[]).map(function(r){
    var gtin=r.gtin||((r.code||'').match(/^01(\d{14})/)||[])[1]||'';
    return{code:r.code||'',name:r.name||'',weight:r.weight||0,gtin:gtin,goodsType:r.goodsType||''};
  });
  /* Запоминаем ID сессии и задания — повторное сохранение обновит эту же запись */
  _valSavedSessId=s.id;
  _valTaskId=s.task_id||'';
  /* Дата производства: «из выгрузки» — заново из выгрузки, без выгрузки — из отчёта. */
  if(s.dlId){
    try{var _d=await(await fetch('/api/downloads/'+s.dlId)).json();_valSetProdDate(_d.productionDate||'')}catch(e){_valSetProdDate(s.productionDate||'')}
  }else{
    _valSetProdDate(s.productionDate||'');
  }
  /* Восстанавливаем _valOk с числовыми ключами из report[i].scanned */
  _valOk={};
  var rep=s.report||[];
  for(var k=0;k<rep.length;k++){
    if(rep[k]&&rep[k].scanned){_valOk[k]=rep[k].scanned}
  }
  /* Фолбэк: okMap с конвертацией строковых ключей в числовые */
  if(!Object.keys(_valOk).length&&s.okMap){
    var om=s.okMap;
    Object.keys(om).forEach(function(key){if(om[key])_valOk[+key]=om[key]});
  }
  /* Запрещаем valLoad сбросить состояние */
  _valSkipLoad=true;
  nav('validation');
  /* После nav() — показываем карточки и рендерим; без dlId переключаем
     экран в режим «Без выгрузки». */
  setTimeout(function(){
    if(!s.dlId){
      /* Единицы восстанавливаем из method: сканирования, которое выставило бы
         _valUnitMode, здесь нет. */
      valModeSwitch('standalone', true);
      _valUnitMode=(s.method==='unit');
    }else{
      valModeSwitch('dl', true);
      var sel=$('valDl');
      if(sel){
        var opt=Array.prototype.find.call(sel.options,function(o){return o.value===String(s.dlId)});
        if(opt)sel.value=s.dlId;
      }
    }
    /* открытый сохранённый отчёт — черновик заводится только с первым изменением */
    _valFirstOk=true;
    _vdNewSession();
    $('valCard').style.display='';
    $('valTable').style.display='';
    valUI();
    _valFsResetStatus();
    /* Поле сканирования — рабочее: досканировать в открытый отчёт. */
    _valBindInput(s.dlId?valCheck:valCheckStandalone);
    /* Оператору — полноэкранный режим со списком КМ; админу — таблица и кнопки. */
    if(_valIsOperator()){
      valFsToggle(true);
      setTimeout(function(){var l=$('valFsList');if(l&&l.style.display==='none')valFsListToggle()},60);
    }
    toast('Открыта сессия от '+s.date.substring(0,10),'s');
  },50);
}

/* Просмотр отчёта без правки: коды и масса, кто и когда проверял, куда передан. */
async function valViewSess(i){
  var s=_valSessions[i];if(!s)return;
  valViewSessObj(await valEnsureFull(s));
}
function valViewSessObj(s){
  var rep=(s.report||[]).filter(function(r){return r&&r.scanned});
  if(!rep.length){toast(s._fullFailed?'Не удалось загрузить состав отчёта — повторите попытку':'В этом отчёте нет проверенных кодов','e');return}
  var _c=s.gtin?cat.find(function(c){return c.gtin===s.gtin}):null;
  var name=(_c&&_c.name)||s.name||s.dlName||'Отчёт валидации';
  var dt=s.date?new Date(s.date).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  var withW=rep.some(function(r){return (r.weight||0)>0});
  var kg=rep.reduce(function(a,r){return a+(r.weight||0)},0)/1000;
  /* Оператору скачивание отчётов закрыто — без кнопки CSV и без данных для неё. */
  var isAdm=!!(_currentUser&&_currentUser.role==='admin');
  _histCodesCurrent=isAdm?{codes:rep.map(function(r){return r.scanned}),name:name}:null;
  $('histCodesCsvBtn').style.display=isAdm?'':'none';
  _hcmReset('Коды маркировки','Отчёт валидации');
  $('histCodesBody').innerHTML=(s.locked?'<div class="vv-lock"><i class="ic ic-lock"></i><div><b>Отчёт передан в ГИС МТ'+((s.lockedBy||[]).length?': '+esc(s.lockedBy.join(', ').toLowerCase()):'')+'</b>'
      +'<span>Изменить или довалидировать его нельзя — только посмотреть.</span></div></div>':'')
    +'<div class="vv-head"><b>'+esc(name)+'</b><span>'+esc(dt)+(s.user_login?' · '+esc(s.user_login):'')
      +(s.productionDate?' · дата производства '+esc(_fmtDMY(s.productionDate)):'')+' · '+rep.length+' КМ'+(withW?' · '+kg.toLocaleString('ru-RU',{minimumFractionDigits:3,maximumFractionDigits:3})+' кг':'')+'</span></div>'
    +'<div class="vv-list">'+rep.map(function(r,k){
      return '<div class="vv-row"><span class="vv-n">'+(k+1)+'</span><span class="vv-c">'+_codeHtml(r.scanned)+'</span>'+(withW?'<span class="vv-w">'+((r.weight||0)/1000).toFixed(3)+' кг</span>':'')+'</div>'}).join('')+'</div>';
  $('histCodesModal').classList.add('open');
}

/* Правка даты производства в карточке «Результат валидации»: отчёт
   сохранён — сразу на бэкенд, иначе уйдёт при следующем valSave(). */
/* Отмечает отчёт как переданный в «Нанесение» (sentToReport) или «Оборот»
 * (sentToCirc) и запоминает id документа (idField/idValue). */
async function _markValSessionSent(sess,field,idField,idValue){
  if(!sess||sess.id===undefined||sess.id===null)return;
  try{
    /* Точечная ручка: отчёт из списка без состава партии целиком слать нельзя —
       затёр бы состав. */
    await fetch('/api/val-sessions/'+encodeURIComponent(String(sess.id))+'/sent',
      {method:'PUT',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({field:field,idField:idField||'',idValue:idValue||''})});
    var localIdx=_valSessions.findIndex(function(x){return String(x.id)===String(sess.id)});
    if(localIdx>=0){
      _valSessions[localIdx][field]=true;
      if(idField)_valSessions[localIdx][idField]=idValue||'';
    }
    _renderValSessions();
  }catch(e){}
}

async function valRepProdDateChanged(val){
  _valProdDate=val||'';
  /* «Из выгрузки» — дата хранится у выгрузки, правим её тем же эндпоинтом,
     что dlRepProdDateChanged в downloads.js. */
  if(_valDlId){
    try{
      await fetch(`/api/downloads/${_valDlId}/production-date`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({productionDate:val})});
      var d=dlHist.find(function(x){return x.id===_valDlId});
      if(d)d.productionDate=val;
      toast(val?'Дата производства сохранена':'Дата производства очищена','s');
    }catch(e){toast('Не удалось сохранить дату производства','e')}
    return;
  }
  /* Без выгрузки — дата в самом отчёте. Не сохранён — уйдёт при valSave();
     сохранён — берём свежий список с бэкенда (_valSessions может быть пуст). */
  if(!_valSavedSessId)return;
  try{
    /* Точечная правка одного поля — список не содержит состава партии. */
    var r=await(await fetch('/api/val-sessions/'+encodeURIComponent(String(_valSavedSessId))+'/sent',
      {method:'PUT',headers:{'Content-Type':'application/json'},
       body:JSON.stringify({idField:'productionDate',idValue:val})})).json();
    if(r&&r.ok){
      toast(val?'Дата производства сохранена':'Дата производства очищена','s');
      var localIdx=_valSessions.findIndex(function(x){return x.id===_valSavedSessId});
      if(localIdx>=0)_valSessions[localIdx].productionDate=val;
    }else toast('Не удалось сохранить','e');
  }catch(e){toast('Не удалось сохранить дату производства','e')}
}

async function valDelSess(i){
  var s=_valSessions[i];if(!s)return;
  if(!(_currentUser&&_currentUser.role==='admin')){toast('Удалять отчёты валидации может только администратор','e');return}
  if(!await confirmDialog('Удалить этот отчёт валидации?'))return;
  try{
    var r=await fetch('/api/val-sessions/'+encodeURIComponent(String(s.id))+'?actor='+encodeURIComponent(_currentUser.login||''),{method:'DELETE'});
    if(!r.ok){toast('Нет прав на удаление','e');return}
  }catch(e){toast(''+e.message,'e');return}
  delete _valMergeSel[String(s.id)];
  await _valFetchPage();toast('\u0423\u0434\u0430\u043b\u0435\u043d\u043e','s');
}

async function valDelSelected(){
  if(!(_currentUser&&_currentUser.role==='admin')){toast('Удалять отчёты валидации может только администратор','e');return}
  var ids=Object.keys(_valMergeSel);
  if(!ids.length)return;
  if(!await confirmDialog('Удалить '+ids.length+' '+_vrPl(ids.length,'отчёт','отчёта','отчётов')+' валидации?','Это действие необратимо.'))return;
  var done=0;
  for(var k=0;k<ids.length;k++){
    try{
      var r=await fetch('/api/val-sessions/'+encodeURIComponent(ids[k])+'?actor='+encodeURIComponent(_currentUser.login||''),{method:'DELETE'});
      if(r.ok)done++;
    }catch(e){}
  }
  _valMergeSel={};
  await lValSessions();
  toast(done===ids.length?('Удалено: '+done):('Удалено '+done+' из '+ids.length),done===ids.length?'s':'e');
}

/* Полное закрытие экрана валидации и переход в «Отчёты валидации»
   (valReset сбрасывает лишь отметки текущей сессии). */
function _valCloseAfterSave(){
  _valReport=[];_valOk={};_valFails=[];_valDups=0;_valScanned=[];
  _valDlId='';_valDlName='';_valTaskId='';_valSavedSessId=null;_valGismtInvalid={};_valSetProdDate('');
  _vdNewSession();
  valFsToggle(false,true);
  ['valCard','valTable'].forEach(function(id){var el=$(id);if(el)el.style.display='none'});
  var res=$('valResult');if(res)res.innerHTML='';
  var inp=$('valInput');if(inp)inp.value='';
  valShowSaved();
}

function valReset(){_valFirstOk=false;_valOk={};_valFails=[];_valDups=0;_valScanned=[];_valSavedSessId=null;if(_valMode==='standalone'||_valMode==='unit'){_valReport=[];_valSetProdDate('');_valUnitMode=false}if($('valResult'))$('valResult').innerHTML='';_valGismtInvalid={};valUI();$('valInput').value='';valBufCnt();$('valInput').focus()}

function goValidation(){
  /* Закрываем dlReportModal. _valSkipLoad отключает асинхронный
     lDlHist().then(valPop) из nav() — гонка перетирала выбранную выгрузку;
     valPop() вызываем сами после nav(). */
  dlReportClose();
  _valSkipLoad=true;
  nav('validation');
  setTimeout(function(){
    valPop();
    /* valPop() открывает «Валидацию» — переключаемся на «Из выгрузки» явно;
       skipAutoLoad: выгрузку грузим сами ниже. */
    valModeSwitch('dl', true);
    setTimeout(function(){
      if(_dlId){
        var sel=$('valDl');
        if(sel){sel.value=_dlId;valLoad()}
      }
    },200);
  },50);
}

/* Печатная форма по отмеченным отчётам — новой вкладкой (печать/PDF из браузера). */
function valPrintForm(){
  var ids=Object.keys(_valMergeSel);
  if(!ids.length){
    /* Ничего не отмечено — печатаем всю выборку под фильтрами (все страницы). */
    ids=((_valPageMeta&&_valPageMeta.ids)||[]).map(String);
  }
  if(!ids.length){toast('Нет отчётов для печати','e');return}
  window.open('/api/print-form/validation?ids='+encodeURIComponent(ids.join(',')),'_blank');
}

function _vrPl(n,a,b,c){n=Math.abs(n)%100;var n1=n%10;if(n>10&&n<20)return c;if(n1>1&&n1<5)return b;if(n1===1)return a;return c}
