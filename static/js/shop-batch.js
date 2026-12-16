/* ══ Отчёты магазинов: вывод из оборота отмеченных отчётов одним действием ══
   Отчёты группируются в документы «Вывода из оборота» (LK_RECEIPT): одна
   товарная группа, причина, дата, КПП и ФИАС ID — один документ. Реквизиты
   берутся из отчётов (как coShopUse в withdrawal.js), первичный документ —
   «Акт» с очередным номером, дата — дата вывода. Сертификат выбирается один
   раз, ПИН — при первой подписи (сеанс подписи, cryptopro.js). После отправки
   отчёты помечаются отправленными (PUT /api/shop-reports/{id}/sent).
   Причины, которым нужны данные, которых в отчёте нет (ИНН покупателя,
   госконтракт, страна ЕАЭС), — пропускаются: их отправляют по одному. */
var _sbGroups=[],_sbBusy=false,_sbDone=false;

function shopBatchBtnUpd(){
  var b=$('shAdmOutBtn');if(!b)return;
  var ids=Object.keys(_shopAdmSel).filter(function(id){var r=_shopAdm.find(function(x){return x.id===id});return r&&_shopStF(r)==='new'});
  b.style.display=ids.length?'':'none';
  b.innerHTML='<i class="ic ic-upload"></i> Вывести из оборота ('+ids.length+')';
}

function _sbKey(r,pg){return [pg,r.action,r.actionDate||'',r.kpp||'',r.fiasId||'',r.other||''].join('|')}
function _sbFmtD(iso){var p=String(iso||'').split('-');return p.length===3?p[2]+'.'+p[1]+'.'+p[0]:iso}

/* Коды отчёта в виде строк документа: вес и цена — как при подстановке в форму */
async function _sbItems(r){
  var out=[];
  for(var i=0;i<(r.codes||[]).length;i++){
    var c=r.codes[i];if(c.out)continue;
    var gtin=c.gtin||String(c.code).replace(/[\x1d\x1D]/g,'').substring(2,16);
    var card=cat.find(function(x){return x.gtin===gtin});
    var it={code:c.code,gtin:gtin,weightG:parseInt(c.weightG,10)||0,costKop:parseInt(c.costKop,10)||0,card:card};
    if(wdCardIsVar(card,c.code)&&!it.weightG){
      try{var x=await(await fetch('/api/downloads/find-code?code='+encodeURIComponent(c.code))).json();if(x.ok&&x.found&&x.weight)it.weightG=x.weight}catch(e){}
      it.needsWeight=!it.weightG;
    }
    if(!it.costKop)it.costKop=wdCardPrice(card,it.weightG,it.code)||0;
    out.push(it);
  }
  return out;
}

async function shopBatchOpen(){
  var ids=Object.keys(_shopAdmSel).filter(function(id){var r=_shopAdm.find(function(x){return x.id===id});return r&&_shopStF(r)==='new'});
  if(!ids.length){toast('Отметьте отчёты, ожидающие отправки','e');return}
  _sbGroups=[];_sbDone=false;
  var m=$('shopBatchModal');if(m.parentNode!==document.body)document.body.appendChild(m);
  m.classList.add('open');
  $('sbBody').innerHTML='<div class="vb-load"><span class="vb-spin"></span>Собираю отчёты…</div>';$('sbFoot').innerHTML='';$('sbTop').innerHTML='';
  var by={};
  for(var i=0;i<ids.length;i++){
    var r;
    try{r=await(await fetch('/api/shop-reports/'+encodeURIComponent(ids[i])+'?actor='+encodeURIComponent(_shopActor()))).json()}catch(e){r=null}
    if(!r||!r.codes)continue;
    var items=await _sbItems(r);
    var first=items.length?items[0].card:null;
    var pg=r.productGroup||(first&&first.productGroup)||'';
    var k=_sbKey(r,pg);
    var g=by[k];
    if(!g){g=by[k]={key:k,pg:pg,action:r.action,actionName:r.actionName||(WD_ACTIONS[r.action]||r.action),actionDate:r.actionDate||'',
      kpp:r.kpp||'',fiasId:r.fiasId||'',other:r.other||'',shop:r.shopName||r.login||'',reports:[],items:[],
      inn:(first&&first.inn)||(suzCfg&&suzCfg.inn)||((cat.find(function(x){return x.inn})||{}).inn)||'',st:'',why:'',docId:'',err:''};
      _sbGroups.push(g)}
    g.reports.push({id:r.id,shop:r.shopName||r.login,count:(r.codes||[]).length});
    if(g.shop.indexOf(r.shopName||r.login)<0)g.shop+=', '+(r.shopName||r.login);
    g.items=g.items.concat(items);
  }
  _sbGroups.forEach(_sbCheck);
  _sbRender();
}

/* Что мешает отправить группу автоматически (пусто — можно) */
function _sbCheck(g){
  var a=g.action,needPrice=wdPriceRequired(a,'');
  if(!g.items.length)g.why='Все коды уже выбыли';
  else if(!g.inn)g.why='Нет ИНН участника оборота';
  else if(!g.actionDate)g.why='Нет даты вывода';
  else if(!wdAllowed(a,g.pg))g.why='Причина недоступна для товарной группы';
  else if(wdBuyerMode(a)==='req')g.why='Нужен ИНН покупателя — отправьте отчёт вручную';
  else if(a==='STATE_CONTRACT'||a==='STATE_SECRET'||a==='EAS_TRADE')g.why='Нужны доп. реквизиты — отправьте отчёт вручную';
  else if(a==='OTHER'&&!g.other)g.why='Нет описания причины «Другое»';
  else if(wdModRequired(a,g.pg)==='req'&&(!/^\d{9}$/.test(g.kpp)||!/^[0-9a-f-]{36}$/i.test(g.fiasId)))g.why='Нет КПП или ФИАС ID места деятельности';
  else if(g.items.some(function(it){return it.needsWeight}))g.why='Нет веса у '+g.items.filter(function(it){return it.needsWeight}).length+' кодов — отправьте вручную';
  else if(needPrice&&g.items.some(function(it){return !(it.costKop>0)}))g.why='Нет цены у '+g.items.filter(function(it){return !(it.costKop>0)}).length+' кодов — отправьте вручную';
  g.on=!g.why;
}

function sbToggle(i){var g=_sbGroups[i];if(!g||g.why||_sbBusy||_sbDone)return;g.on=!g.on;_sbRender()}

function _sbRender(){
  var body=$('sbBody');if(!body)return;
  if(!_sbGroups.length){body.innerHTML='<div class="vb-load">Нет отчётов для отправки</div>';return}
  var will=_sbGroups.filter(function(g){return g.on&&!g.st}).length;
  var nRep=_sbGroups.reduce(function(a,g){return a+g.reports.length},0);
  var nOk=_sbGroups.filter(function(g){return g.st==='sent'}).length,nErr=_sbGroups.filter(function(g){return g.st==='err'}).length;
  $('sbTop').innerHTML=(_sbBusy||_sbDone)
    ?'<div class="vb-prog"><div class="vb-bar"><i style="width:'+Math.round(nOk/Math.max(1,_sbGroups.filter(function(g){return g.on||g.st}).length)*100)+'%"></i></div><span>Отправлено документов: <b>'+nOk+'</b>'+(nErr?' · <em>ошибок: '+nErr+'</em>':'')+'</span></div>'
    :'<div class="vb-sum"><span class="vb-chip">Отчётов <b>'+nRep+'</b></span><span class="vb-chip is-c">Документов <b>'+will+'</b></span>'
      +'<span class="vb-hint">Отчёты одного магазина с одинаковой причиной и датой уходят одним документом</span></div>';
  body.innerHTML=_sbGroups.map(function(g,i){
    var kg=g.items.reduce(function(a,it){return a+(it.weightG||0)},0)/1000;
    var sum=g.items.reduce(function(a,it){return a+(it.costKop||0)},0);
    var st=g.st==='signing'?['busy','<span class="vb-spin"></span>','Подпись и отправка…']
      :g.st==='sent'?['ok','<i class="ic ic-check"></i>','Отправлен'+(g.docId?' · '+g.docId.substring(0,8)+'…':'')]
      :g.st==='err'?['bad','<i class="ic ic-close"></i>','Ошибка']
      :g.why?['skip','<i class="ic ic-close"></i>',g.why]
      :g.on?['plan','<i class="ic ic-upload"></i>','Будет отправлен']:['off','<i class="ic ic-close"></i>','Не отправлять'];
    var tog=!g.why&&!g.st&&!_sbBusy&&!_sbDone;
    return '<div class="vb-row sb-row'+(g.st==='sent'?' is-ok':g.st==='err'?' is-bad':'')+'">'
      +'<div class="vb-info">'
        +'<div class="vb-name" title="'+esc(g.shop)+'">'+esc(g.shop)+'</div>'
        +'<div class="vb-meta"><span><i class="ic ic-undo"></i>'+esc(g.actionName)+(g.other?' — '+esc(g.other):'')+'</span>'
          +'<span><i class="ic ic-calendar"></i>'+esc(_sbFmtD(g.actionDate))+'</span><span>КПП '+esc(g.kpp||'—')+'</span></div>'
        +'<div class="sb-reps">'+g.reports.map(function(r){return '<span class="sb-rep">'+esc(r.shop)+' · '+r.count+' КМ</span>'}).join('')+'</div>'
        +(g.err?'<div class="vb-err">'+esc(g.err)+'</div>':'')
      +'</div>'
      +'<div class="sb-right">'
        +'<div class="sb-mets"><span><b>'+g.items.length+'</b>КМ</span>'+(kg?'<span><b>'+kg.toLocaleString('ru-RU',{minimumFractionDigits:3,maximumFractionDigits:3})+'</b>кг</span>':'')
          +(sum?'<span><b>'+(sum/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+'</b>₽</span>':'')+'</div>'
        +'<div class="vb-node is-'+st[0]+'"'+(tog?' role="button" tabindex="0" onclick="sbToggle('+i+')"':'')+'><span class="vb-dot">'+st[1]+'</span>'
          +'<span class="vb-nt"><span class="vb-nk">Вывод из оборота</span><b>'+esc(st[2])+'</b></span>'+(tog?'<span class="vb-sw" aria-hidden="true"></span>':'')+'</div>'
      +'</div>'
    +'</div>';
  }).join('');
  $('sbFoot').innerHTML=_sbDone
    ?'<div class="vb-note"><i class="ic ic-check"></i><span>Готово. Статусы документов обновятся, когда ГИС МТ их обработает.</span></div><button type="button" class="btn btn-g" onclick="shopBatchClose()">Закрыть</button>'
    :'<div class="vb-note"><i class="ic ic-key"></i><span>Первичный документ — «Акт» с очередным номером и датой вывода. Сертификат и ПИН — один раз.</span></div>'
      +'<button type="button" class="btn btn-g" onclick="shopBatchClose()"'+(_sbBusy?' disabled':'')+'>Отмена</button>'
      +'<button type="button" class="btn btn-s" onclick="shopBatchSend()"'+((_sbBusy||!will)?' disabled':'')+'><i class="ic ic-upload"></i> Подписать и отправить ('+will+')</button>';
}

function shopBatchClose(){
  if(_sbBusy){toast('Идёт подписание — дождитесь окончания','i');return}
  $('shopBatchModal').classList.remove('open');
  if(_sbDone){_shopAdmSel={};shopAdmLoad();if(typeof ntLoad==='function')ntLoad()}
}

function _sbDoc(g,docNum){
  var a=g.action,needPrice=wdPriceRequired(a,''),mode=wdDocMode(a);
  var products=g.items.map(function(it){var p={cis:_stripCryptoTail(it.code)};if(needPrice&&it.costKop>0)p.product_cost=it.costKop;return p});
  var body={inn:g.inn,action:a,action_date:_sbFmtD(g.actionDate),products:products};
  if(g.kpp)body.kpp=g.kpp;
  if(g.fiasId)body.fias_id=g.fiasId;
  if(a==='OTHER')body.withdrawal_type_other=g.other;
  if(mode==='req'||mode==='opt'){
    body.document_type='OTHER';body.document_number=String(docNum);
    body.document_date=_sbFmtD(g.actionDate);body.primary_document_custom_name='Акт';
  }
  return {b64:_utf8ToB64(JSON.stringify(body)),withDoc:mode==='req'||mode==='opt'};
}

function shopBatchSend(){return _sendOnce('shopBatchSend',_sbSendImpl)}
async function _sbSendImpl(){
  var todo=_sbGroups.filter(function(g){return g.on&&!g.st});
  if(!todo.length)return;
  var certIdx=await _selectCert();if(certIdx<0)return;
  _sbBusy=true;_sbRender();
  _signSessionStart(certIdx);
  try{
    await _ensureFreshTokens(certIdx);
    await _coSeqLoad();
    for(var i=0;i<todo.length;i++){
      var g=todo[i];g.st='signing';_sbRender();
      try{
        var num=_coSeqNext||1,doc=_sbDoc(g,num);
        var sig=await _doSign(certIdx,doc.b64,1,1,true);
        var payload={productDocument:doc.b64,signature:sig,productGroup:g.pg,dl_id:'',task_id:'',
          user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:'')};
        var r=null;
        for(var at=0;at<2;at++){
          r=await(await fetch('/api/suz/report/withdrawal',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})).json();
          if(!r.ok&&_isTokenExpiredError(r.error||'')&&at===0&&await _autoReauth(certIdx))continue;
          break;
        }
        if(r&&r.ok){
          g.st='sent';g.docId=typeof r.data==='string'?r.data:(r.docId||'');
          if(doc.withDoc)await _coSeqCommit(String(num));
          for(var k=0;k<g.reports.length;k++){
            try{await fetch('/api/shop-reports/'+encodeURIComponent(g.reports[k].id)+'/sent?actor='+encodeURIComponent(_shopActor()),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({docId:g.docId})})}catch(e){}
          }
        }else{g.st='err';g.err=(r&&r.error)||'Документ не принят'}
      }catch(e){g.st='err';g.err=String(e.message||e)}
      _sbRender();
    }
  }finally{
    _signSessionEnd();
    _sbBusy=false;_sbDone=true;_sbRender();
    if(typeof lWithdrawHist==='function')lWithdrawHist();
  }
  var errs=_sbGroups.filter(function(g){return g.st==='err'}).length;
  toast(errs?('Есть ошибки: '+errs):'Вывод из оборота отправлен',errs?'e':'s');
}
