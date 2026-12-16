/* ══ DOWNLOAD + DOWNLOADS HISTORY (выгрузка с весов + история выгрузок) ══
   Не ES-module: функции глобальные. */
/* ══ DOWNLOAD ══ */
/* Сброс устройства, лога и прогресса при входе в раздел */
function dlPop(){
  $('dlDev').value='';
  sProg('dlBar','dlPT','dlPP',0,'Ожидание...');
  $('dlLog').innerHTML='<span class="l-i">— Ожидание —</span>';
  $('dlRes').textContent='—';
  dlId=null;
}
async function dlStart(){const did=$('dlDev').value,ft=$('dlFT').value;if(!did){toast('Устройство!','e');return}
  try{var st=await(await fetch(`/api/devices/${did}/status`)).json();if(st.busy){toast('Весы заняты другим пользователем, попробуйте позже','e');return}}catch{}
  clr('dlLog');sProg('dlBar','dlPT','dlPP',0,'...');$('dlRes').textContent='...';dlId=null;wsM='dl';
await fetch(`/api/devices/${did}/download`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({file_type:+ft,session_id:sid,user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:''),task_id:_activeTaskId||''})})}
/* ══ DOWNLOADS HISTORY ══ */
var dlHist=[],_dlReport=[],_dlId='',_rFileCodes=[],_rValCodes=[],_ccFileCodes=[],_activeTaskId='';
/* GTIN текущего отчёта о нанесении — для автоподсчёта срока годности (report.js) */
var _rCurrentGtin='';
async function lDlHist(){
  var _sk=$('dlHistTB3');if(_sk&&!_sk.querySelector('.hc-tr')&&!(dlHist&&dlHist.length))_sk.innerHTML='<tr class="tbl-empty"><td colspan="9">Загрузка...</td></tr>';
  try{
    var url='/api/downloads';
    if(_currentUser&&_currentUser.role==='operator'){url+='?user_id='+_currentUser.id;}
    dlHist=await(await fetch(url)).json();rDlHist();
  }catch{}
  return dlHist;
}
var _dlPageState={dlHistTB3:{page:1}};
function dlGoPage(tbId,p){_dlPageState[tbId].page=p;_renderDlTo(tbId)}
function rDlHist(){_renderDlTo('dlHistTB3')}
function _renderDlTo(tbId){const tb=$(tbId);if(!tb)return;const isAdmin=_currentUser&&_currentUser.role==='admin';let _dh=dlHist.filter(d=>(d.fileType||0)>0);
/* Оператору — только сегодняшние выгрузки; админу — фильтр по дате производства */
if(!isAdmin){
  const today=new Date().toISOString().substring(0,10);
  _dh=_dh.filter(d=>(d.createdAt||'').substring(0,10)===today);
}else{
  const pdFilter=$('dlProdDateFilter')?.value||'';
  if(pdFilter)_dh=_dh.filter(d=>d.productionDate===pdFilter);
}
const q=($('dlHistSearch')?.value||'').toLowerCase().trim();const _dhDateFiltered=_dh.length;if(q)_dh=_dh.filter(d=>((d.name||'')+' '+(d.gtin||'')+' '+(d.device||'')+' '+(d.user_login||'')).toLowerCase().includes(q));
if(tbId==='dlHistTB3'){
  if(isAdmin&&(_dh.length||lfVal('dl'))){
    var _lfC=lfCount(_dh,function(d){return d.processed?'yes':'no'});
    lfBar('dlLfb','dl',{all:{id:'dlSelAll',onchange:"hToggle('dl',this.checked)"},segs:[['','Все',_lfC['']],['no','Не обработаны',_lfC.no,'bad'],['yes','Обработаны',_lfC.yes,'ok']],go:"dlGoPage('dlHistTB3',1)"});
    if(lfVal('dl'))_dh=_dh.filter(function(d){return (d.processed?'yes':'no')===lfVal('dl')});
  }else lfBar('dlLfb','dl',null);
}const pgState=_dlPageState[tbId];const pgContainerId=tbId+'Pagination';if(!_dh.length){const _pdActive=isAdmin&&$('dlProdDateFilter')?.value;tb.innerHTML='<tr class="tbl-empty"><td colspan="9" style="text-align:center;padding:14px;color:var(--text-dim)">'+(_dhDateFiltered?'Ничего не найдено':(_pdActive?'Нет выгрузок с такой датой производства':(isAdmin?'Нет выгрузок':'Сегодня выгрузок ещё не было')))+'</td></tr>';var pgEl=$(pgContainerId);if(pgEl)pgEl.innerHTML='';return}
var pg=_paginate(_dh,pgState);
/* Пометка «обработана» и подсветка строки — только для админа (внутренний учёт) */
hcTable(tb);
var _keep=_hcKeepSel(tb,'dlSelAll');
tb.innerHTML=pg.slice.map(function(d){
  /* Отметка «обработана» — плиткой-кнопкой, как статусы в отчётах; кто и когда отметил — в подписи */
  var procAt=d.processed&&d.processedAt?_fmtDMY((d.processedAt||'').substring(0,10)).substring(0,5)+' '+(d.processedAt||'').substring(11,16):'';
  var procSt=isAdmin?[{label:'',cls:d.processed?'ok':'bad',ic:d.processed?'ic-check':'ic-circle-dash',
    txt:d.processed?esc('Обработано'+(d.processedBy?' · '+d.processedBy:'')+(procAt?', '+procAt:'')):'Не обработано',
    tip:d.processed?'Снять отметку «Обработано»':'Отметить выгрузку обработанной',
    go:d.processed?'':'Отметить',
    onclick:"dlToggleProcessed('"+d.id+"',"+(!d.processed)+")",
    who:d.user_login||'—',whoLabel:'Выгрузил'}]:[];
  return hcRow({state:isAdmin?(d.processed?'ok':'bad'):'none',onclick:"dlDetail('"+d.id+"')",
    chk:isAdmin?'<input type="checkbox" class="hChk-dl" data-id="'+d.id+'" onchange="hChkUpd(\'dl\')">':'',
    title:esc(d.name||'—'),titleText:d.name||'',
    tags:[(d.productionDate?'<span class="hc-tag hc-tag-prod"><i class="ic ic-calendar"></i>Дата производства: '+esc(_fmtDMY(d.productionDate))+'</span>'
            :((d.fileType||0)>0?'<button type="button" class="hc-tag hc-tag-noprod" onclick="event.stopPropagation();dlSetProdDate(\''+d.id+'\')" title="Указать дату производства"><i class="ic ic-calendar"></i>Дата производства не указана — указать</button>':'')),
          (d.mergedCount?'<span class="hc-tag hc-tag-merge"><i class="ic ic-merge"></i>Объединено: '+d.mergedCount+'</span>':'')],
    sub:['<span><i class="ic ic-clock"></i>'+esc(hcDate(d.createdAt))+'</span>',
         (isAdmin&&d.device?'<span><i class="ic ic-scale"></i>'+esc(d.device)+'</span>':''),
         (d.gtin?'<span class="hc-mono">GTIN '+esc(d.gtin)+'</span>':'')],
    mets:[{v:d.count,k:'КМ',c:'ok'},{v:(d.totalWeight/1000).toFixed(3),k:'кг',c:'kg'}],
    status:procSt,
    acts:isAdmin?'<button type="button" class="hc-ib is-del" onclick="dlHistDel(\''+d.id+'\')" title="Удалить" aria-label="Удалить"><i class="ic ic-trash"></i></button>':''});
}).join('');
_keep();
_renderPagination(pgContainerId,pgState,pg.totalPages,`dlGoPage.bind(null,'${tbId}')`);
/* После перерисовки галочки сброшены — кнопки «Удалить»/«Объединить» тоже. */
hChkUpd('dl');
}
/* Пометка выгрузки обработанной — только подсветка строки, ни на что не влияет */
async function dlToggleProcessed(id,val){
  /* Подтверждение — от случайного касания на сенсорном экране */
  var ok=await confirmDialog(
    val?'Отметить выгрузку как обработанную?':'Снять пометку "обработана" с этой выгрузки?',
    {okText:val?'Отметить':'Снять пометку',okClass:val?'btn-s':'btn-d'}
  );
  if(!ok)return;
  try{
    var r=await(await fetch(`/api/downloads/${id}/processed`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({processed:val,processedBy:(_currentUser?_currentUser.login:'')})})).json();
    const d=dlHist.find(x=>x.id===id);
    if(d){d.processed=val;d.processedBy=r.processedBy||'';d.processedAt=r.processedAt||''}
    toast(val?'Отмечено как обработанное':'Пометка снята','s');
    _renderDlTo('dlHistTB3');
  }catch(e){toast('Не удалось сохранить статус','e')}
}
/* ГГГГ-ММ-ДД → ДД.ММ.ГГГГ */
function _fmtDMY(iso){const p=String(iso||'').split('-');return p.length===3?p[2]+'.'+p[1]+'.'+p[0]:(iso||'')}
async function dlHistDel(id){if(!await confirmDialog('Удалить выгрузку?'))return;await fetch(`/api/downloads/${id}`,{method:'DELETE'});await lDlHist();if(_dlId===id){_dlId='';_dlReport=[];dlRepRender();dlReportClose()}}
/* Окно отчёта — ровно по рабочей области раздела (как отчёт валидации),
   а не на 92% экрана поверх бокового меню. На телефоне — как все окна. */
var _dlRepRO=null;
function _dlRepFit(){
  var ov=$('dlReportModal'),m=ov&&ov.querySelector('.modal');if(!m)return;
  var sec=document.querySelector('.section.active');
  if(!ov.classList.contains('open')||!sec||window.innerWidth<=760){
    ov.style.paddingLeft=ov.style.paddingRight='';m.style.width=m.style.maxWidth='';return}
  var r=sec.getBoundingClientRect();
  ov.style.paddingLeft=Math.max(16,Math.round(r.left))+'px';
  ov.style.paddingRight=Math.max(16,Math.round(window.innerWidth-r.right))+'px';
  m.style.width='100%';m.style.maxWidth='none';
}
/* Меню свернули/развернули при открытом окне — подстроиться под раздел */
function _dlRepWatch(){
  if(!window.ResizeObserver)return;
  if(!_dlRepRO)_dlRepRO=new ResizeObserver(_dlRepFit);
  _dlRepRO.disconnect();var sec=document.querySelector('.section.active');if(sec)_dlRepRO.observe(sec);
}
window.addEventListener('resize',_dlRepFit);
async function dlDetail(id){
  _dlId=id;
  try{
    const resp=await fetch(`/api/downloads/${id}`);
    if(!resp.ok){toast('Не удалось загрузить отчёт (HTTP '+resp.status+')','e');return}
    const r=await resp.json();
    _dlReport=r.records||[];
    $('dlRepDev')&&($('dlRepDev').textContent=r.device||'');
    $('dlRepProdDate')&&($('dlRepProdDate').value=r.productionDate||'');
    dlRepRender();
    $('dlReportModal').classList.add('open');
    _dlRepFit();_dlRepWatch();
  }catch(e){
    toast('Не удалось загрузить отчёт: '+e.message,'e');
  }
}
/* Правка даты производства в отчёте по выгрузке: сохраняем и обновляем список */
async function dlRepProdDateChanged(val){
  if(!_dlId)return;
  try{
    await fetch(`/api/downloads/${_dlId}/production-date`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({productionDate:val})});
    const d=dlHist.find(x=>x.id===_dlId);
    if(d)d.productionDate=val;
    toast(val?'Дата производства сохранена':'Дата производства очищена','s');
    _renderDlTo('dlHistTB3');
  }catch(e){
    toast('Не удалось сохранить дату производства','e');
  }
}
function dlReportClose(){$('dlReportModal').classList.remove('open');if(_dlRepRO)_dlRepRO.disconnect()}
function dlRepRender(){
  const isAdmin=_currentUser&&_currentUser.role==='admin';
  const q=($('dlRepSearch')?.value||'').substring(0,24).toLowerCase();let total=0;
  const f=_dlReport.map((r,i)=>({...r,_i:i})).filter(r=>!q||(r.code||'').substring(0,24).toLowerCase().includes(q));
  $('dlRepTB').innerHTML=f.map((r,vi)=>{const w=+(r.weight||0);total+=w;
    const isNew=!r.code;
    const _dlId2='dl_'+r._i;const nmCell=isNew?`<input class="inp" style="font-size:11.5px;padding:3px" list="${_dlId2}" data-idx="${r._i}" onchange="dlRepSetProductByInput(this)" placeholder="Поиск товара..."><datalist id="${_dlId2}">${cat.map(c=>'<option value="'+esc(c.gtin)+' — '+esc(c.name||'')+'">').join('')}</datalist>`:`<span style="font-size:11.5px">${esc(r.name||'—')}</span>`;
    const codeCell=isNew?`<input class="inp" style="font-family:var(--mono);font-size:11px;padding:3px;width:100%" data-idx="${r._i}" onchange="dlRepSetCode(this)" placeholder="Вставьте КМ">`:`<span style="font-family:var(--mono);font-size:11px;word-break:break-all">${_codeHtml(r.code)}</span>`;
    /* Массу правит только админ: она входит в код КМ (AI 3103) */
    const wCell=isAdmin?`<input class="inp" style="width:78px;text-align:center;padding:2px;font-weight:600;color:var(--green)" value="${(w/1000).toFixed(3)}" data-idx="${r._i}" onchange="dlRepUpd(this)">`:`<span style="font-weight:600;color:var(--green)">${(w/1000).toFixed(3)}</span>`;
    return`<tr><td class="tc tm" style="color:var(--text-dim)">${vi+1}</td><td style="min-width:180px">${nmCell}</td><td class="tm" style="color:var(--accent2);font-size:11px">${esc(r.gtin||'—')}</td><td class="tm">${codeCell}</td><td class="tc">${wCell}</td><td class="tc admin-only"><button class="btn btn-d btn-sm" onclick="dlRepDel(${r._i})"><i class="ic ic-trash"></i> </button></td></tr>`}).join('');
  $('dlRepTotal').textContent=(total/1000).toFixed(3);$('dlRepCount').textContent=_dlReport.length;
  $('dlRepFiltered').textContent=q?`${f.length}/${_dlReport.length}`:'';
}
function dlRepSetProductByInput(inp){var i=+inp.dataset.idx;var g=inp.value.replace(/\s.*/,'').trim();var card=cat.find(function(c){return c.gtin===g});if(card){_dlReport[i].gtin=card.gtin;_dlReport[i].name=card.name||'';_dlReport[i].tnved=card.tnved||'';_dlReport[i].declaration=card.declaration||'';dlRepRender();dlRepSave(true)}}
function dlRepSetCode(inp){const i=+inp.dataset.idx;let code=inp.value.trim().replace(/;$/,'');
  _dlReport[i].code=code;_dlReport[i].codeFull=code;_dlReport[i].codeCSV=code;
  const gm=code.match(/^01(\d{14})/);if(gm){const gtin=gm[1];_dlReport[i].gtin=gtin;
    const card=cat.find(c=>c.gtin===gtin);if(card){_dlReport[i].name=card.name||'';_dlReport[i].tnved=card.tnved||'';_dlReport[i].declaration=card.declaration||''}}
  dlRepSave(true);
}
function dlRepUpd(el){
  /* Ввод в кг, хранение в граммах — AI 3103 это граммы шестью цифрами */
  var idx=+el.dataset.idx;
  var kg=parseFloat(String(el.value).replace(',','.'))||0;
  var w=Math.max(0,Math.round(kg*1000));
  _dlReport[idx].weight=w;
  var code=_dlReport[idx].code||'';
  if(w>0){var ws=String(w).padStart(6,'0');_dlReport[idx].codeFull=code+'\x1d3103'+ws;_dlReport[idx].codeCSV=code+'3103'+ws}
  dlRepRender();dlRepSave(true)}
function dlRepDel(idx){_dlReport.splice(idx,1);dlRepRender();dlRepSave(true)}
async function dlRepSave(silent){if(!_dlId){if(!silent)toast('Нет выгрузки','e');return}
  /* silent — автосохранение без тоста об успехе; ошибку показываем всегда */
  try{const r=await(await fetch(`/api/downloads/${_dlId}/records`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({records:_dlReport})})).json();
  if(r.ok){if(!silent)toast('Сохранено','s');await lDlHist()}else toast(''+r.error,'e')}catch(e){toast(''+e.message,'e')}}
function dlRepCsv(){if(!_dlId)return;window.open(`/api/report/${_dlId}/csv`,'_blank')}
/* Переходы из модалки выгрузки в «Нанесение» / «Ввод в оборот»: модалку закрываем,
   а rDlChanged/ccDlChanged вызываем явно — программная установка <select> не даёт change. */
function dlToReport(){dlReportClose();nav('report');_secReady.then(()=>{$('rSrc').value='download';rToggle();$('rDl').value=_dlId;_prefillFromCatalog('r');rDlChanged()})}
function dlToCirc(){dlReportClose();nav('circ');_secReady.then(()=>{$('ccSrc').value='download';ccToggle();$('ccDl').value=_dlId;_prefillFromCatalog('cc');ccDlChanged()})}
function _prefillFromCatalog(prefix){
  if(!_dlReport.length)return;
  let gtin=_dlReport[0].gtin||'';
  if(!gtin&&_dlReport[0].code){const gm=_dlReport[0].code.match(/^01(\d{14})/);if(gm)gtin=gm[1]}
  if(!gtin)return;
  const card=cat.find(c=>c.gtin===gtin);if(!card)return;
  const tn=$(prefix+'Tnved');if(tn)tn.value=card.tnved||'';
  const dc=$(prefix+'Decl');if(dc)dc.value=card.declaration||'';
  const dd=$(prefix+'DeclDate');if(dd)dd.value=card.declarationDate||'';
  const pi=$(prefix+'ProdInn');if(pi)pi.value=card.inn||'';
}
async function dlShowReport(downloadId){_dlId=downloadId;nav('hist-dl');await lDlHist();await dlDetail(downloadId)}

/* Печатная форма по отмеченным выгрузкам. Если ничего не отмечено —
   печатаем текущую выборку списка (с учётом поиска и фильтра по дате). */
function dlPrintForm(){
  var ids=Array.from(document.querySelectorAll('.hChk-dl:checked')).map(function(c){return c.dataset.id});
  if(!ids.length){
    var q=(($('dlHistSearch')&&$('dlHistSearch').value)||'').toLowerCase().trim();
    var d=($('dlProdDateFilter')&&$('dlProdDateFilter').value)||'';
    ids=(dlHist||[]).filter(function(x){
      if(d&&String(x.productionDate||'').substring(0,10)!==d)return false;
      if(q&&!((x.name||'')+' '+(x.gtin||'')).toLowerCase().includes(q))return false;
      return true;
    }).map(function(x){return String(x.id)});
  }
  if(!ids.length){toast('Нет выгрузок для печати','e');return}
  window.open('/api/print-form/downloads?ids='+encodeURIComponent(ids.join(',')),'_blank');
}

/* ══ ОБЪЕДИНЕНИЕ ВЫГРУЗОК ══
   Одна номенклатура и одна дата производства. Решает сервер; здесь — только
   чтобы не показывать кнопку, которая заведомо получит отказ. */
function _dlMergeSelIds(){return [...document.querySelectorAll('.hChk-dl:checked')].map(c=>c.dataset.id)}
function _dlMergeBlocker(sel){
  if(sel.length<2)return 'need2';
  if(sel.some(d=>d.processed||d.reportStatus||d.circStatus))return 'Уже обработаны — объединять нельзя';
  const dates={},gtins={};
  sel.forEach(d=>{dates[String(d.productionDate||'').substring(0,10)]=1;gtins[d.gtin||'']=1});
  if(dates[''])return 'Не указана дата производства';
  if(Object.keys(dates).length>1)return 'Разная дата производства';
  if(gtins['']||Object.keys(gtins).length>1)return 'Разная номенклатура';
  return '';
}
function _dlMergeBtnUpd(){
  const btn=$('dlMergeBtn'),cnt=$('dlMergeCnt'),why=$('dlMergeWhy');if(!btn)return;
  const ids=_dlMergeSelIds();
  const sel=dlHist.filter(d=>ids.includes(d.id));
  const isAdmin=!!(_currentUser&&_currentUser.role==='admin');
  const blocker=isAdmin?_dlMergeBlocker(sel):'need2';
  if(cnt)cnt.textContent=sel.length;
  btn.style.display=(isAdmin&&!blocker)?'':'none';
  if(why){
    if(blocker&&blocker!=='need2'){why.innerHTML='<i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>'+esc(blocker);why.style.display=''}
    else{why.textContent='';why.style.display='none'}
  }
}
async function dlMergeSelected(){
  const ids=_dlMergeSelIds();
  if(ids.length<2){toast('Отметьте минимум две выгрузки','e');return}
  if(!await confirmDialog('Объединить '+ids.length+' выгрузки(ок) в одну?',
      'Коды маркировки соберутся в одну выгрузку. Исходные выгрузки будут удалены.'))return;
  await _dlMergeSend(ids,false);
}
/* confirmDups — оператор согласился, что повторяющиеся КМ войдут один раз */
async function _dlMergeSend(ids,confirmDups){
  try{
    const r=await(await fetch('/api/downloads/merge',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ids:ids,actor:(_currentUser?_currentUser.login:''),confirm_duplicates:!!confirmDups})})).json();
    if(r.needConfirm==='duplicates'){
      const list=(r.duplicates||[]).map(function(d){
        const c=String(d.code);
        return '• '+(c.length>40?c.substring(0,40)+'…':c)+'\n    в «'+d.first+'» и «'+d.second+'»';
      }).join('\n');
      const more=(r.duplicateCount>(r.duplicates||[]).length)?'\n…и ещё '+(r.duplicateCount-(r.duplicates||[]).length):'';
      if(!await confirmDialog(
          'Эти коды встречаются в нескольких выгрузках. В объединённой каждый будет учтён ОДИН раз — итого КМ: '
          +r.totalAfterMerge+'.\n\n'+list+more,
          {title:'Найдены одинаковые КМ: '+r.duplicateCount,okText:'Объединить',okClass:'btn-v'}))return;
      await _dlMergeSend(ids,true);
      return;
    }
    if(!r.ok){toast(''+(r.error||'Не удалось объединить'),'e',6000);return}
    if(ids.includes(_dlId)){_dlId='';_dlReport=[];dlRepRender();dlReportClose()}
    await lDlHist();
    const all=document.querySelector('#dlHistTable thead input[type=checkbox]');if(all)all.checked=false;
    hChkUpd('dl');
    toast('Объединено: '+(r.count||0)+' КМ'+(r.duplicateCount?' (повторов отброшено: '+r.duplicateCount+')':''),'s',
          r.duplicateCount?6000:undefined);
  }catch(e){toast(''+(e.message||e),'e')}
}

/* Дата производства не указана (окно пропустили или закрыли вкладку) — указать из списка. */
async function dlSetProdDate(id){
  var d=(typeof dlHist!=='undefined'?dlHist:[]).find(function(x){return x.id===id})||{};
  var pd=await askProdDateModal(id,'',_pdInfo(d));
  if(pd){var x=dlHist.find(function(y){return y.id===id});if(x)x.productionDate=pd}
  lDlHist();
}
