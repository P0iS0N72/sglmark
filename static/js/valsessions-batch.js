/* ══ ПАКЕТНАЯ ОТПРАВКА В ГИС МТ ══
   Отмеченные отчёты валидации проходят три шага:
     1) отчёт о нанесении (СУЗ);
     2) ГИС МТ подтверждает нанесение — статус отчёта SUCCESS («Нанесён»);
     3) ввод в оборот — ТОЛЬКО после шага 2.
   Сертификат выбирается один раз, документы подписываются по очереди.
   Подпись — в браузере (КриптоПро), поэтому ввод в оборот подписывается сразу,
   а отправляет его сервер (/api/suz/circ-queue, app/services/circ_queue.py),
   как только нанесение подтверждено: окно можно закрыть. Если нанесение уже
   подтверждено раньше — ввод в оборот уходит сразу.
   ВСД — по GTIN и дате производства, из нескольких — ближайший по весу.
   Не ES-module: функции глобальные (как valsessions-send.js). */
var _vbRows=[],_vbBusy=false,_vbPollT=null,_vbDone=false;
/* Пакет «в работе»: окно закрыли во время подписи или пока ГИС МТ подтверждает
   нанесение. Кнопка «В ГИС МТ» тогда не прячется, а показывает ход отправки
   и снова открывает это же окно; новая пачка — после закрытия завершённой. */
var _vbKeep=false,_vbSelN=0;
var _VB_UTIL_OK='SUCCESS',_VB_UTIL_BAD=['REJECTED','FAILED','PARTIALLY'];

function _vbIsAdmin(){return !!(_currentUser&&_currentUser.role==='admin')}

/* Кнопка «В ГИС МТ (N)» — из _valMergeBtnUpd (valsessions.js). */
/* Кнопка — первой слева в строке инструментов (поиск, дата, печать). */
function _vbActive(){return _vbBusy||(_vbRows.length&&_vbRows.some(_vbNeedPoll))}
function _vbProgress(){
  var track=_vbRows.filter(function(r){return r.circ.mode==='send'||r.circ.st||r.util.mode==='send'});
  var fin=track.filter(function(r){var c=_vbCircState(r);return c==='circSent'||c==='inCirc'||(r.circ.mode!=='send'&&!r.circ.st&&_vbConfirmState(r)==='confirmed')}).length;
  var failed=_vbRows.filter(function(r){return r.util.st==='err'||r.circ.st==='err'||_vbConfirmState(r)==='rejected'}).length;
  return {fin:fin,total:track.length,failed:failed};
}
function valBatchBtnUpd(n){
  if(typeof n==='number')_vbSelN=n;
  var b=$('valBatchBtn');if(!b)return;
  if(!_vbIsAdmin()){b.style.display='none';return}
  b.classList.remove('is-run','is-fin','is-err');
  if(_vbKeep&&_vbRows.length){
    var pr=_vbProgress(),act=_vbActive();
    b.style.display='';
    b.classList.add(act?'is-run':pr.failed?'is-err':'is-fin');
    b.title='Открыть окно отправки в ГИС МТ';
    b.innerHTML=act
      ?'<span class="vb-btn-spin"></span> В ГИС МТ — в обработке '+pr.fin+'/'+pr.total
      :(pr.failed?'<i class="ic ic-x-circle"></i> В ГИС МТ — есть ошибки ('+pr.failed+')'
                 :'<i class="ic ic-check"></i> В ГИС МТ — готово '+pr.fin+'/'+pr.total);
    return;
  }
  var on=_vbSelN>0;
  b.style.display=on?'':'none';
  b.title='Отправить отмеченные отчёты в «Нанесение» и «Ввод в оборот» ГИС МТ';
  if(on)b.innerHTML='<i class="ic ic-upload"></i> В ГИС МТ ('+_vbSelN+')';
}

async function _vbProdDate(s){
  if(s.dlId){
    try{var d=await(await fetch('/api/downloads/'+encodeURIComponent(s.dlId))).json();
      if(d&&d.productionDate)return String(d.productionDate).substring(0,10)}catch(e){}
  }
  return String(s.productionDate||'').substring(0,10);
}
function _vbExpDate(card,prodDate){
  if(!card||!card.shelfLife||!prodDate)return '';
  var days=_parseShelfLifeDays(card.shelfLife);if(!days)return '';
  var d=new Date(prodDate);d.setDate(d.getDate()+days);
  return d.toISOString().substring(0,10);
}
function _vbFmtD(iso){var p=String(iso||'').split('-');return p.length===3?p[2]+'.'+p[1]+'.'+p[0]:iso}

/* Состояние отчёта о нанесении по статусу ГИС МТ */
function _vbUtilPhase(status){
  if(status===_VB_UTIL_OK)return 'ok';
  if(_VB_UTIL_BAD.indexOf(status)>=0||_stCls(status||'')==='b-r')return 'bad';
  return 'wait';
}

/* Строка плана: что уйдёт по отчёту и чего не хватает.
   util.mode / circ.mode: send — отправим; done — уже есть; skip — нельзя (why). */
async function _vbBuildRow(s,queue){
  s=await valEnsureFull(s);
  var rep=(s.report||[]).filter(function(r){return r.scanned});
  var gtin=_valSessGtin(s);
  var card=gtin?cat.find(function(c){return c.gtin===gtin}):null;
  var prodDate=await _vbProdDate(s);
  var pg=(card&&card.productGroup)||s.productGroup||suzCfg.productGroup||'';
  var kg=rep.reduce(function(a,r){return a+(+r.weight||0)},0)/1000;
  if(!kg)kg=rep.length*_cardUnitG(gtin)/1000;
  var inn=(card&&card.inn)||suzCfg.inn||((cat.find(function(x){return x.inn})||{}).inn)||'';
  var rd=s.reportDoc&&s.reportDoc.id?s.reportDoc:null,cd=s.circDoc&&s.circDoc.id?s.circDoc:null;
  var row={s:s,id:String(s.id),gtin:gtin,card:card,pg:pg,prodDate:prodDate,kg:kg,count:rep.length,inn:inn,
    name:(card&&card.name)||s.name||s.dlName||gtin||'—',
    expDate:_vbExpDate(card,prodDate),vsdRows:[],vsd:'',err:[],
    utilId:rd?rd.id:'',utilStatus:rd?(rd.status||'PENDING'):'',
    util:{mode:'skip',on:true,st:'',why:''},circ:{mode:'skip',on:true,st:'',why:''}};
  /* Нанесение */
  var uPh=rd?_vbUtilPhase(row.utilStatus):'none';
  if(uPh==='ok'||uPh==='wait'){row.util.mode='done';row.util.st=uPh==='ok'?'confirmed':'sent'}
  else if(!rep.length)row.util.why='Нет валидированных кодов';
  else if(!prodDate)row.util.why='Нет даты производства';
  else if(!pg)row.util.why='Не определена товарная группа';
  else if(!row.expDate)row.util.why='В карточке нет срока годности';
  else{row.util.mode='send';if(uPh==='bad')row.util.note='Прошлый отчёт отклонён — отправим заново'}
  /* Ввод в оборот */
  var q=(queue||[]).filter(function(x){return x.valSessionId===row.id&&x.state==='wait'}).pop();
  var cPh=cd?hcState(_stCls(cd.status||'PENDING')):'none';
  if(cPh==='ok'||cPh==='wait'){row.circ.mode='done';row.circ.st=cPh==='ok'?'confirmed':'sent'}
  else if(q){row.circ.mode='done';row.circ.st='queued';row.q=q;if(q.utilStatus)row.utilStatus=q.utilStatus}
  else if(!rep.length)row.circ.why='Нет валидированных кодов';
  else if(!prodDate)row.circ.why='Нет даты производства';
  else if(!inn)row.circ.why='Нет ИНН производителя';
  else if(!(card&&card.tnved))row.circ.why='В карточке нет ТН ВЭД';
  else if(row.util.mode==='skip')row.circ.why='Нет нанесения: '+row.util.why.toLowerCase();
  else row.circ.mode='send';
  if(row.circ.mode==='send'){
    /* ВСД, назначенный отчёту сервером. Сам сервер один ВСД двум отчётам не
       ставит; в выборе — все ВСД на дату, занятые помечены. Убранный вручную —
       как «не найден». */
    var av=null;
    try{var r=await(await fetch('/api/val-sessions/'+encodeURIComponent(String(s.id))+'/vsd')).json();av=r&&r.vsd}catch(e){av=null}
    row.vsdRows=av&&(av.found||av.choose)?(av.options||[av]):[];
    row.vsdRemoved=!!(av&&av.removed);
    if(av&&av.choose){
      /* ВСД сам не встал (на дату несколько или единственный уже в другом
         отчёте) — выбрать вручную, без выбора ввод в оборот не отправится. */
      row.vsd='';row.vsdChoose=true;row.vsdManual=false;row.vsdNearest='';
    }else if(row.vsdRows.length){
      /* По умолчанию — назначенный отчёту (выбранный вручную или ближайший свободный) */
      var pref=row.vsdRows.find(function(v){return v.uuid===av.uuid});
      row.vsd=(pref||row.vsdRows[0]).uuid||'';row.vsdManual=!!av.manual;row.vsdNearest=row.vsdManual?'':(av.uuid||'');
    }else{
      /* Не найден — как в разделе «Ввод в оборот»: документ уйдёт без ВСД,
         номер можно вписать вручную. */
      row.needVsd=true;
    }
  }
  return row;
}

function _vbShow(){
  var m=$('valBatchModal');if(m.parentNode!==document.body)document.body.appendChild(m);
  m.classList.add('open');
}
/* pre — готовый список отчётов (запрос с ТСД), иначе — отмеченные в списке */
async function valBatchOpen(pre){
  if(!_vbIsAdmin())return;
  /* отправка ещё идёт или её не досмотрели — открыть то же окно */
  if(_vbKeep&&_vbRows.length){_vbShow();_vbRender();_vbStartPoll();return}
  if(!Array.isArray(pre))pre=null;
  var ids=pre?pre.map(function(x){return String(x.id)}):Object.keys(_valMergeSel);
  if(!ids.length){toast('Отметьте отчёты','e');return}
  _vbDone=false;_vbRows=[];clearInterval(_vbPollT);
  var m=$('valBatchModal');if(m.parentNode!==document.body)document.body.appendChild(m);
  m.classList.add('open');
  $('vbBody').innerHTML='<div class="vb-load"><span class="vb-spin"></span>Собираю отчёты и подбираю ВСД…</div>';
  $('vbFoot').innerHTML='';$('vbTop').innerHTML='';
  var queue=[];
  try{queue=((await(await fetch('/api/suz/circ-queue?ids='+encodeURIComponent(ids.join(',')))).json()).items)||[]}catch(e){}
  for(var i=0;i<ids.length;i++){
    var s=pre?pre[i]:_valSessById(ids[i]);if(!s)continue;
    try{_vbRows.push(await _vbBuildRow(s,queue))}catch(e){console.log('valBatch:',e)}
  }
  _vbRender();
  _vbStartPoll();
}

/* Запрос с ТСД администратора «отправить в ГИС МТ» (подписи на ТСД нет —
   подписывают здесь): отчёты валидации — в окно отправки, отчёт магазина —
   в «Вывод из оборота». Список запросов — GET /api/tsd-requests. */
async function tsdReqOpen(kind,id){
  if(kind==='shop'){if(id&&typeof coShopUse==='function')coShopUse(id);return}
  if(!_vbIsAdmin())return;
  nav('hist-valrep');
  var r;
  try{r=await(await fetch('/api/tsd-requests?actor='+encodeURIComponent(_currentUser?_currentUser.login:''))).json()}catch(e){toast(''+e.message,'e');return}
  var ids=((r&&r.val)||[]).map(function(x){return String(x.id)});
  if(!ids.length){toast('Запросов с ТСД нет — всё уже отправлено','s');return}
  if(_vbKeep&&_vbRows.length){toast('Сначала дождитесь текущей отправки — окно «В ГИС МТ»','i');valBatchOpen();return}
  var list=[];
  for(var i=0;i<ids.length;i++){
    try{var s=await(await fetch('/api/val-sessions/'+encodeURIComponent(ids[i]))).json();if(s&&s.id)list.push(s)}catch(e){}
  }
  if(!list.length){toast('Отчёты из запроса не найдены','e');return}
  valBatchOpen(list);
}

function valBatchClose(){
  $('valBatchModal').classList.remove('open');
  if(_vbBusy||(_vbDone&&_vbActive())){
    /* отправка продолжается без окна; кнопка показывает ход и открывает его снова */
    _vbKeep=true;
    if(_vbBusy)toast('Отправка продолжается — ход виден на кнопке «В ГИС МТ»','i');
  }else{
    _vbKeep=false;_vbRows=[];_vbDone=false;
    clearInterval(_vbPollT);_vbPollT=null;
  }
  valBatchBtnUpd();
  lValSessions();
}

function _vbRow(id){return _vbRows.find(function(r){return r.id===id})}
function _vbToggle(id,k){
  var r=_vbRow(id);if(!r||_vbBusy||_vbDone)return;
  r[k].on=!r[k].on;
  /* Без нового нанесения ввод в оборот возможен, только если нанесение уже есть */
  if(k==='util'&&!r.util.on&&r.util.mode==='send'&&r.circ.mode==='send')r.circ.on=false;
  if(k==='circ'&&r.circ.on&&r.util.mode==='send')r.util.on=true;
  if(open)_vbRender();else valBatchBtnUpd();
}
/* Выбор ВСД в окне запоминается в отчёте валидации */
function _vbPickVsd(id,v){
  var r=_vbRow(id);if(!r)return;
  r.vsd=v;r.vsdManual=!!v&&v!==r.vsdNearest;
  fetch('/api/val-sessions/'+encodeURIComponent(id)+'/vsd',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({uuid:r.vsdManual?v:'',actor:(_currentUser?_currentUser.login:'')})}).catch(function(){});
  if(open)_vbRender();else valBatchBtnUpd();
}
var _VB_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function _vbVsdInput(id,el){
  var r=_vbRow(id);if(!r)return;
  var v=String(el.value||'').trim();
  var ok=_VB_UUID.test(v);
  el.classList.toggle('is-bad',!!v&&!ok);
  var was=!!r.vsd;
  r.vsd=ok?v:'';
  if(ok!==was){_vbRender();var f=document.querySelector('.vb-vsdin[data-id="'+id+'"]');if(f){f.focus();f.setSelectionRange(f.value.length,f.value.length)}}
}
/* Ввод в оборот ждёт только ВСД: всё остальное готово, но номер не выбран */
function _vbVsdBlocked(r){return r.circ.mode==='send'&&r.circ.on&&!r.circ.st&&(r.needVsd||r.vsdChoose)&&!r.vsd}
function _vbWill(r,k){return r[k].mode==='send'&&r[k].on&&!r[k].st&&(k!=='circ'||!(r.needVsd||r.vsdChoose)||!!r.vsd)}

/* ── Отрисовка ── */
var _VB_NODE={
  /* состояние: [тон, иконка, подпись] */
  plan:['plan','ic-upload','Будет отправлен'],off:['off','ic-close','Не отправлять'],skip:['skip','ic-close',''],
  signing:['busy','spin','Подпись и отправка…'],sent:['ok','ic-check','Отправлен'],confirmed:['ok','ic-check','Нанесён'],
  err:['bad','ic-close','Ошибка'],
  idle:['idle','ic-clock','Ждёт отправки'],waiting:['wait','spin','ГИС МТ проверяет…'],rejected:['bad','ic-close','Отклонён'],
  queued:['wait','ic-clock','Ждёт «Нанесён»'],circSent:['ok','ic-check','Отправлен'],inCirc:['ok','ic-check','В обороте']
};
function _vbNode(step,title,state,sub,toggle){
  var n=_VB_NODE[state]||_VB_NODE.idle;
  var ic=n[1]==='spin'?'<span class="vb-spin"></span>':'<i class="ic '+n[1]+'"></i>';
  return '<div class="vb-node is-'+n[0]+'"'+(toggle?' role="button" tabindex="0" onclick="'+toggle+'" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();'+toggle+'}"':'')+'>'
    +'<span class="vb-dot">'+ic+'</span>'
    +'<span class="vb-nt"><span class="vb-nk">'+title+'</span><b>'+esc(sub||n[2])+'</b></span>'

  +'</div>';
}
function _vbUtilState(r){
  if(r.util.st==='signing')return 'signing';
  if(r.util.st==='err')return 'err';
  if(r.util.mode==='done'||r.util.st==='sent'){return 'sent'}
  if(r.util.mode==='skip')return 'skip';
  return r.util.on?'plan':'off';
}
function _vbConfirmState(r){
  if(!r.utilId)return r.util.mode==='skip'?'skip':'idle';
  var ph=_vbUtilPhase(r.utilStatus||'PENDING');
  return ph==='ok'?'confirmed':ph==='bad'?'rejected':'waiting';
}
function _vbCircState(r){
  var st=r.circ.st;
  if(st==='signing')return 'signing';
  if(st==='err')return 'err';
  if(st==='queued')return 'queued';
  if(st==='sent')return 'circSent';
  if(st==='confirmed')return 'inCirc';
  if(r.circ.mode==='skip'||((r.needVsd||r.vsdChoose)&&!r.vsd))return 'skip';
  return r.circ.on?'plan':'off';
}
function _vbVsdLbl(v){
  var num=((v.series||'')+' '+(v.number||'')).trim();
  return (num?('№ '+num+' · '):'')+String(v.uuid||'')+(v.volume?(' · '+String(v.volume).replace('.',',')+' '+(v.unit||'')):'')
    +(v.diff!=null?(' · разница '+String(v.diff).replace('.',',')):'');
}
/* Блок ВСД: заметный; несколько на дату — подсвечен и с выбором; не найден — поле для номера */
function _vbVsdHtml(r){
  if(r.circ.mode!=='send')return '';
  var lock=_vbBusy||!!r.circ.st;
  if(r.needVsd){
    if(lock&&!r.vsd)return '';
    return '<div class="vb-vsd2 is-none"><div class="vb-vsd2-h"><i class="ic ic-doc"></i>ВСД<span class="vb-vsd2-b">не найден на '+esc(_vbFmtD(r.prodDate))+'</span></div>'
      +'<input class="inp vb-vsdin" data-id="'+esc(r.id)+'" placeholder="Вставьте номер ВСД (UUID)" title="Без ВСД ввод в оборот не отправляется" value="'+esc(r.vsd)+'"'+(lock?' disabled':'')
      +' oninput="_vbVsdInput(\''+esc(r.id)+'\',this)"></div>';
  }
  var multi=r.vsdRows.length>1,cur=r.vsdRows.find(function(v){return v.uuid===r.vsd})||(r.vsdChoose?null:r.vsdRows[0]);
  if(!cur&&!r.vsdChoose)return '';
  if(!cur&&lock)return '';
  var badge=multi?('<span class="vb-vsd2-b">'+r.vsdRows.length+' на дату</span>'):'';
  var meta=function(v){
    var num=((v.series||'')+' '+(v.number||'')).trim();
    return [num?('№ '+num):'',v.volume?(String(v.volume).replace('.',',')+' '+(v.unit||'')):''].filter(Boolean).join(' · ');
  };
  var body;
  if(cur&&(!multi||lock))body='<div class="vb-vsd2-v">'+esc(cur.uuid||'')+'</div>'+(meta(cur)?'<div class="vb-vsd2-m">'+esc(meta(cur))+'</div>':'');
  else body='<span class="vb-vsel"><select class="inp vb-sel" onchange="_vbPickVsd(\''+esc(r.id)+'\',this.value)">'
    +(r.vsdChoose?'<option value=""'+(r.vsd?'':' selected')+'>— выберите ВСД —</option>':'')
    +r.vsdRows.map(function(v){var m=meta(v);return '<option value="'+esc(v.uuid||'')+'"'+(v.uuid===r.vsd?' selected':'')+'>'+esc((v.uuid||'')+(m?' · '+m:'')+(v.busy?' · уже в другом отчёте':''))+'</option>'}).join('')
    +'</select><i class="ic ic-down"></i></span>';
  var ch=r.vsdChoose&&!r.vsd;
  if(ch)badge+='<span class="vb-vsd2-b is-ch">свободных нет — выберите вручную</span>';
  return '<div class="vb-vsd2'+(multi?' is-multi':'')+(ch?' is-choose':'')+'"><div class="vb-vsd2-h"><i class="ic ic-doc"></i>ВСД'+badge+'</div>'+body+'</div>';
}
function _vbRowHtml(r){
  var amount=r.kg?(_valKg(r.kg)+' кг'):(r.count+' шт');
  var lock=_vbBusy||_vbDone;
  var uS=_vbUtilState(r),cS=_vbCircState(r),kS=_vbConfirmState(r);
  var uSub=uS==='skip'?r.util.why:(r.util.mode==='done'&&r.util.st==='confirmed')?'Уже нанесён':(r.util.mode==='done'?'Уже отправлен':'');
  if(uS==='skip'&&r.utilId)uSub='';
  var cSub=cS==='skip'?(r.vsdChoose&&!r.vsd&&r.circ.mode==='send'?'Выберите ВСД':r.needVsd&&!r.vsd&&r.circ.mode==='send'?'Нужен ВСД':r.circ.why):'';
  if(cS==='queued'&&r.utilStatus&&_vbUtilPhase(r.utilStatus)==='ok')cSub='Отправляется…';
  var uTog='',cTog='';
  var bad=(r.util.st==='err'||r.circ.st==='err'||kS==='rejected');
  var good=(kS==='confirmed'&&(cS==='circSent'||cS==='inCirc'));
  return '<div class="vb-row'+(bad?' is-bad':good?' is-ok':'')+'">'
    +'<div class="vb-info">'
      +'<div class="vb-name" title="'+esc(r.name)+'">'+esc(r.name)+'</div>'
      +'<div class="vb-meta"><span class="vb-mc is-d'+(r.prodDate?'':' is-no')+'"><i class="ic ic-calendar"></i>'+esc(r.prodDate?_vbFmtD(r.prodDate):'без даты')+'</span>'
        +'<span class="vb-mc is-k"><b>'+r.count+'</b> КМ</span><span class="vb-mc is-w"><b>'+esc(amount.replace(/ (кг|шт)$/,''))+'</b> '+(r.kg?'кг':'шт')+'</span>'
        +(r.gtin?'<span class="vb-mono">GTIN '+esc(r.gtin)+'</span>':'')+'</div>'
      +_vbVsdHtml(r)
      +(r.util.note&&!r.util.st?'<div class="vb-note-s">'+esc(r.util.note)+'</div>':'')
      +(r.err.length?'<div class="vb-err">'+r.err.map(function(t){return '<div class="vb-err-l">'+esc(t)+'</div>'+gmHtml(t,{compact:true})}).join('')+'</div>':'')
    +'</div>'
    +'<div class="vb-pipe">'
      +_vbNode(1,'Нанесение',uS,uSub,uTog)
      +'<span class="vb-link is-'+(_VB_NODE[kS]||_VB_NODE.idle)[0]+'"></span>'
      +_vbNode(2,'Подтверждение',kS,kS==='rejected'?('Отклонён'+(r.utilStatus?' · '+_stRu(r.utilStatus):'')):'')
      +'<span class="vb-link is-'+(_VB_NODE[cS]||_VB_NODE.idle)[0]+'"></span>'
      +_vbNode(3,'Ввод в оборот',cS,cSub,cTog)
    +'</div>'
  +'</div>';
}
function _vbGroup(r){
  var u=_vbUtilState(r),k=_vbConfirmState(r),c=_vbCircState(r);
  if(u==='err'||c==='err'||k==='rejected')return 'fix';
  if(!_vbBusy&&_vbVsdBlocked(r))return 'fix';
  if(u==='signing'||c==='signing'||c==='queued'||k==='waiting')return 'run';
  if(_vbWill(r,'util')||_vbWill(r,'circ'))return 'send';
  if(k==='confirmed'&&(c==='circSent'||c==='inCirc'))return 'done';
  if((u==='sent'||u==='skip')&&(c==='circSent'||c==='inCirc'))return 'done';
  /* не уйдёт ничего: нет даты, ВСД, срока годности… */
  if((u==='skip'&&r.util.why)||(c==='skip'&&r.circ.mode==='send')||(c==='skip'&&r.circ.why))return 'fix';
  return 'skip';
}
function _vbRender(){
  var body=$('vbBody');if(!body)return;
  if(!_vbRows.length){body.innerHTML='<div class="vb-load">Нет отчётов для отправки</div>';$('vbFoot').innerHTML='';$('vbTop').innerHTML='';return}
  var nU=_vbRows.filter(function(r){return _vbWill(r,'util')}).length;
  var nC=_vbRows.filter(function(r){return _vbWill(r,'circ')}).length;
  var nSkip=_vbRows.filter(function(r){return r.util.mode!=='send'&&r.circ.mode!=='send'&&!r.util.st&&!r.circ.st}).length;
  /* Прогресс: по каждому отчёту — дошёл ли до «ввод в оборот отправлен» */
  var track=_vbRows.filter(function(r){return r.circ.mode==='send'||r.circ.st||r.util.mode==='send'});
  var fin=track.filter(function(r){var c=_vbCircState(r);return c==='circSent'||c==='inCirc'||(r.circ.mode!=='send'&&!r.circ.st&&_vbConfirmState(r)==='confirmed')}).length;
  var failed=_vbRows.filter(function(r){return r.util.st==='err'||r.circ.st==='err'||_vbConfirmState(r)==='rejected'}).length;
  var pct=track.length?Math.round(fin/track.length*100):0;
  var top='<div class="vb-hint"><i class="ic ic-tag"></i><b>Нанесение</b><i class="ic ic-right"></i>'
      +'<i class="ic ic-check"></i><b>ГИС МТ подтверждает</b><i class="ic ic-right"></i>'
      +'<i class="ic ic-cycle"></i><b>Ввод в оборот</b>'
      +'<span>ввод в оборот уходит только после подтверждения нанесения — сервер дождётся его сам</span></div>';
  var stat=function(cls,ic,n,t){return '<div class="vb-stat '+cls+'"><span class="vb-stat-ic"><i class="ic '+ic+'"></i></span><span class="vb-stat-t"><b>'+n+'</b><span>'+t+'</span></span></div>'};
  if(_vbDone||_vbBusy){
    /* ход отправки — плитками, без полосы прогресса */
    var work=track.length-fin-failed;if(work<0)work=0;
    top+='<div class="vb-stats is-run">'
      +stat('is-ok','ic-check',fin,'готово из '+track.length)
      +(work?'<div class="vb-stat is-w"><span class="vb-stat-ic"><span class="vb-spin"></span></span><span class="vb-stat-t"><b>'+work+'</b><span>'+(_vbBusy?'подписание и отправка':'ГИС МТ проверяет')+'</span></span></div>':'')
      +(failed?stat('is-bad','ic-x-circle',failed,'с ошибкой'):'')
      +'</div>';
  }else{
    top+='<div class="vb-stats">'
      +stat('is-all','ic-clipboard',_vbRows.length,'отчётов')
      +stat('is-u','ic-tag',nU,'нанесение')
      +stat('is-c','ic-cycle',nC,'ввод в оборот')
      +(nSkip?stat('is-s','ic-send-off',nSkip,'пропущено'):'')
      +'</div>';
  }
  $('vbTop').innerHTML=top;
  /* Карточки — группами: что уйдёт / что в работе / где нужна правка / готово */
  /* «Требуют внимания» — первыми: там выбирают ВСД, без него ввод в оборот не уйдёт */
  var groups=[['fix','ic-x-circle','Требуют внимания'],['send','ic-upload','Будут отправлены'],['run','ic-clock','В обработке'],['done','ic-check','Уже готовы'],['skip','ic-minus','Без изменений']];
  var by={};_vbRows.forEach(function(r){var g=_vbGroup(r);(by[g]=by[g]||[]).push(r)});
  body.innerHTML=groups.filter(function(g){return by[g[0]]}).map(function(g){
    return '<section class="vb-grp is-'+g[0]+'"><div class="vb-grp-h"><span class="vb-grp-ic"><i class="ic '+g[1]+'"></i></span>'
      +'<b>'+g[2]+'</b><span class="vb-grp-n">'+by[g[0]].length+'</span></div>'
      +by[g[0]].map(_vbRowHtml).join('')+'</section>';
  }).join('');
  var foot='';
  var queued=_vbRows.filter(function(r){return _vbCircState(r)==='queued'}).length;
  if(_vbDone){
    foot='<div class="vb-note">'+(queued
      ?'<i class="ic ic-clock"></i><span>Ввод в оборот ждёт подтверждения нанесения: <b>'+queued+'</b>. Сервер отправит его сам — окно можно закрыть: кнопка «В ГИС МТ» покажет ход и откроет его снова.</span>'
      :_vbActive()?'<i class="ic ic-clock"></i><span>ГИС МТ проверяет отчёты о нанесении — окно можно закрыть: кнопка «В ГИС МТ» покажет ход и откроет его снова.</span>'
      :'<i class="ic ic-check"></i><span>Готово.</span>')+'</div>'
      +'<button type="button" class="btn btn-g" onclick="valBatchClose()">Закрыть</button>'
      +(nU+nC?'<button type="button" class="btn btn-s" onclick="valBatchSend()"><i class="ic ic-upload"></i> Подписать и отправить ('+(nU+nC)+')</button>':'');
  }else{
    foot='<div class="vb-note"><i class="ic ic-key"></i><span>Подпись спросит сертификат и ПИН только один раз — остальные документы подпишутся автоматически.</span></div>'
      +'<button type="button" class="btn btn-g" onclick="valBatchClose()">'+(_vbBusy?'Свернуть':'Отмена')+'</button>'
      +'<button type="button" class="btn btn-s" onclick="valBatchSend()"'+((_vbBusy||!(nU+nC))?' disabled':'')+'><i class="ic ic-upload"></i> Подписать и отправить ('+(nU+nC)+')</button>';
  }
  $('vbFoot').innerHTML=foot;
  valBatchBtnUpd();
}

/* ── Отправка ── */
async function _vbPost(certIdx,url,payload){
  for(var attempt=0;attempt<2;attempt++){
    var r=await(await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})).json();
    if(r.ok)return r;
    if(_isTokenExpiredError(r.error||'')&&attempt===0&&await _autoReauth(certIdx))continue;
    return r;
  }
  return {ok:false,error:'Не удалось отправить'};
}
function _vbMark(id,field,idField,idValue){
  fetch('/api/val-sessions/'+encodeURIComponent(id)+'/sent',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({field:field,idField:idField,idValue:idValue||''})}).catch(function(){});
}
async function _vbSendUtil(r,certIdx){
  var s=r.s;
  var sntins=(s.report||[]).filter(function(x){return x.scanned}).map(function(x){
    var base=_valNormalizeScan(x.scanned||'');
    if(!/3103\d{6}/.test(base)&&x.weight)base+='\x1d3103'+String(x.weight).padStart(6,'0');
    return base;
  }).filter(function(c){return c.length>10});
  var attributes={productionDate:r.prodDate};
  attributes[MK_RULES.expDateAttr[r.pg]||MK_RULES.expDateAttrDefault]=r.expDate;
  /* Номер партии — MK_RULES.batchGroups; передаётся, если выбран в отчёте валидации */
  if(MK_RULES.batchGroups.indexOf(r.pg)>=0&&s.partyNumber)attributes.batchNumber=s.partyNumber;
  var bodyStr=JSON.stringify({productGroup:r.pg,sntins:sntins,attributes:attributes});
  var sig=await _doSign(certIdx,_utf8ToB64(bodyStr),1,1,true);
  var res=await _vbPost(certIdx,'/api/suz/report/utilisation-direct',{reportBodyStr:bodyStr,signature:sig,
    dl_id:s.dlId||'',task_id:s.task_id||'',val_session_id:r.id,
    user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:'')});
  if(res.ok){r.utilId=res.reportId||'';r.utilStatus='PENDING';_vbMark(r.id,'sentToReport','valReportId',r.utilId)}
  return res;
}
function _vbCircDoc(r){
  var s=r.s,card=r.card||{};
  var codes=(s.report||[]).filter(function(x){return x.scanned})
    .map(function(x){return (x.code||'').replace(/3103\d{6}$/,'').trim()}).filter(function(c){return c.length>10});
  var pd=_vbFmtD(r.prodDate);
  var products=codes.map(function(c){
    var p={uit_code:_stripCryptoTail(c),tnved_code:card.tnved||'',production_date:pd};
    if(r.vsd)p.vsd_number=r.vsd;
    if(card.declaration)p.certificate_document_data=[{certificate_type:'CONFORMITY_DECLARATION',
      certificate_number:card.declaration,certificate_date:card.declarationDate?_vbFmtD(card.declarationDate):pd}];
    return p;
  });
  return _utf8ToB64(JSON.stringify({participant_inn:r.inn,owner_inn:r.inn,producer_inn:r.inn,production_date:pd,
    production_type:'OWN_PRODUCTION',products:products}));
}
/* Нанесение подтверждено (SUCCESS) — отправляем сразу; иначе — в очередь
   сервера, он отправит ТОЛЬКО после подтверждения. */
async function _vbSendCirc(r,certIdx){
  var docB64=_vbCircDoc(r);
  var sig=await _doSign(certIdx,docB64,1,1,true);
  var circ={productDocument:docB64,signature:sig,productGroup:r.pg,dl_id:r.s.dlId||'',task_id:r.s.task_id||'',
    totalWeightKg:+r.kg.toFixed(3),val_session_id:r.id,
    user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:'')};
  if(r.utilStatus===_VB_UTIL_OK){
    var res=await _vbPost(certIdx,'/api/suz/report/circulation',circ);
    if(res.ok)_vbMark(r.id,'sentToCirc','valCircId',res.docId||'');
    return {ok:res.ok,error:res.error,direct:true};
  }
  if(!r.utilId)return {ok:false,error:'Нет номера отчёта о нанесении'};
  var q=await(await fetch('/api/suz/circ-queue',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({utilId:r.utilId,circ:circ,valSessionId:r.id,name:r.name})})).json();
  return {ok:q.ok,error:q.error,queued:true,item:q.item};
}

function valBatchSend(){return _sendOnce('valBatchSend',_vbSendImpl)}
async function _vbSendImpl(){
  var todo=_vbRows.filter(function(r){return _vbWill(r,'util')||_vbWill(r,'circ')});
  if(!todo.length)return;
  var noVsd=_vbRows.filter(_vbVsdBlocked);
  if(noVsd.length&&!await confirmDialog('Выберите ВСД в карточке (подсвечена «Выберите ВСД») — или отправьте остальное сейчас, а ВСД выберите позже в этом же окне.',
    {title:'Ввод в оборот не уйдёт у '+noVsd.length+' '+_vrPl(noVsd.length,'отчёта','отчётов','отчётов')+': не выбран ВСД',
     okText:'Отправить остальное',okClass:'btn-s',cancelText:'Выбрать ВСД',icon:'ic-doc'}))return;
  /* Сертификат — один раз; первая подпись спросит ПИН, остальные — без вопросов */
  var certIdx=await _selectCert();if(certIdx<0)return;
  _vbBusy=true;_vbRender();
  _signSessionStart(certIdx);
  try{
    await _ensureFreshTokens(certIdx);
    /* Шаг 1 — нанесение по всем отчётам */
    for(var i=0;i<todo.length;i++){
      var r=todo[i];
      if(!_vbWill(r,'util'))continue;
      r.util.st='signing';_vbRender();
      try{
        var res=await _vbSendUtil(r,certIdx);
        if(res.ok)r.util.st='sent';
        else{r.util.st='err';r.err.push('Нанесение: '+(res.error||'не принято'))}
      }catch(e){r.util.st='err';r.err.push('Нанесение: '+(e.message||e))}
      if(r.util.st==='err'&&_vbWill(r,'circ')){r.circ.mode='skip';r.circ.why='Нанесение не отправлено'}
      _vbRender();
    }
    /* Шаг 3 — ввод в оборот: подпись сейчас, отправка после «Нанесён» */
    for(var j=0;j<todo.length;j++){
      var c=todo[j];
      if(!_vbWill(c,'circ'))continue;
      c.circ.st='signing';_vbRender();
      try{
        var rc=await _vbSendCirc(c,certIdx);
        if(rc.ok){c.circ.st=rc.queued?'queued':'sent';if(rc.item)c.q=rc.item}
        else{c.circ.st='err';c.err.push('Ввод в оборот: '+(rc.error||'не принят'))}
      }catch(e){c.circ.st='err';c.err.push('Ввод в оборот: '+(e.message||e))}
      _vbRender();
    }
  }finally{
    _signSessionEnd();
    _vbBusy=false;_vbDone=true;_vbRender();
  }
  var errs=_vbRows.filter(function(r){return r.util.st==='err'||r.circ.st==='err'}).length;
  toast(errs?('Есть ошибки: '+errs):'Документы подписаны и отправлены',errs?'e':'s');
  _vbStartPoll();
}

/* Пока окно открыто — живые статусы: подтверждение нанесения и очередь. */
function _vbNeedPoll(r){
  if(!r.utilId)return false;
  var ph=_vbUtilPhase(r.utilStatus||'PENDING');
  return ph==='wait'||_vbCircState(r)==='queued';
}
function _vbStartPoll(){
  clearInterval(_vbPollT);
  if(!_vbRows.some(_vbNeedPoll))return;
  _vbPollT=setInterval(_vbPoll,10000);
  setTimeout(_vbPoll,3000);
}
async function _vbPoll(){
  var open=$('valBatchModal').classList.contains('open');
  if(!open&&!_vbKeep){clearInterval(_vbPollT);return}
  if(_vbBusy)return;
  var rows=_vbRows.filter(_vbNeedPoll);
  if(!rows.length){clearInterval(_vbPollT);valBatchBtnUpd();
    if(!open&&_vbKeep&&typeof lValSessions==='function')lValSessions();return}
  var queued=rows.filter(function(r){return _vbCircState(r)==='queued'});
  var items=[];
  if(queued.length){
    /* Не только читаем очередь, но и просим сервер проверить нанесение и
       отправить ввод в оборот сейчас (а не ждать фонового прохода). */
    try{items=((await(await fetch('/api/suz/circ-queue/run',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ids:queued.map(function(r){return r.id})})})).json()).items)||[]}catch(e){}
  }
  for(var i=0;i<rows.length;i++){
    var r=rows[i];
    var q=items.filter(function(x){return x.valSessionId===r.id}).pop();
    if(q&&_vbCircState(r)==='queued'){
      /* Статус нанесения в очереди спрашивает сервер — не дублируем запрос */
      if(q.utilStatus)r.utilStatus=q.utilStatus;
      if(q.state==='sent'){r.circ.st='sent';r.utilStatus=_VB_UTIL_OK}
      else if(q.state==='error'||q.state==='cancelled'){r.circ.st='err';r.err.push('Ввод в оборот: '+(q.error||'не отправлен'))}
      continue;
    }
    try{
      var st=await(await fetch('/api/suz/report/'+encodeURIComponent(r.utilId)+'/status')).json();
      if(st&&st.ok&&st.status)r.utilStatus=st.status;
    }catch(e){}
  }
  if(open)_vbRender();else valBatchBtnUpd();
}
