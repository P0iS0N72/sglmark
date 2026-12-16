/* ══ МАГАЗИН: ОТЧЁТЫ О ВЫВОДЕ ИЗ ОБОРОТА ══
   Роль «shop»: сканирует коды, выбирает причину и дату, сохраняет отчёт.
   Подписи и устройств нет — отчёт уходит на сервер (/api/shop-reports),
   отправляет его в ГИС МТ администратор: КПП и ФИАС ID места деятельности
   берутся из учётной записи магазина. Не ES-module: функции глобальные. */
var _shopCodes=[];      // [{code, gtin, name, weightG, costKop, costManual}]
var _shopScanT=null;
/* Продажи: ГИС МТ требует место деятельности (КПП, ФИАС ID) и цену каждого кода.
   Тот же набор проверяет сервер (shop_reports.py, MOD_ACTIONS/PRICE_ACTIONS). */
/* Правила — из withdraw-rules.js (True API v746.0): место деятельности
   зависит от причины и товарной группы, цена — от причины. */
function _shopNeedMod(){return !!wdModRequired($('shAction').value,_shopPgOf())}
function _shopNeedPrice(){return wdPriceRequired($('shAction').value,'')}
/* Причины, недоступные для товарной группы отчёта, отключены в списке */
function _shopApplyAvail(){
  var sel=$('shAction'),pg=_shopPgOf();if(!sel)return true;
  Array.prototype.forEach.call(sel.options,function(o){
    var ok=wdAllowed(o.value,pg);o.disabled=!ok;
    if(!o._t)o._t=o.textContent;
    o.textContent=o._t+(ok?'':' — недоступно для группы');
  });
  var ok=wdAllowed(sel.value,pg),w=$('shAvailMsg');
  if(w){w.style.display=ok?'none':'';w.innerHTML=ok?'':'<i class="ic ic-x-circle"></i> «'+esc(WD_ACTIONS[sel.value]||sel.value)+'» недоступна для группы «'+esc(pgName(pg))+'» по справочнику ГИС МТ.'+esc(wdAltText(sel.value,pg))}
  return ok;
}
/* Цена из карточки товара в копейках: переменный вес — цена за кг × вес кода,
   штучный — цена за штуку. 0 — в карточке цены нет (или нет веса). */
function _shopNum(v){return parseFloat(String(v==null?'':v).replace(/\s/g,'').replace(',','.'))||0}
function _shopCardPrice(gtin,weightG,code){
  var card=(typeof cat!=='undefined'?cat:[]).find(function(c){return c.gtin===gtin});
  return wdCardPrice(card,weightG,code);
}
function _shopRub(k){return (k/100).toFixed(2)}
function _shopRubFmt(k){return (k/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₽'}

function _shopActor(){return _currentUser?_currentUser.login:''}

/* При каждом входе в «Вывод из оборота» экран начинается с нуля */
function _shopReset(){
  var sel=$('shAction');if(sel&&!sel.options.length)sel.innerHTML=wdActionOptionsHtml();
  _shopCodes=[];
  $('shAction').value='PACKING';   /* по умолчанию — «Фасовка» */
  $('shDate').value=_shopToday();
  $('shOther').value='';
  var inp=$('shInput');if(inp)inp.value='';
  var r=$('shRes');if(r){r.className='sh-res';r.innerHTML='';r.title=''}
  _shPopClose();
}

function shopPop(){
  var u=_currentUser||{};
  var pl=$('shPlace');
  if(pl)pl.innerHTML='<span class="sh-chip sh-chip-n"><i class="ic ic-box"></i>'+esc(u.shopName||u.login||'Магазин')+'</span>';
  $('shKpp').textContent=u.kpp||'не задан';
  $('shFias').textContent=u.fiasId||'не задан';
  _shopReset();
  shopActionChanged(true);
  _shopInputInit();
  shopRender();
  shopRepsBadge();
  setTimeout(_shFocusScan,60);
}
function _shopToday(){var d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
/* После выбора причины/даты фокус сразу возвращается в поле скана: иначе
   символы сканера попадают в выпадающий список/дату (и браузер может
   принять их за горячие клавиши). */
function _shopRefocus(){
  var sec=$('s-shop');if(!sec||!sec.classList.contains('active'))return;
  setTimeout(function(){var a=document.activeElement,i=$('shInput');
    if(i&&a&&(a.id==='shAction'||a.id==='shDate'))_shFocusScan()},0);
}
function shopActionChanged(silent){
  if(!silent)_shopRefocus();
  _shopApplyAvail();
  _shopPickShow();
  $('shOtherWrap').style.display=$('shAction').value==='OTHER'?'':'none';
  $('shModRow').classList.toggle('is-req',_shopNeedMod());
  $('shPriceNote').style.display=_shopNeedPrice()?'':'none';
  $('s-shop').classList.toggle('sh-with-price',_shopNeedPrice());
  if(!silent){shopRender()}
}

function _shopInputInit(){
  var inp=$('shInput');if(!inp||inp._shInit)return;
  inp._shInit=true;
  if(typeof Scanner!=='undefined')Scanner.attachInput(inp);
  inp.addEventListener('keydown',function(e){
    e.stopPropagation();
    if(e.key==='Enter'){
      e.preventDefault();
      if(_shopScanT){clearTimeout(_shopScanT);_shopScanT=null}
      _shopFlush();
    }
  });
  /* Сканер без Enter в конце — код забирается после паузы ввода. */
  inp.addEventListener('input',function(){
    if(_shPopEl)_shPopClose();   /* пошёл скан — всплывающий выбор закрываем */
    if(_shopScanT)clearTimeout(_shopScanT);
    _shopScanT=setTimeout(function(){_shopScanT=null;_shopFlush()},600);
  });
}
function _shopFlush(){
  var inp=$('shInput');if(!inp)return;
  var raw=inp.value;inp.value='';
  if(/[А-Яа-яЁё]/.test(raw)){shopScan(raw);return}   /* _valSplitBuffer такие строки отбрасывает молча */
  _valSplitBuffer(raw).forEach(function(v){if(String(v).trim())shopScan(v)});
}
/* ══ Сканер всегда пишет в поле сканирования ══
   Если фокус не в поле скана (выпадающий список причины, дата, кнопка, поле
   цены), символы сканера не должны менять эти поля — иначе причина/дата
   переключаются и экран «скачет». Не текстовые элементы: любой символ сразу
   уходит в поле скана. Текстовые поля (цена, описание): ручной ввод не
   трогаем, а быструю серию символов (сканер шлёт их с интервалом < 30 мс)
   переносим в поле скана, вернув полю прежнее значение. */
function wdScanGuard(secId,inpId){
  var burst=null;
  document.addEventListener('keydown',function(e){
    if(e.ctrlKey||e.metaKey||e.altKey)return;
    var sec=$(secId);if(!sec||!sec.classList.contains('active'))return;
    if(document.querySelector('.overlay.open'))return;
    var inp=$(inpId);if(!inp)return;
    var t=e.target;if(t===inp)return;
    var ch=(typeof Scanner!=='undefined'&&Scanner.charFor)?Scanner.charFor(e):((e.key&&e.key.length===1)?e.key:null);
    if(!ch)return;
    var tag=(t&&t.tagName)||'',type=String((t&&t.type)||'').toLowerCase();
    var textLike=(tag==='INPUT'&&(type===''||type==='text'||type==='search'||type==='tel'))||tag==='TEXTAREA'||(t&&t.isContentEditable);
    function toScan(prefix){
      e.preventDefault();e.stopPropagation();
      _shPopClose();   /* скан закрывает всплывающий выбор */
      inp.focus();
      inp.value=(inp.value||'')+(prefix||'')+ch;
      inp.dispatchEvent(new Event('input',{bubbles:true}));
    }
    if(!textLike){toScan('');return}
    var now=Date.now();
    if(burst&&burst.el===t&&now-burst.last<30){
      /* Сканер: убираем из поля его первый символ и переносим всё в поле скана */
      t.value=burst.val;
      var first=burst.first;burst=null;
      toScan(first);
      return;
    }
    burst={el:t,val:t.value,first:ch,last:now};
  },true);
}
wdScanGuard('s-shop','shInput');
wdScanGuard('s-circ-out','coInput');

function _shopMsg(kind,html){
  var r=$('shRes');if(!r)return;
  r.className='sh-res is-'+kind;r.innerHTML=html;
  r.title=(r.textContent||'').trim();   /* строка обрезается — полный текст в подсказке */
}
function shopScan(raw){
  var norm=_valNormalizeScan(raw);
  if(/[А-Яа-яЁё]/.test(norm)){_shopMsg('err','<i class="ic ic-x-circle"></i> В коде русские буквы — переключите раскладку на EN или настройте сканер');return}
  var flat=norm.replace(/[\x1d\x1D]/g,'');
  var m=flat.match(/^01(\d{14})(?:3103\d{6})?21/);
  if(!m){_shopMsg('err','<i class="ic ic-x-circle"></i> Это не код маркировки: '+esc(flat.substring(0,31)));return}
  var key=flat.substring(0,24);
  var idx=_shopCodes.findIndex(function(c){return String(c.code).replace(/[\x1d\x1D]/g,'').substring(0,24)===key});
  if(idx>=0){_shopMsg('dup','<i class="ic ic-refresh"></i> Повтор — этот код уже в списке (№ '+(idx+1)+')');_shopBlink(idx);return}
  var gtin=m[1];
  var card=(typeof cat!=='undefined'?cat:[]).find(function(c){return c.gtin===gtin});
  /* Товара нет в «Каталоге товаров» — выводить из оборота нельзя (как и на ТСД) */
  if(!card){_shopMsg('err','<i class="ic ic-x-circle"></i> Товара с GTIN '+esc(gtin)+' нет в «Каталоге товаров» — обратитесь к администратору');return}
  /* Один отчёт — одна товарная группа (один документ ГИС МТ); товары внутри группы — любые */
  var curPg=_shopPgOf();
  if(card&&card.productGroup&&curPg&&card.productGroup!==curPg){
    _shopMsg('err','<i class="ic ic-x-circle"></i> «'+esc(card.name||gtin)+'» — другая товарная группа ('+esc(pgName(card.productGroup))+'). В этом отчёте — только «'+esc(pgName(curPg))+'». Сохраните отчёт и начните новый.');
    return;
  }
  var wm=flat.match(/3103(\d{6})/);
  var w=wm?parseInt(wm[1],10):0;
  var isVar=wdCardIsVar(card,norm);
  var item={code:norm,gtin:gtin,name:card?card.name:'',pg:card&&card.productGroup||'',weightG:w,isVar:isVar,needsWeight:isVar&&!w,
    costKop:_shopCardPrice(gtin,w,norm),costManual:false};
  _shopCodes.push(item);   /* по порядку сканирования: первый код — № 1 сверху */
  
  shopRender();
  _shopBlink(_shopCodes.length-1,'sh-new');
  var nr=document.querySelector('#shTB tr:last-child');if(nr&&nr.scrollIntoView)nr.scrollIntoView({block:'nearest'});
  /* Переменный вес без AI 3103 — вес ищем в выгрузках с весов, иначе вводят в таблице */
  if(item.needsWeight){
    fetch('/api/downloads/find-code?code='+encodeURIComponent(norm)).then(function(x){return x.json()}).then(function(x){
      if(x&&x.ok&&x.found&&x.weight&&_shopCodes.indexOf(item)>=0&&!item.weightG){
        item.weightG=x.weight;item.needsWeight=false;if(!item.costManual)item.costKop=_shopCardPrice(item.gtin,item.weightG,item.code);shopRender();
        _shopMsg('ok','<i class="ic ic-check"></i> '+esc(item.name||item.gtin)+' — вес '+_shopKg(x.weight)+' кг подтянут из '+(x.source==='util'?'отчёта о нанесении':x.source==='validation'?'отчёта валидации':'выгрузки с весов'));
      }
    }).catch(function(){});
    _shopMsg('dup','<i class="ic ic-scale"></i> Добавлен: '+esc(item.name||('GTIN '+gtin))+' — товар с переменным весом, в коде нет веса: ищу вес нанесения… если не найдётся — введите в таблице');
    return;
  }
  var noPrice=_shopNeedPrice()&&!item.costKop;
  _shopMsg(noPrice?'dup':'ok','<i class="ic ic-'+(noPrice?'coins':'check')+'"></i> Добавлен: '+esc(item.name||('GTIN '+gtin))+(item.weightG?' — '+(item.weightG/1000).toFixed(3)+' кг':'')
    +(_shopNeedPrice()?(item.costKop?' · '+_shopRubFmt(item.costKop):' · в карточке нет цены — впишите её в таблице'):''));
}
var _shHlT=null;
function _shopBlink(i,cls){
  cls=cls||'sh-blink';
  var tr=document.querySelector('#shTB tr[data-i="'+i+'"]');if(!tr)return;
  if(cls==='sh-blink'){
    [].forEach.call(document.querySelectorAll('#shTB tr.sh-blink'),function(r){r.classList.remove('sh-blink')});
    void tr.offsetWidth;
    tr.classList.add('sh-blink');
    clearTimeout(_shHlT);_shHlT=setTimeout(function(){tr.classList.remove('sh-blink')},4000);
    try{tr.scrollIntoView({block:'center',behavior:'smooth'})}catch(e){tr.scrollIntoView()}
  }else{
    tr.classList.remove(cls);void tr.offsetWidth;tr.classList.add(cls);
  }
}
/* Товарная группа отчёта — по первому коду с известной карточкой */
function _shopCardOf(gtin){return (typeof cat!=='undefined'?cat:[]).find(function(c){return c.gtin===gtin})}
function _shopPgOf(){
  for(var i=0;i<_shopCodes.length;i++){var c=_shopCardOf(_shopCodes[i].gtin);if(c&&c.productGroup)return c.productGroup}
  return '';
}
function _shopKg(g){return (g/1000).toLocaleString('ru-RU',{minimumFractionDigits:3,maximumFractionDigits:3})}
function shopRender(){
  var n=_shopCodes.length;
  var cntEl=$('shCnt');
  if(cntEl.textContent!==String(n)){
    cntEl.textContent=n;
    var box=cntEl.parentNode;box.classList.remove('bump');void box.offsetWidth;if(n)box.classList.add('bump');
  }
  var gt={};_shopCodes.forEach(function(c){gt[c.gtin]=1});
  var g=Object.keys(gt).length;
  var needP=_shopNeedPrice();
  var sum=_shopCodes.reduce(function(a,c){return a+(c.costKop||0)},0);
  var wg=_shopCodes.reduce(function(a,c){return a+(c.weightG||0)},0);
  $('shCntT').textContent=_shopPlural(n,'код','кода','кодов');
  $('shStGoods').textContent=g;
  $('shStKg').textContent=wg?_shopKg(wg):'—';
  $('shStSum').textContent=needP&&sum?(sum/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}):'—';
  document.querySelector('#s-shop .sh-stat-sum').style.display=needP?'':'none';
  /* Товарная группа и сводка по товарам (разные товары одной группы) */
  var pg=_shopPgOf();
  _shopApplyAvail();
  $('shModRow').classList.toggle('is-req',_shopNeedMod());
  $('shPg').innerHTML=pg?pgBadge(pg):(n?'':'<span class="sh-pg-wait">Группа — по первому коду</span>');
  var by={},order=[];
  _shopCodes.forEach(function(c){
    if(!by[c.gtin]){by[c.gtin]={name:c.name,gtin:c.gtin,n:0,w:0,s:0};order.push(c.gtin)}
    var b=by[c.gtin];b.n++;b.w+=c.weightG||0;b.s+=c.costKop||0;
  });
  $('shProds').innerHTML=order.map(function(k){
    var b=by[k];
    return '<div class="sh-prod" title="GTIN '+esc(b.gtin)+'"><span class="sh-prod-n">'+b.n+'</span><span class="sh-prod-t">'+esc(b.name||('GTIN '+b.gtin))+'</span>'
      +'<span class="sh-prod-m">'+(b.w?_shopKg(b.w)+' кг':b.n+' шт')+(needP&&b.s?' · '+_shopRubFmt(b.s):'')+'</span></div>';
  }).join('');
  $('shListWrap').style.display=n?'':'none';
  $('shEmpty').style.display=n?'none':'';
  $('shSaveBtn').disabled=!n;
  $('shTB').innerHTML=_shopCodes.map(function(c,i){
    var flat=String(c.code).replace(/[\x1d\x1D]/g,'');
    return '<tr data-i="'+i+'"'+(needP&&!c.costKop?' class="sh-noprice"':'')+'><td class="tc tm">'+(i+1)+'</td>'
      +'<td><div class="sh-nm'+(c.name?'':' is-unk')+'">'+esc(c.name||'Товар не найден в каталоге')+'</div><div class="sh-gt">GTIN '+esc(c.gtin)+'</div></td>'
      +'<td class="tm sh-code" title="'+esc(String(c.code).replace(/[\x1d\x1D]/g,'<GS>'))+'">'+_codeHtml(c.code)+'</td>'
      +'<td class="tc tm">'+(c.isVar?'<input type="text" inputmode="decimal" class="inp sh-price sh-kg'+(c.weightG?'':' is-miss')+'" value="'+(c.weightG?(c.weightG/1000).toFixed(3):'')+'" onchange="shopSetWeight('+i+',this.value)" title="Вес, кг">'
        :(c.weightG?_shopKg(c.weightG):'<span class="sh-unit">шт</span>'))+'</td>'
      +'<td class="tc sh-col-price">'+(needP?'<input type="text" inputmode="decimal" class="inp sh-price'+(c.costKop?'':' is-miss')+(c.costManual?' is-man':'')+'" value="'+(c.costKop?_shopRub(c.costKop):'')+'" onchange="shopSetPrice('+i+',this.value)" title="'+(c.costManual?'Цена вписана вручную':'Цена из карточки товара')+'">':'')+'</td>'
      +'<td class="tc"><button type="button" class="vr-ib is-del sh-del" onclick="shopDel('+i+')" title="Убрать из списка" aria-label="Убрать"><i class="ic ic-trash"></i></button></td></tr>';
  }).join('');
}
function _shopPlural(n,a,b,c){var m10=n%10,m100=n%100;return m10===1&&m100!==11?a:(m10>=2&&m10<=4&&(m100<10||m100>=20)?b:c)}
function shopSetWeight(i,v){
  var c=_shopCodes[i];if(!c)return;
  var g=Math.round(wdNum(v)*1000);
  c.weightG=g>0?g:0;c.needsWeight=c.isVar&&!c.weightG;
  if(!c.costManual)c.costKop=_shopCardPrice(c.gtin,c.weightG,c.code);
  shopRender();
}
function shopSetPrice(i,v){
  var c=_shopCodes[i];if(!c)return;
  var k=Math.round(_shopNum(v)*100);
  if(k>0){c.costKop=k;c.costManual=true}
  else{c.costManual=false;c.costKop=_shopCardPrice(c.gtin,c.weightG,c.code)}   /* пусто — снова цена из карточки */
  shopRender();
}
function shopDel(i){_shopCodes.splice(i,1);shopRender()}
async function shopClear(){
  if(_shopCodes.length&&!await confirmDialog('Очистить список из '+_shopCodes.length+' кодов?',{title:'Очистить список',okText:'Очистить'}))return;
  _shopCodes=[];shopRender();_shopMsg('ok','');
  var r=$('shRes');if(r)r.className='sh-res';
  _shFocusScan();
}

async function shopSave(){
  if(!_shopCodes.length){toast('Отсканируйте хотя бы один код','e');return}
  var action=$('shAction').value,other=$('shOther').value.trim(),date=$('shDate').value;
  if(!date){toast('Укажите дату вывода из оборота','e');return}
  if(action==='OTHER'&&!other){toast('Опишите причину «Другое»','e');$('shOther').focus();return}
  if(!wdAllowed(action,_shopPgOf())){toast('Причина «'+(WD_ACTIONS[action]||action)+'» недоступна для товарной группы «'+pgName(_shopPgOf())+'».'+wdAltText(action,_shopPgOf()),'e',7000);return}
  if(_shopNeedMod()&&!(_currentUser&&_currentUser.kpp&&_currentUser.fiasId)){toast('В учётной записи магазина не заполнены КПП и ФИАС ID — обратитесь к администратору','e',6000);return}
  var noW=_shopCodes.filter(function(c){return c.isVar&&!(c.weightG>0)}).length;
  if(noW){toast('Укажите вес в таблице для '+noW+' '+_shopPlural(noW,'кода','кодов','кодов')+' весового товара','e',6000);
    var fw=document.querySelector('#shTB .sh-kg.is-miss');if(fw)fw.focus();return}
  if(_shopNeedPrice()){
    var miss=_shopCodes.filter(function(c){return !(c.costKop>0)}).length;
    if(miss){toast('Укажите цену для '+miss+' '+_shopPlural(miss,'кода','кодов','кодов')+' — для этой причины она обязательна','e',6000);
      var f=document.querySelector('#shTB .sh-price.is-miss');if(f)f.focus();return}
  }
  var btn=$('shSaveBtn');btn.disabled=true;
  try{
    var r=await(await fetch('/api/shop-reports?actor='+encodeURIComponent(_shopActor()),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:action,other:other,actionDate:date,codes:_shopCodes.map(function(c){
        return {code:c.code,name:c.name,weightG:c.weightG,costKop:_shopNeedPrice()?(c.costKop||0):0}})})})).json();
    if(r.ok){
      toast('Отчёт сохранён: '+r.count+' '+_shopPlural(r.count,'код','кода','кодов'),'s');
      opFlash('Отчёт сохранён',r.count+' '+_shopPlural(r.count,'код','кода','кодов')+' — передан администратору','ok');
      _shopCodes=[];$('shOther').value='';shopRender();
      _shopMsg('ok','<i class="ic ic-check"></i> Отчёт сохранён и передан администратору — статус в <a href="#" onclick="event.preventDefault();shopRepsOpen(\'\')">«Моих отчётах»</a>');
      shopRepsBadge();
    }else{
      toast(''+(r.error||r.detail||'Не удалось сохранить'),'e',6000);
      _shopMsg('err','<i class="ic ic-x-circle"></i> '+esc(r.error||r.detail||'Не удалось сохранить'));
      /* Коды из других отчётов подсвечиваем в списке */
      if(r.dups&&r.dups.length){
        var d24={};r.dups.forEach(function(c){d24[String(c).replace(/[\x1d\x1D]/g,'').substring(0,24)]=1});
        _shopCodes.forEach(function(c,i){if(d24[String(c.code).replace(/[\x1d\x1D]/g,'').substring(0,24)]){var tr=document.querySelector('#shTB tr[data-i="'+i+'"]');if(tr)tr.classList.add('sh-dup')}});
      }
    }
  }catch(e){toast(''+e.message,'e')}
  finally{btn.disabled=!_shopCodes.length}
}

/* ══ Мои отчёты (магазин, отдельный пункт меню) ══ */
var _shopReports=[],_shopRepF='';
async function _shopFetchList(){
  try{var r=await(await fetch('/api/shop-reports?actor='+encodeURIComponent(_shopActor()))).json();return Array.isArray(r)?r:[]}
  catch(e){return []}
}
async function shopRepsBadge(){
  if(!_currentUser||_currentUser.role!=='shop')return;
  _shopReports=await _shopFetchList();
  _shopHomeStats();
}
/* ══ Главная магазина: плитки, как у оператора (op-home.js) ══ */
var _shhClockT=null;
function _shhTick(){
  var d=new Date();
  var c=$('shhClock');if(c)c.textContent=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
  var dt=$('shhDate');if(dt)dt.textContent=d.toLocaleDateString('ru-RU',{day:'numeric',month:'long'});
  var wd=$('shhWeekday');if(wd)wd.textContent=d.toLocaleDateString('ru-RU',{weekday:'long'});
}
function _shhSet(id,txt){var el=$(id);if(!el)return;el.textContent=txt||'';el.style.display=txt?'':'none'}
function _shopIsToday(iso){return String(iso||'').substring(0,10)===_shopToday()}
function _shopHomeStats(){
  var pend=_shopReports.filter(function(r){return r.status!=='sent'&&r.status!=='out'});
  var today=_shopReports.filter(function(r){return _shopIsToday(r.createdAt)});
  var km=today.reduce(function(a,r){return a+(+r.count||0)},0);
  _shhSet('shhStatNew',today.length?('Сегодня: '+today.length+' '+_shopPlural(today.length,'отчёт','отчёта','отчётов')+' · '+km+' КМ'):'Сегодня отчётов ещё не было');
  _shhSet('shhStatReps',pend.length?('Ожидают отправки: '+pend.length):(_shopReports.length?'Все отчёты отправлены':''));
}
async function shopHomeRender(){
  _shhTick();
  if(!_shhClockT)_shhClockT=setInterval(_shhTick,15000);
  await shopRepsBadge();
}
/* Открыть «Мои отчёты» с фильтром: '' — все, 'new' — ожидают, 'sent' — отправлены, 'out' — выбыли */
function shopRepsOpen(f){
  _shopRepF=f||'';
  document.querySelectorAll('#shRepSeg button').forEach(function(b){b.classList.toggle('on',(b.getAttribute('data-v')||'')===_shopRepF)});
  nav('shop-reps');
}
function shopRepFilter(btn){
  document.querySelectorAll('#shRepSeg button').forEach(function(b){b.classList.toggle('on',b===btn)});
  _shopRepF=btn.getAttribute('data-v')||'';_shopRepsRender();
}
async function shopLoadReports(){
  if(_shopReports&&_shopReports.length){_shopHomeStats();_shopRepsRender();}
  _shopReports=await _shopFetchList();
  _shopHomeStats();
  _shopRepsRender();
}
function _shopRepsRender(){
  var box=$('shReports');if(!box)return;
  var items=_shopReports.filter(function(r){return !_shopRepF||_shopStF(r)===_shopRepF});
  var c=$('shRepCnt');if(c)c.textContent=_shopReports.length?'Записей: '+items.length+(items.length!==_shopReports.length?' из '+_shopReports.length:''):'';
  if(!items.length){
    var t=_shopReports.length?'Нет отчётов с таким статусом':'Отчётов пока нет';
    var st=_shopReports.length?'':'Сформируйте первый на плитке «Вывод из оборота»';
    box.innerHTML=esHtml('none','clipboard-check',t,st);
    return;
  }
  box.innerHTML=items.map(function(r){return _shopAdmCard(r,true)}).join('');
}
function _shopFmtDt(iso){var s=String(iso||'');return s?s.substring(8,10)+'.'+s.substring(5,7)+'.'+s.substring(0,4)+' '+s.substring(11,16):''}
function _shopFmtD(iso){var p=String(iso||'').split('-');return p.length===3?p[2]+'.'+p[1]+'.'+p[0]:iso}
/* Администратор: отчёт ждёт отправки — «Вывод из оборота» с ним; отправлен —
   документ вывода в истории; документа уже нет — состав отчёта на месте. */
async function shopAdmOpen(id){
  var r=_shopAdm.find(function(x){return x.id===id});if(!r)return;
  if(r.status!=='sent'&&r.status!=='out'){coShopUse(id);return}
  var doc=String(r.docId||'');
  if(doc){
    try{
      /* История — постранично: найти документ поиском на сервере */
      var fnd=await(await fetch('/api/withdraw-history/page?limit=5&q='+encodeURIComponent(doc))).json();
      if(fnd&&(fnd.items||[]).some(function(h){return String(h.docId||'')===doc})){
        nav('hist-withdraw');
        var q=$('withdrawHistSearch');if(q)q.value=doc;
        _withdrawPageState.page=1;
        if(await _histLoad('withdraw')){
          rWithdrawHist();
          var idx=withdrawHist.findIndex(function(h){return String(h.docId||'')===doc});
          if(idx>=0)showHistCodes('withdraw',idx);
        }
        return;
      }
    }catch(e){}
  }
  toast('Документ вывода из оборота '+(doc?'удалён из истории':'не найден')+' — показываю состав отчёта','i',5000);
  shopRepToggle(id);
}
async function shopRepToggle(id,btn){
  var row=$('shRep_'+id);if(!row)return;
  var box=row.querySelector('.sh-rep-codes');
  if(box.style.display!=='none'){box.style.display='none';return}
  box.style.display='';box.innerHTML='<div class="sh-dim">Загрузка…</div>';
  try{
    var r=await(await fetch('/api/shop-reports/'+id+'?actor='+encodeURIComponent(_shopActor()))).json();
    box.innerHTML=(r.codes||[]).map(function(c,i){
      return '<div class="sh-rc'+(c.out?' is-out':c.outErr?' is-err':'')+'" title="'+(c.out?'Выбыл из оборота':c.outErr?'Отказ ГИС МТ: '+esc(c.outErr):'Ещё не выведен')+'"><span class="tm sh-dim">'+(c.out?'<i class="ic ic-check"></i>':i+1)+'</span><span class="sh-rc-n">'+esc(c.name||('GTIN '+c.gtin))
        +(c.weightG?' <span class="sh-dim">· '+(c.weightG/1000).toFixed(3)+' кг</span>':'')+(c.costKop?' <span class="sh-dim">· '+esc(_shopRubFmt(c.costKop))+'</span>':'')+'</span><span class="tm sh-rc-c">'+_codeHtml(c.code)+'</span></div>';
    }).join('')||'<div class="sh-dim">Кодов нет</div>';
  }catch(e){box.innerHTML='<div class="sh-dim">Не удалось загрузить</div>'}
}

/* ══ Администратор: «Отчёты магазинов» (отдельный пункт меню) ══ */
var _shopAdm=[],_shopAdmF='',_shopAdmPage={page:1};
async function shopAdmLoad(){
  if(!_currentUser||_currentUser.role!=='admin')return;
  if(_shopAdm&&_shopAdm.length)shopAdmRender();
  _shopAdm=await _shopFetchList();
  shopAdmRender();
}
function shopAdmFilter(btn){
  document.querySelectorAll('#shAdmSeg button').forEach(function(b){b.classList.toggle('on',b===btn)});
  lfSet('shAdm',btn.getAttribute('data-v')||'');_shopAdmPage.page=1;shopAdmRender();
}
function shopAdmGoPage(p){_shopAdmPage.page=p;shopAdmRender()}
function shopAdmRender(){
  var box=$('shAdmList');if(!box)return;
  var q=String(($('shAdmQ')||{}).value||'').trim().toLowerCase();
  var found=_shopAdm.filter(function(r){
    return !q||[r.shopName,r.login,r.kpp,r.actionName,r.docId,r.other].join(' ').toLowerCase().indexOf(q)>=0;
  });
  var _lfC=lfCount(found,_shopStF);
  if(_shopAdm.length)lfBar('shAdmLfb','shAdm',{all:{id:'shAdmSelAll',onchange:'shopAdmSelAll(this.checked)'},segs:[['','Все',_lfC['']],['new','Ожидают',_lfC['new'],'bad'],['sent','Отправлены',_lfC.sent,'wait'],['out','Выбыли',_lfC.out,'ok']],go:'_shopAdmPage.page=1;shopAdmRender()'});
  else lfBar('shAdmLfb','shAdm',null);
  _shopAdmF=lfVal('shAdm');
  var items=_shopAdmF?found.filter(function(r){return _shopStF(r)===_shopAdmF}):found;
  var _sa=$('shAdmSelAll');if(_sa)_sa.checked=false;
  var c=$('shAdmCnt');if(c)c.textContent=_shopAdm.length?'Записей: '+items.length+(items.length!==_shopAdm.length?' из '+_shopAdm.length:''):'';
  var pgEl=$('shAdmPg');
  if(!items.length){
    var msg=!_shopAdm.length?'Магазины ещё не присылали отчётов'
      :q?'Ничего не найдено':_shopAdmF==='new'?'Новых отчётов нет — все отправлены':'Нет отчётов с таким статусом';
    var sub=!_shopAdm.length?'Пользователь с ролью «Магазин» заводится в «Настройки → Пользователи»':'';
    box.innerHTML=esHtml(q?'flt':'none',q?'search':'clipboard-check',msg,sub);
    if(pgEl)pgEl.innerHTML='';
    _shopAdmSelUpd();
    return;
  }
  var pg=_paginate(items,_shopAdmPage);
  box.innerHTML=pg.slice.map(function(r){return _shopAdmCard(r,false)}).join('');
  _renderPagination('shAdmPg',_shopAdmPage,pg.totalPages,'shopAdmGoPage');
  _shopAdmSelUpd();
}
/* Отметки для удаления — как в «Отчётах валидации»: «Выбрать все» берёт
   отчёты текущей страницы, кнопка «Удалить (N)» — когда что-то отмечено. */
var _shopAdmSel={};
function shopAdmSelToggle(id,el){if(el.checked)_shopAdmSel[id]=true;else delete _shopAdmSel[id];_shopAdmSelUpd()}
function shopAdmSelAll(on){
  document.querySelectorAll('.shAdmChk').forEach(function(b){b.checked=on;if(on)_shopAdmSel[b.value]=true;else delete _shopAdmSel[b.value]});
  _shopAdmSelUpd();
}
function _shopAdmSelUpd(){
  var ids=Object.keys(_shopAdmSel).filter(function(id){return _shopAdm.some(function(r){return r.id===id})});
  _shopAdmSel={};ids.forEach(function(id){_shopAdmSel[id]=true});
  var btn=$('shAdmDelBtn'),n=$('shAdmSelN');
  if(n)n.textContent='Удалить ('+ids.length+')';
  if(btn)btn.style.display=ids.length?'':'none';
  var all=$('shAdmSelAll'),boxes=document.querySelectorAll('.shAdmChk');
  if(all)all.checked=boxes.length>0&&[].every.call(boxes,function(b){return b.checked});
  if(typeof shopBatchBtnUpd==='function')shopBatchBtnUpd();
}
async function shopAdmDelSelected(){
  var ids=Object.keys(_shopAdmSel);if(!ids.length)return;
  if(!await confirmDialog('Удалить '+ids.length+' '+_shopPlural(ids.length,'отчёт','отчёта','отчётов')+' магазинов?','Это действие необратимо.'))return;
  var done=0;
  for(var k=0;k<ids.length;k++){
    try{var r=await fetch('/api/shop-reports/'+encodeURIComponent(ids[k])+'?actor='+encodeURIComponent(_shopActor()),{method:'DELETE'});if(r.ok)done++}catch(e){}
  }
  _shopAdmSel={};
  await shopAdmLoad();
  toast(done===ids.length?('Удалено: '+done):('Удалено '+done+' из '+ids.length),done===ids.length?'s':'e');
}
/* Карточка отчёта магазина — в стиле «Отчётов валидации» (vr-card): красная —
   ждёт отправки, зелёная — отправлен в ГИС МТ. Клик по карточке — состав. */
/* forShop — та же карточка в «Моих отчётах» магазина: без «Вывести из оборота»
   и без удаления (удаляет только администратор). */
/* Группа для фильтра: new — ждёт отправки, sent — отправлен (ждёт ГИС МТ), out — выбыл */
function _shopStF(r){return r.status==='out'?'out':r.status==='sent'?'sent':'new'}
function _shopAdmCard(r,forShop){
  var done=r.status==='out',sent=r.status==='sent'||done;
  var kg=(+r.weightG||0)>0?(r.weightG/1000).toLocaleString('ru-RU',{minimumFractionDigits:3,maximumFractionDigits:3}):'';
  var units=+r.unitCount||0;
  /* Длинное число (сумма «12 345,67») — мельче шрифт, чтобы влезало в плашку */
  function met(v,k,cls){var n=String(v).length;
    return '<div class="vr-m'+(cls?' '+cls:'')+(n>=11?' is-xl':n>=8?' is-l':'')+'" style="--n:'+n+'" title="'+esc(String(v))+' '+k+'"><b>'+v+'</b><span>'+k+'</span></div>'}
  var sum=(+r.sumKop||0)>0?(r.sumKop/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}):'';
  /* Коды отчёта выбывают по документам «Вывода из оборота» (сервер, apply_withdraw):
     все выбыли — отчёт зелёный; часть — «Выбыло N из M»; отказ ГИС МТ — красным. */
  var outN=+r.outCount||0,allN=+r.count||0;
  var outAt=done&&r.outAt?_shopFmtDt(r.outAt):'';
  /* Статус вывода — плиткой, как шаги в «Отчётах валидации»; у администратора
     неотправленный отчёт — плитка-кнопка «Вывести». */
  var stTone=done?'ok':sent?'wait':r.docError?'bad':outN>0?'wait':(forShop?'wait':'go');
  var stTxt=done?'Выбыл':sent?'Отправлен':r.docError?'Отказ ГИС МТ':outN>0?'Выбыло '+outN+' из '+allN:(forShop?'Ждёт отправки':'Не отправлен');
  var stTip=done?(outAt?'Подтверждено ГИС МТ '+outAt:'Подтверждено ГИС МТ'):sent?'Документ отправлен, ждём ответа ГИС МТ'
           :r.docError?'Отказ ГИС МТ: '+r.docError:forShop?'Отчёт отправит администратор'
           :'Открыть «Вывод из оборота» с подставленными кодами, причиной, датой, КПП, ФИАС и ценами';
  var stAct=!forShop&&!done&&!sent;
  var stIc=stTone==='ok'?'ic-check':stTone==='wait'?'ic-clock':stTone==='bad'?'ic-close':'ic-undo';
  var stTile='<button type="button" class="vr-fl is-'+stTone+(stAct?'':' is-only')+'"'+(stAct?' onclick="coShopUse(\''+r.id+'\')"':' tabindex="-1" aria-disabled="true"')+' title="'+esc(stTip)+'">'
      +'<span class="vr-fl-ic"><i class="ic '+stIc+'"></i></span>'
      +'<span class="vr-fl-t">'+(stAct?'<b>Вывод из оборота</b><span>'+esc(stTxt)+'</span>':'<b class="vr-fl-only">'+esc(stTxt)+'</b>')+'</span>'
      +(stAct?'<span class="vr-fl-go">'+(r.docError?'Повторить':'Вывести')+'<i class="ic ic-right"></i></span>':'')
    +'</button>';
  /* Клик по карточке: у магазина — состав; у администратора — «Вывод из оборота»
     с подставленным отчётом, а у отправленного — его документ вывода. */
  var cardClick=forShop?'shopRepToggle(\''+r.id+'\')':'shopAdmOpen(\''+r.id+'\')';
  return '<div class="vr-card vr2 sr-card '+(done?'is-done':sent?'is-wait':r.docError?'is-bad':'is-new')+(forShop?'':' has-chk')+'" id="shRep_'+r.id+'" onclick="'+cardClick+'" title="'+(forShop?'Состав отчёта':sent?'Открыть документ вывода из оборота':'Открыть «Вывод из оборота» с этим отчётом')+'">'
    +(forShop?'':'<label class="vr-chk" onclick="event.stopPropagation()" title="Отметить"><input type="checkbox" class="shAdmChk" value="'+esc(r.id)+'"'+(_shopAdmSel[r.id]?' checked':'')+' onchange="shopAdmSelToggle(\''+r.id+'\',this)"></label>')
    +'<div class="vr-main">'
      +'<div class="vr-name">'+(forShop?esc(r.actionName||r.action)+(r.other?' — '+esc(r.other):''):esc(r.shopName||r.login))+'</div>'
      +'<div class="vr-tags">'
        +(forShop?'':'<span class="vr-tag sr-tag-act"><i class="ic ic-undo"></i>'+esc(r.actionName||r.action)+(r.other?' — '+esc(r.other):'')+'</span>')
        +(r.productGroup?pgBadge(r.productGroup):'')
        +'<span class="vr-tag vr-tag-prod"><i class="ic ic-calendar"></i>Дата вывода: '+esc(_shopFmtD(r.actionDate))+'</span>'
        +'<span class="vr-tag sr-tag-kpp" title="ФИАС ID: '+esc(r.fiasId||'—')+'"><i class="ic ic-box"></i>КПП '+esc(r.kpp||'—')+'</span>'
      +'</div>'
      +'<div class="vr-sub">'
        +'<span><i class="ic ic-clock"></i>'+esc(_shopFmtDt(r.createdAt))+'</span>'
        +'<span><i class="ic ic-stack"></i>'+(+r.gtinCount||0)+' '+_shopPlural(+r.gtinCount||0,'товар','товара','товаров')+'</span>'
      +'</div>'
    +'</div>'
    +'<div class="vr-mid"><div class="vr-mets sr-mets">'
      +met(r.count,'КМ','ok')
      +(kg?met(kg,'кг','kg'):met(units||r.count,'шт','kg'))
      +(sum?met(sum,'₽','sum'):met('—','₽','zero'))
    +'</div></div>'
    /* у магазина нажатие на плитку статуса тоже раскрывает состав */
    +'<div class="vr-side vr-side2"'+(forShop?'':' onclick="event.stopPropagation()"')+'><div class="vr-flow">'
      +stTile
      /* Под плиткой — только администратору: кто создал отчёт и маленькие кнопки
         «Состав», CSV, удалить; у магазина состав раскрывается нажатием на карточку. */
      +(forShop?'':'<div class="hc-acts hc-acts3 vr-acts3">'
        +hcSender('Создал',r.login||'—')
        +'<span class="hc-acts3-b">'
        +'<button type="button" class="hc-ib" onclick="shopRepToggle(\''+r.id+'\')" title="Состав отчёта" aria-label="Состав"><i class="ic ic-clipboard"></i></button>'
        +'<button type="button" class="hc-ib" onclick="shopRepCsv(\''+r.id+'\')" title="Скачать коды отчёта в CSV" aria-label="Скачать CSV"><i class="ic ic-download"></i></button>'
        +'<button type="button" class="hc-ib is-del" onclick="coShopDel(\''+r.id+'\')" title="Удалить отчёт" aria-label="Удалить"><i class="ic ic-trash"></i></button></span>'
      +'</div>')
    +'</div></div>'
    +'<div class="sh-rep-codes sr-codes" style="display:none" onclick="event.stopPropagation()"></div>'
  +'</div>';
}
/* Отчёт в CSV — как «CSV» в «Отчётах валидации»: первая строка — заголовок,
   дальше полный код маркировки с разделителем GS (без него код не пройдёт
   проверку ГИС МТ) и цена, если она есть. Код всегда в кавычках, кавычки
   внутри удвоены — так его без искажений читают Excel и ЛК ЧЗ (в серийном
   номере бывают « " » и « ; »). */
async function shopRepCsv(id){
  try{
    var r=await(await fetch('/api/shop-reports/'+id+'?actor='+encodeURIComponent(_shopActor()))).json();
    var codes=r.codes||[];
    var withPrice=codes.some(function(c){return +c.costKop>0});
    var q=function(v){return '"'+String(v).replace(/"/g,'""')+'"'};
    var rows=['Код'+(withPrice?';Цена':'')];
    codes.forEach(function(c){
      rows.push(q(c.code)+(withPrice?';'+(c.costKop?(c.costKop/100).toFixed(2).replace('.',','):''):''));
    });
    var a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\ufeff'+rows.join('\r\n')],{type:'text/csv;charset=utf-8'}));
    a.download='Отчёт магазина '+(r.shopName||r.login)+' '+String(r.actionDate||'')+'.csv';
    document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove()},500);
  }catch(e){toast(''+e.message,'e')}
}

/* ══ Всплывающий выбор причины и даты (вместо нативных окон браузера) ══ */
var _shPopEl=null,_shPopAnchor=null;
/* На телефоне выпадающие списки и календарь — шторка снизу: у поля им
   не хватает места, а клавиатура и прокрутка сдвигают страницу. */
function _shSheetMode(){return innerWidth<=600||(innerWidth<=900&&matchMedia('(pointer:coarse)').matches)}
function _shTouch(){return matchMedia('(pointer:coarse)').matches}
/* Поле сканирования — фокус только с клавиатурой/сканером: на телефоне фокус
   открывает экранную клавиатуру и страница прыгает. */
function _shFocusScan(){var i=$('shInput');if(i&&!_shTouch())i.focus()}
var _shPopBg=null,_shPopW=innerWidth;
function _shPopClose(){
  if(_shPopEl){
    var el=_shPopEl,bg=_shPopBg;_shPopEl=null;_shPopBg=null;
    if(el.classList.contains('sh-sheet')){
      el.classList.add('out');if(bg)bg.classList.add('out');
      setTimeout(function(){el.remove();if(bg)bg.remove()},170);
    }else el.remove();
  }
  if(_shPopAnchor){_shPopAnchor.setAttribute('aria-expanded','false');_shPopAnchor=null}
}
function _shSheetTitle(anchor,cls){
  var t=anchor.getAttribute('data-sheet-title')||'';
  if(!t&&anchor.id){var lb=document.querySelector('label[for="'+anchor.id+'"]');if(lb)t=lb.textContent}
  if(!t){var f=anchor.closest('.field,.sw-f,.sh-f');var l=f&&f.querySelector('label,.sw-l');if(l)t=l.textContent}
  return (t||(cls==='sh-pop-cal'?'Дата':'Выберите')).replace(/\*/g,'').trim();
}
function _shPopOpen(anchor,html,cls){
  /* Та же шторка перерисовывается (листание месяцев) — без повторной анимации */
  var reuse=!!(_shPopEl&&_shPopBg&&_shPopAnchor===anchor);
  if(reuse){_shPopEl.remove();_shPopEl=null}else _shPopClose();
  var el=document.createElement('div');el.className='sh-pop '+(cls||'');
  _shPopAnchor=anchor;anchor.setAttribute('aria-expanded','true');_shPopW=innerWidth;
  if(_shSheetMode()){
    if(!reuse){
      var bg=document.createElement('div');bg.className='sh-pop-bg';
      bg.addEventListener('click',function(){_shPopClose()});
      document.body.appendChild(bg);_shPopBg=bg;
    }
    el.classList.add('sh-sheet');if(reuse)el.classList.add('still');
    el.innerHTML='<div class="sh-sheet-h"><i class="sh-sheet-grip"></i><b>'+esc(_shSheetTitle(anchor,cls))+'</b>'
      +'<button type="button" class="sh-sheet-x" aria-label="Закрыть" onclick="_shPopClose()"><i class="ic ic-close"></i></button></div>'
      +'<div class="sh-sheet-b">'+html+'</div>';
    document.body.appendChild(el);_shPopEl=el;
    /* Открыто касанием поля ввода — убрать экранную клавиатуру */
    if(document.activeElement===anchor&&anchor.tagName==='INPUT')anchor.blur();
    return el;
  }
  el.innerHTML=html;
  document.body.appendChild(el);_shPopEl=el;
  var r=anchor.getBoundingClientRect(),vh=innerHeight,vw=innerWidth;
  var w=Math.max(r.width,cls==='sh-pop-cal'?300:260);el.style.width=Math.min(w,vw-16)+'px';
  var left=Math.min(Math.max(8,r.left),vw-el.offsetWidth-8);el.style.left=left+'px';
  var below=vh-r.bottom-8,h=el.offsetHeight;
  if(h>below&&r.top>below){var top=Math.max(8,r.top-h-6);el.style.top=top+'px';el.style.maxHeight=(r.top-6-top)+'px'}
  else{el.style.top=(r.bottom+6)+'px';el.style.maxHeight=Math.max(120,below-6)+'px'}
  return el;
}
document.addEventListener('mousedown',function(e){
  if(!_shPopEl)return;
  if(_shPopEl.contains(e.target)||(_shPopAnchor&&_shPopAnchor.contains(e.target)))return;
  if(_shPopBg&&e.target===_shPopBg)return;      /* шторку закрывает щелчок по фону */
  _shPopClose();
},true);
/* Высота окна меняется от клавиатуры и панели адреса — это не повод закрывать;
   закрываем при смене ширины (поворот, другое окно). */
window.addEventListener('resize',function(){if(_shPopEl&&innerWidth!==_shPopW)_shPopClose()});
document.addEventListener('scroll',function(e){
  if(_shPopEl&&!_shPopBg&&!_shPopEl.contains(e.target))_shPopClose()},true);
document.addEventListener('keydown',function(e){
  if(!_shPopEl)return;
  if(e.key==='Escape'){e.preventDefault();var a=_shPopAnchor;_shPopClose();if(a&&a.closest&&a.closest('#s-shop'))_shFocusScan();return}
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    var it=[].slice.call(_shPopEl.querySelectorAll('.sh-pop-it:not([disabled])'));if(!it.length)return;
    var i=it.indexOf(document.activeElement);i=e.key==='ArrowDown'?Math.min(it.length-1,i+1):Math.max(0,i-1);
    it[i].focus();e.preventDefault();
  }
},true);
/* Текст на кнопках — из скрытых полей */
function _shopPickShow(){
  var sel=$('shAction'),t=$('shActionTxt');
  if(sel&&t){var o=sel.options[sel.selectedIndex];t.textContent=o?(o._t||o.textContent):''}
  var d=$('shDate'),dt=$('shDateTxt');
  if(d&&dt)dt.textContent=d.value?_shopFmtD(d.value):'—';
}
function shopPickAction(btn){
  if(_shPopAnchor===btn){_shPopClose();return}
  var sel=$('shAction');
  var html=[].map.call(sel.querySelectorAll('optgroup'),function(g){
    return '<div class="sh-pop-g">'+esc(g.label)+'</div>'+[].map.call(g.querySelectorAll('option'),function(o){
      var on=o.value===sel.value;
      return '<button type="button" class="sh-pop-it'+(on?' on':'')+'" data-v="'+o.value+'"'+(o.disabled?' disabled title="Недоступно для товарной группы отчёта"':'')+'>'
        +'<span>'+esc(o._t||o.textContent)+'</span>'+(on?'<i class="ic ic-check"></i>':o.disabled?'<em>недоступно</em>':'')+'</button>';
    }).join('');
  }).join('');
  var el=_shPopOpen(btn,html,'sh-pop-list');
  el.addEventListener('click',function(e){
    var b=e.target.closest('.sh-pop-it');if(!b||b.disabled)return;
    sel.value=b.getAttribute('data-v');_shPopClose();shopActionChanged();_shFocusScan();
  });
  var cur=el.querySelector('.sh-pop-it.on');if(cur){cur.scrollIntoView({block:'center'});if(!_shTouch())cur.focus({preventScroll:true})}
}
/* Дата вывода: не раньше чем 5 лет назад, будущая — можно — общий календарь (datepicker.js) */
function shopPickDate(btn){
  var min=new Date();min.setFullYear(min.getFullYear()-5);
  dpCalendar(btn,{value:$('shDate').value||_shopToday(),min:_dpIso(min),onPick:function(iso){
    if(!iso)return;
    $('shDate').value=iso;_shopPickShow();_shFocusScan();
  }});
}

/* ══ Проверка кода маркировки (отдельный раздел магазина) ══
   Каждый скан — запрос в ГИС МТ (ckLoad, insights.js): статус, производитель,
   владелец, срок годности и можно ли код вывести из оборота. Список
   проверенных за сеанс — ниже, нажатие по строке проверяет код заново. */
/* ══ ПРОВЕРКА КМ (магазин) ══
   Принимается только DataMatrix кода маркировки (ckDmError в insights.js).
   Скан — строка в списке со статусом в ГИС МТ; подробную карточку раскрывает
   сам пользователь нажатием на строку. Каждая строка хранит свой ответ:
   раскрытие другой строки ничего не перезапрашивает и чужой статус не меняет.
   Над списком — сводка по статусам, она же фильтр. При каждом открытии
   раздела список пустой. Выгрузка — shopCkCsv() (что показано фильтром). */
var _shCk=[],_shCkSeq=0,_shCkF='',_shCkMsgT=null;
var _SHCK_IC={ok:'check',wait:'clock',out:'undo',bad:'x-circle',info:'search'};
function shopCkOpen(){_shCk=[];_shCkF='';_shopCkMsg('');_shopCkRender();setTimeout(function(){var q=$('shCkQ');if(q)q.focus()},60)}
function _shopCkMsg(txt){
  var m=$('shCkMsg');if(!m)return;
  clearTimeout(_shCkMsgT);
  m.innerHTML=txt?'<i class="ic ic-x-circle"></i><span>'+esc(txt)+'</span>':'';
  m.classList.toggle('on',!!txt);
  if(txt)_shCkMsgT=setTimeout(function(){m.classList.remove('on')},6000);
}
function shopCkGo(v){
  var q=$('shCkQ');
  var code=_ruLayoutFix(String(v!=null?v:((q&&q.value)||'')).trim());
  if(q){q.value='';q.focus()}
  if(!code){_shopCkMsg('Отсканируйте DataMatrix кода маркировки');return}
  var full=(typeof _valNormalizeScan==='function')?_valNormalizeScan(code):code;
  var bad=ckDmError(full);
  if(bad){_shopCkMsg(bad);return}
  _shopCkMsg('');
  var flat=String(full).split('\x1d')[0];
  var dup=_shCk.find(function(h){return h.flat===flat});
  if(dup){toast('Этот код уже в списке','i');if(_shCkF){_shCkF='';_shopCkRender()}_shopCkBlink(dup);return}
  var h={id:++_shCkSeq,full:full,flat:flat,at:new Date(),x:null,sum:null,open:false};
  _shCk.unshift(h);
  _shopCkRender();
  ckFetch(full).then(function(x){
    h.x=x;h.sum=ckSummary(x,flat);
    if(_shCk.indexOf(h)>=0)_shopCkRender();
  });
}
function shopCkToggle(id){
  var h=_shCk.find(function(z){return z.id===id});if(!h||!h.x)return;
  h.open=!h.open;var el=$('shck-'+h.id);if(el)el.outerHTML=_shopCkItem(h);
}
function shopCkFilter(f){_shCkF=_shCkF===f?'':f;_shopCkRender()}
function shopCkHistClear(){_shCk=[];_shCkF='';_shopCkRender();var q=$('shCkQ');if(q)q.focus()}
function _shopCkBlink(h){
  var el=$('shck-'+h.id);if(!el)return;
  el.classList.remove('sh-blink');void el.offsetWidth;el.classList.add('sh-blink');
  if(el.scrollIntoView)el.scrollIntoView({block:'nearest',behavior:'smooth'});
}
function _shopCkShown(){return _shCk.filter(function(h){return !_shCkF||(h.sum&&h.sum.label===_shCkF)})}
function _shopCkItem(h){
  var t=h.at.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  var sm=h.sum,load=!h.x,tone=load?'load':(sm.tone||'info');
  var fl=h.flat,code=fl.length>31?esc(fl.slice(0,18))+'<em>'+esc(fl.slice(18))+'</em>':esc(fl);
  return '<div class="sh-ck-item tone-'+esc(tone)+(h.open?' is-open':'')+'" id="shck-'+h.id+'">'
    +'<button type="button" class="sh-ck-row" onclick="shopCkToggle('+h.id+')"'+(load?' disabled':'')+' aria-expanded="'+(h.open?'true':'false')+'">'
      +'<span class="sh-ck-ri">'+(load?'<span class="sh-ck-spin"></span>':'<i class="ic ic-'+(_SHCK_IC[tone]||'search')+'"></i>')+'</span>'
      +'<span class="sh-ck-m"><b>'+esc(load?'Запрос в ГИС МТ…':(sm.name||'Код не найден'))+'</b><span class="sh-ck-code">'+code+'</span></span>'
      +'<span class="sh-ck-st">'+esc(load?'проверка':sm.label)+'</span>'
      +'<span class="sh-ck-t">'+t+'</span>'
      +'<span class="sh-ck-chev"><i class="ic ic-right"></i></span>'
    +'</button>'
    +(h.open?'<div class="sh-ck-det">'+ckHtml(h.x,h.flat)+'</div>':'')
  +'</div>';
}
function _shopCkRender(){
  var box=$('shCkHist');if(!box)return;
  var n=_shCk.length,done=_shCk.filter(function(h){return h.x}).length;
  $('shCkCnt').textContent=n?(done<n?'Проверено '+done+' из '+n:'Проверено: '+n):'';
  $('shCkClr').style.display=n?'':'none';
  $('shCkCsv').style.display=n?'':'none';
  $('shCkCsv').disabled=!done;
  /* Сводка по статусам — она же фильтр списка */
  var by={},order=[];
  _shCk.forEach(function(h){if(!h.sum)return;var k=h.sum.label;if(!by[k]){by[k]={n:0,tone:h.sum.tone||'info'};order.push(k)}by[k].n++});
  var rank={ok:0,info:1,wait:2,out:3,bad:4};order.sort(function(a,b){return (rank[by[a].tone]||0)-(rank[by[b].tone]||0)});
  if(_shCkF&&!by[_shCkF])_shCkF='';
  var sum=$('shCkSum');
  sum.style.display=done?'':'none';
  sum.innerHTML='<button type="button" class="sh-ck-f'+(_shCkF?'':' on')+'" onclick="shopCkFilter(\'\')"><b>'+n+'</b>Все</button>'
    +order.map(function(k){return '<button type="button" class="sh-ck-f tone-'+esc(by[k].tone)+(_shCkF===k?' on':'')+'" onclick="shopCkFilter(\''+esc(k).replace(/'/g,"\\'")+'\')"><b>'+by[k].n+'</b>'+esc(k)+'</button>'}).join('');
  if(!n){box.innerHTML='<div class="sh-ck-empty"><span class="sh-ck-empty-ic"><i class="ic ic-km-check"></i></span><b>Сканируйте DataMatrix подряд</b><span>Каждый код встанет в список со статусом: в обороте, нанесён, эмитирован, выбыл или не найден</span></div>';return}
  var list=_shopCkShown();
  box.innerHTML=list.map(_shopCkItem).join('');
}
/* CSV проверенных (что показано фильтром): код как отсканирован (с GS) в кавычках, как в отчётах магазина */
function shopCkCsv(){
  var list=_shopCkShown().filter(function(h){return h.x});if(!list.length)return;
  var q=function(v){return '"'+String(v==null?'':v).replace(/"/g,'""')+'"'};
  /* Цифры (GTIN, ИНН) — текстом для Excel, иначе он покажет 4,65E+12 и съест ведущий ноль */
  var qt=function(v){v=String(v==null?'':v).replace(/"/g,'');return v?'"=""'+v+'"""':'""'};
  var dt=function(iso){var d=new Date(iso);return iso&&!isNaN(d)?d.toLocaleDateString('ru-RU'):''};
  var rows=['Время;Код;Товар;GTIN;Статус в ГИС МТ;Статус «Честный ЗНАК»;Владелец;ИНН владельца;Производитель;Годен до'];
  list.slice().reverse().forEach(function(h){
    var x=h.x||{},g=x.gis||{},sm=h.sum||{};
    rows.push([q(h.at.toLocaleString('ru-RU')),q(h.full),q(sm.name||''),qt(sm.gtin||''),q(sm.label||''),
      q(x.statusRu||''),q(g.ownerName||''),qt(g.ownerInn||''),q(x.producer||g.producerName||''),q(dt(x.expireDate||g.expirationDate))].join(';'));
  });
  var a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\ufeff'+rows.join('\r\n')],{type:'text/csv;charset=utf-8'}));
  var d=new Date();
  a.download='Проверка КМ '+d.toLocaleDateString('ru-RU')+' '+String(d.getHours()).padStart(2,'0')+'-'+String(d.getMinutes()).padStart(2,'0')+'.csv';
  document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove()},500);
}
document.addEventListener('DOMContentLoaded',function(){
  var q=$('shCkQ');if(!q)return;
  if(typeof Scanner!=='undefined'&&Scanner.attachInput)Scanner.attachInput(q);
  /* Сканер без Enter — проверяем сами, когда ввод затих и в поле уже код */
  var t=null;
  q.addEventListener('input',function(){
    clearTimeout(t);
    if(/01\d{14}21\S{4,}/.test(_ruLayoutFix(q.value||'')))t=setTimeout(function(){if(q.value)shopCkGo()},350);
  });
  q.addEventListener('keydown',function(e){if(e.key==='Tab'&&q.value){e.preventDefault();clearTimeout(t);shopCkGo()}});
  _shopCkRender();
});
wdScanGuard('s-shop-check','shCkQ');

