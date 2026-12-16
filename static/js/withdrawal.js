/* ══ WITHDRAW (вывод из оборота) ══
   Не ES-module: функции глобальные. Прямое сканирование ДМ, как в «Валидации».
   Весовые КМ несут вес в AI 3103; у штучных кодов товара с переменным весом
   вес вводится вручную. */
var _coScanned=[]; // [{code, gtin, weightG, name, needsWeight, costKop, costManual}]
/* Цена нужна причине выбытия (продажи, фасовка, передача с ИНН покупателя) */
function _coNeedPrice(){
  var a=$('coAction'),b=$('coBuyerInn');
  return !!a&&wdPriceRequired(a.value,b?b.value.trim():'');
}
/* Цена кода из карточки товара: за кг × вес, за штуку (wdCardPrice) */
function _coCardPrice(it){
  var card=it.gtin?cat.find(function(c){return c.gtin===it.gtin}):null;
  return wdCardPrice(card,it.weightG,it.code);
}
function coInit(){
  var ta=$('coInput');if(!ta)return;
  ta.value='';
  /* Защита от русской раскладки сканера; один раз — coInit вызывается многократно */
  if(typeof Scanner!=='undefined'&&!ta._layoutGuard){
    Scanner.attachInput(ta);
    ta._layoutGuard=true;
  }
  ta.onkeydown=function(e){
    e.stopPropagation();
    if(e.key==='Enter'){
      e.preventDefault();
      if(window._coScanT){clearTimeout(window._coScanT);window._coScanT=null;}
      _valSplitBuffer(ta.value).forEach(function(v){coProcessScan(v)});
      ta.value='';ta.scrollLeft=0;
    }
  };
  ta.oninput=function(){
    if(window._coScanT)clearTimeout(window._coScanT);
    window._coScanT=setTimeout(function(){
      window._coScanT=null;
      _valSplitBuffer(ta.value).forEach(function(v){coProcessScan(v)});
      ta.value='';ta.scrollLeft=0;
    },600);
  };
}
async function coProcessScan(raw){
  if(typeof Scanner!=='undefined')raw=Scanner.unescapeEntities(raw);
  var norm=_valNormalizeScan(raw);
  var res=$('coScanResult');
  /* Итог скана — цветная плашка под сканером; эмодзи в начале заменяем значком */
  function _coMsg(kind,msg){
    if(!res)return;
    msg=String(msg).replace(/^(❌|⚠|✅)\s*/,'');
    res.className='cw-res is-'+kind;
    res.innerHTML='<i class="ic ic-'+(kind==='ok'?'check':kind==='dup'?'refresh':'x-circle')+'"></i><span>'+msg+'</span>';
  }
  function _coFail(msg){_coMsg(/Повтор/.test(msg)?'dup':'err',msg)}
  function _coOk(msg){_coMsg('ok',msg)}
  /* Кириллица в коде — сканер в русской раскладке, код повреждён */
  if(/[А-Яа-яЁё]/.test(norm)){
    _coFail('В коде русские буквы — переключите раскладку клавиатуры на EN (или настройте сканер): '+esc(norm.substring(0,30)));
    return;
  }
  var gm=norm.match(/^01(\d{14})/);
  var gtin=gm?gm[1]:'';
  if(!gtin){_coFail('Код не распознан: '+esc(norm.substring(0,30)));return}
  /* Повтор не добавляем; сравниваем по 24-символьному ключу (как в валидации) и по базовому коду без веса */
  var codeBase=norm.replace(/[\x1d\x1D]?3103\d{6}$/,'').trim();
  var key24=norm.replace(/[\x1d\x1D]/g,'').substring(0,24);
  var existingIdx=_coScanned.findIndex(function(x){
    var xc=String(x.code||'');
    if(key24.length>=24&&xc.replace(/[\x1d\x1D]/g,'').substring(0,24)===key24)return true;
    return xc.replace(/[\x1d\x1D]?3103\d{6}$/,'').trim()===codeBase;
  });
  if(existingIdx>=0){
    _coFail('Повторное сканирование — строка '+(existingIdx+1));
    _coFocusRow(existingIdx);
    return;
  }
  var wm=norm.match(/3103(\d{6})/);
  var weightG=wm?parseInt(wm[1],10):0;
  var card=gtin?cat.find(function(c){return c.gtin===gtin}):null;
  /* Товара нет в «Каталоге товаров» — выводить из оборота нельзя */
  if(!card){_coFail('Товара с GTIN '+esc(gtin)+' нет в «Каталоге товаров» — добавьте карточку и отсканируйте код снова');return}
  var isVarWeight=wdCardIsVar(card,norm);   /* признак карточки, 3103 в коде или только цена за кг */
  /* Переменный вес без AI 3103 в коде — вес вводится вручную */
  var needsWeight=isVarWeight&&!weightG;
  var item={code:norm,gtin:gtin,weightG:weightG,name:card?card.name:'',needsWeight:needsWeight,isVarWeight:!!isVarWeight,costManual:false};
  item.costKop=_coCardPrice(item);
  _coScanned.push(item);
  if(_coScanned.length===1){
    if(card&&card.productGroup)$('coPG').value=card.productGroup;
    var inn=(card&&card.inn)||suzCfg?.inn||'';
    if(inn)$('coInn').value=inn;
  }
  coRenderScanTable();
  var tr0=document.querySelector('#coScanTB tr:last-child');if(tr0){tr0.classList.remove('cw-new');void tr0.offsetWidth;tr0.classList.add('cw-new')}
  var _pTxt=_coNeedPrice()?(item.costKop?' · '+_shopRubFmt(item.costKop):' · в карточке нет цены — впишите её в строке'):'';
  _coMsg(_coNeedPrice()&&!item.costKop?'dup':'ok','Строка '+_coScanned.length+': '+esc(card?card.name:gtin)+(weightG?' — '+(weightG/1000).toFixed(3)+' кг':(needsWeight?' — вес нужно ввести вручную':' — шт'))+_pTxt);
  /* Сначала ищем вес этого кода в выгрузках с весов */
  if(needsWeight){
    try{
      var r=await(await fetch('/api/downloads/find-code?code='+encodeURIComponent(norm))).json();
      if(r.ok&&r.found&&r.weight){
        item.weightG=r.weight;
        item.needsWeight=false;
        if(!item.costManual)item.costKop=_coCardPrice(item);
        coRenderScanTable();
        _coOk('Строка '+_coScanned.length+': '+esc(card?card.name:gtin)+' — '+(r.weight/1000).toFixed(3)+' кг (подтянуто из выгрузки)');
      }
    }catch(e){/* тихо игнорируем — пользователь введёт вес вручную */}
  }
}
/* Повторный скан в «Выводе из оборота» (в т.ч. для открытого отчёта магазина):
   прокручиваем к найденной строке и выделяем её подсветкой, как в валидации. */
var _coHlT=null;
function _coFocusRow(idx){
  setTimeout(function(){
    var tb=$('coScanTB');if(!tb)return;
    var row=tb.children[idx];if(!row)return;
    [].forEach.call(tb.querySelectorAll('.cw-hl'),function(r){r.classList.remove('cw-hl')});
    void row.offsetWidth;   /* перезапуск анимации при повторе той же строки */
    row.classList.add('cw-hl');
    clearTimeout(_coHlT);_coHlT=setTimeout(function(){row.classList.remove('cw-hl')},4000);
    try{row.scrollIntoView({block:'center',behavior:'smooth'})}catch(e){row.scrollIntoView()}
  },0);
}
function coSetWeight(idx,val){
  /* Ввод в кг, хранение в граммах — как в AI 3103 */
  var kg=parseFloat(String(val).replace(',','.'))||0;
  var w=Math.round(kg*1000);
  var it=_coScanned[idx];
  if(it){it.weightG=w;it.needsWeight=!w;if(!it.costManual)it.costKop=_coCardPrice(it)}
  coRenderScanTable();
}
/* Цена строки вручную, ₽; пусто — снова цена из карточки */
function coSetPrice(idx,val){
  var it=_coScanned[idx];if(!it)return;
  var k=Math.round((parseFloat(String(val).replace(/\s/g,'').replace(',','.'))||0)*100);
  if(k>0){it.costKop=k;it.costManual=true}
  else{it.costManual=false;it.costKop=_coCardPrice(it)}
  coRenderScanTable();
}
function coRemoveScan(idx){_coScanned.splice(idx,1);coRenderScanTable()}
function coClearScan(){_coScanned=[];_coShopUnlink();coRenderScanTable();var r=$('coScanResult');if(r){r.innerHTML='';r.className='cw-res'}}
function coRenderScanTable(){
  var wrap=$('coScanTableWrap'),tb=$('coScanTB'),cnt=$('coScanCount'),emp=$('coScanEmpty');
  var n=_coScanned.length;
  var totalWeightG=_coScanned.reduce(function(sum,it){return sum+(it.weightG||0)},0);
  var g={};_coScanned.forEach(function(it){g[it.gtin]=1});
  var kgTxt=totalWeightG>0?(totalWeightG/1000).toLocaleString('ru-RU',{minimumFractionDigits:3,maximumFractionDigits:3}):'—';
  if(cnt){cnt.textContent=n+' '+_shopPlural(n,'код','кода','кодов')+(totalWeightG>0?' · '+kgTxt+' кг':'');cnt.classList.toggle('on',!!n)}
  if($('coStN'))$('coStN').textContent=n;
  if($('coStG'))$('coStG').textContent=Object.keys(g).length;
  if($('coStKg'))$('coStKg').textContent=kgTxt;
  var needP=_coNeedPrice();
  var sec=$('s-circ-out');if(sec)sec.classList.toggle('cw-with-price',needP);
  var pn=$('coPriceNote');if(pn)pn.style.display=needP?'':'none';
  var sumK=_coScanned.reduce(function(s,it){return s+(it.costKop||0)},0);
  if($('coStSum'))$('coStSum').textContent=sumK?(sumK/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
  if(emp)emp.style.display=n?'none':'';
  if(!n){if(wrap)wrap.style.display='none';if(tb)tb.innerHTML='';return}
  if(wrap)wrap.style.display='';
  if(!tb)return;
  tb.innerHTML=_coScanned.map(function(it,i){
    var weightCell;
    if(it.isVarWeight){
      /* Переменный вес — поле всегда редактируемое, даже если вес уже известен.
         type="text", не number: иначе браузер в ru-локали покажет запятую */
      var kgVal=it.weightG?(it.weightG/1000).toFixed(3):'';
      weightCell='<input type="text" inputmode="decimal" class="inp cw-kg'+(it.needsWeight&&!it.weightG?' is-miss':'')+'" value="'+kgVal+'" onchange="coSetWeight('+i+',this.value)">';
    }else{
      weightCell=it.weightG?'<span class="tm">'+(it.weightG/1000).toFixed(3)+'</span>':'<span class="cw-unit">шт</span>';
    }
    var miss=it.needsWeight&&!it.weightG;
    var noPrice=needP&&!it.costKop;
    var flat=String(it.code).replace(/[\x1d\x1D]/g,'');
    var priceCell=needP?'<input type="text" inputmode="decimal" class="inp cw-price'+(it.costKop?'':' is-miss')+(it.costManual?' is-man':'')+'" value="'+(it.costKop?(it.costKop/100).toFixed(2):'')+'" onchange="coSetPrice('+i+',this.value)" title="'+(it.costManual?'Цена вписана вручную; очистите поле — вернётся цена из карточки':(it.costKop?'Цена из карточки товара':'В карточке товара нет цены — впишите её'))+'">':'';
    /* код — как отсканирован: разделители GS видны (метка GS), в подсказке — <GS> */
    return '<tr'+(miss||noPrice?' class="cw-miss"':'')+' title="'+esc(String(it.code).replace(/[\x1d\x1D]/g,'<GS>'))+'"><td class="tc tm">'+(i+1)+'</td>'
      +'<td><div class="cw-nm'+(it.name?'':' is-unk')+'">'+esc(it.name||'Товар не найден в каталоге')+'</div>'
        +'<div class="cw-sub">GTIN '+esc(it.gtin||'')+(miss?' · <b>введите вес</b>':'')+(noPrice?' · <b>впишите цену</b>':'')+'</div></td>'
      +'<td class="tm cw-code cw-col-code">'+_codeHtml(it.code)+'</td>'
      +'<td class="tc">'+weightCell+'</td>'
      +'<td class="tc cw-col-price">'+priceCell+'</td>'
      +'<td class="tc"><button type="button" class="vr-ib is-del" onclick="coRemoveScan('+i+')" title="Убрать из списка" aria-label="Убрать"><i class="ic ic-trash"></i></button></td></tr>';
  }).join('');
}
/* Требования документа LK_RECEIPT — по True API v746.0 (withdraw-rules.js):
   доступность причины по товарной группе, первичный документ, цена,
   место деятельности, ИНН покупателя, госконтракт, страна ЕАЭС. */
function _coModRequired(){
  return wdModRequired($('coAction')?$('coAction').value:'',$('coPG')?$('coPG').value:'');
}
function _coActionOptions(){
  var sel=$('coAction');if(!sel)return;
  var cur=sel.value||'RETAIL';
  sel.innerHTML=wdActionOptionsHtml();
  sel.value=cur;
}
/* Причины, недоступные для товарной группы по справочнику, отключены */
function _coActionAvail(){
  var sel=$('coAction'),pg=$('coPG')?$('coPG').value:'';
  if(!sel)return true;
  Array.prototype.forEach.call(sel.options,function(o){
    var ok=wdAllowed(o.value,pg);o.disabled=!ok;
    o.textContent=WD_ACTIONS[o.value]+(ok?'':' — недоступно для группы');
  });
  var ok=wdAllowed(sel.value,pg),m=$('coAvailMsg');
  if(m){
    m.style.display=ok?'none':'';
    m.innerHTML=ok?'':'<i class="ic ic-x-circle"></i> Причина «'+esc(WD_ACTIONS[sel.value]||sel.value)+'» недоступна для товарной группы «'+esc(pgName(pg))+'» по справочнику ГИС МТ.'+esc(wdAltText(sel.value,pg));
  }
  return ok;
}
function coDocTypeChanged(){
  var mode=wdDocMode($('coAction').value),t=$('coDocType').value;
  var r=$('coDocNameReq');
  if(r)r.innerHTML=t==='OTHER'&&mode!=='none'?'<b class="um-req">*</b>':'<span class="um-hint">— по желанию</span>';
}
function coActionChanged(){
  var action=$('coAction').value,pg=$('coPG')?$('coPG').value:'';
  _coActionAvail();
  $('coOtherDiv').style.display=action==='OTHER'?'':'none';
  /* ИНН покупателя */
  var bm=wdBuyerMode(action);
  $('coBuyerDiv').style.display=bm==='none'?'none':'';
  $('coBuyerReq').innerHTML=bm==='req'?'<b class="um-req">*</b>':'<span class="um-hint">— по желанию; если указан, нужна цена</span>';
  /* Госконтракт */
  var st=action==='STATE_CONTRACT'||action==='STATE_SECRET';
  $('coStateDiv').style.display=st?'':'none';
  $('coStateHint').textContent=action==='STATE_SECRET'?'25 цифр, 13-я — 1, 2 или 3; если цифр меньше, недостающие разряды дополнятся нулями':'От 1 до 255 символов';
  /* ЕАЭС */
  var eas=action==='EAS_TRADE';
  $('coEasDiv').style.display=eas?'':'none';
  if(eas){
    var cs=$('coCountry'),cv=cs.value;
    cs.innerHTML=WD_EAS_COUNTRIES.map(function(c){var ok=wdCountryAllowed(c[0],pg);
      return '<option value="'+c[0]+'"'+(ok?'':' disabled')+'>'+c[0]+' — '+esc(c[1])+(ok?'':' (недоступно для группы)')+'</option>'}).join('');
    if(cv&&wdCountryAllowed(cv,pg))cs.value=cv;
  }
  /* Цена: обязательна для продаж и фасовки, для DONATION/OWN_USE/PRODUCTION_USE — с ИНН покупателя */
  coRenderScanTable();   /* колонка «Цена» — только у причин, где цена обязательна */
  /* Место деятельности: видно, когда обязательно/по условию или уже подставлено */
  var mod=_coModRequired();
  var modShow=!!mod||!!($('coKpp').value.trim()||$('coFiasId').value.trim());
  $('coModDiv').style.display=modShow?'':'none';
  document.querySelectorAll('#coModDiv .co-mod-req').forEach(function(el){
    el.innerHTML=mod==='req'?'<b class="um-req">*</b>':(mod==='opt'?'<span class="um-hint">— если подконтрольны ВЕТИС</span>':'<span class="um-hint">— по желанию</span>');
  });
  /* Первичный документ */
  var dm=wdDocMode(action);
  $('coDocBlock').style.display=dm==='none'?'none':'';
  $('coDocNone').style.display=dm==='none'?'':'none';
  var md=$('coDocMode');
  if(md){md.textContent=dm==='req'?'обязательно':'по желанию';md.className='co-doc-mode '+(dm==='req'?'is-req':'is-opt')}
  var ts=$('coDocType'),tv=ts.value,types=wdDocTypes(action);
  ts.innerHTML=(dm==='opt'?'<option value="">— не указывать —</option>':'')+types.map(function(t){return '<option value="'+t+'">'+esc(WD_DOC_TYPE_NAMES[t]||t)+'</option>'}).join('');
  /* Тип первичного документа всегда «Прочее» (OTHER) — допустим для всех
     причин с документом; поле выбора типа в форме скрыто. */
  var docFilled=!!($('coDocNum').value.trim()||$('coDocDate').value||$('coDocName').value.trim());
  if(dm==='opt'&&!docFilled)ts.value='';
  else ts.value=types.indexOf('OTHER')>=0?'OTHER':(types[0]||'');
  coDocTypeChanged();
}
async function coPop(){
  $('coPG').innerHTML=pgs.map(g=>`<option value="${g.alias}">${esc(g.name)}</option>`).join('');
  if(suzCfg?.productGroup)$('coPG').value=suzCfg.productGroup;
  var coResEl=$('coRes');if(coResEl)coResEl.innerHTML='';
  var coScanResEl=$('coScanResult');if(coScanResEl)coScanResEl.innerHTML='';
  /* Реквизиты конкретного документа сбрасываем, чтобы не уехали в следующий */
  ['coActionDate','coOther','coKpp','coFiasId','coDocNum','coDocDate','coDocName','coBuyerInn','coStateId','coImporter'].forEach(function(id){var el=$(id);if(el)el.value=''});
  if(!$('coAction').options.length)_coActionOptions();
  $('coAction').value='RETAIL';   /* при каждом входе — с начала */
  var dt=$('coDocType');if(dt)dt.value='';
  $('coInn').value=cat.find(x=>x.inn)?.inn||'';
  _coScanned=[];coRenderScanTable();_coShopUnlink();
  coInit();
  /* Первичный документ по умолчанию — «Акт» с очередным номером */
  var ad=$('coActionDate');
  if(ad&&!ad._docSync){ad._docSync=true;ad.addEventListener('change',function(){
    var dd=$('coDocDate');if(dd&&(dd._auto||!dd.value)){dd.value=ad.value;dd._auto=true}
  })}
  var dd=$('coDocDate');if(dd&&!dd._userHook){dd._userHook=true;dd.addEventListener('input',function(){dd._auto=false})}
  _coDocDefaults();
  coActionChanged();
  _coSeqP=_coSeqLoad().then(function(){_coDocDefaults();coActionChanged()});
}
/* ══ Первичный документ: всегда «Акт», номер — по порядку ══
   Тип «Прочее» (допустим для всех причин с документом), наименование «Акт»,
   номер — следующий по счётчику сервера (/api/withdraw-doc-seq), дата —
   дата вывода из оборота. Всё можно поправить вручную. */
var _coSeqNext=0,_coSeqP=null;
function _coSeqLoad(){
  return fetch('/api/withdraw-doc-seq?actor='+encodeURIComponent(_currentUser?_currentUser.login:''))
    .then(function(r){return r.json()}).then(function(r){if(r&&r.next)_coSeqNext=r.next}).catch(function(){});
}
function _coSeqCommit(num){
  return fetch('/api/withdraw-doc-seq?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({number:num})})
    .then(function(r){return r.json()}).then(function(r){if(r&&r.next)_coSeqNext=r.next}).catch(function(){});
}
function _coDocDefaults(actionDate){
  var t=$('coDocType'),n=$('coDocNum'),nm=$('coDocName'),d=$('coDocDate');
  if(t&&Array.prototype.some.call(t.options,function(o){return o.value==='OTHER'}))t.value='OTHER';
  else if(t&&!t.options.length)t.innerHTML='<option value="OTHER">Прочее</option>';
  if(nm&&!nm.value.trim())nm.value='Акт';
  if(n&&!n.value.trim()&&_coSeqNext)n.value=String(_coSeqNext);
  var ad=actionDate||($('coActionDate')&&$('coActionDate').value)||'';
  if(d&&(!d.value||d._auto)){d.value=ad||new Date().toISOString().slice(0,10);d._auto=true}
}
/* Вывод из оборота — LK_RECEIPT (True API, раздел 4.1.8). Как ccSend(), но код
   в поле "cis", а вместо производства — причина выбытия и первичный документ. */
function coSend(){return _sendOnce('coSend',_coSendImpl)}
async function _coSendImpl(){
  const pg=$('coPG').value;
  const inn=$('coInn').value.trim();
  const action=$('coAction').value;
  const actionDate=$('coActionDate').value;
  const other=$('coOther').value.trim();
  const docType=$('coDocType').value;
  const docNum=$('coDocNum').value.trim(),docDateRaw=$('coDocDate').value;
  const docName=$('coDocName').value.trim();
  const buyerInn=$('coBuyerInn').value.trim();
  const stateId=$('coStateId').value.trim();
  const country=$('coCountry').value,importer=$('coImporter').value.trim();
  const docMode=wdDocMode(action);
  if(!inn){toast('Укажите ИНН участника оборота','e');return}
  if(!wdAllowed(action,pg)){toast('Причина «'+(WD_ACTIONS[action]||action)+'» недоступна для выбранной товарной группы по справочнику ГИС МТ.'+wdAltText(action,pg),'e',7000);return}
  if(!actionDate){toast('Укажите дату вывода из оборота','e');return}
  if(action==='OTHER'&&!other){toast('Укажите описание причины «Другое»','e');return}
  /* ИНН покупателя: обязателен для «Безвозмездной передачи» */
  const bMode=wdBuyerMode(action);
  if(bMode==='req'&&!buyerInn){toast('Укажите ИНН покупателя — обязательно для причины «Безвозмездная передача»','e');$('coBuyerInn').focus();return}
  if(bMode!=='none'&&buyerInn&&!/^(\d{10}|\d{12})$/.test(buyerInn)){toast('ИНН покупателя — 10 или 12 цифр','e');return}
  /* Госконтракт */
  if(action==='STATE_CONTRACT'||action==='STATE_SECRET'){
    var se=wdStateIdError(action,stateId);if(se){toast(se,'e');$('coStateId').focus();return}
  }
  /* Трансграничная продажа в ЕАЭС */
  if(action==='EAS_TRADE'){
    if(!country||!wdCountryAllowed(country,pg)){toast('Выберите страну назначения, доступную для этой товарной группы','e');return}
    if(importer&&WD_IMPORTER_RE[country]&&!WD_IMPORTER_RE[country].test(importer)){toast('ИНН импортёра не соответствует формату выбранной страны','e');return}
  }
  /* Первичный документ: обязателен / по желанию / не передаётся — по причине */
  var sendDoc=false;
  /* «по желанию»: документ уходит, только если введены номер/дата/наименование */
  if(docMode==='req'||(docMode==='opt'&&(docNum||docDateRaw||docName))){
    if(!docType){toast('Выберите тип первичного документа','e');return}
    if(!docNum||!docDateRaw){toast('Укажите номер и дату первичного документа'+(docMode==='req'?' — для этой причины выбытия он обязателен':''),'e');return}
    if(docType==='OTHER'&&!docName){toast('Укажите наименование первичного документа — обязательно для типа «Прочее»','e');return}
    sendDoc=true;
  }
  const kpp=$('coKpp').value.trim(),fiasId=$('coFiasId').value.trim();
  if(_coModRequired()==='req'){
    if(!kpp||!/^\d{9}$/.test(kpp)){toast('Укажите КПП места деятельности — 9 цифр (обязательно для этой товарной группы и причины выбытия)','e');return}
    if(!fiasId||!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(fiasId)){toast('Укажите корректный ФИАС ID места деятельности (формат UUID)','e');return}
  }
  if(kpp&&!/^\d{9}$/.test(kpp)){toast('КПП — 9 цифр','e');return}
  if(fiasId&&!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(fiasId)){toast('ФИАС ID — формат UUID','e');return}
  const needPrice=wdPriceRequired(action,buyerInn);
  if(!_coScanned.length){toast('Отсканируйте хотя бы один код маркировки','e');return}
  var missingWeight=_coScanned.filter(function(it){return it.needsWeight&&!it.weightG});
  if(missingWeight.length){toast('Укажите вес в таблице для '+missingWeight.length+' штучных КМ переменного веса','e');return}
  let items=_coScanned.map(function(it){return {code:it.code,weightG:it.weightG,costKop:it.costKop||0}});
  let _coDlId='',_coTaskId=_activeTaskId||'';
  if(needPrice){
    /* Цена обязательна (продажи, фасовка, передача с ИНН покупателя) — у каждой строки своя */
    var noPriceN=items.filter(function(it){return !(it.costKop>0)}).length;
    if(noPriceN){
      toast('Впишите цену в таблице для '+noPriceN+' '+_shopPlural(noPriceN,'кода','кодов','кодов')+' — в карточке товара её нет, а для причины «'+(WD_ACTIONS[action]||action)+'» цена обязательна','e',7000);
      var f=document.querySelector('#coScanTB .cw-price.is-miss');if(f)f.focus();
      return;
    }
  }
  /* Формат даты dd.MM.yyyy */
  const fmtDate=function(iso){var p=(iso||'').split('-');return p.length===3?p[2]+'.'+p[1]+'.'+p[0]:iso};
  const actionDateFmt=fmtDate(actionDate);
  /* "cis" — код без крипто-хвоста, как uit_code при вводе в оборот.
     product_cost — в копейках с НДС: переменный вес — цена/кг × вес кода,
     штучный — цена за шт из карточки. */
  const products=items.map(function(it){
    var p={cis:_stripCryptoTail(it.code)};
    /* Цена — только где требует True API; при остальных причинах «строго не заполнен» */
    if(needPrice&&it.costKop>0)p.product_cost=it.costKop;
    return p;
  });
  const docBody={inn,action,action_date:actionDateFmt,products};
  if(kpp)docBody.kpp=kpp;
  if(fiasId)docBody.fias_id=fiasId;
  if(action==='OTHER')docBody.withdrawal_type_other=other;
  if(bMode!=='none'&&buyerInn)docBody.buyer_inn=buyerInn;
  if(action==='STATE_CONTRACT'||action==='STATE_SECRET')docBody.state_contract_id=wdStateIdNorm(action,stateId);
  if(action==='EAS_TRADE'){docBody.destination_country_code=country;if(importer)docBody.importer_id=importer}
  if(sendDoc){
    docBody.document_type=docType;
    docBody.document_number=docNum;
    docBody.document_date=fmtDate(docDateRaw);
    if(docName)docBody.primary_document_custom_name=docName;
  }
  const docJson=JSON.stringify(docBody);
  const productDocB64=_utf8ToB64(docJson);
  if(!await _warnIfAlreadySent(products.map(function(p){return p.cis}),['withdraw']))return;
  const certIdx=await _selectCert();if(certIdx<0)return;
  /* Токен обновляем заранее — документ подписывается до отправки */
  await _ensureFreshTokens(certIdx);
  for(let attempt=0;attempt<2;attempt++){
    $('coRes').innerHTML=`<span style="color:var(--yellow)">⏳ ${attempt?'Повтор после обновления токена...':'Подписание и отправка...'}</span>`;
    try{
      const sig=await _doSign(certIdx,productDocB64,1,1,true);
      const r=await(await fetch('/api/suz/report/withdrawal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        productDocument:productDocB64,signature:sig,productGroup:pg,
        dl_id:_coDlId,task_id:_coTaskId,
        allowDuplicates:!!window._dupConfirmed,
        user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:'')
      })})).json();
      if(r.ok){$('coRes').innerHTML=`<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Документ отправлен. ID: ${typeof r.data==='string'?r.data:JSON.stringify(r.data||'')}${r.createUrl?'<br><span style="font-size:11px;color:var(--text-dim)">Путь: '+esc(r.createUrl)+'</span>':''}</span>`;toast('Вывод из оборота','s');if(window._coShopRid)_coShopMarkSent(window._coShopRid,typeof r.data==='string'?r.data:JSON.stringify(r.data||''));_coScanned=[];coRenderScanTable();lWithdrawHist();
        /* Номер «Акта» использован — подставляем следующий */
        if(sendDoc&&docNum)_coSeqCommit(docNum).then(function(){$('coDocNum').value='';_coDocDefaults();coActionChanged()});
        return}
      const err=r.error||'';
      if(_isTokenExpiredError(err)&&attempt===0){
        /* Токен ГИС МТ живёт ~10 ч; общий _autoReauth (app.js) с уже выбранным сертификатом */
        toast('Токен истёк, обновляю...','s');
        const okRe=await _autoReauth(certIdx);
        if(okRe)continue;
        $('coRes').innerHTML='<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Не удалось обновить токен. Откройте «Настройки → Подключение СУЗ» и нажмите «Проверить подключение»</span>';return;
      }
      $('coRes').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(err)}</span>`;return;
    }catch(e){$('coRes').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(e.message)}</span>`;return}
  }
  return;
}

/* ══ Отчёты магазинов (роль «Магазин», см. shop.js / app/routers/shop_reports.py) ══
   Администратор берёт отчёт в работу: коды, причина, дата, КПП и ФИАС ID
   подставляются в форму выше; после успешной отправки отчёт помечается
   отправленным (PUT /api/shop-reports/{id}/sent). Список — пункт меню
   «Отчёты магазинов» (shop-admin.html, shopAdm* в shop.js). */
window._coShopRid='';
function _coActor(){return _currentUser?_currentUser.login:''}
function _coShopUnlink(){
  window._coShopRid='';
  var b=$('coShopBanner');if(b){b.style.display='none';b.innerHTML=''}
}
async function coShopUse(id){
  /* Сразу открываем «Вывод из оборота» (с нуля, coPop в nav), пока грузится
     отчёт — плашка «Загружаю отчёт магазина…», затем форма заполняется. */
  nav('circ-out');
  var b0=$('coShopBanner');
  if(b0){b0.innerHTML='<i class="ic ic-clock"></i><span>Загружаю отчёт магазина…</span>';b0.style.display=''}
  var r;
  try{r=await(await fetch('/api/shop-reports/'+id+'?actor='+encodeURIComponent(_coActor()))).json()}catch(e){if(b0)b0.style.display='none';toast(e.message,'e');return}
  if(!r||!r.codes){if(b0)b0.style.display='none';toast('Отчёт не найден','e');return}
  $('coAction').value=r.action;
  $('coActionDate').value=r.actionDate||'';
  $('coOther').value=r.other||'';
  $('coKpp').value=r.kpp||'';
  $('coFiasId').value=r.fiasId||'';
  /* Первичный документ — «Акт» с очередным номером, дата — дата вывода из отчёта */
  if(_coSeqP)await _coSeqP;
  $('coDocDate').value='';
  _coDocDefaults(r.actionDate);
  coActionChanged();
  coDocTypeChanged();
  /* Уже выбывшие коды (вывели раньше другим документом) не подставляем */
  var _outN=(r.codes||[]).filter(function(c){return c.out}).length;
  _coScanned=(r.codes||[]).filter(function(c){return !c.out}).map(function(c){
    var gtin=c.gtin||String(c.code).replace(/[\x1d\x1D]/g,'').substring(2,16);
    var card=cat.find(function(x){return x.gtin===gtin});
    var isVar=wdCardIsVar(card,c.code);
    var w=parseInt(c.weightG,10)||0;
    var it={code:c.code,gtin:gtin,weightG:w,name:(card&&card.name)||c.name||'',needsWeight:isVar&&!w,isVarWeight:isVar,costKop:parseInt(c.costKop,10)||0,costManual:false};
    /* Цена магазина в приоритете; нет её — из карточки. Отличается от карточки — вписана вручную */
    var cardK=_coCardPrice(it);
    if(!it.costKop)it.costKop=cardK;else it.costManual=it.costKop!==cardK;
    return it;
  });
  var first=cat.find(function(x){return _coScanned.length&&x.gtin===_coScanned[0].gtin});
  var pgSel=r.productGroup||(first&&first.productGroup)||'';
  if(pgSel)$('coPG').value=pgSel;
  var inn=(first&&first.inn)||(typeof suzCfg!=='undefined'&&suzCfg&&suzCfg.inn)||$('coInn').value;
  if(inn)$('coInn').value=inn;
  coActionChanged();
  var area=$('coScanArea');if(area)area.style.display='';
  coRenderScanTable();
  window._coShopRid=id;
  var b=$('coShopBanner');
  if(b){
    b.innerHTML='<i class="ic ic-clipboard-check"></i><span><b>Отчёт магазина «'+esc(r.shopName||r.login)+'»</b> — '+_coScanned.length+' '+_shopPlural(_coScanned.length,'код','кода','кодов')
      +(_outN?' (ещё '+_outN+' уже выбыли)':'')
      +', '+esc(r.actionName||r.action)+', КПП '+esc(r.kpp)+'. Проверьте реквизиты первичного документа и нажмите «Вывести из оборота».</span>'
      +'<button type="button" class="btn btn-g btn-sm" onclick="coClearScan();nav(\'shop-admin\')" title="Отвязать отчёт и вернуться к списку">Отменить</button>';
    b.style.display='';
  }
  /* Вес штучных КМ переменного веса — одним пакетным запросом вместо N запросов по одному коду */
  var needW=_coScanned.filter(function(it){return it.needsWeight});
  if(needW.length){
    fetch('/api/downloads/find-codes',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({codes:needW.map(function(it){return it.code})})
    }).then(function(x){return x.json()}).then(function(x){
      var items=(x&&x.ok&&x.items)?x.items:null;
      if(!items)return;
      var changed=false;
      needW.forEach(function(it){
        var hit=items[it.code];
        if(hit&&hit.weight){
          it.weightG=hit.weight;it.needsWeight=false;
          if(!it.costManual)it.costKop=_coCardPrice(it);
          changed=true;
        }
      });
      if(changed)coRenderScanTable();
    }).catch(function(){});
  }
  var dn=$('coDocNum');
  if(b)b.scrollIntoView({behavior:'smooth',block:'center'});
  if(dn&&!dn.value)setTimeout(function(){dn.focus()},350);
  toast('Отчёт магазина подставлен в форму','s');
}
async function _coShopMarkSent(id,docId){
  try{
    await fetch('/api/shop-reports/'+id+'/sent?actor='+encodeURIComponent(_coActor()),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({docId:docId})});
  }catch(e){}
  _coShopUnlink();
  ntLoad();
}
async function coShopDel(id){
  if(!await confirmDialog('Удалить отчёт магазина? Магазину придётся сформировать его заново.',{title:'Удалить отчёт',okText:'Удалить'}))return;
  var r=await(await fetch('/api/shop-reports/'+id+'?actor='+encodeURIComponent(_coActor()),{method:'DELETE'})).json();
  if(r.ok){if(window._coShopRid===id)_coShopUnlink();toast('Отчёт удалён','s');shopAdmLoad()}else toast(r.error||r.detail||'Ошибка','e');
}
