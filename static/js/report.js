/* ══ REPORT (отчёт о нанесении) ══
   Не ES-module: функции глобальные. _rFileCodes/_activeTaskId объявлены в
   downloads.js (подключается раньше); _rCurrentGtin — неявная глобальная. */
async function rPop(){
  $('rPG').innerHTML=pgs.map(g=>`<option value="${g.alias}">${esc(g.name)}</option>`).join('');
  /* Группа из настроек СУЗ, иначе _PG_DEFAULT (app.js) */
  if(suzCfg?.productGroup)$('rPG').value=suzCfg.productGroup;
  else if(typeof _PG_DEFAULT!=='undefined'&&pgs.some(g=>g.alias===_PG_DEFAULT))$('rPG').value=_PG_DEFAULT;
  /* Страница открывается с чистого листа: без прошлого результата и источника */
  var rResEl=$('rRes');if(rResEl)rResEl.innerHTML='';
  _rCurrentGtin='';
  $('rSrc').value='';rToggle();
  const _rdlR=dlHist.filter(d=>(d.fileType||0)>0);const sel=$('rDl');if(sel)sel.innerHTML=_rdlR.length?_rdlR.map(d=>`<option value="${d.id}">${(d.createdAt||'').substring(0,10)} — ${d.name||d.gtin||''} (${d.count} шт)</option>`).join(''):'<option value="">Нет выгрузок</option>';
  await rValPopSel();
}
function rValPopSel(){
  var sel=$('rValSel');if(!sel)return Promise.resolve();
  return fetch('/api/val-sessions').then(function(r){return r.json()}).then(function(sessions){
    sel.innerHTML='<option value="">— выберите отчёт —</option>'
      +sessions.map(function(s,i){
        var dt=(s.date||'').substring(0,10);
        var nm=s.dlName||s.dlId||'';
        /* dlName «из выгрузки» уже начинается с даты — вырезаем, чтобы не дублировать */
        var _dtMatch=nm.match(/^\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}\s—\s(.*)$/);
        if(_dtMatch)nm=_dtMatch[1];
        var ok=s.okCount||0;
        /* Наименование — поле name от сервера, иначе по GTIN первой позиции в каталоге */
        var prodNm=s.name||'';
        var firstRep=(s.report||[]).find(function(r){return r.gtin||r.code;})
                     ||(s.gtin?{gtin:s.gtin}:null);
        if(!prodNm&&firstRep){
          var _gt=firstRep.gtin||(firstRep.code&&(firstRep.code.match(/^01(\d{14})/)||[])[1])||'';
          var _c=_gt&&cat.find(function(c){return c.gtin===_gt});
          if(_c)prodNm=_c.name||'';
        }
        if(prodNm&&nm.indexOf(prodNm)===-1)nm=nm+(nm?' — ':'')+prodNm;
        /* Вес — только у весовых и ненулевой (totalWgtKg — строка, "0.000" truthy) */
        var gt=s.goodsType==='unit'?' · фикс. вес':s.goodsType==='weight'?' · перем. вес':'';
        var qty=(parseFloat(s.totalWgtKg)>0?(' · '+s.totalWgtKg+' кг'):'')+gt;
        return '<option value="'+i+'">'+esc(dt)+' — '+esc(nm)+' ('+ok+' ок'+qty+')</option>';
      }).join('');
    sel._sessions=sessions;
  }).catch(function(){sel.innerHTML='<option value="">Нет отчётов</option>';});
}
async function rValSelChanged(){
  var sel=$('rValSel');
  var sessions=sel._sessions||[];
  var idx=parseInt(sel.value);
  var info=$('rValInfo');
  if(isNaN(idx)||!sessions[idx]){if(info)info.style.display='none';return;}
  var s=sessions[idx];
  var ok=s.okCount||0;
  var wgt=s.totalWgtKg||'0.000';
  var cnt=$('rValCount');if(cnt)cnt.textContent=ok;
  var rw=$('rValWgt');if(rw)rw.textContent=wgt;
  /* Нет массы (нет веса в карточке штучного) — прячем */
  var wgtWrap=$('rValWgtWrap');
  if(wgtWrap)wgtWrap.style.display=parseFloat(wgt)>0?'':'none';
  if(info)info.style.display='';
  /* Группа и название — по GTIN первого валидированного кода из актуального
     каталога; у позиций без поля scanned берём первую с кодом. */
  var pgSet=false;
  /* Состав отчёта — отдельным запросом (valEnsureFull в valsessions.js) */
  s=await valEnsureFull(s);
  var rep=s.report||[];
  var first=rep.find(function(r){return r.scanned;})||rep.find(function(r){return r.gtin||r.code;})||rep[0];
  _rCurrentGtin='';
  var nameEl=$('rValName');
  var displayName=first?.name||'';
  if(first){
    var gtin=first.gtin||(first.code&&(first.code.match(/^01(\d{14})/)||[])[1])||'';
    if(gtin){
      _rCurrentGtin=gtin;
      var card=cat.find(function(c){return c.gtin===gtin;});
      if(card){
        if(card.productGroup){$('rPG').value=card.productGroup;pgSet=true;}
        if(card.name)displayName=card.name;
      }
    }
  }
  if(!displayName)displayName=s.dlName||'';
  if(nameEl)nameEl.textContent=displayName||'—';
  if(!pgSet&&s.productGroup)$('rPG').value=s.productGroup;
  /* Дата производства: у сессии «из выгрузки» — из самой выгрузки (её могли
     поправить после валидации), иначе — сохранённая в отчёте. */
  if(s.dlId){
    try{const d=await(await fetch(`/api/downloads/${s.dlId}`)).json();_fillProdDateFromSource($('rProdDate'),d.productionDate||'')}catch(e){_fillProdDateFromSource($('rProdDate'),s.productionDate||'')}
  }else if(s.productionDate){
    _fillProdDateFromSource($('rProdDate'),s.productionDate);
  }
  /* номер партии, выбранный при печати, — подставится при сборке списка партий */
  var _rb=$('rBatch');if(_rb)_rb._want=s.partyNumber||'';
  var _rm=$('rBatchManual');if(_rm&&s.partyNumber)_rm.value='';
  rProdDateChanged();
}
async function rDlChanged(){
  const did=$('rDl').value;if(!did)return;
  try{
    const d=await(await fetch(`/api/downloads/${did}`)).json();
    const recs=d.records||[];if(!recs.length)return;
    let gtin=recs[0].gtin||'';
    if(!gtin&&recs[0].code){const gm=recs[0].code.match(/^01(\d{14})/);if(gm)gtin=gm[1];}
    _rCurrentGtin=gtin;
    const card=gtin?cat.find(c=>c.gtin===gtin):null;
    if(card&&card.productGroup)$('rPG').value=card.productGroup;
    rBatchSync();   /* товар и группа изменились — пересобираем список партий */
    /* Дата производства, сохранённая для выгрузки (askProdDateModal в app.js) */
    _fillProdDateFromSource($('rProdDate'),d.productionDate||'');
    rProdDateChanged();
  }catch(e){console.log('rDlChanged:',e)}
}
/* Подставляет дату производства (val или сегодня), если оператор не правил
   поле вручную (dataset.userEdited, слушатель в app.js). */
function _fillProdDateFromSource(el,val){
  if(!el||el.dataset.userEdited==='1')return;
  el.value=val||new Date().toISOString().substring(0,10);
}
function rToggle(){
  var src=$('rSrc').value;
  $('rDlDiv').style.display=src==='download'?'':'none';
  $('rFileDiv').style.display=src==='file'?'':'none';
  $('rValDiv').style.display=src==='validation'?'':'none';
  /* Сброс всех источников: иначе прежний _rCurrentGtin влияет на срок годности */
  var dlSel=$('rDl');if(dlSel)dlSel.value='';
  var valSel=$('rValSel');if(valSel)valSel.value='';
  var valInfo=$('rValInfo');if(valInfo)valInfo.style.display='none';
  var fileInp=$('rFile');if(fileInp)fileInp.value='';
  var fileInfo=$('rFileInfo');if(fileInfo)fileInfo.innerHTML='';
  _rFileCodes=[];
  _rCurrentGtin='';
  $('rProdDate').value='';
  $('rProdDate').dataset.userEdited='0';
  _fillProdDateFromSource($('rProdDate'));
  $('rExpDate').value='';
}
function rFileLoad(inp){if(!inp.files[0])return;const reader=new FileReader();reader.onload=e=>{_rFileCodes=e.target.result.split('\n').map(s=>s.trim().replace(/;$/,'')).filter(s=>s.length>10);$('rFileInfo').innerHTML=`<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>${_rFileCodes.length} кодов</span>`;_rCurrentGtin='';if(_rFileCodes[0]){const gm=_rFileCodes[0].match(/^01(\d{14})/);if(gm)_rCurrentGtin=gm[1];}rProdDateChanged();};reader.readAsText(inp.files[0],'utf-8')}
/* Срок годности из карточки Нац. каталога (свободный текст: «5 суток», «2 месяца»)
   в дни, приблизительно (месяц ×30, год ×365) — только для автоподстановки. */
function _parseShelfLifeDays(text){
  if(!text)return null;
  var m=String(text).match(/(\d+(?:[.,]\d+)?)/);
  if(!m)return null;
  var num=parseFloat(m[1].replace(',','.'));
  if(!num)return null;
  var lower=text.toLowerCase();
  if(/час|(^|[^а-яё])ч([^а-яё]|$)/.test(lower))return num>=24?Math.floor(num/24):null;   /* скоропортящееся — в часах */
  var mult=1;
  if(/недел/.test(lower))mult=7;
  else if(/месяц/.test(lower))mult=30;
  else if(/(год|лет)/.test(lower))mult=365;
  return Math.round(num*mult);
}
/* По дате производства и сроку годности товара (_rCurrentGtin) подставляет дату истечения. */
function rProdDateChanged(){
  var pd=$('rProdDate').value;
  /* Дата зашита в номер партии — пересобираем список при любом изменении */
  rBatchSync();
  if(!pd)return;
  var card=_rCurrentGtin?cat.find(function(c){return c.gtin===_rCurrentGtin}):null;
  if(!card||!card.shelfLife)return;
  var days=_parseShelfLifeDays(card.shelfLife);
  if(!days)return;
  var d=new Date(pd);d.setDate(d.getDate()+days);
  $('rExpDate').value=d.toISOString().substring(0,10);
}

/* ══ НОМЕР ПАРТИИ (batchNumber в отчёте о нанесении) ══
   Группы — MK_RULES.batchGroups (True API v769.0): для молока, сладостей,
   кормов и мясных изделий доступен резерв ГИС МТ и проверка /party-numbers/check. */
function rBatchApplicable(){
  var pg=$('rPG')?$('rPG').value:'';
  return MK_RULES.batchGroups.indexOf(pg)>=0;
}
function _rBatchSelf(){var pg=$('rPG')?$('rPG').value:'';return MK_RULES.batchSelfGroups.indexOf(pg)>=0}
/* Обязателен ли номер: мясо — всегда; молоко — срок годности > 40 суток,
   с 01.03.2027 — всегда. */
function rBatchRequired(){
  var pg=$('rPG')?$('rPG').value:'';
  if(MK_RULES.batchRequiredGroups.indexOf(pg)>=0)return true;
  if(pg!=='milk')return false;
  var pd=$('rProdDate')?$('rProdDate').value:'';
  if(pd&&pd>=MK_RULES.milkBatchAllFrom)return true;
  var card=_rCurrentGtin?cat.find(function(c){return c.gtin===_rCurrentGtin}):null;
  var days=card&&card.shelfLife?_parseShelfLifeDays(card.shelfLife):0;
  return days>MK_RULES.milkBatchLongDays;
}
/* GTIN(14) + ГГММДД: начало номера партии, которое должно совпасть с отчётом */
function _rBatchHead(){
  var pd=$('rProdDate')?$('rProdDate').value:'';
  if(!_rCurrentGtin||pd.length<10)return '';
  return String(_rCurrentGtin).padStart(14,'0')+pd.substring(2,4)+pd.substring(5,7)+pd.substring(8,10);
}

async function rBatchSync(){
  var div=$('rBatchDiv');if(!div)return;
  if(!rBatchApplicable()){div.style.display='none';return}
  div.style.display='';
  var self=_rBatchSelf(),man=$('rBatchManual');
  $('rBatchSelF').style.display=self?'none':'';
  $('rBatchManL').textContent=self?'Номер партии'+(rBatchRequired()?' *':''):'…или ввести вручную';
  if(self){
    /* Дата и GTIN зашиты в номер — при их смене пересобираем начало, внутренний номер сохраняем */
    /* Пока необязателен: поле пустое; введённый номер при смене даты/GTIN
       пересобирается, внутренний номер сохраняется. */
    var head=_rBatchHead(),cur=(man.value||'').trim();
    if(head&&cur.length>20)man.value=head+cur.substring(20);
    var hint=$('rBatchHint');
    if(hint)hint.textContent=!_rCurrentGtin?'В отчёте коды нескольких номенклатур — номер партии указывается для одного товара.'
      :'Необязательно. Формат: GTIN + дата производства ГГММДД + внутренний номер партии (1–12 символов: латиница, цифры, / . , -)'+(head?', например '+head+'1':'')+'. Резервировать в ГИС МТ не нужно.';
    rBatchCheck();
    return;
  }
  partyFillSelect($('rBatch'),_rCurrentGtin||'',$('rProdDate')?$('rProdDate').value:'');
  rBatchCheck();
}

/* Выбор из списка затирает ручной ввод — в отчёт уходит одно значение */
function rBatchSelected(){
  var sel=$('rBatch');var man=$('rBatchManual');
  if(sel&&sel.value&&man)man.value='';
  rBatchCheck();
}

function rBatchValue(){
  var man=($('rBatchManual')?$('rBatchManual').value:'').trim();
  if(man)return man;
  return ($('rBatch')?$('rBatch').value:'').trim();
}

async function rBatchCheck(){
  var warn=$('rBatchWarn');if(warn)warn.innerHTML='';
  var num=rBatchValue();
  if(!num||!rBatchApplicable())return true;
  try{
    var r=await(await fetch('/api/party-numbers/check',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({partyNumber:num,productionDate:($('rProdDate')?$('rProdDate').value:''),gtin:_rCurrentGtin||'',pg:($('rPG')?$('rPG').value:'')})})).json();
    if(!r.valid){if(warn)warn.innerHTML='<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>'+esc(r.error||'Номер партии не подходит')+'</span>';return false}
    if(r.warnings&&r.warnings.length&&warn)warn.innerHTML='<span style="color:var(--yellow)"><i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>'+esc(r.warnings.join('; '))+'</span>';
    else if(r.source==='registry'&&r.info&&warn)warn.innerHTML='<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Партия найдена в реестре ГИС МТ'+(r.info.productionVsd?' · ВСД '+esc(r.info.productionVsd):'')+'</span>';
    return true;
  }catch(e){return true}
}
/* ══ ПРЕДУПРЕЖДЕНИЕ О ПОВТОРНОЙ ОТПРАВКЕ ПАРТИИ ══
   Дубль в ГИС МТ не отменить. Сервер ищет коды среди ранее отправленных
   (кроме отклонённых). Возвращает true, если отправку можно продолжать. */
async function _warnIfAlreadySent(codes,kinds){
  /* _dupConfirmed — оператор подтвердил дубль, иначе сервер его отклонит (SendGuard в doc_send.py) */
  window._dupConfirmed=false;
  try{
    var r=await(await fetch('/api/suz/check-duplicates',{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({codes:codes,kinds:kinds||['util','circ']})})).json();
    var dup=(r&&r.duplicates)||[];
    if(!dup.length)return true;
    var what={util:'Нанесение',circ:'Ввод в оборот',withdraw:'Вывод из оборота'};
    var lines=dup.slice(0,5).map(function(d){
      var dt=(d.createdAt||'').substring(8,10)+'.'+(d.createdAt||'').substring(5,7)+' '
            +(d.createdAt||'').substring(11,16);
      return '• '+(what[d.kind]||d.kind)+', '+dt+' — совпадает кодов: '+d.matched
             +' из '+codes.length+(d.status?(', статус: '+d.status):'')
             +(d.user_login?(', отправил '+d.user_login):'');
    });
    var ok=await confirmDialog('Эти коды уже отправлялись:\n\n'+lines.join('\n')
      +'\n\nПовторная отправка создаст в ГИС МТ второй документ на ту же партию,'
      +' и отменить его будет нельзя.\n\nВсё равно отправить?');
    window._dupConfirmed=!!ok;
    return ok;
  }catch(e){
    /* сбой проверки не блокирует отправку */
    return true;
  }
}

function rSend(){return _sendOnce('rSend',_rSendImpl)}
async function _rSendImpl(){
  const src=$('rSrc').value,pg=$('rPG').value;
  const prodDate=$('rProdDate')?.value||'',expDate=$('rExpDate')?.value||'';
  if(!prodDate||!expDate){toast('Укажите дату производства и срок годности','e');return}
  let sntins=[];
  let _rDlId='',_rTaskId=_activeTaskId||'';
  if(src==='download'){const did=$('rDl').value;if(!did){toast('Выберите выгрузку','e');return}
    _rDlId=did;
    const dd=await(await fetch(`/api/downloads/${did}`)).json();
    if(dd.task_id)_rTaskId=dd.task_id;
    /* Файл весов не гарантирует GS перед крипто-хвостом (AI 91/92/93) —
       нормализуем к 01+GTIN+21+серия GS 93+крипто GS 3103+вес;
       у штучного товара (вес 0) — без 3103. */
    sntins=(dd.records||[]).map(r=>{
      var full=_valNormalizeScan(r.codeFull||r.code||'');
      if(r.weight&&r.weight>0)return full;
      return full.replace(/[\x1d\x1D]?3103\d{6}$/,'');
    }).filter(Boolean)}
  else if(src==='validation'){
    var sel=$('rValSel');var sessions=(sel&&sel._sessions)||[];
    var sidx=parseInt(sel?sel.value:'');
    if(isNaN(sidx)||!sessions[sidx]){toast('Выберите отчёт валидации','e');return}
    var vsess=sessions[sidx];
    _rDlId=vsess.dlId||'';_rTaskId=vsess.task_id||_rTaskId;
    /* Отсканированный код нормализуем; на этикетке веса (AI 3103) часто нет —
       дописываем GS+3103+вес из выгрузки (r.weight), как бэкенд для codeFull. */
    await valEnsureFull(vsess);         // подгружаем коды партии
    sntins=(vsess.report||[]).filter(function(r){return r.scanned})
      .map(function(r){
        var base=_valNormalizeScan(r.scanned||'');
        if(!/3103\d{6}/.test(base)&&r.weight){
          base+='\x1d3103'+String(r.weight).padStart(6,'0');
        }
        return base;
      })
      .filter(function(c){return c.length>10});
    if(!sntins.length){toast('В отчёте нет валидированных кодов','e');return}
  }
  else{sntins=_rFileCodes;if(!sntins.length){toast('Загрузите CSV','e');return}}
  if(!await _warnIfAlreadySent(sntins,['util']))return;
  /* Атрибут срока годности зависит от группы — MK_RULES.expDateAttr
     (app/core/marking_rules.py): у молока expDate, у остальных expirationDate. */
  const attributes={productionDate:prodDate};
  attributes[MK_RULES.expDateAttr[pg]||MK_RULES.expDateAttrDefault]=expDate;
  /* Номер партии проверяет бэкенд до подписи, а не после отказа ГИС МТ. */
  if(rBatchApplicable()){
    const batch=rBatchValue();
    if(!batch&&rBatchRequired()){toast('Укажите номер партии — для этой товарной группы он обязателен в отчёте о нанесении','e',6000);return}
    if(batch){
      if(!await rBatchCheck()){toast('Проверьте номер партии','e');return}
      attributes.batchNumber=batch;
    }
  }
  const reportBody={productGroup:pg,sntins,attributes};
  const bodyStr=JSON.stringify(reportBody);
  const certIdx=await _selectCert();if(certIdx<0)return;
  /* Токен обновляем заранее — документ подписывается до отправки */
  await _ensureFreshTokens(certIdx);
  /* Две попытки: при истёкшем токене — переавторизация тем же сертификатом и повтор */
  for(let attempt=0;attempt<2;attempt++){
    $('rRes').innerHTML=`<span style="color:var(--yellow)">⏳ ${attempt?'Повтор после обновления токена...':sntins.length+' КМ...'}</span>`;
    try{
      const sig=await _doSign(certIdx,_utf8ToB64(bodyStr),1,1,true);
      const r=await(await fetch('/api/suz/report/utilisation-direct',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        reportBodyStr:bodyStr,signature:sig,
        allowDuplicates:!!window._dupConfirmed,
        dl_id:_rDlId,task_id:_rTaskId,
        /* связь документа с отчётом валидации (app/services/doc_link.py) */
        val_session_id:((src==='validation'&&vsess&&vsess.id!==undefined&&vsess.id!==null)?String(vsess.id):''),
        user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:'')
      })})).json();
      if(r.ok){$('rRes').innerHTML=`<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Отчёт отправлен. ID: ${r.reportId||''}</span>`;toast('Отчёт отправлен','s');if(src==='validation')await _markValSessionSent(vsess,'sentToReport','valReportId',r.reportId);lUtilHist();return}
      const err=r.error||'';
      if(_isTokenExpiredError(err)&&attempt===0){
        /* Токен ГИС МТ живёт ~10 ч; общий _autoReauth (app.js) с уже выбранным сертификатом */
        toast('Токен истёк, обновляю...','s');
        const okRe=await _autoReauth(certIdx);
        if(okRe)continue;
        $('rRes').innerHTML='<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Не удалось обновить токен. Откройте «Настройки → Подключение СУЗ» и нажмите «Проверить подключение»</span>';return;
      }
      $('rRes').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(err)}</span>`;return;
    }catch(e){$('rRes').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(e.message)}</span>`;return}
  }
}

