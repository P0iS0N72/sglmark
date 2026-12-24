/* ══ CIRC (ввод в оборот) ══
   Не ES-module: функции глобальные. _ccFileCodes/_activeTaskId объявлены в
   downloads.js (подключается раньше). */
function ccToggle(){
  var s=$('ccSrc').value;
  $('ccDlDiv').style.display=s==='download'?'':'none';
  $('ccFileDiv').style.display=s==='file'?'':'none';
  $('ccValDiv').style.display=s==='validation'?'':'none';
  /* Сброс всех источников — вкладка открывается с чистого листа */
  var dlSel=$('ccDl');if(dlSel)dlSel.value='';
  var valSel=$('ccValSel');if(valSel)valSel.value='';
  var valInfo=$('ccValInfo');if(valInfo)valInfo.style.display='none';
  var fileInp=$('ccFile');if(fileInp)fileInp.value='';
  var fileInfo=$('ccFileInfo');if(fileInfo)fileInfo.innerHTML='';
  _ccFileCodes=[];
  if(typeof _ccPreferVsd!=='undefined'){_ccPreferVsd='';_ccVsdSess='';_ccVsdTaken=[]}
  $('ccTnved').value='';$('ccDecl').value='';$('ccDeclDate').value='';$('ccProdInn').value='';$('ccProdDate').value='';
  $('ccProdDate').dataset.userEdited='0';
  _fillProdDateFromSource($('ccProdDate'));
}
/* GTIN партии — ключ подбора ВСД; масса (кг) и количество — выбор ближайшего
   ВСД, если на дату и товар их несколько. */
var _ccCurrentGtin='',_ccCurrentKg=0,_ccCurrentCount=0;
/* ВСД, выбранный вручную в отчёте валидации (поле vsdUuid) — подставляется первым */
var _ccPreferVsd='',_ccVsdSess='';
/* ВСД, уже стоящие в других отчётах валидации: сами не подставляются, в списке помечены */
var _ccVsdTaken=[];

async function ccDlChanged(){
  $('ccTnved').value='';$('ccDecl').value='';$('ccDeclDate').value='';$('ccProdInn').value='';
  _ccCurrentGtin='';_ccCurrentKg=0;_ccCurrentCount=0;_ccPreferVsd='';_ccVsdSess='';_ccVsdTaken=[];
  const did=$('ccDl').value;if(!did)return;
  try{const d=await(await fetch(`/api/downloads/${did}`)).json();
    const recs=d.records||[];if(!recs.length)return;
    let gtin=recs[0].gtin||'';
    if(!gtin&&recs[0].code){const gm=recs[0].code.match(/^01(\d{14})/);if(gm)gtin=gm[1]}
    /* Ищем данные: сначала в каталоге, потом в самой записи выгрузки */
    const card=gtin?cat.find(c=>c.gtin===gtin):null;
    const tnved=card?.tnved||recs[0].tnved||'';
    const decl=card?.declaration||recs[0].declaration||'';
    const declDate=card?.declarationDate||recs[0].declarationDate||'';
    const inn=card?.inn||suzCfg?.inn||cat.find(x=>x.inn)?.inn||'';
    if(tnved)$('ccTnved').value=tnved;
    if(decl)$('ccDecl').value=decl;
    if(declDate)$('ccDeclDate').value=declDate;
    if(inn)$('ccProdInn').value=inn;
    if(card&&card.productGroup)$('ccPG').value=card.productGroup;
    /* Дата производства, сохранённая для выгрузки (askProdDateModal в app.js) */
    _fillProdDateFromSource($('ccProdDate'),d.productionDate||'');
    _ccCurrentGtin=gtin||'';
    _ccCurrentCount=recs.length;
    _ccCurrentKg=recs.reduce(function(a,r){return a+(+r.weight||0)},0)/1000||recs.length*_cardUnitG(gtin)/1000;
    ccVsdAuto();
  }catch(e){console.log('ccDlChanged:',e)}
}
function ccFileLoad(inp){if(!inp.files[0])return;const reader=new FileReader();reader.onload=e=>{_ccFileCodes=e.target.result.split('\n').map(s=>s.trim().replace(/;$/,'')).filter(s=>s.length>10);$('ccFileInfo').innerHTML=`<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>${_ccFileCodes.length} кодов</span>`;
  /* GTIN — из первого кода: он одинаков для всей партии */
  const gm=String(_ccFileCodes[0]||'').match(/^01(\d{14})/);
  _ccCurrentGtin=gm?gm[1]:'';
  _ccCurrentCount=_ccFileCodes.length;
  _ccCurrentKg=_ccFileCodes.reduce(function(a,c){var m=String(c).match(/3103(\d{6})/);return a+(m?parseInt(m[1],10):0)},0)/1000||_ccCurrentCount*_cardUnitG(_ccCurrentGtin)/1000;
  ccVsdAuto();};reader.readAsText(inp.files[0],'utf-8')}
async function ccPop(){
  $('ccPG').innerHTML=pgs.map(g=>`<option value="${g.alias}">${esc(g.name)}</option>`).join('');
  /* Группа из настроек СУЗ, иначе _PG_DEFAULT (app.js) */
  if(suzCfg?.productGroup)$('ccPG').value=suzCfg.productGroup;
  else if(typeof _PG_DEFAULT!=='undefined'&&pgs.some(g=>g.alias===_PG_DEFAULT))$('ccPG').value=_PG_DEFAULT;
  var ccResEl=$('ccRes');if(ccResEl)ccResEl.innerHTML='';
  /* ВСД и дата производства — от конкретной партии, чужой ВСД не должен уехать в новую */
  ['ccVsd','ccProdDate'].forEach(function(id){var el=$(id);if(el)el.value=''});
  /* ccToggle() — до подстановки ИНН, иначе её сброс затрёт значение */
  $('ccSrc').value='';ccToggle();
  $('ccProdInn').value=cat.find(x=>x.inn)?.inn||'';
  const _ccdlR=dlHist.filter(d=>(d.fileType||0)>0);const sel=$('ccDl');if(sel){sel.innerHTML=_ccdlR.length?_ccdlR.map(d=>`<option value="${d.id}">${(d.createdAt||'').substring(0,10)} — ${d.name||d.gtin||''} (${d.count} шт)</option>`).join(''):'<option value="">Нет выгрузок</option>'}
  await ccValPopSel();
}
function ccSend(){return _sendOnce('ccSend',_ccSendImpl)}
async function _ccSendImpl(){
  const src=$('ccSrc').value,pg=$('ccPG').value;
  const inn=$('ccProdInn').value.trim();
  const prodDate=$('ccProdDate')?.value||'',vsd=$('ccVsd')?.value.trim()||'';
  const formTnved=$('ccTnved')?.value.trim()||'';
  const formDecl=$('ccDecl')?.value.trim()||'',formDeclDate=$('ccDeclDate')?.value||'';
  if(!inn){toast('Укажите ИНН производителя','e');return}
  if(!prodDate){toast('Укажите дату производства','e');return}
  let codes=[];
  /* Масса партии, кг — считаем в каждой ветке до обрезки 3103 из кодов */
  let _ccKg=0;
  let _ccDlId='',_ccTaskId=_activeTaskId||'';
  if(src==='download'){const did=$('ccDl').value;if(!did){toast('Выберите выгрузку','e');return}
    _ccDlId=did;
    const dd=await(await fetch(`/api/downloads/${did}`)).json();
    if(dd.task_id)_ccTaskId=dd.task_id;
    codes=(dd.records||[]).map(r=>r.code||'').filter(Boolean);
    _ccKg=(dd.records||[]).reduce(function(a,r){return a+(+r.weight||0)},0)/1000}
  else if(src==='validation'){
    var ccSel=$('ccValSel');var ccSessions=(ccSel&&ccSel._sessions)||[];
    var ccIdx=parseInt(ccSel?ccSel.value:'');
    if(isNaN(ccIdx)||!ccSessions[ccIdx]){toast('Выберите отчёт валидации','e');return}
    var ccSess=ccSessions[ccIdx];
    _ccDlId=ccSess.dlId||'';_ccTaskId=ccSess.task_id||_ccTaskId;
    /* Для оборота: только code_short (01...21...) без 3103 и без 93{check} */
    await valEnsureFull(ccSess);   // подгружаем коды партии
    codes=(ccSess.report||[]).filter(function(r){return r.scanned})
      .map(function(r){return (r.code||'').replace(/3103\d{6}$/,'').trim()})
      .filter(function(c){return c.length>10});
    if(!codes.length){toast('В отчёте нет валидированных кодов','e');return}
    _ccKg=(ccSess.report||[]).filter(function(r){return r.scanned})
      .reduce(function(a,r){return a+(+r.weight||0)},0)/1000;
  }
  else{
    if(!_ccFileCodes.length){toast('Загрузите CSV','e');return}
    codes=_ccFileCodes.map(c=>c.replace(/;$/,'').trim()).filter(Boolean);
    _ccKg=_ccFileCodes.reduce(function(a,c){
      var m=String(c).match(/3103(\d{6})/);return a+(m?parseInt(m[1],10):0)},0)/1000;
  }
  /* Формат даты dd.MM.yyyy */
  const pd=prodDate.split('-');const prodDateFmt=pd.length===3?pd[2]+'.'+pd[1]+'.'+pd[0]:prodDate;
  const products=codes.map(c=>{
    const gm=c.match(/^01(\d{14})/);const gtin=gm?gm[1]:'';
    const card=cat.find(x=>x.gtin===gtin);
    const tnved=formTnved||card?.tnved||'';
    const declNum=formDecl||card?.declaration||'';
    const declDate=formDeclDate||card?.declarationDate||'';
    /* uit_code для LP_INTRODUCE_GOODS — без крипто-хвоста (пример в документации ГИС МТ) */
    let uitCode=_stripCryptoTail(c);
    const p={uit_code:uitCode,tnved_code:tnved,production_date:prodDateFmt};
    if(vsd)p.vsd_number=vsd;
    if(declNum){const dd2=declDate.split('-');const dFmt=dd2.length===3?dd2[2]+'.'+dd2[1]+'.'+dd2[0]:declDate;
      p.certificate_document_data=[{certificate_type:'CONFORMITY_DECLARATION',certificate_number:declNum,certificate_date:dFmt||prodDateFmt}]}
    return p});
  /* Не уходила ли партия в оборот раньше (_warnIfAlreadySent в report.js) */
  if(!await _warnIfAlreadySent(codes,['circ']))return;
  /* Проверка статуса ВСД (аннулирование / превышение объёмов) по True API /vsd/excess */
  if(vsd&&_VSD_UUID_RE.test(vsd)){
    var ex=_ccVsdExcess[vsd];
    if(ex===undefined)ex=await _ccVsdFetchExcess(vsd);
    if(ex&&ex.vsdStatus==='WITHDRAWN'){
      if(!await confirmDialog('Выбранный ВСД аннулирован в «Меркурии» (статус WITHDRAWN). ГИС МТ отклонит ввод в оборот.\n\nВсё равно отправить?',{title:'ВСД аннулирован',okText:'Отправить',okClass:'btn-d'}))return;
    }else if(ex&&ex.isOverproduction){
      var pct=ex.overproductionPercent?(' ('+ex.overproductionPercent+'%)'):'';
      if(!await confirmDialog('По выбранному ВСД зафиксировано превышение объёмов производства'+pct+'.\n\nВсё равно отправить?',{title:'Превышение объёма по ВСД',okText:'Отправить'}))return;
    }
  }
  const docBody={participant_inn:inn,owner_inn:inn,producer_inn:inn,production_date:prodDateFmt,production_type:'OWN_PRODUCTION',products};
  const docJson=JSON.stringify(docBody);
  const productDocB64=_utf8ToB64(docJson);
  const certIdx=await _selectCert();if(certIdx<0)return;
  /* Токен обновляем заранее — документ подписывается до отправки */
  await _ensureFreshTokens(certIdx);
  for(let attempt=0;attempt<2;attempt++){
    $('ccRes').innerHTML=`<span style="color:var(--yellow)">⏳ ${attempt?'Повтор после обновления токена...':'Подписание и отправка...'}</span>`;
    try{
      const sig=await _doSign(certIdx,productDocB64,1,1,true);
      const r=await(await fetch('/api/suz/report/circulation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        productDocument:productDocB64,signature:sig,productGroup:pg,
        dl_id:_ccDlId,task_id:_ccTaskId,totalWeightKg:_ccKg,
        allowDuplicates:!!window._dupConfirmed,
        /* связь документа с отчётом валидации */
        val_session_id:((src==='validation'&&ccSess&&ccSess.id!==undefined&&ccSess.id!==null)?String(ccSess.id):''),
        user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:'')
      })})).json();
      if(r.ok){$('ccRes').innerHTML=`<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Документ отправлен. ID: ${typeof r.data==='string'?r.data:JSON.stringify(r.data||'')}${r.createUrl?'<br><span style="font-size:11px;color:var(--text-dim)">Путь: '+esc(r.createUrl)+'</span>':''}</span>`;toast('Ввод в оборот','s');
        if(src==='validation')await _markValSessionSent(ccSess,'sentToCirc','valCircId',r.docId);
        /* следующий ввод не должен унаследовать ВСД и дату этой партии */
        ['ccVsd','ccProdDate'].forEach(function(id){var el=$(id);if(el)el.value=''});
        lCircHist();return}
      const err=r.error||'';
      if(_isTokenExpiredError(err)&&attempt===0){
        /* Токен ГИС МТ живёт ~10 ч; общий _autoReauth (app.js) с уже выбранным сертификатом */
        toast('⏳ Токен истёк, обновляю...','s');
        const okRe=await _autoReauth(certIdx);
        if(okRe)continue;
        $('ccRes').innerHTML='<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Не удалось обновить токен. Откройте «Настройки → Подключение СУЗ» и нажмите «Проверить подключение»</span>';return;
      }
      $('ccRes').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(err)}</span>`;return;
    }catch(e){$('ccRes').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(e.message)}</span>`;return}
  }
  return;
}

/* ── Автоподстановка номера ВСД ──
   Подбор строго по GTIN и дате выработки (ВСД с другой датой — чужой документ).
   Ведущий ноль GTIN из «Меркурия» нормализует сервер. Ручной ввод не затираем. */
var _ccVsdRows=[];
var _ccVsdExcess={};
var _VSD_UUID_RE=/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
async function _ccVsdFetchExcess(uuid){
  if(!uuid||!_VSD_UUID_RE.test(uuid))return null;
  try{
    var r=await(await fetch('/api/vetis/vsd/excess',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuids:[uuid]})})).json();
    var info=(r&&r.items&&r.items[uuid])||null;
    if(info)_ccVsdExcess[uuid]=info;
    return info;
  }catch(e){return null}
}
async function _ccVsdCheckExcess(uuid){
  var hint=$('ccVsdHint');
  if(!hint||!uuid||!_VSD_UUID_RE.test(uuid))return;
  Array.prototype.slice.call(hint.querySelectorAll('.cc-vsd-ex')).forEach(function(el){el.remove()});
  var info=_ccVsdExcess[uuid];
  if(!info)info=await _ccVsdFetchExcess(uuid);
  if(!info)return;
  if(($('ccVsd')?$('ccVsd').value.trim():'')!==uuid)return;
  if(info.vsdStatus==='WITHDRAWN'){
    hint.insertAdjacentHTML('beforeend','<div class="cc-vsd-ex is-bad">Внимание: ВСД аннулирован в «Меркурии» (WITHDRAWN) — ГИС МТ отклонит ввод в оборот</div>');
  }else if(info.isOverproduction){
    var pct=info.overproductionPercent?(' (+'+info.overproductionPercent+'%)'):'';
    hint.insertAdjacentHTML('beforeend','<div class="cc-vsd-ex is-warn">Превышение объёма производства по ВСД'+esc(pct)+'</div>');
  }
}

async function ccVsdAuto(){
  var f=$('ccVsd'),hint=$('ccVsdHint');
  if(!f)return;
  if(hint)hint.textContent='';
  f.classList.remove('cc-vsd-choose');
  _ccVsdRows=[];ccVsdRenderList();
  var prodDate=$('ccProdDate')?$('ccProdDate').value:'';
  if(!_ccCurrentGtin||!prodDate)return;
  if(f.value.trim()&&f.dataset.auto!=='1')return;
  try{
    var r=await(await fetch('/api/vetis/vsd/match?gtin='+encodeURIComponent(_ccCurrentGtin)
      +'&production_date='+encodeURIComponent(prodDate)
      +'&weight_kg='+encodeURIComponent(+(_ccCurrentKg||0).toFixed(3))+'&count='+(_ccCurrentCount||0))).json();
    _ccVsdRows=(r.ok&&r.rows)?r.rows:[];
    if(_ccPreferVsd==='-'){
      _ccVsdRows=[];f.value='';f.dataset.auto='';ccVsdRenderList();
      if(hint)hint.innerHTML='<span style="color:var(--yellow)">ВСД убран из отчёта валидации — ввод в оборот уйдёт без ВСД (номер можно вписать вручную)</span>';
      return;
    }
    if(!_ccVsdRows.length){
      f.value='';f.dataset.auto='';
      ccVsdRenderList();
      if(hint)hint.innerHTML='<span style="color:var(--yellow)">ВСД на эту дату и товар не найден — проверьте раздел «Ветеринарные документы» или введите номер вручную</span>';
      return;
    }
    /* В списке — все ВСД на дату (вручную можно взять и занятый другим отчётом,
       он помечен). Сам подставляется назначенный отчёту, иначе — ближайший по
       весу из свободных (строки уже идут по близости веса). */
    _ccVsdRows.forEach(function(x){x.busy=_ccVsdTaken.indexOf(x.uuid)>=0&&x.uuid!==_ccPreferVsd});
    var pi=_ccPreferVsd?_ccVsdRows.findIndex(function(x){return x.uuid===_ccPreferVsd}):-1;
    if(pi<0)pi=_ccVsdRows.findIndex(function(x){return !x.busy});
    if(pi>0){var pr=_ccVsdRows.splice(pi,1)[0];_ccVsdRows.unshift(pr)}
    if(pi<0){
      f.value='';f.dataset.auto='';ccVsdRenderList();
      f.classList.add('cc-vsd-choose');
      if(hint)hint.innerHTML='<span class="cc-vsd-choose-t">Все ВСД на эту дату ('+_ccVsdRows.length+') уже стоят в других отчётах — можно выбрать вручную (нажмите на поле) или вписать номер</span>';
      return;
    }
    f.value=_ccVsdRows[0].uuid||'';
    f.dataset.auto='1';
    ccVsdRenderList();
    if(hint){
      hint.textContent=_ccVsdRows.length>1
        ? 'На эту дату и товар найдено ВСД: '+_ccVsdRows.length
          +(_ccVsdRows[0].volume?(' — подставлен '+_ccVsdRows[0].volume+' '+(_ccVsdRows[0].unit||'')):'')
          +'. Нажмите на поле, чтобы выбрать другой, или впишите номер вручную.'
        : 'Подставлен из ветеринарных документов: '+(_ccVsdRows[0].product||'');
    }
    _ccVsdCheckExcess(f.value);
  }catch(e){/* без подстановки поле просто останется пустым */}
}

/* Свой список, а не <datalist>: тот фильтрует по значению поля и показал бы один пункт */
function ccVsdRenderList(){
  var box=$('ccVsdList'),caret=$('ccVsdCaret');
  if(!box)return;
  if(!_ccVsdRows.length||(_ccVsdRows.length<2&&!_ccVsdRows[0].busy)){
    box.innerHTML='';box.classList.remove('open');
    if(caret)caret.style.display='none';
    return;
  }
  if(caret)caret.style.display='';
  box.innerHTML=_ccVsdRows.map(function(x,i){
    var vol=x.volume?('<span class="cb-note">'+esc(x.volume)+' '+esc(x.unit||'')+'</span>'):'';
    return '<button type="button" class="cb-item" onclick="ccVsdPick('+i+')">'
      /* справа: «уже в другом отчёте», вес — всегда последним, у правого края */
      +'<span class="cb-num">'+esc(x.uuid||'')+'</span><span class="cb-right">'+(x.busy?'<span class="cb-note cc-vsd-busy">уже в другом отчёте</span>':'')+vol+'</span></button>';
  }).join('');
}

function ccVsdOpen(){
  var box=$('ccVsdList');
  if(box&&box.innerHTML)box.classList.add('open');
}

function ccVsdToggle(){
  var box=$('ccVsdList');
  if(!box)return;
  box.classList.toggle('open');
}

function ccVsdClose(){
  var box=$('ccVsdList');
  if(box)box.classList.remove('open');
}

/* Выбор из списка — автоподстановка: смена даты может его заменить */
function ccVsdPick(i){
  var f=$('ccVsd'),row=_ccVsdRows[i];
  if(!f||!row)return;
  f.value=row.uuid||'';
  f.dataset.auto='1';
  ccVsdClose();
  _ccVsdCheckExcess(f.value);
  /* Выбор запоминается в отчёте валидации — его же возьмёт пакетная отправка */
  if(_ccVsdSess)fetch('/api/val-sessions/'+encodeURIComponent(_ccVsdSess)+'/vsd',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({uuid:row.uuid||'',actor:(_currentUser?_currentUser.login:'')})}).catch(function(){});
}

document.addEventListener('click',function(e){
  var w=e.target.closest?e.target.closest('.cb-wrap'):null;
  if(!w)ccVsdClose();
});
