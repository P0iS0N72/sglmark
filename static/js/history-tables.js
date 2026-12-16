/* Масса в истории отчётов: valWeightKg / totalWeightKg с сервера, иначе — по
   сохранённым кодам (AI 3103). Штучный товар — «шт», неизвестная масса — прочерк, не ноль. */
function _histKg(h){
  if(typeof h.valWeightKg==='number'&&h.valWeightKg>0)return h.valWeightKg.toFixed(3);
  if(typeof h.totalWeightKg==='number'&&h.totalWeightKg>0)return h.totalWeightKg.toFixed(3);
  var codes=h.codes||[];
  var g=0;
  for(var i=0;i<codes.length;i++){
    var c=typeof codes[i]==='string'?codes[i]:(codes[i]&&codes[i].code)||'';
    var m=c.match(/3103(\d{6})/);
    if(m)g+=parseInt(m[1],10);
  }
  if(g)return (g/1000).toFixed(3);
  if(h.goodsType==='unit')return '<span title="Штучный товар — масса не применяется, количество в соседней колонке" style="color:var(--text-dim)">шт</span>';
  return '—';
}
/* Ячейка «кг» карточки документа; штучный без веса в карточке — прочерк. */
function _histKgMet(h){var kg=_histKg(h);return {v:(kg&&kg!=='—'&&kg.indexOf('<')<0)?kg:'—',k:'кг',c:'kg'}}
/* ══ HISTORY TABLES ══
   Таблицы истории: отчёты о нанесении, ввод и вывод из оборота — списки,
   фоновый опрос статусов, удаление. Не ES-module: функции глобальные.
   Здесь же общий словарь статусов _stRu/_stCls/_stLabel. */
var utilHist=[],circHist=[],withdrawHist=[];
/* Списки приходят с сервера постранично (/api/{вид}-history/page): поиск,
   отбор по состоянию и страницы считает сервер — тысячи документов не
   уходят в браузер целиком. utilHist/circHist/withdrawHist — текущая страница. */
var _utilPageState={page:1},_circPageState={page:1},_withdrawPageState={page:1};
var _histRes={util:null,circ:null,withdraw:null},_histSeq={util:0,circ:0,withdraw:0},_histTmr={};
function _histPS(kind){return kind==='util'?_utilPageState:kind==='circ'?_circPageState:_withdrawPageState}
function _histSet(kind,items){if(kind==='util')utilHist=items;else if(kind==='circ')circHist=items;else withdrawHist=items}
async function _histLoad(kind){
  var st=_histPS(kind),per=st.perPage||PAGE_SIZE,seq=++_histSeq[kind];
  var q=(($(kind+'HistSearch')||{}).value||'').trim();
  var url='/api/'+kind+'-history/page?page='+(st.page||1)+'&limit='+(per===Infinity?0:per)
    +'&q='+encodeURIComponent(q)+'&state='+encodeURIComponent(lfVal(kind));
  if(_currentUser&&_currentUser.role==='operator')url+='&user_id='+encodeURIComponent(_currentUser.id);
  var r=await(await fetch(url)).json();
  if(seq!==_histSeq[kind]||!r||!r.items)return false;   /* пришёл более поздний запрос */
  _histRes[kind]=r;st.page=r.page;st.total=r.total;_histSet(kind,r.items);
  return true;
}
function _histSkel(tbId,cols){var t=$(tbId);if(t&&!t.querySelector('.hc-tr'))t.innerHTML='<tr class="tbl-empty"><td colspan="'+cols+'">Загрузка...</td></tr>'}
async function lUtilHist(){_histSkel('utilHistTB3',8);try{if(await _histLoad('util'))rUtilHist()}catch(e){}}
async function lCircHist(){_histSkel('circHistTB3',7);try{if(await _histLoad('circ'))rCircHist()}catch(e){}}
async function lWithdrawHist(){_histSkel('withdrawHistTB3',9);try{if(await _histLoad('withdraw'))rWithdrawHist()}catch(e){}}
/* Страница / поиск / фильтр: запрос к серверу; набор в поиске — с паузой */
function _histGo(kind,p){
  _histPS(kind).page=p;clearTimeout(_histTmr[kind]);
  var fn=kind==='util'?lUtilHist:kind==='circ'?lCircHist:lWithdrawHist;
  _histTmr[kind]=setTimeout(fn,document.activeElement&&document.activeElement.id===kind+'HistSearch'?250:0);
}
/* Ошибка документа простыми словами — под заголовком карточки (gismt-errors.js) */
function _histNote(h,c){
  if(c!=='b-r')return '';
  var errs=(h.errors||[]).slice();if(!errs.length&&h.error)errs=[h.error];
  if(!errs.length)errs=[h.status||''];
  return gmRowsHtml(errs,h.errorsCnt);
}
/* Пусто / ничего не найдено / панель фильтра со счётчиками сервера */
function _histHead(kind,tbId,cols,emptyTxt,segs,selId){
  var tb=$(tbId),r=_histRes[kind],pgEl=$(tbId+'Pagination');
  if(!r||!r.all){lfBar(kind+'Lfb',kind,null);tb.innerHTML='<tr class="tbl-empty"><td colspan="'+cols+'" style="text-align:center;padding:12px;color:var(--text-dim)">'+emptyTxt+'</td></tr>';if(pgEl)pgEl.innerHTML='';return false}
  var c=r.counts||{};
  lfBar(kind+'Lfb',kind,{all:{id:selId,onchange:"hToggle('"+kind+"',this.checked)"},
    segs:[['','Все',c['']||0]].concat(segs.map(function(s){return [s[0],s[1],c[s[0]]||0,s[0]]})),go:kind+'GoPage(1)'});
  if(!r.items.length){tb.innerHTML='<tr class="tbl-empty"><td colspan="'+(cols+1)+'" style="text-align:center;padding:12px;color:var(--text-dim)">Ничего не найдено</td></tr>';if(pgEl)pgEl.innerHTML='';return false}
  return true;
}
function _stRu(s){const m={
ACTIVE:'Активен',EXHAUSTED:'Исчерпан',EXPIRED:'Истёк',CLOSED:'Закрыт',CREATED:'Создан',
READY:'Готов',APPLIED:'Применён',PARTIALLY_APPLIED:'Частично применён',COMPLETED:'Завершён',
PARTIALLY:'Частично обработан',
ERROR:'Ошибка',NOT_FOUND:'Не найден',VERIFIED:'Проверен',NOT_VALID:'Невалиден',
AWAITING:'Ожидание',DRAFT:'Черновик',PENDING:'Обработка',SUCCESS:'Успешно',FAILED:'Ошибка',
/* UNKNOWN — документ отправлен, но ответ ГИС МТ не получен (тайм-аут):
   ГИС МТ могла его принять. */
UNKNOWN:'Ответ не получен',
REJECTED:'Отклонён',SENT:'Отправлен',IN_PROGRESS:'Обработка',CHECKED_OK:'Обработан',
CHECKED_NOT_OK:'Обработан с ошибками',PARSE_ERROR:'Ошибка формата',
WAIT_FOR_CONTINUATION:'Ожидание продолжения',WAIT_ACCEPTANCE:'Ожидание приёмки',
ACCEPTED:'Принят',CANCELLED:'Отменён',PROCESSING:'Обработка',UNDEFINED:'Не определён',
/* Из справочников ГИС МТ и СУЗ */
PROCESSING_ERROR:'Техническая ошибка',FAILED:'Обработан с ошибкой',
PARTIALLY:'Обработан частично',DRAFT:'Черновик',CHECK:'Проверка метаданных',
INTRODUCED:'Введён в оборот',RETIRED:'Выбыл',EMITTED:'Эмитирован',
APPLIED_NOT_PAID:'Применён (не оплачен)',DISAGGREGATION:'Расформирован',
DISAGGREGATED:'Расформирован',WRITTEN_OFF:'Списан',RESERVED:'Зарезервирован',
UTILISATION_REPORT_SENT:'Отчёт отправлен',UTILISATION_REPORT_ACCEPTED:'Отчёт принят',
UTILISATION_REPORT_REJECTED:'Отчёт отклонён',
READY_TO_SEND:'Готов к отправке',WAIT_FOR_RESPONSE:'Ожидание ответа',
RESPONSE_RECEIVED:'Ответ получен',RESPONSE_ERROR:'Ошибка ответа',
SHIPPED:'Отгружен',RECEIVED:'Получен',RETURNED:'Возвращён',
BLOCKED:'Заблокирован',UNBLOCKED:'Разблокирован',
WAIT_ENRICHMENT:'Ожидание обогащения',ENRICHED:'Обогащён',
CONFIRMED:'Подтверждён',DECLINED:'Отклонён',
SIGNED:'Подписан',UNSIGNED:'Не подписан',
APPROVED:'Одобрен',DISAPPROVED:'Не одобрен',
PARTIAL:'Частично',FULL:'Полностью',
WAIT_PARTICIPANT_REGISTRATION:'Ожидание регистрации',
WAIT_FOR_DATA:'Ожидание данных',DATA_RECEIVED:'Данные получены',
PRINTED:'Напечатан',AGGREGATED:'Агрегирован',
UPLOADED:'Загружен',DOWNLOADED:'Выгружен',
MARKED:'Промаркирован',UNMARKED:'Не промаркирован',
CODES_RECEIVED:'Коды получены',CODES_SENT:'Коды отправлены',
OWN_PRODUCTION:'Собственное производство',
IMPORT:'Импорт',CONTRACT_PRODUCTION:'Контрактное производство'
};return m[s]||s||'?'}
/* PARTIALLY жёлтый, а не красный и не зелёный: часть кодов отчёта
   принята, часть нет — это повод открыть квитанцию, а не вывод. */
/* Зелёный — только конечные положительные статусы (нанесён, обработан);
   «Отправлен», «Принят» и прочие промежуточные — оранжевые (в обработке). */
function _stCls(s){return s==='SUCCESS'||s==='CHECKED_OK'?'b-g':s==='FAILED'||s==='REJECTED'||s==='CHECKED_NOT_OK'||s==='PARSE_ERROR'||s==='PROCESSING_ERROR'||s==='CANCELLED'?'b-r':'b-y'}
function utilGoPage(p){_histGo('util',p)}
function rUtilHist(){_renderUtilTo('utilHistTB3')}
/* Кто отправил документ: логин из записи, иначе — по user_id из списка пользователей. */
function _hcWho(h){
  var w=h.user_login||h.userLogin||h.user||'';
  if(!w&&h.user_id&&typeof _usersDb!=='undefined'){var u=_usersDb.find(function(x){return x.id===h.user_id});if(u)w=u.login||u.name||''}
  return w;
}
/* Подпись статуса для контекста документа (SUCCESS у нанесения — «Нанесён»);
   общий _stRu() не трогаем — там те же коды означают другое. */
function _stLabel(status,overrides){return overrides[status]||_stRu(status)}
function _renderUtilTo(tbId){const tb=$(tbId);if(!tb)return;
if(!_histHead('util',tbId,8,'Нет отчётов',[['ok','Нанесены'],['wait','В обработке'],['bad','Ошибка']],'utilSelAll'))return;
/* Индекс i в onclick — индекс в utilHist (текущая страница с сервера) */
var items=utilHist.map(function(h,idx){return{h:h,origIdx:idx}});
hcTable(tb);
var _keep=_hcKeepSel(tb,'utilSelAll');
tb.innerHTML=items.map((item)=>{const h=item.h,i=item.origIdx;const c=_stCls(h.status);
return hcRow({state:hcState(c),onclick:"showHistCodes('util',"+i+")",
  chk:'<input type="checkbox" class="hChk-util" data-idx="'+i+'" onchange="hChkUpd(\'util\')">',
  title:h.name?esc(h.name):'<span class="hc-noname">Отчёт о нанесении</span>',titleText:h.name||'',
  tags:[hcGroup(h.productGroup),goodsTag(h.goodsType||_goodsTypeOf(h.gtin),'hc-tag')],
  sub:['<span><i class="ic ic-clock"></i>'+esc(hcDate(h.createdAt))+'</span>',(h.gtin?'<span class="hc-mono">GTIN '+esc(h.gtin)+'</span>':''),'<span class="hc-mono hc-id" title="ID запроса в ГИС МТ">ID '+esc(h.reportId||'—')+'</span>'],
  mets:[{v:h.count||0,k:'КМ',c:'ok'},_histKgMet(h)],
  note:_histNote(h,c),
  status:[{label:'',txt:esc(_stLabel(h.status,{SUCCESS:'Нанесён'})),cls:hcState(c),who:_hcWho(h),whoLabel:'Отправил'}],
  acts:'<button type="button" class="hc-ib is-del" onclick="delUtilItem('+i+')" title="Удалить" aria-label="Удалить"><i class="ic ic-trash"></i></button>'})}).join('');
_keep();
_renderPagination('utilHistTB3Pagination',_utilPageState,_histRes.util.pages,'utilGoPage');
}

/* Фоновый опрос нефинальных статусов — раз в минуту, тихо, не более
   MAX_PER_CYCLE запросов за цикл, чтобы не устроить лавину к True API. */
/* Финальные статусы документов True API — как FINAL_DOC_STATUSES в app/services/doc_link.py */
var _FINAL_DOC_STATUSES=['CHECKED_OK','CHECKED_NOT_OK','PARSE_ERROR','PROCESSING_ERROR','REJECTED','CANCELLED'];
/* У отчёта о нанесении свой словарь (reportStatus СУЗ, Таблица 268) — финальные статусы иные */
var _FINAL_UTIL_STATUSES=['SUCCESS','REJECTED','FAILED','PARTIALLY'];
function _isPendingDocStatus(s){return !_FINAL_DOC_STATUSES.includes(s)}
function _isPendingUtilStatus(s){return !_FINAL_UTIL_STATUSES.includes(s)}

/* ══ ТОЧЕЧНЫЕ ОПЕРАЦИИ НАД ИСТОРИЕЙ ══
   Удаление и статус — по одной записи (app/routers/history.py), а не отправкой
   всего списка: параллельные отправки затирали бы чужие изменения. */
async function _histDelete(kind,rec,list,render,reload){
  if(!await confirmDialog('Удалить эту запись из истории?'))return;
  var id=rec&&(rec.id||rec.reportId||rec.docId);
  if(!id){await reload();return}
  try{
    var r=await(await fetch('/api/'+kind+'-history/'+encodeURIComponent(String(id))
      +'?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),{method:'DELETE'})).json();
    /* Страница с сервера: после удаления — перечитать её (подтянется следующая запись) */
    if(r&&r.ok)toast('Удалено','s');
    await reload();
  }catch(e){await reload()}
}

/* Подстраховка: сервер сохраняет статус сам в обработчике проверки. */
function _histSaveStatus(kind,rec){
  var id=rec&&(rec.id||rec.reportId||rec.docId);
  if(!id)return;
  fetch('/api/'+kind+'-history/'+encodeURIComponent(String(id))+'/status',
    {method:'PUT',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({status:rec.status||''})}).catch(function(){});
}

/* Полная запись документа с телом и кодами — в списке их нет ради объёма. */
async function histFull(kind,rec){
  if(!rec)return rec;
  if(!rec.hasDetails||rec.productDoc||rec.codes)return rec;
  var id=rec.id||rec.reportId||rec.docId;
  if(!id)return rec;
  try{
    var full=await(await fetch('/api/'+kind+'-history/'+encodeURIComponent(String(id)))).json();
    if(full&&full.ok!==false)Object.keys(full).forEach(function(k){rec[k]=full[k]});
  }catch(e){}
  return rec;
}

var _historyPollTimer=null;
function _startHistoryStatusPoller(){
  if(_historyPollTimer)return;
  _historyPollTimer=setInterval(_pollPendingStatuses,60000);
  setTimeout(_pollPendingStatuses,8000);
}
async function _pollPendingStatuses(){
  if(!_currentUser||_currentUser.role!=='admin')return;
  /* Сервер отдаёт только свежие документы с нефинальным статусом — списки
     целиком больше не перечитываются раз в минуту. */
  var MAX_PER_CYCLE=5,jobs=[],kinds=['util','circ','withdraw'];
  var lists=await Promise.all(kinds.map(function(k){
    return fetch('/api/'+k+'-history/pending?limit='+MAX_PER_CYCLE).then(function(r){return r.json()}).catch(function(){return []})}));
  kinds.forEach(function(k,n){(lists[n]||[]).forEach(function(rec){if(jobs.length<MAX_PER_CYCLE)jobs.push([k,rec])})});
  if(!jobs.length)return;
  var res=await Promise.all(jobs.map(function(j){return _chkHistSt(j[0],j[1])}));
  var touched={};jobs.forEach(function(j,n){if(res[n])touched[j[0]]=1});
  if(touched.util&&$('utilHistTB3'))lUtilHist();
  if(touched.circ&&$('circHistTB3'))lCircHist();
  if(touched.withdraw&&$('withdrawHistTB3'))lWithdrawHist();
  if(Object.keys(touched).length&&typeof _renderValSessions==='function')_renderValSessions();
}
/* Тихая проверка статуса одного документа; true — статус сменился. Сервер
   сохраняет его сам в обработчике проверки. «Не найден» у свежего документа —
   задержка индексации ГИС МТ: «Ожидание». */
async function _chkHistSt(kind,rec){
  try{
    if(kind==='util'){
      if(!rec.reportId)return false;
      var r=await(await fetch('/api/suz/report/'+encodeURIComponent(rec.reportId)+'/status')).json();
      if(r.ok&&r.status&&r.status!==rec.status){rec.status=r.status;return true}
      return false;
    }
    if(!rec.docId)return false;
    var pg=rec.productGroup||'meat';
    var d=await(await fetch('/api/suz/circ/'+encodeURIComponent(rec.docId)+'/status?pg='+encodeURIComponent(pg))).json();
    if(d.ok&&d.status&&d.status!==rec.status){rec.status=d.status;_histSaveStatus(kind,rec);return true}
    if(!d.ok&&(d.error||'').toLowerCase().includes('не найден')&&rec.status!=='AWAITING'){rec.status='AWAITING';_histSaveStatus(kind,rec);return true}
  }catch(e){/* тихо — следующая попытка в следующем цикле */}
  return false;
}
async function delUtilItem(idx){event?.stopPropagation();await _histDelete('util',utilHist[idx],utilHist,rUtilHist,lUtilHist)}
function circGoPage(p){_histGo('circ',p)}
function rCircHist(){_renderCircTo('circHistTB3')}
function _renderCircTo(tbId){const tb=$(tbId);if(!tb)return;
if(!_histHead('circ',tbId,7,'Нет записей',[['ok','В обороте'],['wait','В обработке'],['bad','Ошибка']],'circSelAll'))return;
var items=circHist.map(function(h,idx){return{h:h,origIdx:idx}});
hcTable(tb);
var _keep=_hcKeepSel(tb,'circSelAll');
tb.innerHTML=items.map((item)=>{const h=item.h,i=item.origIdx;const gn=pgName(h.productGroup);
/* Число разных товаров в документе считает сервер (gtinCount) */
let moreCount=(h.gtinCount||0)>1?(h.gtinCount-1):0;
const displayName=moreCount?'Групповой ввод в оборот ('+(moreCount+1)+' товара)':(h.name?esc(h.name):'<span class="hc-noname">Ввод в оборот</span>');
const c=_stCls(h.status);
return hcRow({state:hcState(c),onclick:"showHistCodes('circ',"+i+")",
  chk:'<input type="checkbox" class="hChk-circ" data-idx="'+i+'" onchange="hChkUpd(\'circ\')">',
  title:displayName,titleText:h.name||'',
  tags:[hcGroup(h.productGroup),moreCount?'':goodsTag(h.goodsType||_goodsTypeOf(h.gtin),'hc-tag')],
  sub:['<span><i class="ic ic-clock"></i>'+esc(hcDate(h.createdAt))+'</span>',(h.gtin&&!moreCount?'<span class="hc-mono">GTIN '+esc(h.gtin)+'</span>':''),'<span class="hc-mono hc-id" title="ID запроса в ГИС МТ">ID '+esc(h.docId||'—')+'</span>'],
  mets:[{v:h.count||0,k:'КМ',c:'ok'},_histKgMet(h)],
  note:_histNote(h,c),
  status:[{label:'',txt:esc(_stLabel(h.status,{CHECKED_OK:'В обороте'})),cls:hcState(c),who:_hcWho(h),whoLabel:'Ввёл в оборот'}],
  acts:'<button type="button" class="hc-ib is-del" onclick="delCircItem('+i+')" title="Удалить" aria-label="Удалить"><i class="ic ic-trash"></i></button>'})}).join('');
_keep();
_renderPagination('circHistTB3Pagination',_circPageState,_histRes.circ.pages,'circGoPage');
}

async function delCircItem(idx){event?.stopPropagation();await _histDelete('circ',circHist[idx],circHist,rCircHist,lCircHist)}

function withdrawGoPage(p){_histGo('withdraw',p)}
function rWithdrawHist(){_renderWithdrawTo('withdrawHistTB3')}
function _renderWithdrawTo(tbId){const tb=$(tbId);if(!tb)return;
if(!_histHead('withdraw',tbId,9,'Нет записей',[['ok','Выбыли'],['wait','В обработке'],['bad','Ошибка']],'withdrawSelAll'))return;
var items=withdrawHist.map(function(h,idx){return{h:h,origIdx:idx}});
hcTable(tb);
var _keep=_hcKeepSel(tb,'withdrawSelAll');
tb.innerHTML=items.map((item)=>{const h=item.h,i=item.origIdx;const gn=pgName(h.productGroup);
/* Число товаров в документе: products_summary из записи, иначе gtinCount от сервера */
let moreCount=0;
if(h.products_summary&&h.products_summary.length>1){
  moreCount=h.products_summary.length-1;
}else if((h.gtinCount||0)>1){
  moreCount=h.gtinCount-1;
}
const displayName=moreCount?'Групповой вывод из оборота ('+(moreCount+1)+' товара)':(h.name?esc(h.name):'<span class="hc-noname">Вывод из оборота</span>');
const c=_stCls(h.status);
return hcRow({state:hcState(c),onclick:"showHistCodes('withdraw',"+i+")",
  chk:'<input type="checkbox" class="hChk-withdraw" data-idx="'+i+'" onchange="hChkUpd(\'withdraw\')">',
  title:displayName,titleText:h.name||'',
  tags:[hcGroup(h.productGroup),'<span class="hc-tag"><i class="ic ic-undo"></i>'+esc(WD_RULES.actionsShort[h.action]||h.action||'—')+'</span>'],
  sub:['<span><i class="ic ic-clock"></i>'+esc(hcDate(h.createdAt))+'</span>',(h.gtin&&!moreCount?'<span class="hc-mono">GTIN '+esc(h.gtin)+'</span>':''),'<span class="hc-mono hc-id" title="ID запроса в ГИС МТ">ID '+esc(h.docId||'—')+'</span>'],
  mets:[{v:h.count||0,k:'КМ',c:'ok'}],
  note:_histNote(h,c),
  status:[{label:'',txt:esc(_stLabel(h.status,{CHECKED_OK:'Выбыл'})),cls:hcState(c),who:_hcWho(h),whoLabel:'Вывел'}],
  acts:'<button type="button" class="hc-ib is-del" onclick="delWithdrawItem('+i+')" title="Удалить" aria-label="Удалить"><i class="ic ic-trash"></i></button>'})}).join('');
_keep();
_renderPagination('withdrawHistTB3Pagination',_withdrawPageState,_histRes.withdraw.pages,'withdrawGoPage');
}

async function delWithdrawItem(idx){event?.stopPropagation();await _histDelete('withdraw',withdrawHist[idx],withdrawHist,rWithdrawHist,lWithdrawHist)}
