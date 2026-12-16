/* ══ ORDERS (заказы кодов маркировки, баланс, остаток КМ) ══
 * Использует общие $/esc/toast/confirmDialog/_currentUser/cat/pgs/nav и
 * _isTokenExpiredError/_autoReauth (из app.js). */
async function lOrd(){try{ords=await(await fetch('/api/orders')).json();rOrd()}catch{}}

/* Баланс по товарным группам (True API /elk/product-groups/balance/all).
   Показываем только группы с балансом или договором — без полусотни пустых строк. */
function openBalanceModal(){
  $('balanceModal').classList.add('open');
  lBalanceModal();
}
async function lBalanceModal(){
  var tb=$('balanceModalTB');if(!tb)return;
  var hasRows=!!tb.querySelector('tr:not(.tbl-empty)');
  for(let attempt=0;attempt<2;attempt++){
    if(attempt===0&&!hasRows){
      tb.innerHTML='<tr class="tbl-empty"><td colspan="2" style="text-align:center;color:var(--text-dim)">Загрузка...</td></tr>';
    }else if(attempt>0){
      tb.innerHTML='<tr class="tbl-empty"><td colspan="2" style="text-align:center;color:var(--yellow)">Токен обновлён, повторная загрузка...</td></tr>';
    }
    try{
      var r=await(await fetch('/api/suz/balance')).json();
      if(!r.ok){
        var err=r.error||'';
        if(_isTokenExpiredError(err)&&attempt===0){
          tb.innerHTML='<tr class="tbl-empty"><td colspan="2" style="text-align:center;color:var(--yellow)">Токен истёк, обновляю автоматически...</td></tr>';
          const ok=await _autoReauth();
          if(ok)continue;
          tb.innerHTML='<tr class="tbl-empty"><td colspan="2" style="text-align:center;color:var(--red)">Не удалось обновить токен. Перейдите в «Подключение СУЗ» → «Проверить подключение»</td></tr>';
          return;
        }
        tb.innerHTML='<tr class="tbl-empty"><td colspan="2" style="text-align:center;color:var(--red)">'+esc(err||'Не удалось получить баланс')+'</td></tr>';
        if(r.attempts&&r.attempts.length){
          setTimeout(function(){alert('Баланс — ни один путь True API не сработал:\n\n'+r.attempts.map((a,i)=>(i+1)+'. '+a).join('\n'));},50);
        }
        return;
      }
      var rows=(r.balances||[]).filter(function(b){return b.balanceKopecks||b.contractId});
      if(!rows.length){tb.innerHTML='<tr class="tbl-empty"><td colspan="2" style="text-align:center;color:var(--text-dim)">Нет подключённых товарных групп с балансом</td></tr>';return}
      rows.sort(function(a,b){return (b.balanceRub||0)-(a.balanceRub||0)});
      var total=rows.reduce(function(s,b){return s+(b.balanceRub||0)},0);
      tb.innerHTML=rows.map(function(b){
        var low=b.balanceRub<1000;
        return '<tr><td>'+esc(b.name)+'</td><td style="text-align:right;font-weight:700;color:'+(low?'var(--yellow)':'var(--green)')+'">'+b.balanceRub.toLocaleString('ru-RU')+' ₽</td></tr>';
      }).join('')+'<tr class="total-row"><td>Итого</td><td style="text-align:right">'+total.toLocaleString('ru-RU')+' ₽</td></tr>';
      return;
    }catch(e){tb.innerHTML='<tr class="tbl-empty"><td colspan="2" style="text-align:center;color:var(--red)">'+esc(e.message)+'</td></tr>';return}
  }
  return;
}
var _ordPageState={page:1};
function ordGoPage(p){_ordPageState.page=p;rOrd()}
/* Состояние заказа: коды получены (лежат в заказе или уже переданы в остаток), ждём, ошибка */
/* Коды, оставленные в заказе, — в «Остаток КМ»; заказ удаляется (не задваиваются) */
async function oToStock(id){
  var o=ords.find(function(x){return x.id===id});if(!o)return;
  if(!await confirmDialog('Отправить '+(o.codesCount||0)+' КМ из заказа в «Остаток КМ»?\nЗаказ после этого удалится — коды останутся только в остатке.',{title:'В остаток',okText:'Отправить'}))return;
  try{
    var r=await(await fetch('/api/orders/'+encodeURIComponent(id)+'/to-stock?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),{method:'POST'})).json();
    if(!r.ok){toast(''+(r.error||'Не удалось'),'e');return}
    toast(''+r.count+' КМ переданы в остаток','s');
    var dm=$('ordDetailModal');if(dm)dm.classList.remove('open');
    await lOrd();
  }catch(e){toast(''+e.message,'e')}
}
function _ordSt(o){return ((o.codesCount||0)>0||(o.codesCleared||0)>0)?'ok':o.kmStatus==='error'?'bad':'wait'}
function _ocMsg(t,sub){return '<div class="ct-empty"><span class="ct-empty-ic"><i class="ic ic-clipboard"></i></span><b>'+t+'</b>'+(sub?'<span>'+sub+'</span>':'')+'</div>'}
function rOrd(){const tb=$('ordTB');if(!tb)return;if(!ords.length){lfBar('ordLfb','ord',null);tb.innerHTML=_ocMsg('Заказов пока нет','Нажмите «Создать заказ», чтобы заказать коды в СУЗ');var pgEl=$('ordPagination');if(pgEl)pgEl.innerHTML='';return}
var _lfC=lfCount(ords,_ordSt);
lfBar('ordLfb','ord',{all:{id:'oSelAll',onchange:'oToggleAll(this.checked)'},segs:[['','Все',_lfC['']],['ok','Коды получены',_lfC.ok,'ok'],['wait','Ждут КМ',_lfC.wait,'wait'],['bad','Ошибка',_lfC.bad,'bad']],go:'_ordPageState.page=1;rOrd()'});
var _oList=lfVal('ord')?ords.filter(function(o){return _ordSt(o)===lfVal('ord')}):ords;
var _sa=$('oSelAll');if(_sa)_sa.checked=false;oChkUpd();
if(!_oList.length){tb.innerHTML=_ocMsg('Нет заказов с таким статусом','');var _pe=$('ordPagination');if(_pe)_pe.innerHTML='';return}
var pg=_paginate(_oList,_ordPageState);
var _today=new Date(),_iso=function(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
var _t0=_iso(_today),_t1=_iso(new Date(_today.getTime()-864e5)),_lastDay='';
tb.innerHTML=pg.slice.map(function(o){
  var gn=pgName(o.productGroup)||'',c=cat.find(function(x){return x.gtin===o.gtin});
  var nm=(c&&c.name)||o.name||'';   /* карточку удалили — имя из самой записи заказа */
  var st=_ordSt(o),inOrder=(o.codesCount||0)>0,got=(o.codesCount||0)||(o.codesCleared||0),qty=+(o.quantity||0);
  var stTxt=st==='ok'?(inOrder?'Коды в заказе':'Переданы в остаток'):st==='bad'?'Ошибка получения КМ':(o.kmStatus==='pending'?'Получаем коды…':'Ждут КМ');
  var stIc=st==='ok'?(inOrder?'clipboard-check':'check'):st==='bad'?'x-circle':'clock';
  var d=String(o.createdAt||''),day=d.substring(0,10),tm=d.length>15?d.substring(11,16):'';
  var dayTxt=day===_t0?'Сегодня':day===_t1?'Вчера':(day?day.substring(8,10)+'.'+day.substring(5,7)+'.'+day.substring(0,4):'Без даты');
  var head='';if(day!==_lastDay){_lastDay=day;head='<div class="ord-day"><span>'+dayTxt+'</span></div>'}
  var rgb=(PG_META[o.productGroup]||[])[1]||'100,116,139';
  return head+'<div class="ord is-'+st+(inOrder?' is-in':'')+'" style="--pgc:'+rgb+'" onclick="oDetail(\''+o.id+'\')">'
    +'<div class="ord-top">'
      +'<label class="ord-chk" onclick="event.stopPropagation()"><input type="checkbox" class="oChk" data-id="'+o.id+'" onchange="oChkUpd()" aria-label="Выбрать"></label>'
      +'<span class="ord-ic">'+pgIcon(o.productGroup,42)+'</span>'
      +'<div class="ord-tt"><div class="ord-name">'+(esc(nm)||'—')+'</div>'
        +'<div class="ord-meta"><span class="ord-gtin" title="GTIN"><i class="ic ic-barcode"></i>'+esc(o.gtin||'')+'</span>'+(o.productGroup?pgBadge(o.productGroup,gn):'')+goodsTag(_goodsTypeOf(o.gtin),'ord-kind')+'</div></div>'
      +'<span class="ord-st is-'+st+'"'+(st==='bad'&&o.kmError?' title="'+esc(o.kmError)+'"':'')+'><i class="ic ic-'+stIc+'"></i>'+stTxt+'</span>'
    +'</div>'
    +'<div class="ord-bot">'
      +'<div class="ord-prog"><div class="ord-pl"><span>Получено <b>'+(got?got.toLocaleString('ru-RU'):'0')+'</b> из <b>'+qty.toLocaleString('ru-RU')+'</b></span></div></div>'
      +'<div class="ord-info"><span><i class="ic ic-clock"></i>'+esc(tm||'—')+'</span>'+(o.orderId?'<span class="ord-id" title="ID заказа в СУЗ">'+esc(o.orderId)+'</span>':'')+'</div>'
      +'<div class="ord-acts" onclick="event.stopPropagation()">'+(inOrder?'<button type="button" class="oc-tostock" onclick="oToStock(\''+o.id+'\')" title="Отправить коды в «Остаток КМ», заказ удалится"><i class="ic ic-stack"></i><span>В остаток</span></button>':'')+'<button type="button" class="vr-ib is-del" onclick="oDel(\''+o.id+'\')" title="Удалить заказ" aria-label="Удалить"><i class="ic ic-trash"></i></button></div>'
    +'</div>'
  +'</div>'}).join('');
document.querySelectorAll('#ordTB .oChk').forEach(function(b){b.addEventListener('change',function(){var it=b.closest('.ord');if(it)it.classList.toggle('is-sel',b.checked)})});
_renderPagination('ordPagination',_ordPageState,pg.totalPages,'ordGoPage');
}
var _odId='';
var _lastReceivedCodes=null; // {gtin,codes} — фолбэк для odDownload()
/* Коды заказа в списке не приходят — подгружаются при открытии */
async function _odCodes(o){
  if(o.codes)return o.codes;
  if(!o.codesCount)return o.codes=[];
  try{var r=await(await fetch('/api/orders/'+encodeURIComponent(o.id)+'/codes')).json();o.codes=(r&&r.codes)||[]}catch(e){return []}
  return o.codes;
}
async function oDetail(id){_odId=id;const o=ords.find(x=>x.id===id);if(!o)return;const c=cat.find(x=>x.gtin===o.gtin);$('odTitle').textContent=(c?.name||o.name||o.gtin)+' — заказ КМ';$('odGtin').textContent=o.gtin;$('odQty').textContent=o.quantity;$('odStatus').textContent=o.status||'—';$('odBuffer').textContent=o.bufferStatus||'—';$('odPayType').textContent=o.paymentType===1?'Оплата по эмиссии':'Оплата по нанесению';$('odCount').textContent=o.codesCount||0;$('odCodes').innerHTML=o.codesCount?'<div class="od-load">Загрузка…</div>':'<div class="od-load">Кодов нет</div>';$('odDownBtn').style.display=o.codesCount?'':'none';var _tsb=$('odToStockBtn');if(_tsb)_tsb.style.display=o.codesCount?'':'none';var errEl=$('odKmError');if(errEl){if(!o.codesCount&&o.kmStatus==='error'&&o.kmError){errEl.style.display='';errEl.textContent='Автополучение КМ не удалось: '+o.kmError;}else{errEl.style.display='none';}}$('ordDetailModal').classList.add('open');const codes=await _odCodes(o);if(_odId!==id)return;$('odCount').textContent=codes.length;$('odCodes').innerHTML=codes.length?codes.map(function(c,k){return '<div class="od-c" role="listitem"><span class="od-n">'+(k+1)+'</span><span class="od-v">'+_codeHtml(c)+'</span></div>'}).join(''):'<div class="od-load">Кодов нет</div>';$('odDownBtn').style.display=codes.length?'':'none'}
async function odDownload(){const o=ords.find(x=>x.id===_odId);if(o)await _odCodes(o);const codes=(o&&o.codes)||(_lastReceivedCodes&&_lastReceivedCodes.codes)||[];const gtin=(o&&o.gtin)||(_lastReceivedCodes&&_lastReceivedCodes.gtin)||'export';if(!codes.length){toast('Нет КМ','e');return}const csv=codes.map(c=>c+';').join('\n');const b=new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=`КМ_${gtin}_${codes.length}шт.csv`;a.click();toast(`Скачано ${codes.length} КМ`,'s')}
function om(m){if(!m){$('ordModal').classList.remove('open');return}$('oGtinList').innerHTML=cat.length?cat.map(c=>`<option value="${c.gtin} — ${esc(c.name||'')}"></option>`).join(''):'';$('oGtin').value='';$('oGtin').oninput=function(){const g=this.value.replace(/\s.*/,'').trim();const c=cat.find(x=>x.gtin===g);if(c&&c.productGroup){$('oGrp').value=c.productGroup}};var _ts=$('oToStock');if(_ts)_ts.checked=true;$('ordModal').classList.add('open')}
/* Быстрый дозаказ КМ из «Остатка КМ» или блока «Требует внимания» на Главной */
function quickReorderKm(gtin,productGroup,currentCount,minThreshold){
  om(1);
  var g=String(gtin||'').trim();
  var card=(typeof cat!=='undefined'&&Array.isArray(cat))?cat.find(function(x){return x.gtin===g}):null;
  var grp=productGroup||(card&&card.productGroup)||'';
  if(grp&&$('oGrp'))$('oGrp').value=grp;
  if(g&&$('oGtin'))$('oGtin').value=g+(card&&card.name?' — '+card.name:'');
  var minN=Math.max(100,+(minThreshold||0)||500);
  var curN=Math.max(0,+(currentCount||0));
  var need=Math.max(minN,minN*2-curN);
  var qty=Math.max(100,Math.ceil(need/50)*50);
  if($('oQty'))$('oQty').value=qty;
  var ts=$('oToStock');if(ts)ts.checked=true;
  setTimeout(function(){try{$('oQty').focus();$('oQty').select()}catch(e){}},60);
}
function _getTemplateId(pg,codeType){
  /* Шаблон КМ (templateId) по товарной группе — СУЗ API 3.0, Таблица 265.
     short — укороченный код проверки (AI 93), std — стандартный (AI 91+92);
     у табака/ncp/otp это блок GS1 / пачка non-GS1. Если шаблон один — возвращаем его.
     Исключённые шаблоны (2, 6) сюда не включать. */
  // noinspection SpellCheckingInspection
  const m={
    lp:{std:10}, shoes:{std:1},
    tobacco:{short:3,std:4},            /* блоки GS1 / пачка non-GS1 */
    perfumery:{std:9}, tires:{std:7}, electronics:{std:8}, pharma:{std:5},
    milk:{short:20},                    /* 01+21(6)+93(4) [+3103 вес] */
    bicycle:{std:11}, wheelchairs:{std:12},
    otp:{short:14,std:15},              /* GS1 / non-GS1 */
    water:{short:16}, beer:{short:18},
    ncp:{short:21,std:22},              /* блоки GS1 / пачка non-GS1 */
    bio:{short:23,std:30}, antiseptic:{short:25,std:31},
    petfood:{short:41,std:26}, seafood:{short:38,std:27},
    nabeer:{short:28}, softdrinks:{short:29},
    meat:{short:32,std:74}, vetpharma:{std:50},
    toys:{short:59,std:34}, radio:{short:37,std:36},
    titan:{short:39}, conserve:{short:49,std:48},
    vegetableoil:{short:40,std:51}, opticfiber:{short:45,std:44},
    chemistry:{short:47,std:46}, books:{std:52},
    grocery:{short:43,std:42}, construction:{short:53,std:54},
    fire:{short:55,std:56}, heater:{short:57,std:58},
    cableraw:{short:62,std:63}, autofluids:{short:60,std:61},
    polymer:{short:64,std:65}, sweets:{short:66,std:67},
    carparts:{short:68,std:69}, furslp:{std:85},
    nicotindev:{short:70,std:71}, gadgets:{short:72,std:73},
    frozen:{short:83,std:84}, fertilizers:{short:81,std:82},
    homeware:{short:77,std:78}, vetbio:{short:75,std:76},
    industrial:{short:79,std:80}, pyrotechnics:{short:86,std:87}
  };
  const ids=m[pg];
  /* Неизвестная группа — null: чужой шаблон ГИС МТ примет и эмитирует коды не того формата. */
  if(!ids)return null;
  const want=codeType==='short'?'short':'std';
  const other=want==='short'?'std':'short';
  return ids[want]!==undefined?ids[want]:ids[other];
}
function _selectCert(){
  /* Диалог выбора сертификата → Promise с индексом (-1 — нет сертификатов) */
  return new Promise(async(resolve)=>{
    if(!_certObjs.length)await suzLoadCerts();
    if(!_certObjs.length){toast('Нет сертификатов','e');resolve(-1);return}
    const sel=$('oCertSel');
    sel.innerHTML=_certObjs.map((c,i)=>`<option value="${i}">${esc(c.fio)} [до ${c.validTo}]</option>`).join('');
    const prev=$('sCert')?.value;if(prev)sel.value=prev;
    const ov=$('certSelModal'),btn=$('oCertOkBtn');
    let done=false;
    /* Закрыли окно без «Подписать» (Отмена, ×, Esc) — ответ -1, чтобы вызвавший не ждал вечно */
    const mo=new MutationObserver(()=>{if(!ov.classList.contains('open'))finish(-1)});
    const handler=()=>finish(+sel.value);
    function finish(v){if(done)return;done=true;mo.disconnect();btn.removeEventListener('click',handler);ov.classList.remove('open');resolve(v)}
    ov.classList.add('open');
    mo.observe(ov,{attributes:true,attributeFilter:['class']});
    btn.addEventListener('click',handler);
  });
}
async function oCreate(){
  const gtinRaw=$('oGtin').value.trim(),qty=+$('oQty').value;
  const gtin=gtinRaw.replace(/\s.*/,'').trim();
  if(!gtin||gtin.length<8){toast('Введите корректный GTIN','e');return}
  if(qty<1){toast('Укажите количество','e');return}
  const cardMatch=cat.find(x=>x.gtin===gtin);
  const pg=cardMatch?.productGroup||$('oGrp').value;
  const codeType=$('oCodeType').value;
  const templateId=_getTemplateId(pg,codeType);
  if(!templateId){toast('Для этой товарной группы нет шаблона КМ в справочнике СУЗ','e');return}
  const orderBody={productGroup:pg,
    products:[{gtin,quantity:qty,serialNumberType:$('oSN').value,templateId,cisType:$('oCT').value}],
    /* paymentType (Таблица 69 СУЗ): 1 — по эмиссии, 2 — по нанесению (дефолт СУЗ). */
    attributes:{releaseMethodType:$('oRelease').value,createMethodType:'SELF_MADE',paymentType:+($('oPayType')?.value||2)}};
  const bodyStr=JSON.stringify(orderBody);
  const certIdx=await _selectCert();
  if(certIdx<0)return;
  /* Обновляем токен заранее, чтобы подпись не ушла со старым */
  await _ensureFreshTokens(certIdx);
  for(let attempt=0;attempt<2;attempt++){
    try{
      toast(attempt?'Повтор после обновления токена...':'Подписание ЭЦП...','s');
      const sig=await _doSign(certIdx,_utf8ToB64(bodyStr),1,1,true);
      const r=await(await fetch('/api/suz/order/create',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({orderBodyStr:bodyStr,signature:sig,toStock:!!($('oToStock')&&$('oToStock').checked),actor:(_currentUser?_currentUser.login:'')})})).json();
      if(r.ok){toast('Заказ создан, ожидание КМ...','s');om(0);await lOrd();_autoPoll(r.orderId);return}
      const err=r.error||'';
      if(_isTokenExpiredError(err)&&attempt===0){
        toast('Токен истёк, обновляю...','s');
        const okRe=await _autoReauth(certIdx);
        if(okRe)continue;
        toast('Не удалось обновить токен. Откройте «Настройки → Подключение СУЗ» → «Проверить подключение»','e');return;
      }
      /* Ошибка УОТ (1090/1100) пережила обновление токена — обычно connectionId
         не зарегистрирован для этой ТГ или перепутан тестовый/боевой контур. */
      if(_isTokenExpiredError(err)){
        toast('Учётные данные СУЗ не подходят для этой операции даже после обновления токена. '
          +'Проверьте в «Настройки → Подключение СУЗ»: зарегистрирован ли connectionId для товарной группы «'+pg+'», '
          +'и не перепутан ли тестовый контур с боевым. Исходная ошибка: '+err,'e');
        return;
      }
      toast(''+err,'e');return;
    }catch(e){toast(''+e.message,'e');return}
  }
  return;
}
async function _autoPoll(oid){
  /* СУЗ опрашивает сервер (schedule_order_poll); вкладка только смотрит
     /result и сама /codes не дёргает — иначе гонка двух опросов за коды. */
  for(let i=0;i<30;i++){
    await new Promise(r=>setTimeout(r,3000));
    try{
      const rr=await(await fetch(`/api/suz/order/${oid}/result`)).json();
      if(rr.ok){
        /* Только тост, без окна с кодами — не перебиваем работу оператора. */
        toast(`${rr.count} КМ получено!`,'s');
        await lOrd();
        return;
      }
      const r=await(await fetch(`/api/suz/order/${oid}/status`)).json();
      if(!r.ok)continue; // заказ мог уже уйти в запас — проверим /result на следующем круге
      await lOrd();
      if(r.status==='CLOSED'||r.status==='DECLINED')return;
    }catch{}
  }
  toast('СУЗ ещё готовит буфер КМ. Коды придут автоматически — можно закрыть страницу, сервер продолжит проверять сам.','i');
}
function oToggleAll(v){document.querySelectorAll('.oChk').forEach(function(c){c.checked=v;var it=c.closest('.ord');if(it)it.classList.toggle('is-sel',v)});oChkUpd()}
function oChkUpd(){var n=document.querySelectorAll('.oChk:checked').length;var b=$('oDelSelBtn');if(b){b.style.display=n?'':'none';if(n)b.innerHTML='<i class="ic ic-trash"></i> Удалить ('+n+')'}}
async function oDelSel(){var ids=[...document.querySelectorAll('.oChk:checked')].map(c=>c.dataset.id);if(!ids.length)return;if(!await confirmDialog('Удалить '+ids.length+' заказов?'))return;const actor=(_currentUser?_currentUser.login:'');for(var id of ids)await fetch('/api/orders/'+id+'?actor='+encodeURIComponent(actor),{method:'DELETE'});await lOrd();toast('Удалено: '+ids.length,'s')}
async function oDel(id){if(!await confirmDialog('Удалить заказ?'))return;await fetch(`/api/orders/${id}?actor=${encodeURIComponent(_currentUser?_currentUser.login:'')}`,{method:'DELETE'});await lOrd()}

/* ══ ЗАПАСЫ КМ (обзор пула, /api/pool/summary) ══ */
async function lStock(){
  var tb=$('stockTB');if(!tb)return;
  if(!_stockList||!_stockList.length){
    tb.innerHTML='<tr class="tbl-empty"><td colspan="5" style="text-align:center;padding:20px;color:var(--text-dim)">Загрузка...</td></tr>';
  }
  /* Загрузка и отрисовка — в разных try, у каждой своё сообщение об ошибке. */
  var list;
  try{
    var q='userId='+encodeURIComponent(_currentUser?_currentUser.id:'')+'&role='+encodeURIComponent(_currentUser?_currentUser.role:'');
    var resp=await fetch('/api/pool/summary?'+q);
    if(!resp.ok)throw new Error('сервер ответил '+resp.status);
    list=await resp.json();
  }catch(e){
    tb.innerHTML='<tr class="tbl-empty"><td colspan="5" style="text-align:center;padding:20px;color:var(--red)">Не удалось загрузить остаток: '+esc(e.message||e)+'</td></tr>';
    return;
  }
  try{
    _stockList=Array.isArray(list)?list:[];
    /* Категории — только встречающиеся в остатке; текущий выбор сохраняем, если он ещё есть. */
    var catSel=$('stockCatFlt');
    if(catSel){
      var prevVal=catSel.value;
      var cats=Array.from(new Set(_stockList.map(function(p){return p.category||''}).filter(Boolean))).sort(function(a,b){return a.localeCompare(b,'ru')});
      catSel.innerHTML='<option value="">Все категории</option>'+cats.map(function(c){return '<option value="'+esc(c)+'">'+esc(c)+'</option>'}).join('');
      if(cats.indexOf(prevVal)>=0)catSel.value=prevVal;
    }
    rStock();
  }catch(e){
    tb.innerHTML='<tr class="tbl-empty"><td colspan="5" style="text-align:center;padding:20px;color:var(--red)">Ошибка отображения остатка: '+esc(e.message||e)+'</td></tr>';
    console.error('rStock:',e);
  }
}
var _stockList=[];
var _stockPageState={page:1};
function stockGoPage(p){_stockPageState.page=p;rStock()}
/* Смена фильтра или поиска — всегда с первой страницы. */
var _stFltT=null;
function stockFilterChanged(){
  _stockPageState.page=1;
  clearTimeout(_stFltT);
  if(document.activeElement&&document.activeElement.id==='stockSearch'){
    _stFltT=setTimeout(rStock,140);
  }else{
    rStock();
  }
}
/* 1 день / 2 дня / 5 дней */
function _stockDaysWord(n){
  n=Math.abs(n)%100;
  if(n>=11&&n<=14)return 'дней';
  n%=10;
  return n===1?'день':(n>=2&&n<=4?'дня':'дней');
}
function rStock(){
  var tb=$('stockTB');if(!tb)return;
  _stockKpis();
  var catFlt=($('stockCatFlt')&&$('stockCatFlt').value)||'';
  var list=catFlt?_stockList.filter(function(p){return p.category===catFlt}):_stockList;
  /* Поиск по наименованию, GTIN и товарной группе (алиасу и видимому названию). */
  var q=(($('stockSearch')&&$('stockSearch').value)||'').toLowerCase().trim();
  if(q){
    list=list.filter(function(p){
      var gname=pgs.find(function(g){return g.alias===p.productGroup});
      var hay=((p.name||'')+' '+(p.gtin||'')+' '+(p.productGroup||'')+' '+((gname&&gname.name)||'')).toLowerCase();
      return hay.indexOf(q)>=0;
    });
  }
  /* Фильтр наличия — для админа (у него в списке и нулевые позиции). */
  var qtyFlt=(($('stockQtyFlt')&&$('stockQtyFlt').value)||'');
  if(qtyFlt==='has')list=list.filter(function(p){return (p.count||0)>0});
  else if(qtyFlt==='empty')list=list.filter(function(p){return !(p.count||0)});
  else if(qtyFlt==='expiring')list=list.filter(function(p){return (p.expiringCount||0)>0});
  else if(qtyFlt==='low')list=list.filter(_stIsLow);
  /* Порог по количеству — только у админа; отключаем и здесь, чтобы значение
     в скрытом поле не резало оператору список. */
  var isAdminStock=!!(_currentUser&&_currentUser.role==='admin');
  var qtyOp=isAdminStock?(($('stockQtyOp')&&$('stockQtyOp').value)||''):'';
  var qtyValEl=$('stockQtyVal');
  if(qtyValEl)qtyValEl.style.display=qtyOp?'':'none';
  var qtyVal=qtyValEl?qtyValEl.value:'';
  if(qtyOp&&qtyVal!==''){
    var n=Number(qtyVal);
    if(!isNaN(n)){
      list=list.filter(function(p){var c=p.count||0;return qtyOp==='lt'?c<n:c>n});
    }
  }
  if(!list.length){
    var msg=!_stockList.length?'Остаток пуст':(q?'Ничего не найдено':((qtyFlt||qtyOp)?'Нет позиций под этот фильтр':'Нет товаров в этой категории'));
    tb.innerHTML='<tr class="tbl-empty"><td colspan="5" style="text-align:center;padding:20px;color:var(--text-dim)">'+msg+'</td></tr>';
    var pgEl=$('stockPagination');if(pgEl)pgEl.innerHTML='';
    return;
  }
  var isAdmin=_currentUser&&_currentUser.role==='admin';
  var pg=_paginate(list,_stockPageState);
  var _stockMax=pg.slice.reduce(function(m,p){return Math.max(m,+(p.count||0))},0);
  tb.innerHTML=pg.slice.map(function(p){
    var i=_stockList.indexOf(p);
    var gn=pgName(p.productGroup)||'—';
    var cnt=+(p.count||0),min=_stMin(p);
    var low=_stIsLow(p);
    var state=!cnt?'is-zero':(low&&isAdmin?'is-low':'is-ok');
    var reordPill=(isAdmin&&(low||!cnt))?'<button type="button" class="st-reord-pill" onclick="event.stopPropagation();quickReorderKm(\''+esc(p.gtin)+'\',\''+esc(p.productGroup||'')+'\','+cnt+','+min+')" title="Быстро дозаказать КМ"><i class="ic ic-plus"></i>Дозаказать</button>':'';
    var cfgBtn=isAdmin?'<td class="tc admin-only" onclick="event.stopPropagation()"><button type="button" class="btn btn-g btn-sm st-cfg" onclick="scOpen('+i+')" title="Настройка номенклатуры" aria-label="Настройка"><i class="ic ic-gear"></i></button></td>':'<td class="admin-only"></td>';
    /* Под наименованием — чип на каждую партию с количеством и сроком.
       Просроченных нет (pool_store.prune), поэтому состояния только «скоро» и обычное. */
    var bts=(p.batches||[]);
    /* Сроки сгорания партий — только администратору (оператору это шум). */
    var chips='';
    if(isAdmin&&cnt>0&&bts.length){
      chips=bts.map(function(b){
        var dl=b.daysLeft;if(dl===null||dl===undefined)return '';
        var soon=dl<=7;
        var dateTxt=b.expiresAt?String(b.expiresAt).substring(0,10).split('-').reverse().join('.'):'';
        return '<span class="st-chip'+(soon?' is-soon':'')+'" title="'+(dateTxt?'Сгорят '+dateTxt:'')+'"><i class="ic ic-clock"></i>'+b.count+' шт · '+dl+' '+_stockDaysWord(dl)+'</span>';
      }).join('');
    }
    if(low&&isAdmin)chips+='<span class="st-chip is-low"><i class="ic ic-bell"></i>ниже порога '+min+' шт</span>';
    if(reordPill)chips+=reordPill;
    /* Шкала: заполненность относительно порога (×2), без порога — относительно самой крупной позиции */
    var ref=min>0?min*2:_stockMax;
    var pct=ref?Math.max(cnt?4:0,Math.min(100,Math.round(cnt/ref*100))):0;
    var rgb=(PG_META[p.productGroup]||[])[1]||'100,116,139';
    return '<tr class="st-row '+state+'" style="--pgc:'+rgb+'" onclick="stockToScale('+i+')" title="Нажмите, чтобы отправить коды на весы или принтер">'
      +'<td><div class="st-prod"><span class="st-pic">'+pgIcon(p.productGroup,44)+'</span><div class="st-pt">'
        +'<div class="st-name">'+esc(p.name||'—')+'</div>'
        +'<div class="st-meta">'+(isAdmin?'<span class="st-gtin">'+esc(p.gtin)+'</span>'+pgBadge(p.productGroup,gn):'')+goodsTag(_goodsTypeOf(p.gtin),'hc-tag')+'</div>'
        +(chips?'<div class="st-chips">'+chips+'</div>':'')
      +'</div></div></td>'
      +'<td class="tr"><div class="st-qty">'+(isAdmin?'<div class="st-spk" data-gtin="'+esc(p.gtin)+'"></div>':'')
        +'<div class="st-box"><div class="st-num"><b>'+cnt.toLocaleString('ru-RU')+'</b><span>шт</span></div>'
        +'<div class="st-bar"><i style="width:'+pct+'%"></i></div></div></div></td>'
      +cfgBtn+'</tr>';
  }).join('');
  _renderPagination('stockPagination',_stockPageState,pg.totalPages,'stockGoPage');
  if(isAdmin)stSparkFill();
}
/* Клик по строке остатка — окно количества с экранной клавиатурой (сенсорный
   экран); дальше — на весы или на принтер с уже выбранным товаром и количеством. */
var _sqStock=null,_sqVal='';
function stockToScale(i){
  var p=_stockList[i];if(!p)return;
  _sqStock=p;_sqVal='';_sqScanBuf='';_sqPend='';
  _sqHead();
  sqRender();
  $('stockQtyModal').classList.add('open');
}

/* ── Выбор номенклатуры сканером ШК ──
   Сканер-клавиатура: символы пачкой (<120 мс между ними) и Enter. Ловим,
   пока открыт «Остаток КМ» без модалок, и открываем окно количества. */
var _scanBuf='',_scanLast=0;
function _stockScanKey(e){
  if(!$('s-stock')||!$('s-stock').classList.contains('active'))return;
  if(document.querySelector('.overlay.open'))return;
  var ae=document.activeElement;
  if(ae&&(ae.tagName==='INPUT'||ae.tagName==='TEXTAREA')&&ae.type!=='checkbox')return;
  var now=Date.now();
  if(now-_scanLast>120)_scanBuf='';   // большая пауза — начало нового кода
  _scanLast=now;
  if(e.key==='Tab'){e.preventDefault();_scanBuf+=' ';return;}  // сканеры шлют Tab как разделитель
  if(e.key==='Enter'){
    var code=_scanBuf;_scanBuf='';
    if(code.length>=8)_stockScanResolve(code);
    return;
  }
  // Печатаемые ASCII: в GS1-128/DataMatrix есть буквы серийника и скобки AI.
  if(e.key&&e.key.length===1&&e.key>=' '&&e.key<='~'){_scanBuf+=e.key;e.preventDefault();}
}
/* GTIN-14 из любого отсканированного кода (GS1-128, DataMatrix КМ, EAN-13/UPC-A)
   или '' если не распознан. */
function _extractGtin(raw){
  if(!raw)return '';
  var s=String(raw).replace(/[()]/g,'').replace(/\x1d/g,' ').trim();
  // GS1: AI "01" + 14 цифр GTIN
  var m=s.match(/(?:^|\s)01(\d{14})/);
  if(m)return m[1];
  var digits=(s.match(/\d/g)||[]).join('');
  if(digits.length===14)return digits;
  // EAN-13/UPC-A — дополняем нулями слева
  if(digits.length>=12&&digits.length<=13)return digits.padStart(14,'0');
  // Крайний случай: длинная строка без AI "01" — первые 14 цифр
  if(digits.length>14)return digits.slice(0,14);
  return '';
}
function _stockScanResolve(raw){
  var gtin14=_extractGtin(raw);
  if(!gtin14){toast('Код не распознан','e');return;}
  var norm=function(g){return (g||'').padStart(14,'0').slice(-14);};
  gtin14=norm(gtin14);
  var idx=_stockList.findIndex(function(p){return norm(p.gtin)===gtin14;});
  if(idx<0){
    var inCat=cat.find(function(c){return norm(c.gtin)===gtin14;});
    toast(inCat?('«'+(inCat.name||gtin14).slice(0,40)+'» — нет в остатке'):'Товар не найден: '+gtin14,'e');
    return;
  }
  toast(''+((_stockList[idx].name||gtin14).slice(0,40)),'s');
  stockToScale(idx);
}
document.addEventListener('keydown',_stockScanKey);

/* blur() клавиш окна количества — подстраховка для касаний без mousedown. */
document.addEventListener('click',function(e){
  var b=e.target&&e.target.closest&&e.target.closest('.sq-key');
  if(b)b.blur();
});

/* Шапка окна: значок товарной группы, название, GTIN */
function _sqHead(){
  var p=_sqStock;if(!p)return;
  var c=(typeof cat!=='undefined'?cat:[]).find(function(x){return x.gtin===p.gtin})||{};
  var pg=p.productGroup||c.productGroup||'';
  $('sqName').textContent=p.name||p.gtin;
  $('sqGtin').textContent=p.gtin?'GTIN '+p.gtin:'';
  var kd=$('sqKind');if(kd){var t=typeof _goodsTypeOf==='function'?_goodsTypeOf(p.gtin):'';kd.innerHTML=t&&typeof goodsTag==='function'?goodsTag(t,'sq-kt'):''}
  var pgB=$('sqPg');if(pgB)pgB.innerHTML=pg&&typeof pgBadge==='function'?pgBadge(pg):'';
  var ic=$('sqIc');if(ic){ic.innerHTML=pg&&typeof pgIcon==='function'?pgIcon(pg,48):'<i class="ic ic-box"></i>';ic.classList.toggle('is-pg',!!pg)}
}
function sqRender(){
  $('sqDisplay').textContent=_sqVal||'0';
  var n=parseInt(_sqVal)||0;
  var over=_sqStock&&n>_sqStock.count;
  var db=$('sqDispBox');if(db){db.classList.toggle('over',!!over);db.classList.toggle('has',n>0)}
  var fmt=function(v){return (+v).toLocaleString('ru-RU')};
  $('sqAvail').innerHTML=_sqStock?(over?'<b class="sq-warn">Больше, чем есть в остатке ('+fmt(_sqStock.count)+')</b>':'<span>В остатке <b>'+fmt(_sqStock.count)+'</b></span>'+(n?'<span>останется <b>'+fmt(Math.max(0,_sqStock.count-n))+'</b></span>':'')):'';
  var dsp=$('sqDisplay');if(dsp){dsp.textContent=n?fmt(n):'0';dsp.classList.toggle('is-long',String(n).length>4)}
  var hn=$('sqHint');if(hn){hn.textContent=over?'Слишком много — уменьшите количество':(n?'К отправке':'Наберите количество');hn.className='sq-hint'+(over?' is-bad':n?' is-ok':'')}
  var bar=$('sqBar');if(bar)bar.classList.toggle('over',!!over);if(bar)bar.style.width=(_sqStock&&_sqStock.count?Math.min(100,n/_sqStock.count*100):0)+'%';
  /* Оператору без выданных весов/принтеров кнопка недоступна, причина — в title.
     devs/lblPrinters загружаются при входе (auth.js). */
  var isOperator=_currentUser&&_currentUser.role==='operator';
  var noScales=isOperator&&!(typeof devs!=='undefined'&&devs&&devs.length);
  var noPrinters=isOperator&&!(typeof lblPrinters!=='undefined'&&lblPrinters&&lblPrinters.length);
  var sendBtn=$('sqSendBtn');
  if(sendBtn){
    sendBtn.disabled=!n||over||noScales;
    sendBtn.title=noScales?'Администратор не выдал вам доступ ни к одним весам':'';
  }
  var pb=$('sqPrintBtn');
  if(pb){
    pb.disabled=!n||over||noPrinters;
    pb.title=noPrinters?'Администратор не выдал вам доступ ни к одному принтеру':'';
  }
}
function sqKey(d){
  if(_sqVal.length>=6)return;
  if(_sqVal===''&&d==='0')return;
  _sqVal+=d;sqRender();
}
function sqBack(){_sqVal=_sqVal.slice(0,-1);sqRender()}
function sqClear(){_sqVal='';sqRender()}
function sqAdd(n){
  var v=(parseInt(_sqVal)||0)+n;
  if(_sqStock&&v>_sqStock.count)v=_sqStock.count;
  _sqVal=String(v);sqRender();
}
function sqAll(){if(_sqStock){_sqVal=String(_sqStock.count);sqRender()}}
function sqClose(){$('stockQtyModal').classList.remove('open');_sqStock=null;_sqVal='';_sqScanReset()}
function sqSend(){
  var p=_sqStock;var qty=parseInt(_sqVal)||0;
  if(!p||!qty||qty>p.count)return;
  sqClose();
  nav('upload');
  setTimeout(function(){
    uPickSet(p,qty);
    var srcSel=$('uSrc');if(srcSel){srcSel.value='pool';uToggle();}
    uLoadPool().then(function(){
      var sel=$('uPoolGtin');
      if(sel){sel.value=p.gtin;uPoolGtinChanged();}
      var qtyInp=$('uPoolQty');if(qtyInp){qtyInp.value=qty;}
      /* Фокус — на выбор устройства: это следующий шаг. */
      var dev=$('uDev');if(dev)dev.focus();
    });
  },200);
}
/* Печать этикеток вместо выгрузки в весы. Бронь кодов делает кнопка «Печать»
   (lblPrintRun в labels-print.js) — здесь только подставляем товар и количество. */
function sqSendToPrinter(){
  var p=_sqStock;var qty=parseInt(_sqVal)||0;
  if(!p||!qty||qty>p.count)return;
  sqClose();
  nav('labels');
  setTimeout(function(){
    lblTab('print');
    var ready=function(){
      /* Ждём отрисовки вкладки «Печать партии». */
      if(!$('lblPendingPrintSummary')){setTimeout(ready,150);return}
      lblSetPendingPrint(p.gtin,p.name,qty);
      /* «Печать» не нажимаем за оператора — решение печатать остаётся за ним. */
    };
    ready();
  },200);
}
/* Физическая клавиатура в окне количества: цифры, Backspace, Enter, Esc.
   Скан ШК в открытом окне переключает товар. Скан отличаем по длине (количество
   ≤6 цифр, ШК ≥13); символы копятся ~350 мс, чтобы цифры кода не мелькали в поле. */
var _sqScanBuf='',_sqPend='',_sqCommitTimer=null,_sqIdleTimer=null;
function _sqIsScan(buf){return buf.length>=7;}  // количество ≤6 цифр, ШК ≥13
function _sqScanSwitch(code){
  var gtin14=_extractGtin(code);
  var norm=function(g){return (g||'').padStart(14,'0').slice(-14);};
  if(!gtin14){toast('Код не распознан','e');return;}
  gtin14=norm(gtin14);
  var idx=_stockList.findIndex(function(p){return norm(p.gtin)===gtin14;});
  if(idx<0){
    // Нет в остатке — закрываем окно, чтобы не отправить прежний товар.
    var inCat=cat.find(function(c){return norm(c.gtin)===gtin14;});
    sqClose();
    toast(inCat?('«'+(inCat.name||gtin14).slice(0,40)+'» — нет в остатке'):'Товар не найден: '+gtin14,'e');
    return;
  }
  if(_sqStock&&norm(_sqStock.gtin)===gtin14){toast('ℹ Это уже выбранный товар','s');return;}
  // Другой товар — количество сбрасываем.
  _sqStock=_stockList[idx];_sqVal='';
  _sqHead();
  sqRender();
  toast(''+((_sqStock.name||gtin14).slice(0,40)),'s');
}
function _sqScanReset(){
  _sqScanBuf='';_sqPend='';
  if(_sqCommitTimer){clearTimeout(_sqCommitTimer);_sqCommitTimer=null;}
  if(_sqIdleTimer){clearTimeout(_sqIdleTimer);_sqIdleTimer=null;}
}
/* Накопленное: код → переключаем товар, иначе цифры идут в количество. */
function _sqCommit(){
  if(_sqCommitTimer){clearTimeout(_sqCommitTimer);_sqCommitTimer=null;}
  var buf=_sqScanBuf,pend=_sqPend;
  _sqScanBuf='';_sqPend='';
  if(!buf)return false;
  if(_sqIsScan(buf)){_sqScanSwitch(buf);return true;}
  for(var i=0;i<pend.length;i++)sqKey(pend[i]);
  return false;
}
document.addEventListener('keydown',function(e){
  var m=$('stockQtyModal');
  if(!m||!m.classList.contains('open'))return;
  if(e.key==='Enter'){
    e.preventDefault();
    if(_sqCommit())return;   // это был скан — переключили товар, не отправляем
    sqSend();return;
  }
  if(e.key==='Tab'){
    /* Сканеры шлют Tab как суффикс или вместо FNC1 — поглощаем как разделитель. */
    e.preventDefault();_sqScanBuf+=' ';return;
  }
  if(e.key==='Backspace'){_sqScanReset();sqBack();e.preventDefault();return}
  if(e.key==='Escape'){_sqScanReset();sqClose();e.preventDefault();return}
  if(e.key&&e.key.length===1&&e.key>=' '&&e.key<='~'){
    e.preventDefault();
    _sqScanBuf+=e.key;
    if(e.key>='0'&&e.key<='9')_sqPend+=e.key;
    // Длина уже не может быть количеством — это код.
    if(_sqIsScan(_sqScanBuf))_sqPend='';
    if(_sqCommitTimer)clearTimeout(_sqCommitTimer);
    _sqCommitTimer=setTimeout(function(){_sqCommitTimer=null;_sqCommit();},350);
  }
});

/* ── Настройка номенклатуры в остатке (только администратор) ──
   Доступ операторам (пусто — видит только админ), партии, очистка остатка. */
var _scStock=null;
async function scOpen(i){
  var p=_stockList[i];if(!p)return;
  _scStock=p;
  $('scName').textContent=p.name||p.gtin;
  var g=$('scGtin');if(g)g.textContent='GTIN '+(p.gtin||'—');
  var gn=(typeof pgs!=='undefined'?pgs:[]).find(function(x){return x.alias===p.productGroup});
  var pg=$('scPg');if(pg){pg.textContent=gn?gn.name:(p.productGroup||'');pg.style.display=pg.textContent?'':'none'}
  _scSetK('scKCount',(+(p.count||0)).toLocaleString('ru-RU'),'шт в остатке');
  _scSetK('scKBatch','…','партий');
  _scSetK('scKNext','…','');
  var box=$('scOps');
  box.innerHTML='<span class="sc2-muted">Загрузка...</span>';
  $('stockCfgModal').classList.add('open');
  try{
    var users=await(await fetch('/api/users')).json();
    var ops=users.filter(function(u){return u.role==='operator'});
    var cur=p.operators||[];
    box.innerHTML=ops.length?ops.map(function(u){
      var on=cur.indexOf(u.id)>=0,name=u.login||u.name||'';
      return '<label class="sc2-op'+(on?' on':'')+'" title="'+esc(name)+'"><input type="checkbox" class="sc-op" value="'+esc(u.id)+'"'+(on?' checked':'')+' onchange="scOpsUpd()">'
        +'<span class="sc2-op-av"><i class="ic ic-users"></i></span><span class="sc2-op-n">'+esc(name)+'</span><span class="sc2-op-ck"><i class="ic ic-check"></i></span></label>';
    }).join(''):'<span class="sc2-muted">Операторов пока нет — заведите их в «Пользователях»</span>';
  }catch(e){box.innerHTML='<span class="sc2-err">Ошибка загрузки пользователей</span>'}
  scOpsUpd();
  scLoadBatches();
}
function _scSetK(id,v,s){var el=$(id);if(!el)return;el.querySelector('b').textContent=v;var sp=el.querySelector('span');if(sp&&s!==undefined)sp.textContent=s}
function scOpsUpd(){
  var all=document.querySelectorAll('#scOps .sc-op'),on=document.querySelectorAll('#scOps .sc-op:checked');
  document.querySelectorAll('#scOps .sc2-op').forEach(function(l){var c=l.querySelector('input');l.classList.toggle('on',!!(c&&c.checked))});
  var c=$('scOpsCnt');if(c)c.textContent=all.length?(on.length+' из '+all.length):'';
  var n=$('scOpsNote');if(n)n.textContent=on.length?'Отмеченные операторы увидят этот товар в остатке.':'Никто не отмечен — товар видит только администратор.';
}
function scOpsAll(v){document.querySelectorAll('#scOps .sc-op').forEach(function(c){c.checked=v});scOpsUpd()}
/* Партии кодов товара (по дате заказа) — у каждой свой срок сгорания. */
async function scLoadBatches(){
  var box=$('scBatches');if(!box||!_scStock)return;
  box.innerHTML='<span class="sc2-muted">Загрузка...</span>';
  try{
    var rows=await(await fetch('/api/pool/batches?gtin='+encodeURIComponent(_scStock.gtin))).json();
    _scSetK('scKBatch',String(rows.length),_scPlural(rows.length,'партия','партии','партий'));
    var dls=rows.map(function(b){return b.daysLeft}).filter(function(x){return x!==null&&x!==undefined});
    var mn=dls.length?Math.min.apply(null,dls):null;
    _scSetK('scKNext',mn===null?'—':(mn+' '+_stockDaysWord(mn)),mn===null?'срок неизвестен':'до ближайшего сгорания');
    var kn=$('scKNext');if(kn)kn.classList.toggle('is-soon',mn!==null&&mn<=7);
    if(!rows.length){box.innerHTML='<div class="sc2-empty"><i class="ic ic-box"></i>Остаток по этому товару пуст</div>';return}
    var maxCnt=rows.reduce(function(m,b){return Math.max(m,+b.count||0)},0)||1;
    box.innerHTML=rows.map(function(b){
      var d=String(b.orderedAt||'').substring(0,10).split('-').reverse().join('.')||'дата неизвестна';
      var dl=b.daysLeft,known=!(dl===null||dl===undefined);
      var soon=known&&dl<=7;
      var left=known?('сгорит через '+dl+' '+_stockDaysWord(dl)):'срок неизвестен';
      return '<div class="sc2-batch'+(soon?' is-soon':'')+'">'
        +'<span class="sc2-b-ic"><i class="ic ic-calendar"></i></span>'
        +'<div class="sc2-b-t"><div class="sc2-b-h"><b>Заказ от '+esc(d)+'</b><span class="sc2-b-n">'+(+b.count).toLocaleString('ru-RU')+' шт'+(b.reserved?' <em>+'+b.reserved+' в брони</em>':'')+'</span></div>'
        +'<div class="sc2-b-bar"><i style="width:'+Math.max(4,Math.round((+b.count||0)/maxCnt*100))+'%"></i></div>'
        +'<div class="sc2-b-s"><i class="ic ic-clock"></i>'+esc(left)+'</div></div>'
        +'<button type="button" class="sc2-ib" title="Удалить эту партию из остатка" aria-label="Удалить партию" onclick="scDelBatch(\''+esc(b.orderedAt)+'\')"><i class="ic ic-trash"></i></button>'
        +'</div>';
    }).join('');
  }catch(e){box.innerHTML='<span class="sc2-err">Не удалось загрузить партии</span>'}
}
function _scPlural(n,a,b,c){n=Math.abs(n)%100;var n1=n%10;if(n>10&&n<20)return c;if(n1>1&&n1<5)return b;if(n1===1)return a;return c}
async function scDelBatch(orderedAt){
  if(!_scStock)return;
  var d=String(orderedAt||'').substring(0,10).split('-').reverse().join('.');
  if(!await confirmDialog('Удалить партию из остатка?','Все коды «'+(_scStock.name||_scStock.gtin)+'» из заказа от '+d+' будут удалены из остатка безвозвратно. В «Честном знаке» они останутся — при необходимости выгрузите их из СУЗ заново.'))return;
  try{
    var r=await(await fetch('/api/pool/batch-delete',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({gtin:_scStock.gtin,orderedAt:orderedAt,actor:_currentUser?_currentUser.login:''})})).json();
    if(r.ok){
      toast('Удалено '+r.removed+' шт.','s');
      /* Модалку не закрываем — обычно смотрят и остальные партии. */
      scLoadBatches();lStock();
    }else toast(''+(r.error||'Не удалось удалить партию'),'e');
  }catch(e){toast('Ошибка удаления','e')}
}
function scClose(){$('stockCfgModal').classList.remove('open');_scStock=null}
async function scSave(){
  if(!_scStock)return;
  var ids=Array.prototype.slice.call(document.querySelectorAll('.sc-op:checked')).map(function(c){return c.value});
  try{
    var r=await(await fetch('/api/pool/access',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({gtin:_scStock.gtin,operators:ids,actor:_currentUser?_currentUser.login:''})})).json();
    if(r.ok){toast('Доступ сохранён','s');scClose();lStock()}
    else toast(''+(r.error||'Не удалось сохранить'),'e');
  }catch(e){toast('Ошибка сохранения','e')}
}
async function scClearPool(){
  if(!_scStock)return;
  if(!await confirmDialog('Очистить остаток по товару?','Все коды «'+(_scStock.name||_scStock.gtin)+'» ('+_scStock.count+' шт.) будут удалены из остатка безвозвратно.'))return;
  try{
    var r=await(await fetch('/api/pool/clear',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({gtin:_scStock.gtin,actor:_currentUser?_currentUser.login:''})})).json();
    if(r.ok){toast('Удалено '+r.removed+' шт.','s');scClose();lStock()}
    else toast(''+(r.error||'Не удалось очистить'),'e');
  }catch(e){toast('Ошибка очистки','e')}
}

/* ══ Плитки-итоги над остатком ══ клик — быстрый фильтр */
function _stockKpis(){
  var box=$('stockKpis');if(!box)return;
  var isAdmin=!!(_currentUser&&_currentUser.role==='admin');
  var L=_stockList||[];
  var total=L.reduce(function(a,p){return a+(+(p.count||0))},0);
  var goods=L.filter(function(p){return (p.count||0)>0}).length;
  var low=L.filter(_stIsLow).length;
  var exp=L.reduce(function(a,p){return a+(+(p.expiringCount||0))},0);
  var cur=($('stockQtyFlt')&&$('stockQtyFlt').value)||'';
  function tile(key,cls,ic,k,v,s){
    var on=key&&cur===key;
    return '<button type="button" class="st-kpi '+cls+(on?' on':'')+'"'+(key&&isAdmin?' onclick="stockKpiPick(\''+key+'\')"':' disabled')+'>'
      +'<span class="st-kpi-ic"><i class="ic '+ic+'"></i></span><span class="st-kpi-t"><span class="st-kpi-k">'+k+'</span><b>'+v+'</b><span class="st-kpi-s">'+s+'</span></span></button>';
  }
  /* Оператору плитки-итоги не показываем — только список товаров с количеством. */
  if(!isAdmin){box.className='st-kpis';box.innerHTML='';box.style.display='none';return}
  box.style.display='';
  box.className='st-kpis';
  box.innerHTML=tile('','c-green','ic-stack','Кодов в остатке',total.toLocaleString('ru-RU'),'готовы к выдаче')
    +tile('has','c-blue','ic-box','Товаров в наличии',goods,'из '+L.length+' позиций')
    +tile('low','c-amber','ic-bell','Ниже порога',low,low?'пора заказывать':'всё в норме')
    +tile('expiring','c-rose','ic-clock','Скоро сгорят',exp.toLocaleString('ru-RU'),'кодов за 7 дней');
}
function stockKpiPick(key){
  var sel=$('stockQtyFlt');if(!sel)return;
  sel.value=sel.value===key?'':key;
  stockFilterChanged();
}

/* Порог остатка: из карточки, иначе 500 шт. Порог по умолчанию — только
   для товаров в наличии, иначе «ниже порога» попал бы весь каталог. */
var ST_DEFAULT_MIN=500;
function _stMin(p){return +(p&&p.minStock)||ST_DEFAULT_MIN}
function _stIsLow(p){
  var c=+(p.count||0),explicit=+(p.minStock||0);
  if(explicit)return c<explicit;
  return c>0&&c<ST_DEFAULT_MIN;
}
/* Постоянный цвет товарной группы; готовые rgba — без color-mix (нет в Chromium 80). */
var _ST_PG_COLORS=[[37,99,235],[19,160,103],[217,119,6],[124,58,237],[225,29,72],[8,145,178],[194,65,12],[79,70,229],[13,148,136],[190,24,93]];
function _stPgStyle(key){
  key=String(key||'');
  /* Известные группы — цвет из PG_META (insights.js) */
  var al=(typeof pgs!=='undefined'&&pgs.length)?((pgs.find(function(g){return g.alias===key||g.name===key})||{}).alias||key):key;
  if(typeof PG_META!=='undefined'&&PG_META[al]){var r=PG_META[al][1];return '--pg:rgb('+r+');--pgb:rgba('+r+',.13);--pgr:rgba('+r+',.38)'}
  /* Иначе — по позиции в справочнике групп или хэшу. */
  var idx=(typeof pgs!=='undefined'&&pgs.length)?pgs.findIndex(function(g){return g.alias===key||g.name===key}):-1;
  var h=idx;
  if(h<0){h=0;for(var i=0;i<key.length;i++)h=(h*31+key.charCodeAt(i))>>>0}
  var c=_ST_PG_COLORS[h%_ST_PG_COLORS.length],rgb=c.join(',');
  return '--pg:rgb('+rgb+');--pgb:rgba('+rgb+',.12);--pgr:rgba('+rgb+',.35)';
}
