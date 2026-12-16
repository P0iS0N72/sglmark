/* ══ ОБЩИЕ УТИЛИТЫ ИСТОРИИ (util/circ/withdraw/downloads) ══ */
function hToggle(type,v){document.querySelectorAll('.hChk-'+type).forEach(c=>c.checked=v);hChkUpd(type)}
function hChkUpd(type){
  /* Считаем отмеченные в пределах карточки каждой кнопки. */
  var btns=document.querySelectorAll('[id^="'+type+'DelSel"]');
  btns.forEach(function(btn){
    var card=btn.closest('.card');
    var n=card?card.querySelectorAll('.hChk-'+type+':checked').length:0;
    btn.style.display=n?'':'none';
    if(n)btn.innerHTML='<i class="ic ic-trash"></i> Удалить ('+n+')';
  });
  if(type==='dl')_dlMergeBtnUpd();
}
async function hDelSel(type){
  if(type==='dl'){
    const ids=[...document.querySelectorAll('.hChk-dl:checked')].map(c=>c.dataset.id);
    if(!ids.length)return;if(!await confirmDialog('Удалить '+ids.length+' выгрузок?'))return;
    for(const id of ids)await fetch('/api/downloads/'+id,{method:'DELETE'});
    await lDlHist();
    if(ids.includes(_dlId)){_dlId='';_dlReport=[];dlRepRender();dlReportClose()}
    toast('Удалено: '+ids.length,'s')
  }else if(type==='util'||type==='circ'||type==='withdraw'){
    /* Удаляем по одной записи, а не PUT всего списка: иначе документ,
       пришедший после загрузки списка, был бы затёрт. */
    const lists={util:utilHist,circ:circHist,withdraw:withdrawHist};
    const renders={util:rUtilHist,circ:rCircHist,withdraw:rWithdrawHist};
    const reloads={util:lUtilHist,circ:lCircHist,withdraw:lWithdrawHist};
    const word=type==='util'?' отчётов?':' записей?';
    const idxs=[...document.querySelectorAll('.hChk-'+type+':checked')].map(c=>+c.dataset.idx);
    if(!idxs.length)return;if(!await confirmDialog('Удалить '+idxs.length+word))return;
    const list=lists[type];
    const recs=idxs.map(function(i){return list[i]}).filter(Boolean);
    const actor=encodeURIComponent(_currentUser?_currentUser.login:'');
    let done=0;
    for(const rec of recs){
      const id=rec.id||rec.reportId||rec.docId;
      if(!id)continue;
      try{
        const r=await(await fetch('/api/'+type+'-history/'+encodeURIComponent(String(id))
          +'?actor='+actor,{method:'DELETE'})).json();
        if(r&&r.ok)done++;
      }catch(e){}
    }
    /* Перечитываем с сервера: за время удаления список мог измениться. */
    await reloads[type]();
    renders[type]();
    toast('Удалено: '+done,'s')
  }
}
/* Непечатаемый разделитель GS (0x1D) в коде маркировки показываем меткой
   «GS». В CSV коды уходят без изменений. */
function _codeHtml(code){
  return String(code==null?'':code)
    .split(/[\x1d\x1D]/)
    .map(function(part){return esc(part)})
    .join('<span class="gs-mark">GS</span>');
}
/* Статус и ошибки ГИС МТ в окне документа — простыми словами (gismt-errors.js).
   При открытии отклонённого или ещё не принятого документа статус и причина
   запрашиваются в ГИС МТ заново (документ мог быть сохранён до обновления
   программы). Истёк токен — подпись для обновления, как в остальных местах. */
var _histErrCur=null;
function _histErrUrl(type,src){
  return type==='util'?'/api/suz/report/'+encodeURIComponent(src.reportId||src.id||'')+'/status'
    :'/api/suz/circ/'+encodeURIComponent(src.docId||'')+'/status?pg='+encodeURIComponent(src.productGroup||'meat');
}
function _histErrRender(type,src,busy,fail){
  var eb=$('histCodesErr');if(!eb)return;
  var cls=typeof _stCls==='function'?_stCls(src.status):'';
  var bad=cls==='b-r';
  var lbl=typeof _stLabel==='function'?_stLabel(src.status||'',{}):(src.status||'');
  var head='<div class="hcm-err-top"><div class="hcm-err-h"><i class="ic '+(bad?'ic-x-circle':'ic-satellite')+'"></i>'
      +(bad?'Что не так с документом':'Статус в ГИС МТ')+'</div>'
    +'<span class="hcm-st is-'+(bad?'bad':cls==='b-g'?'ok':'wait')+'">'+esc(lbl||'—')+'</span>'
    +(busy?'<span class="hcm-busy"><i class="ic ic-refresh is-spin"></i>'+esc(busy)+'</span>':'')+'</div>';
  var body='';
  if(fail&&fail.token){
    body+='<div class="gm"><div class="gm-h"><i class="ic ic-key"></i><b>Закончился токен ГИС МТ</b></div>'
      +'<div class="gm-t">Срок действия токена закончился — без него ГИС МТ не отдаёт статус и причину ошибки. Чтобы получить свежий ответ, подпишите вход электронной подписью: токен обновится, и запрос повторится.</div>'
      +'<div class="gm-f"><button type="button" class="gm-act" onclick="_histErrReauth()"><i class="ic ic-key"></i>Подписать и обновить токен</button></div></div>';
  }else if(fail)body+=gmHtml(fail.msg);
  if(bad){
    var list=(src.errors||[]).slice();if(!list.length&&src.error)list=[src.error];
    var diag=list.some(function(t){return String(t).indexOf('Проверка кодов:')===0});
    if(diag&&list.length)body+='<div class="hcm-err-n">ГИС МТ не прислал причину отказа — ниже текущий статус кодов документа в ГИС МТ.</div>';
    /* Пока ждём ответ или нет связи с ГИС МТ — заглушку «без пояснения» не показываем */
    if(list.length||(!busy&&!fail))body+=gmListHtml(list.length?list:[src.status||'']);
  }
  if(src._reqAt&&!busy)body+='<div class="hcm-err-n hcm-err-at">Ответ ГИС МТ получен в '+esc(src._reqAt)+'</div>';
  eb.innerHTML=head+body;eb.style.display='';
}
async function _histErrFetch(type,src){
  _histErrRender(type,src,'Запрашиваю ГИС МТ…');
  var fail=null,r=null;
  try{r=await(await fetch(_histErrUrl(type,src))).json()}
  catch(e){fail={msg:'Нет ответа от сервера: '+(e&&e.message||e)}}
  if(_histErrCur&&_histErrCur.src!==src)return;
  if(r&&r.ok){
    var was=src.status+'|'+JSON.stringify(src.errors||[]);
    if(r.status&&typeof r.status==='string')src.status=r.status;
    var bad=typeof _stCls==='function'&&_stCls(src.status)==='b-r';
    if(!bad)src.errors=[];else if(r.errors&&r.errors.length)src.errors=r.errors;
    src._reqAt=new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
    /* Статус или причина поменялись — обновить список истории под окном */
    if(was!==src.status+'|'+JSON.stringify(src.errors||[])){
      if(type==='util')lUtilHist();else if(type==='circ')lCircHist();else lWithdrawHist();
    }
  }else if(r){
    var err=r.error||'Нет ответа от ГИС МТ';
    if(typeof _isTokenExpiredError==='function'&&_isTokenExpiredError(err)){
      /* Токен истёк — предупредить и предложить подписать (подпись — только по кнопке) */
      fail={msg:'Токен ГИС МТ истёк или не получен',token:true};
    }else fail={msg:err};
  }
  if(_histErrCur&&_histErrCur.src===src)_histErrRender(type,src,'',fail);
}
/* «Подписать и обновить токен»: выбор сертификата и подпись, затем запрос заново */
async function _histErrReauth(){
  var cur=_histErrCur;if(!cur||typeof _autoReauth!=='function')return;
  _histErrRender(cur.type,cur.src,'Подпишите вход — обновляю токен…');
  if(await _autoReauth()){toast('Токен ГИС МТ обновлён','s');_histErrFetch(cur.type,cur.src)}
  else if(_histErrCur===cur)_histErrRender(cur.type,cur.src,'',{msg:'Токен не обновлён',token:true});
}
function _histErrBlock(type,src){
  _histErrCur={type:type,src:src};
  var cls=typeof _stCls==='function'?_stCls(src.status):'';
  /* Принятый документ — без запроса; остальные — спросить ГИС МТ */
  if(cls==='b-g'){_histErrRender(type,src,'');return}
  _histErrFetch(type,src);
}
/* Окно кодов общее (история, отчёт, повторные КМ) — сбросить шапку и поиск. */
function _hcmReset(title,sub){
  $('histCodesTitle').textContent=title||'Коды маркировки';
  $('histCodesSub').textContent=sub||'';
  $('histCodesInfo').innerHTML='';
  var e=$('histCodesErr');if(e){e.style.display='none';e.innerHTML=''}
  $('histCodesQ').value='';
}
async function showHistCodes(type,idx){
  /* Список истории приходит без тела документа и кодов (app/routers/history.py) —
     подгружаем полную запись перед показом. */
  const _lists={util:utilHist,circ:circHist,withdraw:withdrawHist};
  const _rec=_lists[type]&&_lists[type][idx];
  if(!_rec)return;
  await histFull(type,_rec);
  let codes=[];
  let groups=null; // для "withdraw" с несколькими номенклатурами: [{name, gtin, codes:[...]}]
  if(type==='util'&&utilHist[idx]){
    const h=utilHist[idx];
    try{const rb=JSON.parse(h.reportBody||'{}');codes=rb.sntins||[]}catch{}
    if(!codes.length)codes=h.codes||[];
  }else if(type==='circ'&&circHist[idx]){
    const h=circHist[idx];
    try{
      const d=JSON.parse(atob(h.productDoc||''));
      codes=(d.products||[]).map(p=>p.uit_code);
      /* В документе могут быть коды разных товаров — группируем по GTIN из кода. */
      const byGtin={};
      codes.forEach(c=>{
        const gm=(c||'').match(/^01(\d{14})/);
        const g=gm?gm[1]:'';
        if(!byGtin[g]){
          const card=g?cat.find(function(x){return x.gtin===g}):null;
          byGtin[g]={name:(card&&card.name)||g||'Без определённого товара',gtin:g,codes:[]};
        }
        byGtin[g].codes.push(c);
      });
      const distinctGtins=Object.keys(byGtin).filter(function(g){return g});
      if(distinctGtins.length>1)groups=Object.values(byGtin).filter(function(g){return g.codes.length});
    }catch{}
    if(!codes.length)codes=h.codes||[];
  }else if(type==='withdraw'&&withdrawHist[idx]){
    const h=withdrawHist[idx];
    try{
      const d=JSON.parse(atob(h.productDoc||''));
      codes=(d.products||[]).map(p=>p.cis);
      /* Группируем по GTIN из самого кода (14 цифр после «01»), а не по
       * products_summary — у старых документов его может не быть. */
      const byGtin={};
      codes.forEach(c=>{
        const gm=(c||'').match(/^01(\d{14})/);
        const g=gm?gm[1]:'';
        if(!byGtin[g]){
          const card=g?cat.find(function(x){return x.gtin===g}):null;
          byGtin[g]={name:(card&&card.name)||g||'Без определённого товара',gtin:g,codes:[]};
        }
        byGtin[g].codes.push(c);
      });
      const distinctGtins=Object.keys(byGtin).filter(function(g){return g});
      if(distinctGtins.length>1)groups=Object.values(byGtin).filter(function(g){return g.codes.length});
    }catch{}
    if(!codes.length)codes=h.codes||[];
  }
  if(!codes.length){toast('Нет сохранённых КМ','e');return}
  const src=type==='util'?utilHist[idx]:(type==='circ'?circHist[idx]:withdrawHist[idx]);
  const nm=src?.name||'';
  /* Для кнопки «CSV» и копирования по клику. */
  _histCodesCurrent={codes:codes,name:nm};
  const kind={util:'Отчёт о нанесении',circ:'Ввод в оборот',withdraw:'Вывод из оборота'}[type]||'Документ';
  _hcmReset('Коды маркировки');
  const docId=type==='util'?(src.reportId||src.id||''):(src.docId||'');
  $('histCodesSub').textContent=kind+(src.createdAt?' · '+hcDate(src.createdAt):'');
  $('histCodesInfo').innerHTML='<div class="hcm-name">'+(groups?esc(kind)+' — '+groups.length+' '+(groups.length<5?'товара':'товаров'):esc(nm||kind))+'</div>'
    +'<div class="hcm-chips"><span class="hcm-chip is-km"><b id="histCodesCnt">'+codes.length+'</b> КМ</span>'
    +(!groups&&src.gtin?'<span class="hcm-chip">GTIN '+esc(src.gtin)+'</span>':'')
    +(docId?'<span class="hcm-chip" title="ID документа в ГИС МТ">ID '+esc(docId)+'</span>':'')+'</div>';
  _histErrBlock(type,src);
  /* Номер i — индекс в общем списке codes: по нему копируется код (с GS как есть). */
  let n=0;
  const rows=function(list){return '<div class="hcm-list">'+list.map(function(c){var i=n++;
    return '<div class="hcm-row" data-i="'+i+'" onclick="histCodeCopy('+i+')" title="Нажмите, чтобы скопировать код"><span class="hcm-n">'+(i+1)+'</span><span class="hcm-c">'+_codeHtml(c)+'</span><i class="ic ic-copy"></i></div>'}).join('')+'</div>'};
  let html;
  if(groups){
    /* В групповом документе коды идут по товарам — нумерация общая, как в CSV. */
    _histCodesCurrent.codes=[].concat.apply([],groups.map(function(g){return g.codes}));
    html=groups.map(function(g){
      return '<div class="hcm-grp"><div class="hcm-gh"><b>'+esc(g.name)+'</b>'+(g.gtin?'<span class="hcm-chip">GTIN '+esc(g.gtin)+'</span>':'')+'<span class="hcm-chip is-km">'+g.codes.length+' КМ</span></div>'+rows(g.codes)+'</div>';
    }).join('');
  }else html=rows(codes);
  $('histCodesBody').innerHTML=html+'<div class="hcm-empty" id="histCodesEmpty" style="display:none">Ничего не найдено</div>';
  $('histCodesQ').value='';
  $('histCodesCsvBtn').style.display='';$('histCodesModal').classList.add('open');
}
/* Поиск по кодам в окне: прячет несовпадающие строки и пустые группы */
function histCodesFilter(){
  const q=($('histCodesQ').value||'').trim().toLowerCase();const all=(_histCodesCurrent&&_histCodesCurrent.codes)||[];let shown=0;
  document.querySelectorAll('#histCodesBody .hcm-row').forEach(function(r){var ok=!q||String(all[+r.dataset.i]||'').toLowerCase().indexOf(q)>=0;r.style.display=ok?'':'none';if(ok)shown++});
  document.querySelectorAll('#histCodesBody .hcm-grp').forEach(function(g){g.style.display=g.querySelector('.hcm-row:not([style*="none"])')?'':'none'});
  $('histCodesCnt').textContent=q?shown+' из '+all.length:all.length;
  $('histCodesEmpty').style.display=shown?'none':'';
}
/* Копирование кода по клику. Сайт открыт по http — Clipboard API там нет, поэтому через скрытое поле. */
function histCodeCopy(i){
  const c=_histCodesCurrent&&_histCodesCurrent.codes[i];if(c==null)return;
  const done=function(){toast('Код скопирован','s');const r=document.querySelector('#histCodesBody .hcm-row[data-i="'+i+'"]');if(r){r.classList.add('is-copied');setTimeout(function(){r.classList.remove('is-copied')},900)}};
  try{if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(c).then(done,function(){});return}}catch(e){}
  const t=document.createElement('textarea');t.value=c;t.setAttribute('readonly','');t.style.cssText='position:fixed;left:-9999px;top:0';document.body.appendChild(t);t.select();
  try{if(document.execCommand('copy'))done()}catch(e){}
  t.remove();
}
var _histCodesCurrent=null;
function histCodesCsv(){
  if(!_histCodesCurrent||!_histCodesCurrent.codes.length){toast('Нет кодов для выгрузки','e');return}
  /* Только КМ, по одному в строке, ровно как отправлены в ГИС МТ/СУЗ. */
  const csv=_histCodesCurrent.codes.join('\n');
  const b=new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a');a.href=URL.createObjectURL(b);
  a.download=`КМ_${(_histCodesCurrent.name||'документ').replace(/[^\wа-яА-ЯёЁ0-9]+/g,'_').substring(0,50)}_${_histCodesCurrent.codes.length}шт.csv`;
  a.click();
  toast(`Скачано ${_histCodesCurrent.codes.length} КМ`,'s');
}

/* Окна не закрываются кликом по пустому месту вокруг — только своими
   кнопками («×», «Отмена», «Сохранить»): случайный клик не теряет данные.
   Клик по фону ничего не делает и не забирает фокус из поля ввода окна. */
document.addEventListener('mousedown',function(e){
  var o=e.target;
  if(o&&o.classList&&o.classList.contains('overlay')&&o.classList.contains('open'))e.preventDefault();
});
