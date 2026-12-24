/* Значок состояния отправки в ГИС МТ у «Нанесение»/«Оборот»: пунктирный
   круг — не отправлено, часы — обработка, галочка — подтверждено, крест — ошибка. */
function _valSentMark(sentId, status){
  if(!sentId) return {ic:'send-off', color:'var(--text-dim)'};
  var cls=_stCls(status);
  if(cls==='b-g') return {ic:'check',    color:'var(--green)'};
  if(cls==='b-r') return {ic:'x-circle', color:'var(--red)'};
  return {ic:'clock', color:'var(--yellow)'};
}
/* Подсказка о документе ГИС МТ: когда отправлен и как связан с отчётом */
function _valDocTip(doc){
  if(!doc||!doc.id)return '';
  var how={session:'отправлен из этого отчёта',id:'отправлен из этого отчёта',download:'та же выгрузка с весов',task:'то же задание',
    codes:'найден по совпадению кодов'+(doc.totalCodes?(' ('+(doc.matchedCodes||0)+' из '+doc.totalCodes+')'):'')}[doc.matchedBy]||'';
  var c=doc.createdAt||'';
  return (c?('от '+c.substring(8,10)+'.'+c.substring(5,7)+'.'+c.substring(0,4)+' '+c.substring(11,16)+' · '):'')+'ID: '+doc.id+(how?(' · '+how):'')
    +((doc.attempts>1)?('\nПоказан последний из '+doc.attempts+' документов по этой партии'):'')
    +(doc.fromSnapshot?'\nЗапись удалена из журнала документов — показан сохранённый результат отправки':'');
}
function _valSentLabel(sentId, status, text, doc){
  var m=_valSentMark(sentId, status);
  /* Подсказка: какой документ показан и почему он относится к отчёту —
     по партии их может быть несколько (повторная отправка). */
  var tip='';
  if(doc&&doc.id){
    var how={session:'отправлен из этого отчёта',id:'отправлен из этого отчёта',
             download:'та же выгрузка с весов',task:'то же задание',
             codes:'найден по совпадению кодов'+((doc.totalCodes)?
                   (' ('+(doc.matchedCodes||0)+' из '+doc.totalCodes+')'):'')
            }[doc.matchedBy]||'';
    tip=(doc.createdAt?('от '+doc.createdAt.substring(8,10)+'.'+doc.createdAt.substring(5,7)+'.'+doc.createdAt.substring(0,4)+' '+doc.createdAt.substring(11,16)+' · '):'')
       +'ID: '+doc.id+(how?(' · '+how):'')
       +((doc.attempts>1)?('\nПоказан последний из '+doc.attempts+' документов по этой партии'):'')
       /* Записи в журнале документов уже нет — показан результат,
          сохранённый в самом отчёте при отправке. */
       +(doc.fromSnapshot?'\nЗапись удалена из журнала документов — показан сохранённый результат отправки':'');
  }
  return '<span title="'+esc(tip)+'" style="font-size:11.5px;color:var(--text-muted);font-weight:700;white-space:nowrap;'
    + 'display:flex;align-items:center;gap:6px">'
    + '<i class="ic ic-'+m.ic+'" style="width:14px;height:14px;color:'+m.color+'"></i>'+text
    /* «≈» — документ найден по совпадению кодов, а не отправлен из этого отчёта. */
    + ((doc&&doc.matchedBy==='codes')?'<span style="font-weight:400;color:var(--text-dim)" title="Документ найден по совпадению кодов, а не отправлен из этого отчёта"> ≈</span>':'')
    /* У сохранённого результата отдельной метки нет — пояснение в подсказке. */
    + ((doc&&doc.attempts>1)?'<span style="font-weight:400;color:var(--text-dim)"> ×'+doc.attempts+'</span>':'')
    + '</span>';
}

/* ══ VAL SESSIONS (сохранённые отчёты валидации, server-backed) ══
 * Читает/пишет состояние из validation.js (_valReport/_valOk/_valFails/
 * _valDups/_valScanned/_valMode/_valGismtInvalid). Использует общие хелперы
 * app.js и ccPop/rPop (report.js/circulation.js). */
var _valSessions=[];

/* ══ ПОЛНЫЙ ОТЧЁТ ПО ТРЕБОВАНИЮ ══
 * Список приходит БЕЗ состава партии (это мегабайты); GTIN, наименование и
 * количества считает сервер. Состав подгружается при открытии, CSV или
 * отправке в ГИС МТ и кэшируется в _valSessions. */
/* Вес всегда с тремя знаками: в записи может быть «сырое» число с двоичной
   погрешностью (старые данные, слияние отчётов). */
/* ВСД партии из ветеринарных документов (подбирает сервер: GTIN + дата
   производства, из нескольких — ближайший по весу). */
function _valVsdLabel(v){
  var num=((v.series||'')+' '+(v.number||'')).trim();
  return num?('№ '+num):String(v.uuid||'');
}
function _valVsdKg(v){return v.volume?(String(v.volume).replace('.',',')+' '+(v.unit||'')):''}
/* Блок ВСД на карточке: полный номер (UUID «Меркурия» — он уходит в ГИС МТ)
   и объём партии. Если ВСД на товар и дату несколько — «N на дату» и список.
   Сама программа ставит ближайший по весу свободный ВСД и один ВСД двум
   отчётам не ставит; вручную можно выбрать другой, в том числе уже стоящий
   в другом отчёте. Не хватило свободных — подсвечено, выбор вручную. */
function _valVsdOpt(o,cur){return String(o.uuid||'')+(o.volume?(' · '+_valVsdKg(o)):'')+(o.busy&&o.uuid!==cur?' · уже в другом отчёте':'')}
/* Крестик блока ВСД: убрать номер из отчёта */
function _valVsdX(sid){return '<button type="button" class="vsdb-x" title="Убрать ВСД из отчёта — ввод в оборот уйдёт без ВСД" aria-label="Убрать ВСД" onclick="event.stopPropagation();valVsdDel(\''+esc(String(sid))+'\')"><i class="ic ic-close"></i></button>'}
function _valVsdHead(total,how,howTip){
  return '<div class="vsdb-h"><b>ВСД</b>'+(total>1?'<span class="vsdb-cnt">'+total+' на дату</span>':'')
    +(how?'<span class="vsdb-how" title="'+esc(howTip||how)+'">'+how+'</span>':'')+'</div>';
}
function _valVsdLine(v,sid){
  if(!v)return '';
  var sidJs=esc(String(sid)),total=v.total||v.alts||0;
  var ic='<span class="vsdb-ic"><i class="ic ic-doc"></i></span>';
  if(v.removed)return '<div class="vsdb is-off" onclick="event.stopPropagation()" title="ВСД убран из отчёта вручную: ввод в оборот уйдёт без ВСД (или с номером, вписанным при отправке)">'+ic
    +'<div class="vsdb-b">'+_valVsdHead(total)+'<div class="vsdb-t">убран из отчёта</div></div>'
    +'<button type="button" class="vsdb-back" onclick="valVsdSet(\''+sidJs+'\',\'\')"><i class="ic ic-refresh"></i>Подобрать</button></div>';
  if(!v.found&&!v.choose){
    if(v.busy)return '<div class="vsdb is-none" title="ВСД на эту дату и товар уже стоят в других отчётах валидации"><i class="ic ic-doc"></i>ВСД'
      +((v.total||v.busy)>1?' <span class="vsdb-cnt">'+(v.total||v.busy)+' на дату</span>':'')+'<span>все уже в других отчётах</span></div>';
    return '<div class="vsdb is-none" title="В «Ветеринарных документах» нет производственного ВСД на эту дату и товар. Ввод в оборот уйдёт без ВСД; обновите список в разделе «Ветеринарные документы»"><i class="ic ic-doc"></i>ВСД'
      +'<span>не найден'+(v.date?' на '+esc(_fmtDMY(v.date)):'')+'</span></div>';
  }
  var tip=(v.product||'')+(v.byName?'\nВ ВСД нет GTIN — найден по наименованию товара':'');
  /* Список: ВСД на дату несколько или ВСД не встал сам. Пустой пункт — снять
     выбор (подберётся сам), остальные — сохранить выбранный ВСД в отчёте. */
  if(v.choose||(total>1&&v.options)){
    var cur=v.found?v.uuid:'',opts=v.options||[];
    var allBusy=opts.length&&opts.every(function(o){return o.busy});
    var how=v.manual?(v.dup?'вручную · повтор':''):v.found?'':allBusy?'все заняты':'не выбран';
    var howTip=v.dup?'Выбран вручную; этот же ВСД стоит и в другом отчёте':allBusy?'Все ВСД на дату уже стоят в других отчётах — можно выбрать вручную':'ВСД не выбран — выберите';
    return '<div class="vsdb is-multi'+(v.manual?' is-manual':v.found?'':' is-choose')+'"'+(cur?' data-vsd-uuid="'+esc(cur)+'"':'')+' title="'+esc(v.found?tip:'Выберите ВСД')+'" onclick="event.stopPropagation()">'+ic
      +'<div class="vsdb-b">'+_valVsdHead(total,how,howTip)
      +'<span class="vsdb-sw"><select class="vsdb-sel" aria-label="ВСД для отчёта" onchange="valVsdPick(\''+sidJs+'\',this)">'
      +'<option value=""'+(cur?'':' selected')+'>'+(cur?'— подобрать заново —':'— выберите ВСД —')+'</option>'
      +opts.map(function(o){return '<option value="'+esc(o.uuid||'')+'"'+(o.busy&&o.uuid!==cur?' data-busy="1"':'')+(o.uuid===cur?' selected':'')+'>'+esc(o.uuid===cur?String(o.uuid||''):_valVsdOpt(o,cur))+'</option>'}).join('')
      +'</select><i class="ic ic-down"></i></span></div>'
      /* вес выбранной партии — отдельно, виден всегда */
      +(v.found&&v.volume?'<span class="vsdb-kg">'+esc(_valVsdKg(v))+'</span>':'')
      +_valVsdX(sid)+'</div>';
  }
  var num=((v.series||'')+' '+(v.number||'')).trim();
  return '<div class="vsdb'+(v.manual?' is-manual':'')+'"'+(v.uuid?' data-vsd-uuid="'+esc(v.uuid)+'"':'')+' title="'+esc(tip)+'" onclick="event.stopPropagation()">'+ic
    +'<div class="vsdb-b">'+_valVsdHead(total,num?'№ '+esc(num):'')
    +'<div class="vsdb-v" title="Номер ВСД (UUID) — выделите, чтобы скопировать">'+esc(v.uuid||'')+'</div></div>'
    +(v.volume?'<span class="vsdb-kg">'+esc(_valVsdKg(v))+'</span>':'')
    +_valVsdX(sid)
  +'</div>';
}
/* Выбор в списке: ВСД, уже стоящий в другом отчёте, — только после подтверждения */
/* Коды отчёта уже отправлялись раньше: пересканировали то, что уже
   наносили или вводили в оборот (app/services/prior_codes.py). */
var _VAL_PRIOR={circ:'уже вводились в оборот',util:'уже наносились',sess:'уже были в другом отчёте'};
var _valPriorBusy=false;
function _valPriorDt(iso){var d=new Date(iso||'');return isNaN(d)?'':d.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}
function _valCanCleanPrior(s){
  return !!(_currentUser&&(_currentUser.role==='admin'||_currentUser.role==='operator')
    &&s&&!s.locked&&!(s.circQueue&&s.circQueue.state==='wait'));
}
function _valPriorLine(s){
  var p=s&&s.prior;if(!p||!_VAL_PRIOR[p.kind])return '';
  var dt=_valPriorDt(p.at),sidJs=esc(String(s.id));
  return '<div class="vr-prior-row">'
    +'<button type="button" class="vr-prior" onclick="event.stopPropagation();valPriorOpen(\''+sidJs+'\')" title="Показать, где уже были эти коды">'
    +'<i class="ic ic-copy"></i><span><b>'+p.n+' КМ</b> '+_VAL_PRIOR[p.kind]+(dt?' · '+esc(dt):'')+'</span><i class="ic ic-right"></i></button>'
    +(_valCanCleanPrior(s)?'<button type="button" class="vr-prior-del" onclick="event.stopPropagation();valPriorRemove(\''+sidJs+'\')" title="Удалить все повторяющиеся КМ из этого отчёта"><i class="ic ic-trash"></i><span>Удалить повторы</span></button>':'')
    +'</div>';
}
var _VAL_PRIOR_KIND={circ:'Ввод в оборот',util:'Нанесение',sess:'Отчёт валидации'};
async function valPriorOpen(sid){
  var r;
  try{r=await(await fetch('/api/val-sessions/'+encodeURIComponent(sid)+'/prior')).json()}catch(e){toast(''+e.message,'e');return}
  if(!r||!r.ok){toast(''+((r&&r.error)||'Не удалось получить данные'),'e');return}
  if(!(r.total||0)){toast('Повторяющихся кодов больше нет — список обновлён','s');await _valFetchPage();return}
  var s=_valSessById(sid)||{};
  _hcmReset('Коды уже отправлялись',(s.name||s.dlName||'Отчёт валидации')+(s.date?' · '+_valPriorDt(s.date):''));
  _histCodesCurrent={codes:(r.codes||[]).map(function(c){return c.k}),name:'повторные КМ'};
  $('histCodesCsvBtn').style.display=(_currentUser&&_currentUser.role==='admin')?'':'none';
  $('histCodesInfo').innerHTML='<div class="hcm-chips"><span class="hcm-chip is-km"><b id="histCodesCnt">'+(r.total||0)+'</b> КМ уже были</span>'
    +(s.okCount?'<span class="hcm-chip">в отчёте '+s.okCount+' КМ</span>':'')+'</div>';
  var isAdm=!!(_currentUser&&_currentUser.role==='admin');
  var src=(r.docs||[]).map(function(d){
    var st=d.status?_stRu(d.status):'Отправлен';
    return '<div class="vp-src is-'+esc(d.kind)+'"><span class="vp-ic"><i class="ic '+(d.kind==='circ'?'ic-cycle':'ic-tag')+'"></i></span>'
      +'<span class="vp-t"><b>'+_VAL_PRIOR_KIND[d.kind]+' · '+esc(_valPriorDt(d.at))+'</b><span>'+(isAdm?esc(st)+(d.id?' · ID '+esc(d.id):''):'')+'</span></span>'
      +'<span class="vp-n">'+d.n+' КМ</span>'
      +(d.sessId?'<button type="button" class="vp-go" onclick="valPriorSess(\''+esc(String(d.sessId))+'\')" title="Открыть отчёт валидации, из которого отправлен документ">Отчёт<i class="ic ic-right"></i></button>':'')
    +'</div>'}).concat((r.sessions||[]).map(function(x){
    return '<div class="vp-src is-sess"><span class="vp-ic"><i class="ic ic-clipboard"></i></span>'
      +'<span class="vp-t"><b>Отчёт валидации · '+esc(_valPriorDt(x.at))+'</b><span>'+esc(x.user||'')+'</span></span>'
      +'<span class="vp-n">'+x.n+' КМ</span>'
      +'<button type="button" class="vp-go" onclick="valPriorSess(\''+esc(String(x.id))+'\')" title="Открыть этот отчёт">Открыть<i class="ic ic-right"></i></button></div>'})).join('');
  var canDel=_valCanCleanPrior(s)&&(r.total||0)>0;
  var n=0;
  $('histCodesBody').innerHTML='<div class="vp-head"><span>Эти коды уже отправлялись — проверьте, не сканировали ли товар второй раз</span>'
    +(canDel?'<button type="button" class="vp-del" onclick="valPriorRemove(\''+esc(String(sid))+'\','+(r.total||0)+')"><i class="ic ic-trash"></i>Удалить все повторяющиеся ('+(r.total||0)+')</button>':'')
    +'</div>'
    +'<div class="vp-srcs">'+(src||'<div class="hcm-empty">Ничего не найдено</div>')+'</div>'
    +'<div class="hcm-list">'+(r.codes||[]).map(function(c){var i=n++;
      return '<div class="hcm-row" data-i="'+i+'" onclick="histCodeCopy('+i+')" title="Нажмите, чтобы скопировать код"><span class="hcm-n">'+(i+1)+'</span><span class="hcm-c">'+_codeHtml(c.k)+'</span>'
        +'<span class="vp-w">'+['util','circ','sess'].filter(function(k){return c.w.indexOf(k)>=0}).map(function(k){return '<em class="is-'+k+'">'+(k==='circ'?'оборот':k==='util'?'нанесение':'отчёт')+'</em>'}).join('')+'</span></div>'}).join('')+'</div>'
    +'<div class="hcm-empty" id="histCodesEmpty" style="display:none">Ничего не найдено</div>';
  $('histCodesModal').classList.add('open');
}
async function valPriorRemove(sid,knownCount){
  if(_valPriorBusy)return;
  _valPriorBusy=true;
  try{
    var s=_valSessById(sid)||{},cnt=+knownCount||0;
    if(!cnt){
      var info;
      try{info=await(await fetch('/api/val-sessions/'+encodeURIComponent(sid)+'/prior')).json()}catch(e){toast(''+e.message,'e');return}
      if(!info||!info.ok){toast(''+((info&&info.error)||'Не удалось получить список повторов'),'e');return}
      cnt=+info.total||0;
      if(!cnt){toast('Повторяющихся кодов не найдено','i');await _valFetchPage();return}
    }
    var name=s.name||s.dlName||'Отчёт валидации';
    var ok=await confirmDialog(
      'Из отчёта «'+name+'» будут удалены все '+cnt+' КМ, которые уже встречались в более ранних документах ГИС МТ или отчётах валидации.\n\nМасса и количество КМ пересчитаются автоматически. Прежняя версия отчёта сохранится в корзине.',
      {title:'Удалить повторяющиеся КМ: '+cnt,okText:'Удалить ('+cnt+')',okClass:'btn-d'}
    );
    if(!ok)return;
    var actor=_currentUser?_currentUser.login:'';
    var send=async function(delEmpty){
      var resp=await fetch('/api/val-sessions/'+encodeURIComponent(sid)+'/remove-prior',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({actor:actor,delete_if_empty:!!delEmpty})
      });
      return await resp.json();
    };
    var r=await send(false);
    if(r&&r.allPrior){
      if(!r.canDelete){toast(''+(r.error||'Все коды в отчёте повторные'),'e',7000);return}
      var delOk=await confirmDialog(
        'Все '+cnt+' КМ в этом отчёте уже использовались ранее. После их удаления в отчёте не останется кодов.\n\nУдалить отчёт целиком (в корзину)?',
        {title:'Отчёт станет пустым',okText:'Удалить отчёт',okClass:'btn-d'}
      );
      if(!delOk)return;
      r=await send(true);
    }
    if(!r||!r.ok){toast(''+((r&&r.error)||'Не удалось удалить повторяющиеся КМ'),'e',7000);return}
    var m=$('histCodesModal');if(m)m.classList.remove('open');
    if(typeof _valSavedSessId!=='undefined'&&String(_valSavedSessId)===String(sid))_valSavedSessId=null;
    if(r.deletedSession){
      delete _valMergeSel[String(sid)];
      delete _valSelObj[String(sid)];
      toast('Отчёт удалён в корзину: все '+r.removed+' КМ были повторными','s',6000);
    }else{
      toast('Удалено повторяющихся КМ: '+r.removed+', осталось: '+r.remaining+(parseFloat(r.totalWgtKg)>0?' ('+_valKg(r.totalWgtKg)+' кг)':''),'s',6000);
    }
    await _valFetchPage();
  }catch(e){toast(''+(e.message||e),'e')}
  finally{_valPriorBusy=false}
}
/* Ранний отчёт из окна «Коды уже отправлялись» — только просмотр. */
async function valPriorSess(id){
  var s;
  try{s=await(await fetch('/api/val-sessions/'+encodeURIComponent(id))).json()}catch(e){toast(''+e.message,'e');return}
  if(!s||!s.id){toast('Отчёт не найден — возможно, удалён','e');return}
  valViewSessObj(s);
}
async function valVsdPick(sid,sel){
  var opt=sel.options[sel.selectedIndex];
  if(opt&&opt.dataset.busy&&!await confirmDialog('Этот ВСД уже стоит в другом отчёте валидации.\nПоставить его и в этот отчёт?',{okText:'Поставить'})){_valFetchPage();return}
  valVsdSet(sid,sel.value);
}
async function valVsdDel(sid){
  if(!await confirmDialog('Убрать ВСД из этого отчёта?\nВвод в оборот уйдёт без ВСД — номер можно будет вписать при отправке. Освободившийся ВСД смогут взять другие отчёты.',{okText:'Убрать'}))return;
  valVsdSet(sid,'-');
}
async function valVsdSet(sid,uuid){
  try{
    var r=await(await fetch('/api/val-sessions/'+encodeURIComponent(sid)+'/vsd',{method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({uuid:uuid,actor:(_currentUser?_currentUser.login:'')})})).json();
    if(!r.ok){toast(''+(r.error||'Не сохранено'),'e');return}
    var s=_valSessById(sid);if(s)s.vsdUuid=uuid;
    toast(uuid==='-'?'ВСД убран из отчёта':uuid?'ВСД выбран':'Выбор ВСД снят','s');
    _valFetchPage();
  }catch(e){toast(''+(e.message||e),'e')}
}
function _valKg(v){
  var n=parseFloat(v);
  return isFinite(n)?n.toFixed(3):'';
}

async function valEnsureFull(s){
  if(!s||s.id===undefined||s.id===null)return s;
  if(s.report)return s;
  s._fullFailed=false;
  try{
    var resp=await fetch('/api/val-sessions/'+encodeURIComponent(String(s.id)));
    var full=await resp.json();
    if(!full||full.ok===false){s._fullFailed=true;return s}
    var i=_valSessions.findIndex(function(x){return String(x.id)===String(s.id)});
    if(i>=0)_valSessions[i]=full;
    /* Объект мог быть копией не из _valSessions (списки "Нанесение"/"Оборот") — дополняем и его. */
    Object.keys(full).forEach(function(k){s[k]=full[k]});
    return s;
  }catch(e){s._fullFailed=true;return s}
}

/* Список отчётов валидации — порциями с сервера (GET /api/val-sessions/page):
   фильтры, поиск, счётчики полосы фильтров и страницы считает сервер, в
   _valSessions — только текущая страница. _valPageMeta — total/all/counts/ids. */
var _valPageMeta={total:0,all:0,counts:{'':0},categories:[],ids:[],pages:1};
var _valListSeq=0,_valListT=null;
async function lValSessions(){
  var _vl=$('valSavedList');
  if(_vl&&!_vl.querySelector('.vr-card'))_vl.innerHTML='<div class="sk-cards">'+[1,2,3].map(function(){return '<div class="sk-card"><span class="sk sk-a"></span><span class="sk sk-b"></span><span class="sk sk-c"></span></div>'}).join('')+'</div>';
  /* migrate from localStorage */
  var ls=[];try{ls=JSON.parse(localStorage.getItem('valSessions')||'[]')}catch{}
  if(ls.length){
    for(var s of ls){try{await fetch('/api/val-sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(s)})}catch{}}
    localStorage.removeItem('valSessions');
  }
  await _valFetchPage();
}
/* «Обновить»: перечитать текущую страницу с теми же фильтрами, поиском и
   страницей (статусы документов ГИС МТ и ВСД подтягиваются заново). */
async function valRefresh(){
  var b=$('valRefBtn');if(b){if(b.classList.contains('is-busy'))return;b.classList.add('is-busy')}
  try{await _valFetchPage();toast('Список обновлён','s')}finally{if(b)b.classList.remove('is-busy')}
}
async function _valFetchPage(){
  var seq=++_valListSeq;
  var isAdminNow=!!(_currentUser&&_currentUser.role==='admin');
  var per=_valSessPageState.perPage||PAGE_SIZE;
  var v=function(id){var el=$(id);return (el&&el.value)||''};
  var qs=new URLSearchParams({page:String(_valSessPageState.page||1),limit:String(per===Infinity?0:per),
    q:v('valSavedSearch').trim(),prod:v('valProdDateFilter'),seg:lfVal('val'),method:v('valSavedFilter'),
    category:v('valSavedCatFlt'),rep:isAdminNow?v('valRepFlt'):'',circ:isAdminNow?v('valCircFlt'):'',
    role:isAdminNow?'admin':((_currentUser&&_currentUser.role)||'')});
  if(_currentUser&&_currentUser.role==='operator')qs.set('user_id',String(_currentUser.id));
  var r=null;
  try{r=await(await fetch('/api/val-sessions/page?'+qs.toString())).json()}catch(e){r=null}
  if(seq!==_valListSeq)return;          /* пришёл ответ на устаревший запрос */
  if(r&&Array.isArray(r.items)){_valSessions=r.items;_valPageMeta=r;_valSessPageState.page=r.page||1}
  else{_valSessions=[];_valPageMeta={total:0,all:0,counts:{'':0},categories:[],ids:[],pages:1}}
  _drawValSessions();
}

/* Выбрать в списке «Отчёт валидации» именно отчёт с этим id; не нашли —
   сообщаем и ничего не подставляем (иначе ушли бы чужие коды). */
function _valPickSessInSelect(selId,id,changedFn){
  var sel=$(selId);if(!sel)return false;
  var sessions=sel._sessions||[];
  var idx=sessions.findIndex(function(x){return String(x.id)===String(id)});
  if(idx<0){
    sel.value='';
    toast('Этот отчёт валидации не найден в списке — выберите его вручную','e',6000);
    return false;
  }
  sel.value=String(idx);
  if(typeof changedFn==='function')changedFn();
  return true;
}

/* Переход в "Отчёт о нанесении" / "Ввод в оборот" прямо из сохранённого отчёта валидации */
async function valSessToReport(i){
  var s=_valSessions[i];if(!s)return;
  if(!s.okCount){toast('В отчёте нет валидированных кодов','e');return;}
  nav('report');
  await _secReady;
  $('rSrc').value='validation';rToggle();
  if(!_valPickSessInSelect('rValSel',s.id,rValSelChanged))return;
  if(s.productGroup)$('rPG').value=s.productGroup;
  toast(''+s.okCount+' кодов → Нанесение','s');
}

async function valSessToCirc(i){
  var s=_valSessions[i];if(!s)return;
  if(!s.okCount){toast('В отчёте нет валидированных кодов','e');return;}
  nav('circ');
  await _secReady;
  $('ccSrc').value='validation';ccToggle();
  if(!_valPickSessInSelect('ccValSel',s.id,ccValSelChanged))return;
  toast(''+s.okCount+' кодов → Ввод в оборот','s');
}

var _valSessPageState={page:1};
/* Страница/фильтр поменялись — запрос к серверу (набор в поиске — с паузой). */
function valSessGoPage(p){_valSessPageState.page=p;clearTimeout(_valListT);_valListT=setTimeout(_valFetchPage,180)}
/* ══ ОБЪЕДИНЕНИЕ ОТЧЁТОВ ══
   Отмеченные отчёты собираются в один документ для СУЗ. Сервер
   (POST /api/val-sessions/merge) требует одну номенклатуру и одну дату
   производства — дата уходит в ГИС МТ на всю партию. Выбор держим по id:
   список фильтруется и разбит на страницы. */
var _valMergeSel={};
/* Отмеченные отчёты с других страниц: id → отчёт (для проверки объединения). */
var _valSelObj={};
function _valSessById(id){return _valSessions.find(function(x){return String(x.id)===String(id)})||_valSelObj[String(id)]||null}
/* «Выбрать все» — только видимые сейчас отчёты (с учётом фильтров). */
function valToggleAll(on){
  var boxes=document.querySelectorAll('.valSessChk');
  boxes.forEach(function(b){
    b.checked=on;
    if(on){_valMergeSel[b.value]=true;var o=_valSessById(b.value);if(o)_valSelObj[b.value]=o}
    else{delete _valMergeSel[b.value];delete _valSelObj[b.value]}
  });
  _valMergeBtnUpd();
}
function valMergeToggle(id,el){
  id=String(id);
  if(el&&el.checked){_valMergeSel[id]=true;var o=_valSessById(id);if(o)_valSelObj[id]=o}
  else{delete _valMergeSel[id];delete _valSelObj[id]}
  _valMergeBtnUpd();
}
function _valSessGtin(s){
  /* GTIN отчёта. Сервер присылает его готовым полем; перебор состава
     оставлен для объектов, уже загруженных целиком. */
  if(s&&s.gtin)return s.gtin;
  var rep=(s&&s.report)||[];
  for(var i=0;i<rep.length;i++){
    var g=rep[i].gtin||((rep[i].code||'').match(/^01(\d{14})/)||[])[1]||'';
    if(g)return g;
  }
  return '';
}
function _valSessProdDate(s){
  /* Для отчёта «из выгрузки» источник даты — сама выгрузка (dlHist), иначе
     копия в отчёте; сервер при объединении всё равно перепроверит. */
  if(s&&s.dlId&&typeof dlHist!=='undefined'&&dlHist.length){
    var d=dlHist.find(function(x){return x.id===s.dlId});
    if(d&&d.productionDate)return String(d.productionDate).substring(0,10);
  }
  return String((s&&s.productionDate)||'').substring(0,10);
}
/* Что мешает объединить выбранные отчёты (пусто — можно). Дублирует
   проверку сервера, только чтобы скрыть заведомо бесполезную кнопку. */
function _valMergeBlocker(sel){
  if(sel.length<2)return 'need2';
  var sent=sel.filter(function(s){return s.valReportId||s.valCircId});
  if(sent.length)return 'Уже отправлены в Нанесение/Оборот';
  var gtins={},dates={};
  for(var i=0;i<sel.length;i++){
    gtins[_valSessGtin(sel[i])]=1;
    dates[_valSessProdDate(sel[i])]=1;
  }
  if(dates['']) return 'Не указана дата производства';
  if(Object.keys(dates).length>1)return 'Разная дата производства';
  if(gtins[''] || Object.keys(gtins).length>1)return 'Разная номенклатура';
  return '';
}
function _valMergeBtnUpd(){
  var btn=$('valMergeBtn'),cnt=$('valMergeCnt'),why=$('valMergeWhy');
  /* Отмеченные могли исчезнуть (удалили отчёт, ушли в другой фильтр) —
     считаем только те id, что есть в списке под текущими фильтрами (все страницы). */
  var inList={};((_valPageMeta&&_valPageMeta.ids)||[]).forEach(function(id){inList[String(id)]=1});
  var live={},liveObj={},sel=[];
  Object.keys(_valMergeSel).forEach(function(id){
    if(!inList[id])return;
    var o=_valSessById(id);if(!o)return;
    live[id]=true;liveObj[id]=o;sel.push(o);
  });
  _valMergeSel=live;_valSelObj=liveObj;
  if(cnt)cnt.textContent=sel.length;
  if(typeof valBatchBtnUpd==='function')valBatchBtnUpd(sel.length);
  /* «Удалить (N)» — только когда что-то отмечено. */
  var delBtn=$('valDelSelBtn');
  if(delBtn){
    var canDel=!!(_currentUser&&_currentUser.role==='admin')&&sel.length>0;
    delBtn.style.display=canDel?'':'none';
    if(canDel)delBtn.innerHTML='<i class="ic ic-trash"></i> Удалить ('+sel.length+')';
  }
  var isAdminNow=!!(_currentUser&&_currentUser.role==='admin');
  var blocker=isAdminNow?_valMergeBlocker(sel):'need2';
  /* Кнопка — только когда объединение возможно; иначе (при 2+ отмеченных)
     рядом короткая причина. */
  if(btn)btn.style.display=(isAdminNow&&!blocker)?'':'none';
  var all=$('valSelAll');
  if(all){
    var boxes=Array.prototype.slice.call(document.querySelectorAll('.valSessChk'));
    all.checked=boxes.length>0&&boxes.every(function(b){return !!_valMergeSel[b.value]});
  }
  if(why){
    if(blocker&&blocker!=='need2'){why.innerHTML='<i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>'+esc(blocker);why.style.display=''}
    else{why.textContent='';why.style.display='none'}
  }
}
async function valMergeSelected(){
  var ids=Object.keys(_valMergeSel);
  if(ids.length<2){toast('Отметьте минимум два отчёта','e');return}
  if(!await confirmDialog('Объединить '+ids.length+' отчёта(ов) в один?',
      'Коды маркировки соберутся в один отчёт. Исходные отчёты будут удалены — иначе те же КМ можно было бы отправить в ГИС МТ дважды.'))return;
  await _valMergeSend(ids,false);
}
/* confirmDups=true — оператор уже увидел список повторяющихся КМ и
   согласился, что каждый из них войдёт в объединённый отчёт один раз. */
async function _valMergeSend(ids,confirmDups){
  try{
    var r=await(await fetch('/api/val-sessions/merge',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ids:ids,actor:(_currentUser?_currentUser.login:''),confirm_duplicates:!!confirmDups})})).json();
    if(r.needConfirm==='duplicates'){
      /* Повторы не склеиваем молча — КМ станет меньше суммы по отчётам.
         confirmDialog выводит textContent с pre-line — строки через \n. */
      var list=(r.duplicates||[]).map(function(d){
        var c=String(d.code);
        return '• '+(c.length>40?c.substring(0,40)+'…':c)+'\n    в «'+d.first+'» и «'+d.second+'»';
      }).join('\n');
      var more=(r.duplicateCount>(r.duplicates||[]).length)
              ?'\n…и ещё '+(r.duplicateCount-(r.duplicates||[]).length):'';
      if(!await confirmDialog(
          'Эти коды встречаются в нескольких отчётах. В объединённом каждый будет учтён ОДИН раз — итого КМ: '
          +r.totalAfterMerge+'.\n\n'+list+more,
          {title:'Найдены одинаковые КМ: '+r.duplicateCount,okText:'Объединить',okClass:'btn-v'}))return;
      await _valMergeSend(ids,true);
      return;
    }
    if(!r.ok){toast(''+(r.error||'Не удалось объединить'),'e',6000);return}
    _valMergeSel={};
    await lValSessions();
    toast('Объединено: '+(r.session&&r.session.okCount||0)+' КМ'
          +(r.duplicateCount?' (повторов отброшено: '+r.duplicateCount+')':''),'s',
          r.duplicateCount?6000:undefined);
  }catch(e){toast(''+(e.message||e),'e')}
}
/* Перерисовать список: запросить текущую страницу с сервера. */
function _renderValSessions(){return _valFetchPage()}
function _drawValSessions(){
  var list=$('valSavedList');if(!list)return;
  var cnt=$('valSavedCount');
  var isAdminNow = !!(_currentUser && _currentUser.role==='admin');
  var isOperatorNow = !!(_currentUser && _currentUser.role==='operator');
  var m=_valPageMeta||{};
  /* Пары {s, origIdx}: valOpenSess/valDelSess/… обращаются к _valSessions[i]
     (текущая страница) по индексу. */
  var withIdx=_valSessions.map(function(s,idx){
    return {s:s, origIdx:idx, method:s.method||(s.dlId?'download':'standalone')};
  });
  /* Фильтр по категории: опции — из встречающихся категорий (считает сервер). */
  var catSel=$('valSavedCatFlt');
  if(catSel){
    var prevCat=catSel.value,cats=m.categories||[];
    catSel.innerHTML='<option value="">Все категории</option>'+cats.map(function(c){return '<option value="'+esc(c)+'">'+esc(c)+'</option>'}).join('');
    if(cats.indexOf(prevCat)>=0)catSel.value=prevCat;
  }
  var anyFlt=!!((($('valSavedFilter')||{}).value)||(($('valSavedCatFlt')||{}).value)||(($('valSavedSearch')||{}).value||'').trim()
    ||(($('valProdDateFilter')||{}).value)||(($('valRepFlt')||{}).value)||(($('valCircFlt')||{}).value)||lfVal('val'));
  /* Полоса фильтров — по цвету карточки (админ) или по блокировке (оператор); числа — с сервера. */
  var _lfC=m.counts||{'':0};
  var _segs=isAdminNow
    ?[['','Все',_lfC['']||0],['vsd','Ждут отправки с ВСД',_lfC.vsd||0,'vsd'],['new','Не отправленные',_lfC['new']||0,'bad'],['wait','В обработке',_lfC.wait||0,'wait'],['bad','Отказ',_lfC.bad||0,'bad'],['done','Готовы',_lfC.done||0,'ok']]
    :[['','Все',_lfC['']||0],['open','Можно довалидировать',_lfC.open||0,'ok'],['locked','Переданы',_lfC.locked||0]];
  /* ВСД не подбираются / не обновляются — сказать почему (val_sessions.vsd_warning) */
  var vw=$('valVsdWarn');
  if(!vw&&list.parentNode){vw=document.createElement('div');vw.id='valVsdWarn';vw.className='vr-vsdwarn';list.parentNode.insertBefore(vw,list)}
  if(vw){vw.style.display=isAdminNow&&m.vsdWarn?'':'none';vw.innerHTML=m.vsdWarn?'<i class="ic ic-doc"></i><span>'+esc(m.vsdWarn)+'</span>':''}
  if(m.all)lfBar('valLfb','val',{all:isAdminNow?{id:'valSelAll',onchange:'valToggleAll(this.checked)'}:null,segs:_segs,go:'valSessGoPage(1)'});
  else lfBar('valLfb','val',null);
  if(!withIdx.length){
    var emptyMsg = m.all ? 'Ничего не найдено'
      : (isOperatorNow ? 'У вас пока нет сохранённых отчётов валидации' : 'Нет сохранённых отчётов');
    if(cnt)cnt.textContent=m.all?'Ничего не найдено':'';
    list.innerHTML='<div class="empty" style="padding:28px"><div class="empty-i"><i class="ic ic-clipboard"></i></div><div class="empty-t">'+emptyMsg+'</div></div>';
    var pgEl=$('valSavedPagination');if(pgEl)pgEl.innerHTML='';
    _valMergeBtnUpd();
    return;
  }
  if(cnt)cnt.textContent='Записей: '+m.total+(anyFlt?' из '+m.all:'');
  _valSessPageState.total=m.total;
  var pg={slice:withIdx,totalPages:m.pages||1};
  list.innerHTML=pg.slice.map(function(item,localI){
    var s=item.s,i=item.origIdx;
    /* Зебра вручную: это карточный список, а не table. */
    var rowBg=localI%2===1?'var(--bg3)':'';
    var dev=s.device?esc(s.device):'\u2014';
    var dlName=s.dlName||s.dlId||'\u2014';
    /* dlName «из выгрузки» имеет вид "YYYY-MM-DD HH:MM — Название (N шт)" —
       время вынимаем и показываем отдельно, рядом с GTIN. */
    var _dtMatch=dlName.match(/^(\d{4}-\d{2}-\d{2}\s\d{2}:\d{2})\s—\s(.*)$/);
    var dlDateTime=_dtMatch?_dtMatch[1]:'';
    if(dlDateTime){var _m2=dlDateTime.match(/^(\d{4})-(\d{2})-(\d{2})\s(\d{2}:\d{2})$/);if(_m2)dlDateTime=_m2[3]+'.'+_m2[2]+'.'+_m2[1].slice(2)+', '+_m2[4];}
    if(_dtMatch)dlName=_dtMatch[2];
    /* Без выгрузки — время сохранения отчёта (s.date). */
    if(!dlDateTime&&s.date){
      var _d=new Date(s.date);
      if(!isNaN(_d))dlDateTime=_d.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
    }
    /* GTIN и наименование считает сервер (_session_gtin_name). */
    var _sessGtin=s.gtin||'';
    if(_sessGtin&&!s.dlId){
      var _liveCard=cat.find(function(c){return c.gtin===_sessGtin});
      var _prodName=(_liveCard&&_liveCard.name)||s.name;
      if(_prodName)dlName=_prodName;
    }
    /* Способ валидации: поле method; у старых отчётов без него — по dlId. */
    var _valMethod=item.method;
    var methodLabel=_valMethod==='unit'?'<i class="ic ic-box" style="vertical-align:-3px;margin-right:4px"></i>Штучные КМ (скан)':_valMethod==='standalone'?'<i class="ic ic-scale" style="vertical-align:-3px;margin-right:4px"></i>Весовые КМ (скан)':'<i class="ic ic-download" style="vertical-align:-3px;margin-right:4px"></i>Из выгрузки с весов';
    var methodColor=_valMethod==='unit'?'var(--yellow)':_valMethod==='standalone'?'var(--accent2)':'var(--green)';
    var methodExtra=(dlDateTime?' &nbsp;·&nbsp; '+esc(dlDateTime):'')+(_sessGtin?' &nbsp;·&nbsp; GTIN: '+esc(_sessGtin):'');
    /* Статус "Нанесение"/"Оборот" считает сервер (reportDoc/circDoc): самый
       свежий документ партии по составу КМ (app/services/doc_link.py).
       Поля отчёта — запасной путь для старого сервера. Оператору не показываем. */
    var repDoc=(isAdminNow&&s.reportDoc)?s.reportDoc:null;
    var circDoc=(isAdminNow&&s.circDoc)?s.circDoc:null;
    /* Источник правды — документ, найденный сервером; нет его — не отправлен. */
    var repDocId=repDoc?repDoc.id:'';
    var circDocId=circDoc?circDoc.id:'';
    var repStatus=repDoc?(repDoc.status||'PENDING'):'';
    var circStatus=circDoc?(circDoc.status||'PENDING'):'';
    var repPositive=repStatus&&_stCls(repStatus)==='b-g';
    var circPositive=circStatus&&_stCls(circStatus)==='b-g';
    /* Зелёная — только когда подтверждены и "Нанесён", и "В обороте". */
    var rowBgFinal=isAdminNow?((repPositive&&circPositive)?'var(--green-bg)':'var(--red-bg)'):rowBg;
    /* Галочка выбора — только админу; stopPropagation, чтобы не открыть отчёт. */
    var chkHtml=isAdminNow?('<label onclick="event.stopPropagation()" title="Отметить для объединения" style="display:flex;align-items:center;padding-top:4px;flex-shrink:0"><input type="checkbox" class="valSessChk" value="'+String(s.id)+'" style="width:16px;height:16px;cursor:pointer" '+(_valMergeSel[String(s.id)]?'checked':'')+' onchange="valMergeToggle(\''+String(s.id)+'\',this)"></label>'):'';
    /* ── Карточка отчёта (колонки фиксированной ширины) ── */
    /* Цвет как у отчётов магазинов: красный — нужно отправить, жёлтый — документ
       ушёл и ждёт ответа ГИС МТ, зелёный — нанесён и в обороте. */
    var repSt=repDocId?hcState(_stCls(repStatus)):'none',circSt=circDocId?hcState(_stCls(circStatus)):'none';
    /* Ввод в оборот подписан и ждёт на сервере подтверждения нанесения */
    var cq=s.circQueue||null;
    var circQ=isAdminNow&&cq&&cq.state!=='error'&&(!circDocId||circSt==='bad');
    var circQErr=isAdminNow&&cq&&cq.state==='error'&&!circDocId;
    if(circQ)circSt='queue';
    if(circQErr)circSt='bad';
    var cqTip=cq?(circQErr?('Ввод в оборот из очереди не отправлен: '+(cq.error||'ошибка')+'. Нажмите «Оборот», чтобы отправить вручную')
      :('Подписан, отправится автоматически после подтверждения нанесения'
        +(cq.utilStatus?('\nСтатус нанесения: '+_stRu(cq.utilStatus)):'')
        +(cq.checkError?('\nСтатус не получен: '+cq.checkError):'')
        +(cq.checkedAt?('\nПроверено: '+String(cq.checkedAt).substring(11,16)):''))):'';
    var anyWait=repSt==='wait'||circSt==='wait'||circSt==='queue';
    /* Цвет карточки — как статусы везде: принят, ошибка, в обработке, готов к отправке с ВСД, не отправлен */
    var anyBad=repSt==='bad'||circSt==='bad'||!!circQErr;
    var vsdReady=isAdminNow&&!!(s.vsd&&s.vsd.found)&&!circQ&&(+s.okCount||0)>0&&(!circDocId||circSt==='bad');
    var hl=isAdminNow?((repPositive&&circPositive)?' is-done':anyBad?' is-bad':anyWait?' is-wait':vsdReady?' is-vsd':' is-new'):'';
    /* Кнопка шага: не отправлен / отказ — действие (красная), в обработке — жёлтая,
       подтверждён — зелёная (повторно не отправляется). */
    function stepBtn(st,fn,txt,okTxt,ic,title){
      if(st==='ok')return '<button type="button" class="vr-btn vs-btn is-ok" disabled title="'+esc(title+': подтверждено ГИС МТ')+'"><i class="ic ic-check"></i><span class="vs-tx">'+okTxt+'</span></button>';
      if(st==='queue')return '<button type="button" class="vr-btn vs-btn is-wait" disabled title="Ввод в оборот подписан и ждёт: сервер отправит его сам, как только ГИС МТ подтвердит нанесение"><i class="ic ic-clock"></i><span class="vs-tx">'+txt+'</span></button>';
      if(st==='wait')return '<button type="button" class="vr-btn vs-btn is-wait" disabled title="'+esc(title+': документ отправлен, ждём ответа ГИС МТ')+'"><i class="ic ic-clock"></i><span class="vs-tx">'+txt+'</span></button>';
      return '<button type="button" class="vr-btn vs-btn is-go" onclick="'+fn+'('+i+')" title="'+esc(st==='bad'?title+': ГИС МТ отклонила — отправить снова':'Отправить в «'+title+'»')+'"><i class="ic '+(st==='bad'?'ic-redo':ic)+'"></i><span class="vs-tx">'+txt+'</span></button>';
    }
    /* Шаг «Нанесение» / «Ввод в оборот»: статус и действие в одной плитке.
       Не отправлен или отклонён — плитка-кнопка «Отправить»; в обработке, в
       очереди или подтверждён — только статус. */
    function flowTile(st,fn,ic,label,stTxt,tip){
      var act=st!=='ok'&&st!=='wait'&&st!=='queue';
      var tone=st==='ok'?'ok':(st==='wait'||st==='queue')?'wait':st==='bad'?'bad':'go';
      var stIc=tone==='ok'?'ic-check':tone==='wait'?'ic-clock':tone==='bad'?'ic-close':ic;
      return '<button type="button" class="vr-fl is-'+tone+(act?'':' is-only')+'"'+(act?' onclick="'+fn+'('+i+')"':' tabindex="-1" aria-disabled="true"')+' title="'+esc(tip||'')+'">'
        +'<span class="vr-fl-ic"><i class="ic '+stIc+'"></i></span>'
        +'<span class="vr-fl-t">'+(act?'<b>'+label+'</b><span>'+esc(stTxt)+'</span>':'<b class="vr-fl-only">'+esc(stTxt)+'</b>')+'</span>'
        +(act?'<span class="vr-fl-go">'+(tone==='bad'?'Повторить':'Отправить')+'<i class="ic ic-right"></i></span>':'')
      +'</button>';
    }
    var fromPrint=s.source==='print';   /* сформирован при печати этикеток */
    var _scan=_valMethod==='unit'||_valMethod==='standalone';
    var fromTsd=s.source==='tsd';       /* собран на ТСД без сети (tsd.py) */
    var methodIc=fromPrint?'ic-printer':fromTsd?'ic-barcode':_scan?'ic-qr':'ic-download';
    /* Значок устройства, на котором сделан отчёт: ТСД, принтер, весы, сканер */
    var devIc=fromTsd?'ic-tsd':fromPrint?'ic-printer':_scan?'ic-barcode':'ic-scale';
    var methodTxt=fromPrint?'При печати':fromTsd?('Устройство'+(s.tsdDevice?' · '+s.tsdDevice:'')):_scan?'Сканирование':'Из выгрузки с весов';
    var kg=parseFloat(s.totalWgtKg)>0?_valKg(s.totalWgtKg):'';
    /* Тип товара: сервер (goodsType), иначе способ валидации, иначе карточка по GTIN. */
    var _gt=s.goodsType||(_valMethod==='unit'?'unit':_valMethod==='standalone'?'weight':'')||_goodsTypeOf(_sessGtin);
    function met(v,k,cls){return '<div class="vr-m'+(cls?' '+cls:'')+'" style="--n:'+String(v).length+'" title="'+esc(String(v))+' '+k+'"><b>'+v+'</b><span>'+k+'</span></div>'}
    function stp(label,id,st,ovr,doc){
      var cls=id?_stCls(st):'b-r';
      var txt=id?_stLabel(st,ovr):'Не отправлен';
      return '<div class="vr-step '+(cls==='b-g'?'ok':cls==='b-r'?'bad':'wait')+'">'+_valSentLabel(id,st,label,doc)+'<span class="vr-step-v">'+esc(txt)+'</span></div>';
    }
    /* Оператору: передан в ГИС МТ — только просмотр; не передан — можно довалидировать. */
    var lockTag=isAdminNow?'':(s.locked
      ?'<span class="vr-tag vr-lock" title="Отчёт передан в ГИС МТ — изменить нельзя, можно только посмотреть"><i class="ic ic-lock"></i>Передан: '+esc((s.lockedBy||[]).join(', ').toLowerCase())+'</span>'
      :'<span class="vr-tag vr-open" title="Отчёт ещё не передан в ГИС МТ — можно открыть и досканировать"><i class="ic ic-pencil"></i>Можно довалидировать</span>');
    return '<div class="vr-card vr2'+hl+(isAdminNow?'':' is-op')+(!isAdminNow&&s.locked?' is-locked':'')+'" onclick="valOpenSess('+i+')">'
      +(isAdminNow?'<label class="vr-chk" onclick="event.stopPropagation()" title="Отметить для объединения"><input type="checkbox" class="valSessChk" value="'+String(s.id)+'" '+(_valMergeSel[String(s.id)]?'checked':'')+' onchange="valMergeToggle(\''+String(s.id)+'\',this)"></label>':'')
      +'<div class="vr-main">'
        +'<div class="vr-name" title="'+esc(dlName)+'">'+esc(dlName)+'</div>'
        +'<div class="vr-tags">'
          +(s.productionDate?'<span class="vr-tag vr-tag-prod"><i class="ic ic-calendar"></i>Дата производства: '+esc(_fmtDMY(s.productionDate))+'</span>':'')
          +goodsTag(_gt,'vr-tag')

          +'<span class="vr-tag vr-m-'+(fromPrint?'print':fromTsd?'tsd':_scan?'scan':'download')+'"><i class="ic '+methodIc+'"></i>'+methodTxt+'</span>'
          +lockTag
        +'</div>'
        +_valPriorLine(s)
        +(isAdminNow?_valVsdLine(s.vsd,s.id):'')
        +'<div class="vr-sub">'
          +(dlDateTime?'<span><i class="ic ic-clock"></i>'+esc(dlDateTime)+'</span>':'')
          +(s.device?'<span><i class="ic '+(fromPrint?'ic-printer':'ic-scale')+'"></i>'+dev+'</span>':'')
          +(_sessGtin?'<span class="vr-mono">GTIN '+esc(_sessGtin)+'</span>':'')
          /* запрос с ТСД администратора «отправить в ГИС МТ» (tsd_admin.py) */
          +(isAdminNow&&s.sendReq?'<span class="vr-req" title="Запросил '+esc(s.sendReq.byName||s.sendReq.by||'')+(s.sendReq.device?' с «'+esc(s.sendReq.device)+'»':'')+'"><i class="ic ic-tsd"></i>запрошена отправка с ТСД</span>':'')
        +'</div>'
      +'</div>'
      +'<div class="vr-mid">'
        +'<div class="vr-mets">'
          +met(s.okCount,'КМ','ok')
          +(kg?met(kg,'кг','kg'):(_valMethod==='unit'||s.goodsType==='unit')?met(s.okCount,'шт','kg'):met('—','кг','zero'))
        +'</div>'
      +'</div>'
      +(isAdminNow?'<div class="vr-side vr-side2" onclick="event.stopPropagation()">'
        +'<div class="vr-flow">'
          +flowTile(repSt,'valSessToReport','ic-tag','Нанесение',repDocId?_stLabel(repStatus,{SUCCESS:'Нанесён'}):'Не отправлен',
              repDocId?_valDocTip(repDoc):'Отчёт о нанесении ещё не отправлен')
          +flowTile(circSt,'valSessToCirc','ic-refresh','Ввод в оборот',
              circQErr?'Ошибка очереди':circQ?(cq.checkError?'Нет связи с СУЗ':'Ждёт нанесения'):(circDocId?_stLabel(circStatus,{CHECKED_OK:'В обороте'}):'Не отправлен'),
              (circQ||circQErr)?cqTip:(circDocId?_valDocTip(circDoc):'Ввод в оборот ещё не отправлен'))
          /* Под шагами: кто создал отчёт, скачать CSV и удалить — маленькими кнопками */
          +'<div class="hc-acts hc-acts3 vr-acts3">'
            +(s.user_login?hcSender('Создал',s.user_login,devIc):'<span class="hc-sender"><span class="hc-sl"><i class="ic '+devIc+'"></i>Создал</span><span class="hc-sn"><b>—</b></span></span>')
            +'<span class="hc-acts3-b">'
            +'<button type="button" class="hc-ib" onclick="valDownloadSess('+i+')" title="Скачать коды отчёта в CSV" aria-label="Скачать CSV"><i class="ic ic-download"></i></button>'
            +'<button type="button" class="hc-ib is-del" onclick="valDelSess('+i+')" title="Удалить отчёт" aria-label="Удалить"><i class="ic ic-trash"></i></button></span>'
          +'</div>'
        +'</div></div>':'')
    +'</div>';
  }).join('');
  /* Шапка «выбрать все» — только админу. */

  _renderPagination('valSavedPagination',_valSessPageState,pg.totalPages,'valSessGoPage');
  _valMergeBtnUpd();
  if(isAdminNow)_valVsdCheckExcess(_valListSeq);
}
async function _valVsdCheckExcess(seq){
  var seen={},uuids=[];
  _valSessions.forEach(function(s){
    var u=s&&s.vsd&&s.vsd.found&&s.vsd.uuid;
    var done=s&&s.circDoc&&_stCls(s.circDoc.status)==='b-g';
    if(!u||done||seen[u])return;
    seen[u]=1;uuids.push(u);
  });
  if(!uuids.length)return;
  var r;
  try{r=await(await fetch('/api/vetis/vsd/excess',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuids:uuids})})).json()}catch(e){return}
  if(seq!==_valListSeq||!r||!r.items)return;
  var list=$('valSavedList');if(!list)return;
  Object.keys(r.items).forEach(function(u){
    var info=r.items[u];if(!info)return;
    var bad=info.vsdStatus==='WITHDRAWN',over=!bad&&!!info.isOverproduction;
    if(!bad&&!over)return;
    var pct=info.overproductionPercent?(' +'+info.overproductionPercent+'%'):'';
    var cls=bad?'is-bad':'is-warn';
    var txt=bad?'аннулирован':'превышение'+pct;
    var tip=bad?'ВСД аннулирован в «Меркурии» (WITHDRAWN) — ГИС МТ отклонит ввод в оборот':'Превышение объёма производства по ВСД'+pct;
    Array.prototype.slice.call(list.querySelectorAll('.vsdb[data-vsd-uuid]')).forEach(function(el){
      if(el.getAttribute('data-vsd-uuid')!==u)return;
      var h=el.querySelector('.vsdb-h');if(!h||h.querySelector('.vsdb-ex'))return;
      h.insertAdjacentHTML('beforeend','<span class="vsdb-ex '+cls+'" title="'+esc(tip)+'">'+esc(txt)+'</span>');
    });
  });
}

/* opts.keepOpen — не закрывать экран: valToReport/valToCirc сразу после
   сохранения берут коды из состояния. */
async function valSave(opts){
  if(!_valReport.length){toast('Нет данных для сохранения','e');return}
  var ok=Object.keys(_valOk).length;
  var pending=_valReport.length-ok-_valFails.length;
  var totalWgtG=_valMassG();   /* штучный — по весу штуки из карточки */
  var _vPG='';var _vF=_valReport.find(function(r,i){return _valOk[i]});
  if(_vF&&_vF.gtin){var _vC=cat.find(function(c){return c.gtin===_vF.gtin});if(_vC)_vPG=_vC.productGroup||'';}
  /* Берём данные о выгрузке (кто выгрузил, с каких весов) */
  var _dlInfo=dlHist.find(function(d){return d.id===_valDlId});
  var _prodDate=_valProdDate;
  /* Дата производства (_valProdDate) подтверждается при каждом сохранении;
     без окна — только служебно (keepOpen) и если дата уже есть. */
  if(!(opts&&opts.keepOpen&&_prodDate)){
    _prodDate=await askProdDateModal(null,_prodDate);
    _valSetProdDate(_prodDate);
  }
  var sess={id:(_valSavedSessId||Date.now()),date:new Date().toISOString(),dlId:_valDlId,dlName:_valDlName,task_id:_valTaskId||null,
    /* Способ валидации фиксируем явно: 'standalone' — весовые без выгрузки
       (совместимость), 'unit' — штучные. */
    /* _valUnitMode выставляется по карточке первого кода (_valGoodsIsWeight). */
    method:(_valDlId?'download':(_valUnitMode?'unit':'standalone')),
    total:_valReport.length,okCount:ok,failCount:_valFails.length,dupCount:_valDups,pendingCount:pending,
    totalWgtKg:(totalWgtG/1000).toFixed(3),productGroup:_vPG,productionDate:_prodDate,
    user_id:(_currentUser?_currentUser.id:''),user_login:(_currentUser?_currentUser.login:''),
    device:(_dlInfo?_dlInfo.device:''),
    scanned:_valScanned.slice(),okMap:Object.assign({},_valOk),fails:_valFails.slice(),
    /* goodsType — тип строки на момент валидации (карточка может измениться);
       у старых записей пусто, читающая сторона берёт method. */
    report:_valReport.map(function(r,i){return{code:r.code||'',name:r.name||'',weight:r.weight||0,gtin:r.gtin||'',goodsType:r.goodsType||'',scanned:_valOk[i]||null}})};
  /* черновик этого отчёта сервер удалит в том же запросе (см. val_drafts.py) */
  if(typeof _vdId!=='undefined'&&_vdId)sess.draftId=_vdId;
  try{
    var r=await(await fetch('/api/val-sessions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(sess)})).json();
    if(r.ok){
      /* Запоминаем ID — повторное сохранение этой же сессии заменит запись, а не создаст новую */
      _valSavedSessId=sess.id;
      _vdDone();
      _valAutoDownload(sess);
      var msg=(r.replaced?'\u2705 \u041e\u0431\u043d\u043e\u0432\u043b\u0435\u043d\u043e: ':'\u2705 \u0421\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u043e: ')+ok+' \u0441\u043e\u0432\u043f\u0430\u043b\u043e, '+_valFails.length+' \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u043e';
      toast(msg,'s');
      /* Коды уже наносились / вводились в оборот / были в другом отчёте */
      if(r.priorText)toast(''+r.priorText+' — проверьте, не сканировали ли товар второй раз','w',9000);
      /* Отчёт сохранён — автоматически помечаем выгрузку «обработана»
         (как dlToggleProcessed в downloads.js, без диалога). */
      if(_valDlId){
        try{
          var pr=await(await fetch(`/api/downloads/${_valDlId}/processed`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({processed:true,processedBy:(_currentUser?_currentUser.login:'')})})).json();
          var _dh=dlHist.find(function(x){return x.id===_valDlId});
          if(_dh){_dh.processed=true;_dh.processedBy=pr.processedBy||'';_dh.processedAt=pr.processedAt||''}
        }catch(e){}
      }
      /* Закрываем экран и уходим в список, чтобы не сканировать «в никуда»;
         состояние сбрасываем. */
      if(!(opts&&opts.keepOpen))opFlash('Отчёт сохранён',ok+' КМ проверено'+(_prodDate?' · дата производства '+_fmtDMY(_prodDate):''),'ok',true);
      if(!(opts&&opts.keepOpen))_valCloseAfterSave();
    }
    else if(r.locked)toast(''+(r.error||'Отчёт уже передан в ГИС МТ — изменить его нельзя'),'e',6000);
    else toast('\u274c '+(r.error||'\u041e\u0448\u0438\u0431\u043a\u0430 \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u044f'),'e',7000);
  }catch(e){toast('\u274c '+e.message,'e')}
}

/* ВСД в карточках — после каждого обновления «Ветеринарных документов»
   (по расписанию или кнопкой «Обновить»): пока список открыт, раз в 30 с
   сверяем время последней загрузки ВСД и перечитываем страницу. */
var _vsdSyncSeen=null;
async function _valVsdSyncCheck(){
  if(!(_currentUser&&_currentUser.role==='admin')||document.hidden)return;
  var sec=$('s-hist-valrep');if(!sec||!sec.classList.contains('active'))return;
  try{
    var r=await(await fetch('/api/vetis/sync-state')).json();
    var ts=(r&&r.lastSync)||'';
    if(_vsdSyncSeen!==null&&ts!==_vsdSyncSeen&&!(document.activeElement&&document.activeElement.classList.contains('vr-vsdl-sel')))_valFetchPage();
    _vsdSyncSeen=ts;
  }catch(e){}
}
setInterval(_valVsdSyncCheck,30000);
