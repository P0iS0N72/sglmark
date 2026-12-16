/* ══ SglMark ТСД — валидация кодов маркировки без сети ══
 *
 * Работает в приложении для ТСД (страница из пакета, file://) и в браузере
 * по адресу /tsd/. Всё хранится на устройстве (localStorage):
 *   tsd.cfg        — адрес сервера, ключ, имя ТСД;
 *   tsd.boot       — пользователь и каталог с сервера (для проверок без сети);
 *   tsd.idx        — список отчётов; tsd.s.<tsdId> — сам отчёт.
 * Незавершённый отчёт дублируется в файл приложения (SglTsd.draftSave) —
 * localStorage пишется на диск с задержкой; при запуске копия сверяется.
 * Отчёт: open (сканируется) → ready (завершён, ждёт передачи) → sent | error.
 * Передача — POST /api/tsd/sync; повтор безопасен (сервер узнаёт отчёт по tsdId).
 *
 * Проверки кода — те же, что на сервере в разделе «Валидация»
 * (validation.js/_valCheckScanCommon): формат 01+GTIN, крипто-хвост, русская
 * раскладка, тип веса по карточке, один GTIN в отчёте, повтор, границы веса.
 * Сверка с ГИС МТ — уже на сервере, после передачи.
 *
 * Функции — по роли пользователя, чей ключ введён (boot.features, tsd.py):
 *   val   — валидация (оператор, администратор);
 *   agg   — агрегация коробок КИТУ и печать этикеток (оператор, администратор);
 *   wd    — вывод из оборота: отчёт магазина, причина и дата, передаётся
 *           администратору (/api/tsd/shop-sync);
 *   check — проверка КМ в ГИС МТ, только при сети (магазин, администратор).
 */
(function(){
'use strict';
var VER='1.11.28';
var LS=window.localStorage;
var $=function(id){return document.getElementById(id)};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function load(k,d){try{var v=LS.getItem(k);return v?JSON.parse(v):d}catch(e){return d}}
function save(k,v){try{LS.setItem(k,JSON.stringify(v));return true}catch(e){toast('Память устройства заполнена — передайте отчёты и удалите переданные',true);return false}}
function uuid(){return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var r=Math.random()*16|0;return(c==='x'?r:(r&3|8)).toString(16)})}
function pad(n){return(n<10?'0':'')+n}
function today(){var d=new Date();return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
function dmy(iso){if(!iso)return '';var m=String(iso).match(/(\d{4})-(\d\d)-(\d\d)/);return m?m[3]+'.'+m[2]+'.'+m[1]:iso}
function hm(iso){var d=new Date(iso);return isNaN(d)?'':pad(d.getDate())+'.'+pad(d.getMonth()+1)+' '+pad(d.getHours())+':'+pad(d.getMinutes())}
function kg(g){return((+g||0)/1000).toFixed(3)}
function rub(k){return((+k||0)/100).toFixed(2).replace('.',',')+' ₽'}
var MON=['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
var MONG=['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
var WDN=['вс','пн','вт','ср','чт','пт','сб'];
function isoOf(d){return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
function dLong(iso){var m=String(iso||'').match(/(\d{4})-(\d\d)-(\d\d)/);if(!m)return '—';var d=new Date(+m[1],+m[2]-1,+m[3]);return (+m[3])+' '+MONG[+m[2]-1]+' '+m[1]+', '+WDN[d.getDay()]}
/* Календарь на русском (встроенный выбор даты WebView — на языке системы ТСД).
   cal(блок,{value,min,max,onPick}) → {set(iso)}; неделя с понедельника. */
function cal(box,o){
  var p=String(o.value||today()).split('-'),y=+p[0],m=+p[1]-1;
  function draw(){
    var sh=(new Date(y,m,1).getDay()+6)%7,days=new Date(y,m+1,0).getDate(),td=today();
    var last=y+'-'+pad(m+1)+'-'+pad(days),first=y+'-'+pad(m+1)+'-01';
    var h='<div class="cal-h"><button type="button" class="cal-nav" data-n="-1"'+(o.min&&first<=o.min?' disabled':'')+' aria-label="Предыдущий месяц"><i class="i i-back"></i></button>'
      +'<b>'+MON[m]+' '+y+'</b><button type="button" class="cal-nav cal-next" data-n="1"'+(o.max&&last>=o.max?' disabled':'')+' aria-label="Следующий месяц"><i class="i i-back"></i></button></div><div class="cal-g">';
    ['пн','вт','ср','чт','пт','сб','вс'].forEach(function(w,i){h+='<span class="cal-w'+(i>4?' we':'')+'">'+w+'</span>'});
    for(var i=0;i<sh;i++)h+='<span></span>';
    for(var d=1;d<=days;d++){var v=y+'-'+pad(m+1)+'-'+pad(d),dis=(o.min&&v<o.min)||(o.max&&v>o.max);
      h+='<button type="button" class="cal-d'+(v===o.value?' on':'')+(v===td?' td':'')+((sh+d-1)%7>4?' we':'')+'" data-d="'+v+'"'+(dis?' disabled':'')+'>'+d+'</button>'}
    box.innerHTML=h+'</div>';
  }
  box.onclick=function(e){var b=e.target.closest('button');if(!b||b.disabled)return;
    if(b.hasAttribute('data-n')){m+=+b.getAttribute('data-n');if(m<0){m=11;y--}if(m>11){m=0;y++}draw();return}
    o.value=b.getAttribute('data-d');draw();if(o.onPick)o.onPick(o.value)};
  draw();
  return {set:function(v){o.value=v;var q=v.split('-');y=+q[0];m=+q[1]-1;draw()}};
}
/* Дата: по умолчанию сегодня; выбранная дата словами и календарь — в окне dlg */
function datePick(box,val,o){
  box.innerHTML='<div class="dsel"><i class="i i-cal"></i><b></b></div><div class="cal"></div>';
  var st={v:val||today()};
  function upd(){box.querySelector('.dsel b').textContent=dLong(st.v)+(st.v===today()?' · сегодня':'')}
  cal(box.querySelector('.cal'),{value:st.v,min:o&&o.min,max:o&&o.max,onPick:function(v){st.v=v;upd()}});
  upd();
  return function(){return st.v};
}
var A=window.SglTsd||null;   /* мост приложения: звук, вибрация, версия */

/* ── состояние ── */
var cfg=load('tsd.cfg',{server:'',key:'',device:''});
/* постоянный идентификатор установки — по нему устройство видно в программе */
if(!cfg.devId){cfg.devId='d'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);save('tsd.cfg',cfg)}
var boot=load('tsd.boot',null);
var cat={};
function catIdx(){cat={};((boot&&boot.catalog)||[]).forEach(function(c){cat[c.gtin]=c})}
/* функции по роли: val — валидация, wd — вывод из оборота, check — проверка КМ */
function feat(f){return (boot&&boot.features||['val']).indexOf(f)>=0}
/* Справочник причин вывода: с сервера (bootstrap), иначе встроенный — его
   подставляет tools/build_tsd_apk.py из app/core/withdraw_rules.py. */
var DEF_RULES=/*RULES*/{"actionGroups":[["Продажа",["RETAIL","DISTANCE","BY_SAMPLES","VENDING","EAS_TRADE","BEYOND_EEC_EXPORT","STATE_CONTRACT","STATE_SECRET"]],["Фасовка и использование",["PACKING","OWN_USE","PRODUCTION_USE","MEDICAL_USE","VETERINARY_USE","CAR_SERVICE_USE","DONATION"]],["Списание",["EXPIRATION","DESTRUCTION","UTILIZATION","LOSS","RECALL","CONFISCATION"]],["Прочее",["RETURN","MISMATCH","OTHER"]]],"actions":{"RETAIL":"Розничная продажа","DISTANCE":"Дистанционная продажа","BY_SAMPLES":"Продажа по образцам","VENDING":"Продажа через вендинговый аппарат","EAS_TRADE":"Трансграничная продажа в страны ЕАЭС","BEYOND_EEC_EXPORT":"Экспорт за пределы стран ЕАЭС","STATE_CONTRACT":"Продажа по государственному (муниципальному) контракту","STATE_SECRET":"Продажа по сделке с государственной тайной","PACKING":"Фасовка","OWN_USE":"Использование для собственных нужд","PRODUCTION_USE":"Использование для производственных целей","MEDICAL_USE":"Использование для медицинского применения","VETERINARY_USE":"Использование для ветеринарного применения","CAR_SERVICE_USE":"Использование при техобслуживании или ремонте","DONATION":"Безвозмездная передача","EXPIRATION":"Истечение срока годности","DESTRUCTION":"Уничтожение","UTILIZATION":"Утилизация","LOSS":"Утрата","RECALL":"Отзыв с рынка","CONFISCATION":"Конфискация","RETURN":"Возврат физическому лицу","MISMATCH":"Пересортица по кодам идентификации","OTHER":"Другое"},"avail":{"BY_SAMPLES":{"except":["alcohol","otp","cableraw","ncp","beer","pyrotechnics","polymer","industrial","nicotindev","sweets","softdrinks","tobacco","titan","homeware","fertilizers"]},"DISTANCE":{"except":["alcohol","otp","cableraw","ncp","beer","pyrotechnics","polymer","industrial","nicotindev","sweets","tobacco","titan","homeware","fertilizers"]},"CAR_SERVICE_USE":{"only":["autofluids"]},"CONFISCATION":{"except":["softdrinks"]},"DESTRUCTION":{"except":["softdrinks"]},"LOSS":{"except":["softdrinks"]},"DONATION":{"except":["otp","ncp","tobacco"]},"EXPIRATION":{"only":["antiseptic","grocery","nabeer","vetpharma","toys","conserve","petfood","chemistry","wheelchairs","milk","seafood","autofluids","beer","vegetableoil","softdrinks","bio","fire","construction","water"]},"MEDICAL_USE":{"only":["wheelchairs"]},"MISMATCH":{"only":["beer"]},"PACKING":{"only":["grocery","petfood","chemistry","milk","meat","frozen","radio","vegetableoil","sweets","softdrinks"]},"PRODUCTION_USE":{"except":["antiseptic","otp","perfumery","ncp","bio","tobacco","electronics","tires"]},"RECALL":{"only":["otp","toys","ncp","heater","books","fire","construction","tobacco","titan"]},"RETAIL":{"except":["titan"]},"RETURN":{"only":["bicycle","perfumery","toys","chemistry","lp","shoes","furslp","electronics","tires"]},"STATE_CONTRACT":{"except":["grocery"]},"STATE_SECRET":{"except":["alcohol","nabeer","cableraw","beer","pyrotechnics","polymer","industrial","nicotindev","sweets","furslp","titan","homeware","fertilizers"]},"UTILIZATION":{"except":["softdrinks","furslp"]},"VENDING":{"only":["carparts","antiseptic","grocery","nabeer","vetpharma","perfumery","toys","conserve","petfood","chemistry","wheelchairs","milk","seafood","autofluids","meat","frozen","vegetableoil","softdrinks","bio","water","electronics"]},"VETERINARY_USE":{"only":["vetpharma"]}},"alternatives":{"EXPIRATION":["DESTRUCTION","UTILIZATION"],"RECALL":["DESTRUCTION","UTILIZATION"],"VENDING":["RETAIL"],"BY_SAMPLES":["DISTANCE","RETAIL"],"DISTANCE":["RETAIL"],"PACKING":["PRODUCTION_USE","OWN_USE"],"MEDICAL_USE":["OWN_USE","OTHER"],"VETERINARY_USE":["OWN_USE","OTHER"],"CAR_SERVICE_USE":["OWN_USE","OTHER"],"RETURN":["OTHER"],"MISMATCH":["OTHER"]},"priceActions":["RETAIL","BY_SAMPLES","DISTANCE","VENDING","PACKING"],"groups":{"lp":"Лёгкая промышленность","shoes":"Обувные товары","tobacco":"Табачная продукция","perfumery":"Духи и туалетная вода","tires":"Шины и покрышки пневматические резиновые новые","electronics":"Фотокамеры (кроме кинокамер), фотовспышки и лампы-вспышки","pharma":"Лекарственные препараты для медицинского применения","milk":"Молочная продукция","bicycle":"Велосипеды и велосипедные рамы","wheelchairs":"Медицинские изделия","otp":"Альтернативная табачная продукция","water":"Питьевая вода","beer":"Пиво, напитки, изготавливаемые на основе пива и слабоалкогольные напитки","ncp":"Никотиносодержащая продукция","bio":"Специализированная пищевая продукция и БАД к пище","antiseptic":"Антисептики и дезинфицирующие средства","petfood":"Корма для животных","seafood":"Морепродукты","nabeer":"Безалкогольное пиво","softdrinks":"Соковая продукция и безалкогольные напитки","meat":"Мясные изделия","vetpharma":"Ветеринарные препараты","toys":"Игры и игрушки для детей","radio":"Радиоэлектронная продукция","titan":"Титановая металлопродукция","conserve":"Консервированная продукция","vegetableoil":"Растительные масла","opticfiber":"Оптоволокно и оптоволоконная продукция","chemistry":"Косметика, бытовая химия и товары личной гигиены","books":"Печатная продукция","grocery":"Бакалейная продукция","construction":"Строительные материалы","fire":"Средства обеспечения пожарной безопасности и пожаротушения","heater":"Отопительные приборы","cableraw":"Кабельно-проводниковая продукция","autofluids":"Моторные масла","polymer":"Полимерные трубы","sweets":"Сладости и кондитерские изделия","carparts":"Автозапчасти и комплектующие транспортных средств","furslp":"Натуральный мех","nicotindev":"Радиоэлектронная продукция. Электронные системы доставки никотина","gadgets":"Радиоэлектронная продукция. Ноутбуки и смартфоны","frozen":"Полуфабрикаты и замороженные продукты","fertilizers":"Удобрения в потребительской упаковке","homeware":"Товары для дома и интерьера","vetbio":"Кормовые добавки","industrial":"Промышленное оборудование","pyrotechnics":"Пиротехнические изделия"}}/*/RULES*/;
function rules(){return (boot&&boot.rules&&boot.rules.actionGroups)?boot.rules:DEF_RULES}
function actsHtml(pg,cur){
  var h='';(rules().actionGroups||[]).forEach(function(gr){
    var it=gr[1].filter(function(a){return wdAllowed(a,pg)});if(!it.length)return;
    var gi={'Продажа':'i-tag','Фасовка и использование':'i-box','Списание':'i-trash','Прочее':'i-doc'}[gr[0]]||'i-doc';
    h+='<div class="acts-g"><i class="i '+gi+'"></i>'+esc(gr[0])+'</div>'+it.map(function(a){return '<button type="button" data-a="'+a+'"'+(a===cur?' class="on"':'')+'><span>'+esc(wdName(a))+'</span><i class="i i-check"></i></button>'}).join('');
  });return h;
}
function defAction(pg){var a=cfg.lastAction||'PACKING';return wdAllowed(a,pg)?a:wdAllowed('RETAIL',pg)?'RETAIL':'OTHER'}
/* Причина вывода — выбирается в начале отчёта и меняется кнопкой на экране сканирования */
function pickReason(then){
  var pg=sessPg(S),cur=S.action||defAction(pg);
  dlg('Причина вывода из оборота','<div class="acts acts-full">'+actsHtml(pg,cur)+'</div>',[{t:S.action?'Отмена':'Позже'}]);
  $('dlgX').querySelector('.acts').onclick=function(e){var b=e.target.closest('button');if(!b)return;
    S.action=b.getAttribute('data-a');cfg.lastAction=S.action;save('tsd.cfg',cfg);putS(S);dlgClose();ui();if(then)then()};
  var on=$('dlgX').querySelector('.on');if(on&&on.scrollIntoView)on.scrollIntoView({block:'center'});
}
function wdAllowed(a,pg){var r=(rules().avail||{})[a];if(!r||!pg)return true;if(r.only)return r.only.indexOf(pg)>=0;return (r.except||[]).indexOf(pg)<0}
function wdName(a){return (rules().actions||{})[a]||a||'—'}
function wdNeedPrice(a){return (rules().priceActions||[]).indexOf(a)>=0}
catIdx();
/* ── Отчёты на устройстве: кэш в памяти ──
   Из localStorage каждый отчёт читается один раз за запуск, дальше — из памяти:
   очередь передачи (каждые 5 с), главный экран и проверки больше не разбирают
   все отчёты заново. */
var IX=null,MEM={},DIRTY={},FT=0;
function idx(){if(!IX)IX=load('tsd.idx',[]);return IX}
function getS(id){if(!Object.prototype.hasOwnProperty.call(MEM,id))MEM[id]=load('tsd.s.'+id,null);return MEM[id]}
/* putS(s)        — сохранить сразу (смена статуса, правки, завершение);
   putS(s,delta)  — после скана: в localStorage — не чаще раза в 1,5 с (и на
   каждом 10-м коде), а в файл-копию дописывается только сам код (delta:
   {r:строка} или {f:ошибочный скан}; {} — в файл ничего). Так запись при
   скане не растёт вместе с отчётом. */
function putS(s,delta){
  MEM[s.tsdId]=s;
  var ix=idx();if(ix.indexOf(s.tsdId)<0){ix.unshift(s.tsdId);save('tsd.idx',ix)}
  var ok=true;
  if(delta&&(s.report||[]).length%10){DIRTY[s.tsdId]=1;if(!FT)FT=setTimeout(flushS,1500)}
  else{delete DIRTY[s.tsdId];ok=save('tsd.s.'+s.tsdId,s)}
  draftKeep(s,delta);return ok;
}
/* Отложенные отчёты — в localStorage (таймер, пауза приложения, передача). */
function flushS(){if(FT){clearTimeout(FT);FT=0}for(var id in DIRTY){if(MEM[id])save('tsd.s.'+id,MEM[id])}DIRTY={}}
function delS(id){LS.removeItem('tsd.s.'+id);delete MEM[id];delete DIRTY[id];delete KS[id];IX=idx().filter(function(x){return x!==id});save('tsd.idx',IX);if(DRAFT===id)draftDrop()}
/* Страница /tsd/ открыта в браузере в двух вкладках — свежие данные другой вкладки */
window.addEventListener('storage',function(e){if(!e.key)return;if(e.key==='tsd.idx')IX=null;else if(e.key.indexOf('tsd.s.')===0)delete MEM[e.key.slice(6)]});
window.addEventListener('pagehide',flushS);
document.addEventListener('visibilitychange',function(){if(document.hidden)flushS()});
/* Ключи кодов отчёта — для проверки «код уже в другом отчёте» без перебора
   всех кодов при каждом скане; пересчитываются, когда отчёт изменился. */
var KS={};
function keysOf(s){
  var r=s.report||[],n=r.length,l=n?r[n-1].scanned:'',c=KS[s.tsdId];
  if(!c||c.n!==n||c.l!==l){c={n:n,l:l,k:{}};for(var i=0;i<n;i++)c.k[key24(r[i].scanned)]=1;KS[s.tsdId]=c}
  return c.k;
}
/* ── копия незавершённого отчёта в файле приложения ──
   Первая строка — весь отчёт, дальше по строке на каждый новый код (дописываются,
   файл не переписывается целиком); каждые 300 строк — снова весь отчёт.
   Убирается, когда отчёт завершён или удалён. */
var DRAFT='',DN=0;
function draftKeep(s,delta){
  if(!A||!A.draftSave||!s)return;
  if(s.status==='open'&&(s.report||[]).length){
    try{
      if(delta&&DRAFT===s.tsdId){
        if(!delta.r&&!delta.f)return;
        if(A.draftAdd&&DN<300&&A.draftAdd(JSON.stringify(delta))){DN++;return}
      }
      if(A.draftSave(JSON.stringify(s))){DRAFT=s.tsdId;DN=0}
    }catch(e){}
  }
  else if(DRAFT===s.tsdId)draftDrop();
}
function draftDrop(){DRAFT='';DN=0;try{A.draftClear()}catch(e){}}
/* При запуске: в файле больше кодов, чем в памяти (ТСД выключился сразу после
   скана) или отчёта в памяти нет — восстанавливаем. Возвращает число кодов. */
function draftRestore(){
  if(!A||!A.draftLoad)return 0;
  var d=null;
  try{
    var ln=String(A.draftLoad()||'').split('\n');d=ln[0]?JSON.parse(ln[0]):null;
    /* дописанные после снимка коды и ошибочные сканы */
    for(var i=1;d&&d.report&&i<ln.length;i++){if(!ln[i])continue;var o;try{o=JSON.parse(ln[i])}catch(e){continue}
      if(o.r)d.report.push(o.r);if(o.f)(d.fails=d.fails||[]).push(o.f)}
  }catch(e){d=null}
  if(!d||!d.tsdId||!d.report){if(d)draftDrop();return 0}
  var local=getS(d.tsdId),n=0;
  if(local&&local.status!=='open'){draftDrop();return 0}
  if(!local||(local.report||[]).length<d.report.length){n=d.report.length-(local?(local.report||[]).length:0);d.status='open';putS(d)}
  DRAFT=d.tsdId;return n;
}
function all(){
  return idx().map(getS).filter(function(s){
    if(!s||s.kind!=='upd')return !!s;
    return feat('upd')&&boot.user&&s.ownerId===boot.user.id&&s.server===srv();
  });
}
/* Сервер: в приложении — из настроек; в браузере на /tsd/ — тот же адрес. */
function srv(){
  var s=(cfg.server||'').trim().replace(/\/+$/,'');
  if(!s&&/^https?:/.test(location.protocol))s=location.origin;
  if(s&&!/^https?:\/\//.test(s))s='http://'+s;
  return s;
}
var net=null;   /* true — сервер отвечает, false — нет связи, null — не проверяли */

/* ── экраны ── */
var cur='';
function show(id){
  cur=id;
  ['scrSetup','scrHome','scrMine','scrScan','scrView','scrCheck','scrAdmin','scrAgg'].forEach(function(s){$(s).classList.toggle('on',s===id)});
  var t=$('toast'),sc=$(id);if(t.parentNode!==sc)sc.insertBefore(t,sc.querySelector('.ft'));
  /* высота шапки — для закреплённых камеры и счётчиков (tsd.css, телефон) */
  if(id==='scrScan'||id==='scrCheck'||id==='scrAgg'){var hd=sc.querySelector('.hd');if(hd&&hd.offsetHeight)sc.style.setProperty('--hdh',hd.offsetHeight+'px')}
  if(id==='scrScan'||id==='scrAgg')focusScan();
  /* камера: закрывается при смене экрана; на телефоне без сканера включается сама */
  camClose();
  if((id==='scrScan'||id==='scrCheck'||id==='scrSetup'||(id==='scrAgg'&&AGG.box&&AGG.box.status==='open'))&&camAuto())setTimeout(function(){if(cur===id)camOpen()},80);
}
/* Подсказка встаёт в поток открытого экрана над подвалом — ничего не перекрывает. */
/* act — кнопка в подсказке ({t:'Вернуть',fn}): подсказка держится дольше. */
function toast(t,bad,act){
  var el=$('toast'),sc=$(cur)||$('scrHome'),ft=sc.querySelector('.ft');
  if(el.parentNode!==sc){el.className='toast';sc.insertBefore(el,ft||null)}
  el.querySelector('span').textContent=t;
  var b=el.querySelector('.toast-a');if(b)b.parentNode.removeChild(b);
  if(act){b=document.createElement('button');b.type='button';b.className='toast-a';b.textContent=act.t;
    b.onclick=function(e){e.stopPropagation();el.className='toast';act.fn()};el.appendChild(b)}
  void el.offsetWidth;el.className='toast on'+(bad?' bad':'')+(act?' act':'');
  clearTimeout(toast.t);toast.t=setTimeout(function(){el.className='toast'+(bad?' bad':'')},act?6000:bad?4500:2600);
}

/* ── сигналы ──
 * Звук у каждого исхода свой, его можно узнать не глядя на экран:
 *   принят  — резкий «пи-пип» вверх;
 *   повтор  — два одинаковых жёстких сигнала;
 *   другой товар — сигнал вниз;
 *   ошибка  — три низких зуммера (как у кассы).
 * Описание звука «частота:мс[:форма]» синтезирует приложение (Sound.java) на полной
 * громкости; в браузере — Web Audio. Форма a — зуммер (пила с перегрузом),
 * b — колокольчик, w — тёплый тон. Плюс вибрация по шаблону и кайма экрана. */
var SIG={ok:['i-check','ПРИНЯТ'],dup:['i-repeat','ПОВТОР'],miss:['i-swap','ДРУГОЙ ТОВАР'],err:['i-x','ОШИБКА'],info:['i-undo','УБРАН']};
var SND={ok:'1760:70:a,0:25,2637:140:a',dup:'1245:110:a,0:60,1245:110:a',miss:'1661:120:a,0:20,880:260:a',
  err:'311:200:a,0:60,311:200:a,0:60,233:380:a',info:'988:80:a'};
var BUZZ={ok:'0,40',dup:'0,90,80,90',miss:'0,260',err:'0,220,90,220,90,400',info:'0,30'};
var ac=null;
function play(spec){
  if(A&&A.play){try{A.play(spec);return}catch(e){}}
  try{
    var C=window.AudioContext||window.webkitAudioContext;if(!C)return;
    ac=ac||new C();if(ac.state==='suspended')ac.resume();
    var t=ac.currentTime+0.01;
    spec.split(',').forEach(function(p){
      var a=p.split(':'),f=+a[0]||0,d=(+a[1]||0)/1000;
      if(f>0&&d>0){
        var fm=a[2]||'',g=ac.createGain();g.connect(ac.destination);
        /* b/w — основной тон и обертоны (как в Sound.java), остальное — одна волна */
        var parts=fm==='b'?[[1,1],[2,.35],[3,.12]]:fm==='w'?[[1,1],[2,.25],[3,.17]]:[[1,1]];
        parts.forEach(function(h){var o=ac.createOscillator(),hg=ac.createGain();
          o.type=fm==='q'?'square':fm==='a'?'sawtooth':'sine';o.frequency.value=f*h[0];hg.gain.value=h[1];
          o.connect(hg);hg.connect(g);o.start(t);o.stop(t+d+0.02)});
        var v=fm==='q'?0.22:fm==='a'?0.3:fm==='b'||fm==='w'?0.38:0.5,at=fm==='w'?0.008:fm==='a'?0.002:0.003;
        g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(v,t+at);
        if(fm==='b'||fm==='w')g.gain.exponentialRampToValueAtTime(v*(fm==='b'?0.04:0.3),t+d-0.004);
        else g.gain.setValueAtTime(v,t+d-0.006);
        g.gain.linearRampToValueAtTime(0,t+d);
      }
      t+=d;
    });
  }catch(e){}
}
function buzz(p){
  if(A&&A.buzz){try{A.buzz(p)}catch(e){}return}
  try{if(navigator.vibrate)navigator.vibrate(p.split(',').slice(1).map(Number))}catch(e){}
}
var coolT=null;
function banner(kind,title,text,icon){
  var l=$(cur==='scrCheck'?'chkLast':cur==='scrAgg'?'aggLast':'scanLast');clearTimeout(coolT);
  l.className='res'+(kind?' k-'+kind:'');void l.offsetWidth;if(kind)l.className+=' pop';
  l.querySelector('.res-ic .i').className='i '+(icon||(kind?SIG[kind][0]:'i-scan'));
  l.querySelector('.res-t b').textContent=title;
  l.querySelector('.res-t span').innerHTML=text;
  if(kind==='ok'||kind==='info')coolT=setTimeout(function(){l.className+=' cool'},1100);
}
function signal(kind,text,title,icon){
  banner(kind,title||SIG[kind][1],text,icon);
  var sc=$(cur==='scrCheck'?'scrCheck':cur==='scrAgg'?'scrAgg':'scrScan');sc.className=sc.className.replace(/\s*fx(-\w+)?/g,'');void sc.offsetWidth;sc.className+=' fx fx-'+kind;
  play(SND[kind]);buzz(BUZZ[kind]);
}

/* ── разбор кода (как _valNormalizeScan в validation.js) ── */
var LAT='qwertyuiop[]asdfghjkl;\'zxcvbnm,.QWERTYUIOP{}ASDFGHJKL:"ZXCVBNM<>`~';
function normalize(raw){
  var clean=String(raw||'').replace(/[\r\n]+/g,'').replace(/\x1d/g,'')
    .replace(/<GS>|\{GS}|\[GS]|\^]|␝|\\x1d|\\u001d/gi,'')
    .replace(/^(01\d{14}(?:3103\d{6})?21.{6})GS(?=93.{4}(?:3103\d{6})?$|91.{4}92)/,'$1').trim();
  var m=clean.match(/^(01\d{14}(?:3103\d{6})?21.+?)(93.{4})((?:3103\d{6})?)$/);
  if(m)return m[1]+'\x1d'+m[2]+(m[3]?'\x1d'+m[3]:'');
  m=clean.match(/^(01\d{14}(?:3103\d{6})?21.+?)(91.{4}92.{44})((?:3103\d{6})?)$/);
  if(m)return m[1]+'\x1d'+m[2]+(m[3]?'\x1d'+m[3]:'');
  return clean;
}
function hasCrypto(n){return /\x1d(?:93.{4}|91.{4}\x1d?92.{44})/.test(n)}
function key24(c){return String(c||'').replace(/\x1d/g,'').substring(0,24)}
function short(c){return String(c||'').replace(/\x1d/g,'').substring(0,31)}
/* код в списке — как отсканирован, разделитель GS виден меткой */
function gsHtml(c){return String(c||'').split('\x1d').map(esc).join('<i class="gs">GS</i>')}

/* ── отчёт ── */
var S=null;          /* открытый отчёт */
var keys={};         /* key24 → номер строки */
function sessMassG(s){
  if(s.kind==='upd')return 0;
  var g=0;(s.report||[]).forEach(function(r){var w=+r.weight||0;if(!w&&r.goodsType!=='weight'){var c=cat[r.gtin];w=c?+c.unitG||0:0}g+=w});return g;
}
function assemblyProduct(row){
  var card=cat[row.gtin];
  return row.name||(card&&card.name)||('GTIN '+row.gtin);
}
function scanRowLabel(row,kind){
  return kind==='upd'?'<strong class="cd-product">'+esc(assemblyProduct(row))+'</strong>'+gsHtml(row.scanned):gsHtml(row.scanned);
}
function sessName(s){var r=(s.report||[])[0];if(!r)return s.kind==='upd'?'Сборка для УПД':s.kind==='wd'?'Вывод из оборота':'Новый отчёт';var c=cat[r.gtin];
  var n=s.kind==='upd'?assemblyProduct(r):(c&&c.name)||r.name||('GTIN '+r.gtin),g=sessGtins(s);return g>1?n+' и ещё '+(g-1):n}
function sessGtins(s){var o={},n=0;(s.report||[]).forEach(function(r){if(!o[r.gtin]){o[r.gtin]=1;n++}});return n}
function sessPgs(s){var o={},a=[];(s.report||[]).forEach(function(r){var c=cat[r.gtin];if(c&&c.productGroup&&!o[c.productGroup]){o[c.productGroup]=1;a.push(c.productGroup)}});return a}
function sessPg(s){var r=s.report||[];for(var i=0;i<r.length;i++){var c=cat[r[i].gtin];if(c&&c.productGroup)return c.productGroup}return ''}
function sessUnit(s){var r=(s.report||[])[0];return !!(r&&r.goodsType==='unit')}
function newSess(kind){
  S={tsdId:uuid(),id:Date.now(),kind:kind||'val',date:new Date().toISOString(),status:'open',report:[],fails:[],dupCount:0,productionDate:''};
  if(kind==='upd'){S.ownerId=boot.user.id;S.server=srv()}
  keys={};putS(S);
}
function openSess(s){S=s;rekey()}

/* КИ для УПД: AI 01 + GTIN + AI 21 + вся серия. При наличии GS
   граница серии задана сканером. В режиме клавиатуры используем известные
   форматы криптохвоста программы. */
function updCis(raw){
  var scan=String(raw||'').trim().replace(/^\]d2/i,'')
    .replace(/<GS>|\{GS\}|\[GS\]|\^\]|␝|\\x1d|\\u001d/gi,'\x1d');
  var head=scan.indexOf('\x1d')>=0?scan.split('\x1d')[0]:normalize(scan).split('\x1d')[0];
  var m=/^01([0-9]{14})(?:3103[0-9]{6})?21([!-~]{1,20})$/.exec(head);
  return m?'01'+m[1]+'21'+m[2]:'';
}
function checkUpd(raw){
  var cis=updCis(raw);
  if(!cis){signal('err','Отсканируйте DataMatrix с GTIN и серийным номером');return}
  if(cis in keys){signal('dup','Этот КИ уже в сборке');ui(keys[cis],'dupe');return}
  if(S.report.length>=50000){signal('err','Завершите сборку: достигнут лимит 50 000 КМ');return}
  var gtin=cis.slice(2,16),card=cat[gtin];
  var row={scanned:cis,gtin:gtin,name:(card&&card.name)||'',goodsType:'unit'};
  keys[cis]=S.report.length;
  S.report.push(row);putS(S,{r:row});
  signal('ok',esc(assemblyProduct(row))+' · КМ в сборке: '+S.report.length);voiceCount(S.report.length);ui(keys[cis],'new');
}

function check(raw,again){
  if(!S||!raw||raw.length<10)return;
  var code=normalize(raw);
  function fail(msg,kind,title){S.fails.push(code);putS(S,{f:code});signal(kind||'err',msg,title);ui()}
  if(/[А-Яа-яЁё]/.test(code))return fail('Сканер в русской раскладке — код повреждён. Включите в сканере вывод «Intent» (рассылка) или раскладку US English.');
  var gm=code.match(/^01(\d{14})/);
  if(!gm)return fail('Не код маркировки: должен начинаться с 01 + GTIN.<br><small>'+esc(code.substring(0,30))+'</small>');
  if(!hasCrypto(code))return fail('Нет крипто-хвоста (группа 93) — код отсканирован не полностью. Пересканируйте.');
  var gtin=gm[1],wm=code.match(/3103(\d{6})/),card=cat[gtin]||null;
  /* Товара нет в каталоге ТСД: сначала обновляем каталог с сервера; нет и там — не принимаем */
  if(!card&&!again&&net!==false&&!wdRefresh){
    wdRefresh=true;banner('info','ПРОВЕРКА…','Товара нет в каталоге устройства — обновляю каталог','i-sync');
    bootstrap().then(function(){wdRefresh=false;check(raw,true)},function(){wdRefresh=false;check(raw,true)});return;
  }
  if(!card){return fail('Товара с GTIN '+esc(gtin)+' нет в «Каталоге товаров» — валидировать нельзя. Добавьте карточку в программе и обновите каталог (Меню).','err','НЕТ В КАТАЛОГЕ')}
  var isW=!!card.variableWeight;
  var nm=card&&card.name?card.name:'GTIN '+gtin;
  if(isW&&!wm)return fail('«'+esc(nm)+'» — весовой товар, а в коде нет веса (3103).');
  if(!isW&&wm)return fail('«'+esc(nm)+'» — штучный товар, а в коде есть вес (3103).');
  var g0=S.report.length?S.report[0].gtin:'';
  if(g0&&g0!==gtin)return fail('Другой товар (GTIN '+esc(gtin)+'). В отчёте уже '+esc(sessName(S))+'. Завершите отчёт и начните новый.','miss');
  var k=key24(code);
  if(k in keys){S.dupCount=(S.dupCount||0)+1;putS(S,{});signal('dup','Этот код уже в отчёте — строка № '+(keys[k]+1));ui(keys[k],'dupe');return}
  var wg=wm?parseInt(wm[1],10):0;
  if(isW&&card){
    var mn=+card.weightMin||0,mx=+card.weightMax||0;
    if((mn||mx)&&(wg<mn||(mx&&wg>mx)))return fail('Вес '+kg(wg)+' кг вне диапазона карточки ('+kg(mn)+'–'+(mx?kg(mx):'?')+' кг).');
  }
  /* Название товара у кода не храним — оно в каталоге (cat), так отчёт вдвое меньше */
  var row={code:code.replace(/\x1d?3103\d{6}$/,''),weight:wg,gtin:gtin,goodsType:isW?'weight':'unit',scanned:code};
  S.report.push(row);
  keys[k]=S.report.length-1;
  putS(S,{r:row});
  signal('ok','№ '+S.report.length+' · '+(isW?kg(wg)+' кг':'1 шт')+' · '+esc(nm));
  voiceCount(S.report.length);
  ui(S.report.length-1,'new');
}

/* Вывод из оборота — как shopScan в программе (static/js/shop.js):
   код маркировки (крипто-хвост не обязателен), в отчёте — товары одной товарной
   группы, переменный вес — по коду (3103), карточке или цене за кг; вес без
   3103 ищется на сервере, иначе вводится при завершении. Товара нет в каталоге
   ТСД — каталог сначала обновляется с сервера (группа не должна «проскочить»). */
function pgName(pg){return (rules().groups||{})[pg]||pg||'—'}
function wdIsVar(card,flat){
  if(/3103\d{6}/.test(flat))return true;if(!card)return false;
  if(card.variableWeight)return true;return !!(+card.priceKg)&&!(+card.priceUnit);
}
var wdRefresh=false;
function checkWd(raw,again){
  if(!S||!raw||raw.length<10)return;
  var code=normalize(raw);
  function fail(msg,kind,title){S.fails.push(code);putS(S,{f:code});signal(kind||'err',msg,title);ui()}
  if(/[А-Яа-яЁё]/.test(code))return fail('В коде русские буквы — сканер в русской раскладке. Включите в сканере вывод «Intent» или раскладку US English.');
  var flat=code.replace(/\x1d/g,''),gm=flat.match(/^01(\d{14})(?:3103\d{6})?21/);
  if(!gm)return fail('Это не код маркировки: '+esc(flat.substring(0,31)));
  var gtin=gm[1],card=cat[gtin]||null,nm=card&&card.name?card.name:'GTIN '+gtin;
  var k=key24(code);
  if(k in keys){S.dupCount=(S.dupCount||0)+1;putS(S,{});signal('dup','Повтор — этот код уже в списке (№ '+(keys[k]+1)+')');ui(keys[k],'dupe');return}
  if(!card&&!again&&net!==false&&!wdRefresh){
    wdRefresh=true;banner('info','ПРОВЕРКА…','Товара нет в каталоге устройства — обновляю каталог','i-sync');
    bootstrap().then(function(){wdRefresh=false;checkWd(raw,true)},function(){wdRefresh=false;checkWd(raw,true)});return;
  }
  if(!card)return fail('Товара с GTIN '+esc(gtin)+' нет в «Каталоге товаров» — выводить из оборота нельзя. Обратитесь к администратору.','err','НЕТ В КАТАЛОГЕ');
  var other=all().filter(function(s){return s.kind==='wd'&&s.tsdId!==S.tsdId&&(k in keysOf(s))})[0];
  if(other)return fail('Код уже в отчёте от '+hm(other.date)+' — второй раз вывести нельзя.','dup');
  var pg=sessPg(S);
  if(card&&card.productGroup&&pg&&card.productGroup!==pg)
    return fail('«'+esc(nm)+'» — группа «'+esc(pgName(card.productGroup))+'». В этом отчёте только «'+esc(pgName(pg))+'»: сохраните отчёт и начните новый.','miss');
  var wm=flat.match(/3103(\d{6})/),wg=wm?parseInt(wm[1],10):0,isW=wdIsVar(card,flat);
  var item={code:code,weight:wg,gtin:gtin,goodsType:isW?'weight':'unit',scanned:code};
  if(isW&&!wg)item.needW=true;
  S.report.push(item);keys[k]=S.report.length-1;putS(S,{r:item});
  if(item.needW){
    signal('dup','№ '+S.report.length+' · '+esc(nm)+' — в коде нет веса. Ищу вес на сервере; если не найдётся — введите при завершении.','НУЖЕН ВЕС','i-scale');
    if(net!==false)api('/api/tsd/find-weight?code='+encodeURIComponent(code),{timeout:10000}).then(function(x){
      if(x&&x.found&&x.weight&&S&&S.report.indexOf(item)>=0&&!item.weight){item.weight=+x.weight;delete item.needW;putS(S);
        banner('ok','ВЕС НАЙДЕН','№ '+(S.report.indexOf(item)+1)+' · '+kg(item.weight)+' кг · '+esc(nm));ui()}
    }).catch(function(){});
  }else signal('ok','№ '+S.report.length+' · '+(isW?kg(wg)+' кг':'1 шт')+' · '+esc(nm));
  voiceCount(S.report.length);
  ui(S.report.length-1,'new');
}

function fit(el,txt){
  el.textContent=txt;var w=el.parentNode.clientWidth-10,n=String(txt).length||1;
  var fs=Math.max(15,Math.min(window.innerHeight<=600?22:28,Math.floor(w/(n*0.6+0.2))));
  el.style.fontSize=fs+'px';
}
function ui(hl,mode){
  if(!S)return;
  var unit=sessUnit(S),n=S.report.length;
  $('scanTitle').textContent=n?sessName(S):'Сканируйте код';
  $('mKg').parentElement.style.display=S.kind==='upd'?'none':'';
  $('scanSub').textContent=S.kind==='upd'?'Сборка для УПД':S.kind==='wd'?('Вывод из оборота'+(n?' · '+sessGtins(S)+' '+plural(sessGtins(S),'товар','товара','товаров'):'')):
    (n?('GTIN '+S.report[0].gtin+(S.productionDate?' · '+dmy(S.productionDate):'')):'Валидация');
  var bar=$('wdBar');$('wdCtx').style.display=S.kind==='wd'?'':'none';
  var wsh=$('wdShop'),adm=S.kind==='wd'&&isAdm();wsh.style.display=adm?'':'none';
  if(adm){var so=(boot.shops||[]).filter(function(v){return v.login===S.shop})[0];
    $('wdShopT').textContent=so?so.name:'не выбран — нажмите, чтобы выбрать';
    $('wdShopK').textContent=so?'Магазин · КПП '+so.kpp:'Магазин (место деятельности)';
    wsh.className='wdbar wd-shop'+(so?'':' none')}
  if(S.kind==='wd'){var pg=sessPg(S),okA=!S.action||wdAllowed(S.action,pg);
    $('wdBarT').textContent=S.action?wdName(S.action):'не выбрана — нажмите, чтобы выбрать';
    $('wdBarK').textContent=okA?'Причина вывода':'Причина недоступна для этой товарной группы — выберите другую';
    bar.className='wdbar wd-act'+(S.action?'':' none')+(okA?'':' bad');}
  var g=sessMassG(S);
  fit($('mKm'),n);
  fit($('mKg'),unit&&!g?n:kg(g));$('mKgU').textContent=unit&&!g?'шт':'кг';
  $('codesCnt').textContent=n>60?'показаны 60 из '+n:(n?n+' шт':'');
  /* последние 60 строк — новые сверху */
  var h='',from=Math.max(0,n-60);
  for(var i=n-1;i>=from;i--){var r=S.report[i];
    h+='<div class="cd'+(i===hl&&mode?' '+mode:'')+(r.needW?' nw':'')+'" data-i="'+i+'"><span class="cd-n">'+(i+1)+'</span><span class="cd-c">'+scanRowLabel(r,S.kind)+'</span>'
      +(S.kind==='upd'?'':'<span class="cd-w">'+rowW(r)+'</span>')+'<i class="i i-trash cd-x"></i></div>'}
  $('scanList').innerHTML=h||'<div class="empty"><i class="i i-box"></i><b>Кодов пока нет</b></div>';
  if(mode==='dupe'){var d=$('scanList').querySelector('.dupe');if(d&&d.scrollIntoView)d.scrollIntoView({block:'nearest'})}
  else{$('scanList').scrollTop=0;
    /* новый скан — результат наверху экрана, если экран листается целиком */
    if(mode&&$('scrScan').scrollTop>0)$('scrScan').scrollTop=0}
  $('btnDel').disabled=!n;$('btnFinish').disabled=!n;
}
window.addEventListener('resize',function(){if(cur==='scrScan'&&S)ui()});

/* ── ввод сканера ──
 * 1) Приложение: рассылка сканера Urovo → window.tsdScan(code) (сохраняет GS).
 * 2) Клавиатура (вывод сканера «в поле ввода»): скрытое поле, Enter или пауза. */
var lastRaw='',lastAt=0;
window.tsdScan=function(raw,src){
  var now=Date.now();
  if(src==='hw')scannerSeen();
  if(raw===lastRaw&&now-lastAt<600)return;   /* один скан пришёл и рассылкой, и клавиатурой */
  lastRaw=raw;lastAt=now;
  if(PICK&&cur==='scrScan'){split(raw).forEach(pickScan);return}   /* окно выбора кодов на удаление */
  if(cur==='scrScan'&&S&&S.kind==='upd')String(raw).split(/[\r\n]+/).filter(Boolean).forEach(checkUpd);
  else if(cur==='scrScan')split(raw).forEach(S&&S.kind==='wd'?checkWd:check);
  else if(cur==='scrCheck')split(raw).forEach(checkKm);
  else if(cur==='scrSetup')setupFromScan(raw);
  else if(cur==='scrAdmin')admScan(raw);
  else if(cur==='scrAgg')aggScan(raw);
  else if(cur==='scrHome'||cur==='scrMine'){
    var hit=findCode(split(raw)[0]||raw);
    if(hit){play(SND.ok);buzz(BUZZ.ok);view(hit.s.tsdId);toast('Код № '+(hit.i+1)+' в отчёте «'+sessName(hit.s)+'» от '+hm(hit.s.date));return}
    /* оператор (только валидация): скан на главном сразу начинает отчёт с этим кодом */
    if(feat('val')&&!feat('upd')&&!feat('check')&&!feat('wd')){startNew('val');if(cur==='scrScan')split(raw).forEach(check)}
    else toast('Выберите: '+tilesFor().map(function(t){return '«'+t.t+'»'}).join(' или '));
  }
};
function split(raw){
  var out=[];String(raw||'').split(/[\r\n]+/).forEach(function(p){
    p=p.trim();if(!p)return;var from=0;
    for(var i=31;i<=p.length-18;i++){if(/^01\d{14}21/.test(p.slice(i))&&i-from>=31){out.push(p.slice(from,i));from=i}}
    out.push(p.slice(from));
  });
  return out.filter(function(s){return s.length>10});
}
var inp=$('scanInput'),idleT=null;
function focusScan(){if((cur==='scrScan'||cur==='scrCheck'||cur==='scrAgg')&&!$('dlg').classList.contains('on')){try{inp.focus({preventScroll:true})}catch(e){inp.focus()}}}
function flushInput(){clearTimeout(idleT);var v=inp.value;inp.value='';if(v.trim()){if(v.length>=20)scannerSeen();window.tsdScan(v)}}
inp.addEventListener('keydown',function(e){if(e.key==='Enter'||e.keyCode===13){e.preventDefault();flushInput()}});
inp.addEventListener('input',function(){clearTimeout(idleT);idleT=setTimeout(flushInput,300)});
document.addEventListener('click',function(){setTimeout(focusScan,0)});
window.tsdResume=function(){refreshNet();focusScan();if(CAM.resume){CAM.resume=false;camOpen()}};
window.tsdPause=function(){if(S)putS(S);flushS();if(CAM.on){CAM.resume=true;camClose()}};
window.tsdBack=function(){
  if($('dlg').classList.contains('on')){dlgClose();return true}
  if($('menu').classList.contains('on')){$('menu').classList.remove('on');return true}
  if(cur==='scrScan'){leaveScan();return true}
  if(cur==='scrAgg'){if(AGG.box){aggBackToList()}else{home()}return true}
  if(cur==='scrAdmin'&&ADM.t){admTab('');return true}
  if(cur==='scrView'&&viewFrom==='mine'){mine();return true}
  if(cur==='scrView'||cur==='scrCheck'||cur==='scrAdmin'||cur==='scrMine'||cur==='scrAgg'){home();return true}
  if(cur==='scrSetup'&&cfg.key&&boot){home();return true}
  return false;
};

/* ── окно ── */
var dlgDone=null;
/* DLG_N — номер окна: кнопка, открывшая следующее окно, не закрывает его.
   Окно уже открыто — меняется только содержимое, без повторной анимации. */
var DLG_N=0;
function dlg(title,html,buttons){
  var n=++DLG_N,d=$('dlg'),b=d.querySelector('.dlg-b');
  $('dlgT').textContent=title;$('dlgX').innerHTML=html||'';
  $('dlgF').innerHTML='';
  buttons.forEach(function(x){var el=document.createElement('button');el.className='btn '+(x.cls||'btn-g');el.innerHTML='<span>'+esc(x.t)+'</span>';el.onclick=function(){if(x.fn&&x.fn()===false)return;if(DLG_N===n)dlgClose()};$('dlgF').appendChild(el)});
  b.classList.toggle('still',d.classList.contains('on'));b.scrollTop=0;
  d.classList.add('on');
}
function dlgClose(){DLG_N++;$('dlg').classList.remove('on');PICK=null;setTimeout(focusScan,50)}
/* Шторка (окно снизу): потянуть за язычок или верх окна вниз — закрыть;
   нажатие на затемнение мимо окна — тоже закрыть. */
function sheet(ov,close){
  var b=ov.querySelector('.dlg-b'),y0=0,dy=0,drag=false,can=false;
  /* Тянуть окно вниз можно, только когда пролистано до верха и само окно, и
     список внутри него (причины, магазины) — иначе это прокрутка списка вверх. */
  function scrolled(t){for(var e=t;e&&e.nodeType===1;e=e.parentNode){if(e.scrollTop>0)return true;if(e===b)break}return false}
  function start(y,t){if(scrolled(t)&&!(t&&t.closest&&t.closest('.dlg-t')))return;y0=y;dy=0;can=true;drag=false}
  function move(y,e){if(!can)return;dy=y-y0;if(!drag&&dy>8){drag=true;b.style.transition='none'}
    if(drag){if(e&&e.cancelable)e.preventDefault();b.style.transform='translateY('+Math.max(0,dy)+'px)'}}
  function end(){if(!can)return;can=false;if(!drag)return;drag=false;b.style.transition='transform .18s ease';
    if(dy>Math.min(110,b.offsetHeight*.25)){b.style.transform='translateY(100%)';setTimeout(function(){close();b.style.transform='';b.style.transition=''},170)}
    else{b.style.transform='';setTimeout(function(){b.style.transition=''},200)}}
  b.addEventListener('touchstart',function(e){start(e.touches[0].clientY,e.target)},{passive:true});
  b.addEventListener('touchmove',function(e){move(e.touches[0].clientY,e)},{passive:false});
  b.addEventListener('touchend',end);b.addEventListener('touchcancel',end);
  b.addEventListener('mousedown',function(e){if(e.target.closest('button,input,label,.acts,.cal,.pk'))return;start(e.clientY,e.target);
    function mm(ev){move(ev.clientY,ev)}function mu(){document.removeEventListener('mousemove',mm);document.removeEventListener('mouseup',mu);end()}
    document.addEventListener('mousemove',mm);document.addEventListener('mouseup',mu)});
  ov.addEventListener('click',function(e){if(e.target===ov)close()});
}
sheet($('dlg'),dlgClose);
sheet($('menu'),function(){$('menu').classList.remove('on')});

/* ── сканирование: старт, выход, завершение ── */
/* Администратор выводит из оборота от имени магазина: место деятельности
   (КПП, ФИАС ID) — из учётной записи выбранного магазина (boot.shops). */
function isAdm(){return !!(boot&&boot.user&&boot.user.role==='admin')}
function pickShop(then,again){
  var sh=boot.shops||[];
  /* список магазинов приходит с сервера — нет в памяти (старая версия, без
     сети при входе) — сначала обновить данные с сервера */
  if(!sh.length&&!again){refreshNet().then(function(){
    var l=boot.shops||[];if(l.length===1&&S&&!S.shop){S.shop=l[0].login;putS(S);ui();if(then)then();return}
    pickShop(then,true)});return}
  if(!sh.length){dlg('Нет магазина','Вывод из оборота отправляется от имени магазина — заполните КПП и ФИАС ID в учётной записи магазина в программе.',[{t:'Понятно',cls:'btn-p'}]);return}
  dlg('Магазин','<div class="shp-h">Вывод из оборота отправится от имени магазина — с его КПП и ФИАС ID</div><div class="acts acts-full shp">'+sh.map(function(x){return '<button type="button" data-s="'+esc(x.login)+'"'+(x.login===S.shop?' class="on"':'')+'><span class="shp-ic"><i class="i i-box"></i></span><span class="shp-t"><b>'+esc(x.name)+'</b><small>КПП '+esc(x.kpp)+'</small></span><i class="i i-check shp-ok"></i></button>'}).join('')+'</div>',[{t:'Отмена'}]);
  $('dlgX').querySelector('.acts').onclick=function(e){var b=e.target.closest('button');if(!b)return;S.shop=b.getAttribute('data-s');putS(S);dlgClose();ui();if(then)setTimeout(then,60)};
}
function startScan(s,kind){
  if(!boot){toast('Сначала подключитесь к серверу',true);return}
  if(!feat((s?s.kind:kind)||'val')){toast('Эта функция недоступна вашей роли',true);return}
  if(s)openSess(s);else newSess(kind);
  show('scrScan');
  if(S.kind==='wd'&&isAdm()&&!S.shop){var sh=boot.shops||[];if(sh.length===1){S.shop=sh[0].login;putS(S)}}
  if(S.kind==='wd'&&isAdm()&&!S.shop)setTimeout(function(){pickShop(function(){if(!S.action)pickReason()})},50);
  else if(S.kind==='wd'&&!S.action)setTimeout(function(){pickReason()},50);
  banner('',S.report.length?'Продолжайте':'Готов к сканированию',S.report.length?'В отчёте '+S.report.length+' КМ':'');
  ui();
}
function leaveScan(){
  if(S&&!S.report.length&&!S.fails.length){delS(S.tsdId);S=null;home();return}
  dlg('Выйти из сканирования?','Отчёт сохранён на устройстве — продолжить можно в любой момент из списка.',[
    {t:'Остаться'},{t:'Выйти',cls:'btn-p',fn:function(){if(S)putS(S);S=null;home()}}]);
}
function finish(){
  if(!S||!S.report.length){toast('Нет принятых кодов',true);return}
  if(S.kind==='upd'){
    dlg('Завершить сборку для УПД?', 'Собрано КМ: '+S.report.length, [
      {t:'Продолжить сборку'}, {t:'Завершить',cls:'btn-p',fn:function(){
        S.status='ready';S.finishedAt=new Date().toISOString();
        if(!putS(S)){S.status='open';return false}
        voiceDone(S.report.length);S=null;home();sync(true);
      }}]);
    return;
  }
  if(S.kind==='wd')return finishWd();
  var g=sessMassG(S);
  dlg('Завершить отчёт','<div class="fin"><div class="fin-n">'+esc(sessName(S))+'</div><div class="fin-m"><span><b>'+S.report.length+'</b> КМ</span>'+(g?'<span><b>'+kg(g)+'</b> кг</span>':'')+'</div></div>'
    +'<div class="fl-t">Дата производства</div><div id="pdBox"></div>',[
    {t:'Отмена'},
    {t:'Сохранить отчёт',cls:'btn-p',fn:function(){
      var v=getD();if(!v){toast('Укажите дату производства',true);return false}
      S.productionDate=v;S.status='ready';S.finishedAt=new Date().toISOString();putS(S);
      toast('Отчёт сохранён на устройстве'+(net===false?' — передастся, когда появится сеть':''));
      voiceDone(S.report.length);
      S=null;home();sync(true);
    }}]);
  var getD=datePick($('pdBox'),S.productionDate||today(),{});
}
/* Вывод из оборота: причина (доступные для товарной группы), «Другое» —
   описание, цена (для продаж и фасовки — из карточки, иначе вписать за кг/шт)
   и дата вывода (не позже сегодня, не раньше 5 лет назад — как в программе). */
function finishWd(){
  if(isAdm()&&!S.shop){pickShop(finishWd);return}
  var pg=sessPg(S),g=sessMassG(S);
  var act=S.action&&wdAllowed(S.action,pg)?S.action:defAction(pg);
  var acts=actsHtml(pg,act);
  var min=new Date();min.setFullYear(min.getFullYear()-5);
  dlg('Завершить вывод из оборота','<div class="fin"><div class="fin-n">'+esc(sessName(S))+'</div><div class="fin-m"><span><b>'+S.report.length+'</b> КМ</span>'+(g?'<span><b>'+kg(g)+'</b> кг</span>':'')+'</div></div>'
    +'<div class="fl-t">Причина вывода</div><button type="button" class="pick" id="wdAct"><span></span><i class="i i-down"></i></button><div class="acts" id="wdActs" style="display:none">'+acts+'</div>'
    +'<div id="wdOtherW" style="display:none"><input class="inp" id="wdOther" maxlength="1000" placeholder="Опишите причину" value="'+esc(S.other||'')+'"></div>'
    +'<div id="wdW"></div><div id="wdPrice"></div>'
    +'<div class="fl-t">Дата вывода из оборота</div><div id="wdDate"></div>',[
    {t:'Отмена'},
    {t:'Сохранить отчёт',cls:'btn-p',fn:function(){
      var d=getD(),other=($('wdOther').value||'').trim(),sh=boot&&boot.shop;
      if(!d){toast('Укажите дату вывода из оборота',true);return false}
      if(act==='OTHER'&&!other){toast('Опишите причину «Другое»',true);$('wdOther').focus();return false}
      var grs=sessPgs(S);
      if(grs.length>1){toast('В отчёте товары разных товарных групп ('+grs.map(pgName).join(', ')+') — в одном отчёте только одна группа',true);return false}
      if(!wdAllowed(act,pg)){toast('Причина «'+wdName(act)+'» недоступна для группы «'+pgName(pg)+'»',true);return false}
      if(sh&&(!sh.kpp||!sh.fiasId)){toast('В учётной записи магазина не заполнены КПП и ФИАС ID — обратитесь к администратору',true);return false}
      var noW=S.report.filter(function(r){return r.needW&&!(+r.weight>0)}).length;
      if(noW){toast('Укажите вес для '+noW+' '+plural(noW,'кода','кодов','кодов')+' весового товара',true);var fw=$('wdW').querySelector('.inp.miss');if(fw)fw.focus();return false}
      if(wdNeedPrice(act)){
        var miss=0;S.report.forEach(function(r){r.costKop=costOf(r);if(!r.costKop)miss++});
        if(miss){toast('Укажите цену — нет у '+miss+' '+plural(miss,'кода','кодов','кодов'),true);var f=$('wdPrice').querySelector('.inp.miss');if(f)f.focus();return false}
      }else S.report.forEach(function(r){delete r.costKop});
      S.action=act;S.actionName=wdName(act);S.other=act==='OTHER'?other:'';S.actionDate=d;
      S.status='ready';S.finishedAt=new Date().toISOString();putS(S);
      cfg.lastAction=act;save('tsd.cfg',cfg);
      toast('Отчёт сохранён на устройстве'+(net===false?' — передастся, когда появится сеть':' — передаётся администратору'));
      voiceDone(S.report.length);
      S=null;home();sync(true);
    }}]);
  var getD=datePick($('wdDate'),S.actionDate||today(),{min:isoOf(min)});
  /* вес кодов весового товара без 3103 — как в таблице программы */
  function wUi(){
    var box=$('wdW'),need=S.report.filter(function(r){return r.needW});
    box.innerHTML=need.length?'<div class="fl-t">Вес, кг</div>'+need.map(function(r){var c=cat[r.gtin]||{};
      return '<label class="pr"><span><b>'+esc(c.name||('GTIN '+r.gtin))+'</b>№ '+(S.report.indexOf(r)+1)+' · '+esc(short(r.scanned).slice(-13))+'</span>'
        +'<input class="inp'+(+r.weight>0?'':' miss')+'" inputmode="decimal" data-i="'+S.report.indexOf(r)+'" value="'+(+r.weight>0?kg(r.weight).replace('.',','):'')+'" placeholder="0,000"></label>'}).join(''):'';
    [].forEach.call(box.querySelectorAll('input'),function(i){i.onchange=function(){
      var r=S.report[+i.getAttribute('data-i')],v=Math.round(parseFloat(String(i.value).replace(/\s/g,'').replace(',','.'))*1000)||0;
      r.weight=v>0?v:0;putS(S);wUi();priceUi()}});
  }
  var man=S.priceMan||{};   /* цены, вписанные вручную: GTIN → копейки за кг или шт */
  function costOf(r){
    var c=cat[r.gtin]||{},isW=r.goodsType==='weight',per=man[r.gtin]||Math.round((isW?+c.priceKg||0:+c.priceUnit||0)*100);
    return per?(isW?Math.round(per*(+r.weight||0)/1000):per):0;
  }
  function priceUi(){
    var box=$('wdPrice');if(!wdNeedPrice(act)){box.innerHTML='';return}
    var by={},order=[],sum=0;
    S.report.forEach(function(r){if(!by[r.gtin]){by[r.gtin]={r:r,n:0};order.push(r.gtin)}by[r.gtin].n++;sum+=costOf(r)});
    var need=order.filter(function(gt){var c=cat[gt]||{},w=by[gt].r.goodsType==='weight';return man[gt]||!(w?+c.priceKg:+c.priceUnit)});
    box.innerHTML='<div class="fl-t">Цена</div>'
      +(need.length?need.map(function(gt){var w=by[gt].r.goodsType==='weight',c=cat[gt]||{};
        return '<label class="pr"><span><b>'+esc(c.name||('GTIN '+gt))+'</b>'+by[gt].n+' шт · цена за '+(w?'кг':'шт')+', ₽</span>'
          +'<input class="inp'+(man[gt]?'':' miss')+'" inputmode="decimal" data-g="'+gt+'" value="'+(man[gt]?(man[gt]/100).toFixed(2).replace('.',','):'')+'" placeholder="0,00"></label>'}).join('')
        :'<div class="pr-ok"><i class="i i-check"></i>Цены из карточек</div>')
      +'<div class="pr-sum">Сумма: <b>'+rub(sum)+'</b></div>';
    [].forEach.call(box.querySelectorAll('input'),function(i){i.onchange=function(){
      var v=Math.round(parseFloat(String(i.value).replace(/\s/g,'').replace(',','.'))*100)||0,gt=i.getAttribute('data-g');
      if(v>0)man[gt]=v;else delete man[gt];S.priceMan=man;putS(S);priceUi()}});
  }
  function actUi(){
    $('wdAct').querySelector('span').textContent=wdName(act);
    [].forEach.call($('wdActs').querySelectorAll('button'),function(b){b.className=b.getAttribute('data-a')===act?'on':''});
    $('wdOtherW').style.display=act==='OTHER'?'':'none';wUi();priceUi();
  }
  $('wdAct').onclick=function(){var l=$('wdActs');l.style.display=l.style.display==='none'?'':'none';this.classList.toggle('open')};
  $('wdActs').onclick=function(e){var b=e.target.closest('button');if(!b)return;act=b.getAttribute('data-a');$('wdActs').style.display='none';$('wdAct').classList.remove('open');actUi()};
  actUi();
}
/* ── удаление кодов из отчёта ──
 * Нажатие на строку списка — убрать этот код; «Удалить» — окно, где можно
 * отметить сколько угодно кодов (нажатием или сканом) и убрать их разом. */
function rowW(r){return r.needW?'вес ?':r.goodsType==='weight'?kg(r.weight)+' кг':'1 шт'}
function removeIdx(idx){
  var del={},gone=[];idx.forEach(function(i){del[i]=1});
  S.report.forEach(function(r,i){if(del[i])gone.push([i,r])});
  S.report=S.report.filter(function(r,i){return !del[i]});
  rekey();putS(S);
  /* «Вернуть» — 6 секунд: коды встают на прежние места */
  var sid=S.tsdId;
  setTimeout(function(){toast(gone.length===1?'Код № '+(gone[0][0]+1)+' убран':'Убрано кодов: '+gone.length,false,{t:'Вернуть',fn:function(){
    if(!S||S.tsdId!==sid||cur!=='scrScan')return;
    gone.forEach(function(g){var k=S.kind==='upd'?g[1].scanned:key24(g[1].scanned);if(!(k in keys)){S.report.splice(Math.min(g[0],S.report.length),0,g[1]);rekey()}});
    putS(S);signal('info',gone.length===1?'Код № '+(gone[0][0]+1)+' возвращён':'Коды возвращены: '+gone.length);ui();
  }})},0);
}
function rekey(){keys={};S.report.forEach(function(r,i){keys[S.kind==='upd'?r.scanned:key24(r.scanned)]=i})}
function askRemove(i){
  var r=S&&S.report[i];if(!r)return;
  dlg('Убрать код № '+(i+1)+'?','<div class="rm-c">'+gsHtml(r.scanned)+'</div><div class="rm-w">'+esc(rowW(r))+'</div>',[
    {t:'Отмена'},{t:'Убрать',cls:'btn-d',fn:function(){removeIdx([i]);signal('info','Код № '+(i+1)+' убран из отчёта');ui()}}]);
}
var PICK=null;      /* {номер строки: 1} — отмеченные в окне удаления */
function pickUi(){
  var c=PICK?Object.keys(PICK).length:0,b=$('dlgF').lastChild;
  b.disabled=!c;b.querySelector('span').textContent=c?'Удалить ('+c+')':'Удалить';
}
function pickSet(i,on){
  if(on)PICK[i]=1;else delete PICK[i];
  var b=$('pk').querySelector('[data-i="'+i+'"]');if(b)b.classList.toggle('on',!!on);
  pickUi();return b;
}
function pickScan(raw){
  var k=S.kind==='upd'?updCis(raw):key24(normalize(raw));
  if(!(k in keys)){play(SND.err);buzz(BUZZ.err);toast('Этого кода нет в отчёте',true);return}
  var b=pickSet(keys[k],true);play(SND.ok);buzz(BUZZ.ok);
  if(b&&b.scrollIntoView)b.scrollIntoView({block:'nearest'});
}
function pickRemove(){
  if(!S||!S.report.length)return;
  var n=S.report.length,h='<div class="pk" id="pk">';
  for(var i=n-1;i>=0;i--){var r=S.report[i];
    h+='<button type="button" class="pk-r" data-i="'+i+'"><i class="pk-b"></i><span class="cd-n">'+(i+1)+'</span><span class="cd-c">'+gsHtml(r.scanned)+'</span><span class="cd-w">'+esc(rowW(r))+'</span></button>'}
  dlg('Выберите коды',h+'</div>',[{t:'Отмена'},{t:'Удалить',cls:'btn-d',fn:function(){
    var idx=Object.keys(PICK||{}).map(Number);if(!idx.length)return false;
    removeIdx(idx);signal('info',idx.length===1?'Код № '+(idx[0]+1)+' убран из отчёта':'Убрано '+idx.length+' '+plural(idx.length,'код','кода','кодов')+' из отчёта');ui()}}]);
  PICK={};pickUi();
  $('pk').onclick=function(e){var b=e.target.closest('.pk-r');if(!b)return;var i=+b.getAttribute('data-i');pickSet(i,!PICK[i])};
}

/* ── панель администратора (онлайн) ──
 * Сводка, устройства, остаток — GET /api/tsd/admin (последние данные
 * показываются и без сети). Отчёты валидации, ВСД, отчёты магазинов, поиск по
 * коду и запросы на отправку — /api/tsd/admin/* (app/routers/tsd_admin.py).
 * Отправить в ГИС МТ с ТСД нельзя — подпись (КриптоПро) на ПК: «Запросить
 * отправку» ставит отчёты в запрос, программа на ПК показывает его в
 * уведомлениях и одной кнопкой открывает окно отправки.
 * Скан кода на панели — карточка товара (вкладка «Товары»). */
var ADM={t:'',d:load('tsd.adm',null),busy:false,q:'',
  v:{seg:'',q:'',page:1,d:load('tsd.admv',null),busy:false,sel:{}},
  sh:{sel:{}},c:{q:''}};
/* Вращение кнопки «Обновить»: останавливается в конце оборота, а не на
   полпути (иначе значок дёргается назад); не короче одного оборота. */
function spin(el,on){
  if(!el)return;var i=el.querySelector('.i');clearTimeout(el._spinT);
  if(on){if(i&&el._spinStop){i.removeEventListener('animationiteration',el._spinStop);el._spinStop=null}el.classList.add('busy');return}
  if(!el.classList.contains('busy')||!i){el.classList.remove('busy');return}
  var stop=function(){i.removeEventListener('animationiteration',stop);el._spinStop=null;clearTimeout(el._spinT);el.classList.remove('busy')};
  el._spinStop=stop;i.addEventListener('animationiteration',stop);
  el._spinT=setTimeout(stop,1200);
}
/* Панель открывается плитками разделов; раздел — по нажатию, «Назад» — к плиткам */
function admOpen(){ADM.t='';show('scrAdmin');admUi();admLoad()}
function admLoad(){
  if(ADM.busy)return;ADM.busy=true;spin($('btnAdmRef'),true);
  api('/api/tsd/admin',{timeout:20000}).then(function(j){ADM.d=j;ADM.d.at=new Date().toISOString();save('tsd.adm',ADM.d);net=true})
    .catch(function(e){toast(e.status?e.message:'Нет связи с сервером — показаны данные от '+(ADM.d?hm(ADM.d.at):'—'),true)})
    .then(function(){ADM.busy=false;spin($('btnAdmRef'),false);if(cur==='scrAdmin')admUi()});
}
function admAgo(iso){
  var t=Date.parse(iso),now=Date.parse(ADM.d&&ADM.d.serverTime)||Date.now();if(!t)return '—';
  var s=Math.max(0,Math.round((now-t)/1000));
  return s<60?'только что':s<3600?Math.floor(s/60)+' мин назад':s<86400?Math.floor(s/3600)+' ч назад':hm(iso);
}
function admScan(raw){
  var c=normalize(split(raw)[0]||raw),m=c.replace(/\x1d/g,'').match(/^01(\d{14})/);
  if(!m){play(SND.err);buzz(BUZZ.err);toast('Это не код маркировки',true);return}
  if($('dlg').classList.contains('on'))dlgClose();
  play(SND.ok);buzz(BUZZ.ok);
  var cc=cat[m[1]];if(cc){admCard(m[1]);return}
  ADM.c.q=m[1];admTab('cat');toast('Товара с GTIN '+m[1]+' нет в каталоге',true);
}
function admTab(t){ADM.t=t;admUi();$('admBody').scrollTop=0;
  if(t==='val'&&!ADM.v.busy)admValLoad(true);
  if(t==='sys')admSysLoad()}
var ADM_T={sum:'Сводка',val:'Отчёты валидации',shop:'Отчёты магазинов',cat:'Товары',pool:'Остаток КМ',sys:'Состояние системы'};
/* Плитки разделов панели: значок, название, число и что оно значит */
function admMenu(d,vc,wait){
  var v=d?d.today.val:{count:0,km:0,kg:0},low=d?d.pool.filter(function(g){return g.avail<50}).length:0,nc=Object.keys(cat).length;
  function t(k,ic,tone,num,cap,sub){return '<button type="button" class="am-t am-'+tone+'" data-go="'+k+'">'
    +'<span class="am-ic"><i class="i '+ic+'"></i></span><span class="am-n">'+ADM_T[k]+'</span>'
    +'<span class="am-v"><b>'+num+'</b><small>'+cap+'</small></span>'+(sub?'<span class="am-s">'+sub+'</span>':'')+'</button>'}
  return '<div class="am-grid">'
    +t('sum','i-chart','acc',v.km,'КМ сегодня',v.count+' '+plural(v.count,'отчёт','отчёта','отчётов')+' · '+kg(v.kg*1000).replace('.',',')+' кг')
    +t('val','i-doc',vc?'red':'ok',vc,'ждут отправки','с ВСД, не отправлены')
    +t('shop','i-tag',wait?'red':'ok',wait,'ждут отправки','вывод из оборота')
    +t('cat','i-box','blue',nc,plural(nc,'карточка','карточки','карточек'),'нажмите или сканируйте код')
    +t('pool','i-qr',low?'amb':'ok',low,'заканчиваются','остаток КМ по товарам')
    +admSysTile(d&&d.sys)
    +'</div>';
}
/* ── Состояние системы (как на ПК: /api/tsd/admin/system) ── */
var SYS_IC={ok:'i-check',warn:'i-clock',bad:'i-alert',off:'i-x'},SYS_T={ok:'В порядке',warn:'Замечание',bad:'Неполадка',off:'Не настроено'};
function sysTitle(st){return st==='bad'?'Есть неполадки':st==='warn'?'Есть замечания':'Всё работает'}
function admSysTile(sy){
  var st=sy?sy.state:'',c=(sy&&sy.counts)||{},tot=(c.ok||0)+(c.warn||0)+(c.bad||0);
  return '<button type="button" class="am-t am-sys am-'+(st==='bad'?'red':st==='warn'?'amb':st?'ok':'blue')+'" data-go="sys">'
    +'<span class="am-ic"><i class="i '+(SYS_IC[st]||'i-gear')+'"></i></span><span class="am-n">Состояние системы</span>'
    +'<span class="am-v"><b>'+(sy?(c.ok||0)+'/'+tot:'—')+'</b><small>'+(sy?'в порядке':'нет данных')+'</small></span>'
    +'<span class="am-s">'+(sy?sysTitle(st)+(c.bad?' · '+c.bad+' '+plural(c.bad,'неполадка','неполадки','неполадок'):'')+(c.warn?' · '+c.warn+' '+plural(c.warn,'замечание','замечания','замечаний'):''):'токены, база, «Меркурий», копии')+'</span></button>';
}
function admSysLoad(){
  if(ADM.sysBusy)return;ADM.sysBusy=true;spin($('btnAdmRef'),true);
  api('/api/tsd/admin/system',{timeout:20000}).then(function(j){ADM.sys=j;ADM.sys.at=new Date().toISOString();
      if(ADM.d)ADM.d.sys={state:j.state,counts:j.counts};net=true})
    .catch(function(e){toast(e.status?e.message:'Нет связи с сервером',true)})
    .then(function(){ADM.sysBusy=false;spin($('btnAdmRef'),false);if(cur==='scrAdmin'&&ADM.t==='sys')admUi()});
}
function admSysHtml(){
  var r=ADM.sys;
  if(!r)return '<div class="nofind"><i class="spin"></i><b>Проверяю…</b></div>';
  var c=r.counts||{},tot=(c.ok||0)+(c.warn||0)+(c.bad||0)||1,order={bad:0,warn:1,ok:2,off:3};
  var h='<div class="sy-hero st-'+r.state+'"><span class="sy-ic"><i class="i '+SYS_IC[r.state]+'"></i></span>'
    +'<div class="sy-ht"><small>Проверено '+hm(r.at)+'</small><b>'+sysTitle(r.state)+'</b>'
    +'<span>'+[['bad',plural(c.bad||0,'неполадка','неполадки','неполадок')],['warn',plural(c.warn||0,'замечание','замечания','замечаний')],['ok','в порядке'],['off','не настроено']].filter(function(x){return c[x[0]]}).map(function(x){return '<em class="k-'+x[0]+'">'+c[x[0]]+' '+x[1]+'</em>'}).join('')+'</span></div>'
    +'<div class="sy-ring" style="--p:'+Math.round((c.ok||0)*100/tot)+'"><b>'+(c.ok||0)+'/'+tot+'</b></div></div>';
  (r.groups||[]).forEach(function(g){
    var rows=(r.items||[]).filter(function(x){return x.group===g.key});if(!rows.length)return;
    var gs=rows.reduce(function(a,x){return order[x.state]<order[a]?x.state:a},'off');
    h+='<div class="adm-sec">'+esc(g.title)+'<em class="sy-gs st-'+gs+'">'+SYS_T[gs]+'</em></div><div class="sy-card">';
    rows.forEach(function(x){
      h+='<div class="sy-row st-'+x.state+'"><span class="sy-dot"><i class="i '+SYS_IC[x.state]+'"></i></span>'
        +'<div class="sy-m"><div class="sy-top"><b>'+esc(x.title)+'</b><span class="sy-v">'+esc(x.value)+'</span></div>'
        +(x.detail?'<span class="sy-d">'+esc(x.detail)+'</span>':'')+'</div></div>';
    });
    h+='</div>';
  });
  return h+'<div class="adm-note">Обновить — кнопка вверху справа.</div>';
}
function admK(cls,v,l,go){return '<button type="button" class="adm-k '+cls+'"'+(go?' data-go="'+go+'"':'')+'><b>'+v+'</b><span>'+l+'</span></button>'}
function admUi(){
  var d=ADM.d;
  $('admTitle').textContent=ADM.t?ADM_T[ADM.t]||'Панель':'Панель';
  $('admSub').textContent=d?(net===false?'нет связи · ':'')+'данные '+hm(d.at):'загрузка…';
  var wait=d?d.today.waiting:0;
  var vc=ADM.v.d&&ADM.v.d.counts?ADM.v.d.counts.vsd||0:(d&&d.today.valWait)||0;
  admFt();
  var b=$('admBody'),h='';
  if(!ADM.t){b.innerHTML=admMenu(d,vc,wait);return}
  if(ADM.t==='val'){b.innerHTML=admValHtml();admValBind();return}
  if(ADM.t==='cat'){b.innerHTML=admCatHtml();admCatBind();return}
  if(ADM.t==='sys'){b.innerHTML=admSysHtml();return}
  if(!d){b.innerHTML='<div class="nofind"><i class="i i-cloud-off"></i><b>Нет данных</b><span>нужна связь с сервером</span></div>';return}
  if(ADM.t==='sum'){
    var v=d.today.val,low=d.pool.filter(function(g){return g.avail<50}).length;
    h+='<div class="adm-sec">Валидация сегодня</div><div class="adm-g3">'
      +admK('','<i>'+v.count+'</i>',plural(v.count,'отчёт','отчёта','отчётов'))+admK('c-ok','<i>'+v.km+'</i>','КМ')+admK('c-kg','<i>'+kg(v.kg*1000).replace('.',',')+'</i>','кг')+'</div>'
      +(v.tsd?'<div class="adm-note">из них с устройств: '+v.tsd+'</div>':'');
    h+='<div class="adm-sec">Требует внимания</div><div class="adm-g2">'
      +admK(vc?'c-warn':'','<i>'+vc+'</i>','отчётов с ВСД<br>ждут отправки','val')
      +admK(wait?'c-warn':'','<i>'+wait+'</i>','отчётов магазинов<br>ждут отправки','shop')
      +admK('','<i>'+Object.keys(cat).length+'</i>','карточек<br>товаров','cat')
      +admK(low?'c-warn':'','<i>'+low+'</i>','товаров<br>заканчиваются','pool')+'</div>';
    if(d.users.length){
      h+='<div class="adm-sec">Сотрудники сегодня</div><div class="adm-list">';
      var mx=d.users[0].km||1;
      d.users.forEach(function(u){h+='<div class="adm-r"><div class="adm-av">'+esc(String(u.name||'?').charAt(0).toUpperCase())+'</div>'
        +'<div class="adm-m"><b>'+esc(u.name)+'</b><span>'+u.count+' '+plural(u.count,'отчёт','отчёта','отчётов')+' · '+kg(u.kg*1000).replace('.',',')+' кг</span>'
        +'<i class="adm-bar"><i style="width:'+Math.max(4,Math.round(u.km/mx*100))+'%"></i></i></div><div class="adm-v"><b>'+u.km+'</b><span>КМ</span></div></div>'});
      h+='</div>';
    }
  }else if(ADM.t==='shop'){
    if(!d.shops.length)h='<div class="nofind"><i class="i i-check"></i><b>Все отчёты магазинов отправлены</b><span>новых нет</span></div>';
    else{h+='<div class="adm-sec">Ждут отправки в ГИС МТ<em>'+d.shops.length+'</em><button type="button" class="adm-selall" data-selall="shop">'+(Object.keys(ADM.sh.sel).length?'Снять выбор':'Выбрать все')+'</button></div><div class="adm-list">';
      d.shops.forEach(function(r){var on=!!ADM.sh.sel[r.id];
        h+='<button type="button" class="adm-r adm-pick avr st-new'+(on?' sel':'')+'" data-shop="'+esc(r.id)+'">'
        +'<span class="adm-chk" data-pick="shop" data-id="'+esc(r.id)+'"><i class="i i-check"></i></span>'
        +'<div class="adm-m"><b>'+esc(r.shop||'Магазин')+'</b><span>'+hm(r.createdAt)+' · '+esc(r.action)+'</span>'
        +'<span class="adm-sub">'+esc((r.names||[]).join(', '))+'</span>'
        +(r.sendReq?'<span class="adm-tags"><em class="c-req">запрошена отправка '+hm(r.sendReq.at)+'</em></span>':'')+'</div>'
        +'<div class="adm-v"><b>'+r.count+'</b><span>КМ</span>'+(r.weightG?'<span>'+kg(r.weightG)+' кг</span>':'')+'</div></button>'});
      h+='</div><div class="adm-note">Отметьте отчёты и нажмите «Запросить отправку» — на ПК в программе появится уведомление, отчёт откроется в «Выводе из оборота» для подписи.</div>';}
  }else{
    var q=ADM.q.toLowerCase(),rows=d.pool.filter(function(g){return !q||(g.gtin+' '+(g.name||'')).toLowerCase().indexOf(q)>=0});
    h+='<div class="srch adm-srch"><i class="i i-search"></i><input id="admQ" type="search" autocomplete="off" placeholder="Товар или скан кода" value="'+esc(ADM.q)+'"><button type="button" id="admQx">×</button></div>'
      +'<div class="adm-note">Всего доступно: <b>'+d.poolTotal+'</b> КМ</div><div class="adm-list">';
    if(!rows.length)h+='<div class="nofind"><i class="i i-box"></i><b>'+(q?'Нет в остатке':'Остаток пуст')+'</b>'+(q?'<span>'+esc(ADM.q)+'</span>':'')+'</div>';
    rows.forEach(function(g){var c=g.avail<20?'c-bad':g.avail<100?'c-warn':'c-ok';
      h+='<div class="adm-r"><div class="adm-m"><b>'+esc(g.name||('GTIN '+g.gtin))+'</b><span class="mono">'+esc(g.gtin)+(g.reserved?' · в брони '+g.reserved:'')+'</span></div>'
        +'<div class="adm-v adm-stock '+c+'"><b>'+g.avail+'</b><span>КМ</span></div></div>'});
    h+='</div>';
  }
  b.innerHTML=h;
  var qi=$('admQ');if(qi){qi.oninput=function(){ADM.q=this.value;var p=this.selectionStart;admUi();var n=$('admQ');n.focus();try{n.setSelectionRange(p,p)}catch(e){}};
    $('admQx').onclick=function(){ADM.q='';admUi()}}
}
/* ── «Товары»: карточки каталога (из bootstrap, видны и без сети) ── */
var GT_UNIT={'г':1,'кг':1000,'мл':1,'л':1000,'мм':1,'м':1000,'шт':1};
function cardKind(c){return c.variableWeight?'var':'fix'}
function cardSize(c){
  if(c.variableWeight){var u=c.rangeUnit||'г',k=GT_UNIT[u]||1,f=function(v){return String(+(+v/k).toFixed(3)).replace('.',',')};
    return (+c.weightMin||+c.weightMax)?f(c.weightMin||0)+'–'+f(c.weightMax||0)+' '+u:''}
  return c.weight?String(c.weight).replace('.',',')+' '+(c.unit||'г'):'';
}
function cardKindName(c){
  var u=c.variableWeight?(c.rangeUnit||'г'):(c.unit||'г');
  var k={'мл':'объём','л':'объём','мм':'длина','м':'длина','шт':'количество'}[u]||'вес';
  var n={'вес':['Переменный вес','Фиксированный вес'],'объём':['Переменный объём','Фиксированный объём'],
    'длина':['Переменная длина','Фиксированная длина'],'количество':['Переменное количество','Фиксированное количество']}[k];
  return n[c.variableWeight?0:1];
}
function admCatHtml(){
  var q=ADM.c.q.toLowerCase(),all=Object.keys(cat).map(function(g){return cat[g]})
    .sort(function(a,b){return String(a.name||'').localeCompare(String(b.name||''),'ru')});
  var rows=all.filter(function(c){return !q||(c.gtin+' '+(c.name||'')).toLowerCase().indexOf(q)>=0});
  var h='<div class="srch adm-srch"><i class="i i-search"></i><input id="admCQ" type="search" autocomplete="off" placeholder="Название, GTIN или скан кода" value="'+esc(ADM.c.q)+'"><button type="button" id="admCQx">×</button></div>'
    +'<div class="adm-note">Карточек: <b>'+rows.length+'</b>'+(q?' из '+all.length:'')+' · отсканируйте код — откроется карточка</div>';
  if(!rows.length)return h+'<div class="nofind"><i class="i i-box"></i><b>'+(q?'Ничего не найдено':'Каталог пуст')+'</b>'+(q?'<span>'+esc(ADM.c.q)+'</span>':'<span>карточки приходят с сервера при подключении</span>')+'</div>';
  h+='<div class="pc-list">';
  rows.slice(0,200).forEach(function(c){
    var sz=cardSize(c),pr=c.variableWeight?c.priceKg:c.priceUnit;
    h+='<button type="button" class="pc '+(c.variableWeight?'is-var':'is-fix')+'" data-card="'+esc(c.gtin)+'">'
      +'<span class="pc-ic"><i class="i '+(c.variableWeight?'i-scale':'i-box')+'"></i></span>'
      +'<span class="pc-m"><b>'+esc(c.name||'Без названия')+'</b><span class="mono">'+esc(c.gtin)+'</span>'
      +'<span class="pc-tags"><em class="pc-k">'+esc(cardKindName(c))+'</em>'+(sz?'<em>'+esc(sz)+'</em>':'')
      +(pr?'<em>'+rub(pr*100)+(c.variableWeight?'/кг':'')+'</em>':'')+'</span></span>'
      +'<i class="i i-back adm-go"></i></button>'});
  if(rows.length>200)h+='<div class="adm-note">Показаны первые 200 — уточните поиск</div>';
  return h+'</div>';
}
function admCatBind(){
  var qi=$('admCQ');if(!qi)return;
  qi.oninput=function(){ADM.c.q=this.value;var p=this.selectionStart;admUi();var n=$('admCQ');n.focus();try{n.setSelectionRange(p,p)}catch(e){}};
  $('admCQx').onclick=function(){ADM.c.q='';admUi()};
}
function admCard(gtin){
  var c=cat[gtin];if(!c)return;
  var pg=(rules().groups||{})[c.productGroup]||c.productGroup||'—',sz=cardSize(c);
  var row=function(k,v){return v?'<div><dt>'+k+'</dt><dd>'+v+'</dd></div>':''};
  dlg(c.name||'Карточка товара','<div class="pc-hd '+(c.variableWeight?'is-var':'is-fix')+'"><span class="pc-ic"><i class="i '+(c.variableWeight?'i-scale':'i-box')+'"></i></span>'
    +'<div><b>'+esc(cardKindName(c))+'</b><span>'+(sz?esc(sz):'не указан')+'</span></div></div>'
    +'<dl class="kv">'+row('GTIN','<span class="mono">'+esc(c.gtin)+'</span>')+row('Товарная группа',esc(pg))
    +row(c.variableWeight?'Диапазон':'Вес / объём',sz?esc(sz):'—')
    +row('Цена',c.variableWeight?(c.priceKg?rub(c.priceKg*100)+' за кг':'—'):(c.priceUnit?rub(c.priceUnit*100)+' за шт':'—'))
    +row('Срок годности',c.shelfLife?esc(/^\d+$/.test(String(c.shelfLife))?c.shelfLife+' '+plural(+c.shelfLife,'сутки','суток','суток'):c.shelfLife):'')
    +row('ТН ВЭД',c.tnved?'<span class="mono">'+esc(c.tnved)+'</span>':'')+row('Бренд',esc(c.brand||''))+'</dl>',[{t:'Закрыть',cls:'btn-p'}]);
}
$('btnAdmBack').onclick=function(){if(ADM.t){admTab('')}else home()};
$('btnAdmRef').onclick=function(){if(ADM.t==='sys')admSysLoad();else admLoad()};

$('admBody').addEventListener('click',function(e){
  var g=e.target.closest('[data-go]');if(g){admTab(g.getAttribute('data-go'));return}
  var cd=e.target.closest('[data-card]');if(cd){admCard(cd.getAttribute('data-card'));return}
  var pk=e.target.closest('[data-pick]');
  if(pk){var kind=pk.getAttribute('data-pick'),id=pk.getAttribute('data-id'),sel=kind==='val'?ADM.v.sel:ADM.sh.sel;
    if(sel[id])delete sel[id];else sel[id]=1;admUi();return}
  var sa=e.target.closest('[data-selall]');
  if(sa){admSelAll(sa.getAttribute('data-selall'));return}
  var sg=e.target.closest('[data-seg]');if(sg){ADM.v.seg=sg.getAttribute('data-seg');ADM.v.sel={};admValLoad(true);return}
  if(e.target.closest('[data-vmore]')){ADM.v.page++;admValLoad(false);return}
  var vr=e.target.closest('[data-val]');if(vr){admValOpen(vr.getAttribute('data-val'));return}
  var sr=e.target.closest('[data-shop]');if(sr){admShopOpen(sr.getAttribute('data-shop'));return}
  var fv=e.target.closest('[data-fval]');if(fv){admValOpen(fv.getAttribute('data-fval'));return}
});

/* ── Отчёты валидации (администратор) ── */
var ADM_SEG=[['','Все'],['vsd','Ждут с ВСД'],['new','Не отправлены'],['wait','В обработке'],['bad','Отказ'],['done','Готовы']];
var DOC_ST={ok:['принят','ok'],wait:['в обработке','wait'],bad:['отказ','bad']};
function admDoc(d,queue){
  if(d&&DOC_ST[d.state])return DOC_ST[d.state];
  if(queue==='wait')return ['ждёт нанесения','wait'];
  if(queue==='error')return ['ошибка очереди','bad'];
  return ['не отправлен','none'];
}
function admVsdHtml(v){
  if(!v)return '';
  var ic='<i class="i i-doc"></i>';
  if(v.removed)return '<span class="avs off">'+ic+'ВСД убран из отчёта</span>';
  if(v.found){var n=v.total>1?'<em>'+v.total+' на дату</em>':'';
    return '<span class="avs ok'+(v.manual?' mnl':'')+'">'+ic+'ВСД '+n+'<b>'+esc(String(v.uuid||'').slice(0,8))+'…</b>'+(v.volume?'<u>'+esc(String(v.volume).replace('.',','))+' '+esc(v.unit||'')+'</u>':'')+'</span>'}
  if(v.choose)return '<span class="avs ch">'+ic+'ВСД: '+(v.total||'')+' на дату — выберите</span>';
  if(v.busy)return '<span class="avs ch">'+ic+'ВСД: все у других отчётов</span>';
  return '<span class="avs none">'+ic+'ВСД не найден'+(v.date?' на '+dmy(v.date):'')+'</span>';
}
function admValRow(it,find){
  var u=admDoc(it.util),c=admDoc(it.circ,it.queue),on=!!ADM.v.sel[it.id];
  return '<button type="button" class="adm-r adm-pick avr st-'+it.state+(on?' sel':'')+'" '+(find?'data-fval':'data-val')+'="'+esc(it.id)+'">'
    +(find?'':'<span class="adm-chk" data-pick="val" data-id="'+esc(it.id)+'"><i class="i i-check"></i></span>')
    +'<div class="adm-m"><b>'+esc(it.name||('GTIN '+it.gtin))+'</b>'
    +'<span>'+(it.prod?'произв. '+dmy(it.prod)+' · ':'')+hm(it.date)+(it.user?' · '+esc(it.user):'')+'</span>'
    +'<span class="adm-tags"><em class="d-'+u[1]+'">Нанесение: '+u[0]+'</em><em class="d-'+c[1]+'">Оборот: '+c[0]+'</em></span>'
    +admVsdHtml(it.vsd)
    +(it.sendReq?'<span class="adm-tags"><em class="c-req">запрошена отправка '+hm(it.sendReq.at)+'</em></span>':'')+'</div>'
    +'<div class="adm-v"><b>'+it.km+'</b><span>КМ</span>'+(it.kg?'<span>'+kg(it.kg*1000)+' кг</span>':'')+'</div></button>';
}
function admValLoad(reset){
  var V=ADM.v;if(V.busy)return;V.busy=true;if(reset)V.page=1;
  if(cur==='scrAdmin'&&ADM.t==='val')admUi();
  api('/api/tsd/admin/val?seg='+encodeURIComponent(V.seg)+'&q='+encodeURIComponent(V.q)+'&page='+V.page,{timeout:25000}).then(function(j){
    if(!reset&&V.d&&V.d.items&&V.page>1)j.items=V.d.items.concat(j.items);
    j.seg=V.seg;j.q=V.q;j.at=new Date().toISOString();V.d=j;save('tsd.admv',j);net=true;
  }).catch(function(e){toast(e.status?e.message:'Нет связи с сервером — показаны прошлые данные',true);if(!reset)V.page--})
    .then(function(){V.busy=false;if(cur==='scrAdmin')admUi()});
}
function admValHtml(){
  var V=ADM.v,d=V.d,cn=(d&&d.counts)||{};
  var h='<div class="adm-seg">'+ADM_SEG.map(function(sg){return '<button type="button" data-seg="'+sg[0]+'"'+(V.seg===sg[0]?' class="on"':'')+'>'+sg[1]+(cn[sg[0]]!=null?'<em>'+cn[sg[0]]+'</em>':'')+'</button>'}).join('')+'</div>'
    +'<div class="srch adm-srch"><i class="i i-search"></i><input id="admVq" type="search" autocomplete="off" placeholder="Товар или GTIN" value="'+esc(V.q)+'"><button type="button" id="admVqx">×</button></div>';
  if(!d||d.seg!==V.seg||(d.q||'')!==V.q)return h+'<div class="nofind"><span class="spin"></span><b>Загрузка…</b></div>';
  if(!d.items.length)return h+'<div class="nofind"><i class="i i-check"></i><b>Отчётов нет</b><span>в этом фильтре</span></div>';
  var nsel=Object.keys(V.sel).length;
  h+='<div class="adm-sec">'+d.total+' '+plural(d.total,'отчёт','отчёта','отчётов')
    +'<small>'+(V.busy?'обновляю…':hm(d.at))+'</small><button type="button" class="adm-selall" data-selall="val">'+(nsel?'Снять выбор':'Выбрать все')+'</button></div><div class="adm-list">';
  d.items.forEach(function(it){h+=admValRow(it)});
  h+='</div>';
  if(d.page<d.pages)h+='<button type="button" class="more" data-vmore="1">'+(V.busy?'Загрузка…':'Показать ещё')+'<i class="i i-down"></i></button>';
  return h+'<div class="adm-note">Нажмите на отчёт — статусы и выбор ВСД. Отметьте отчёты и нажмите «Запросить отправку» — подпишет и отправит администратор на ПК.</div>';
}
var admVqT=null;
function admValBind(){
  var i=$('admVq');if(!i)return;
  i.oninput=function(){var v=this.value;clearTimeout(admVqT);admVqT=setTimeout(function(){ADM.v.q=v.trim();ADM.v.sel={};admValLoad(true);
    setTimeout(function(){var n=$('admVq');if(n&&document.activeElement!==n){n.focus();try{n.setSelectionRange(n.value.length,n.value.length)}catch(e){}}},30)},450)};
  $('admVqx').onclick=function(){ADM.v.q='';admValLoad(true)};
}
function admSelAll(kind){
  if(kind==='val'){var V=ADM.v;if(Object.keys(V.sel).length)V.sel={};else(V.d&&V.d.items||[]).forEach(function(it){V.sel[it.id]=1})}
  else{if(Object.keys(ADM.sh.sel).length)ADM.sh.sel={};else(ADM.d&&ADM.d.shops||[]).forEach(function(r){ADM.sh.sel[r.id]=1})}
  admUi();
}
/* Нижняя панель: «Запросить отправку (N)» — для отмеченных в «Отчётах» и «Магазинах» */
function admFt(){
  var ft=$('admFt'),kind=ADM.t==='val'?'val':ADM.t==='shop'?'shop':'',ids=kind?Object.keys(kind==='val'?ADM.v.sel:ADM.sh.sel):[];
  if(!ids.length){ft.style.display='none';ft.innerHTML='';return}
  ft.style.display='';
  ft.innerHTML='<button class="btn btn-g" id="admFtX"><span>Отмена</span></button><button class="btn btn-p btn-grow" id="admFtGo"><i class="i i-upload"></i><span>Запросить отправку ('+ids.length+')</span></button>';
  $('admFtX').onclick=function(){if(kind==='val')ADM.v.sel={};else ADM.sh.sel={};admUi()};
  $('admFtGo').onclick=function(){admRequest(kind,ids,false)};
}
function admRequest(kind,ids,cancel){
  api('/api/tsd/admin/request',{method:'POST',body:{kind:kind,ids:ids,cancel:!!cancel}}).then(function(j){
    toast(cancel?'Запрос отменён':'Запрос передан на ПК: '+j.n+' '+plural(j.n,'отчёт','отчёта','отчётов')+' — подпишет администратор в программе');
    if(!cancel){play(SND.ok);buzz(BUZZ.ok)}
    if(kind==='val'){ADM.v.sel={};admValLoad(true)}else{ADM.sh.sel={};admLoad()}
  }).catch(function(e){toast(e.status?e.message:'Нет связи с сервером',true)});
}
/* Карточка отчёта валидации: статусы, ВСД (выбор), запрос на отправку */
function admValGet(id){
  var all=(ADM.v.d&&ADM.v.d.items||[]);
  return all.filter(function(x){return x.id===id})[0];
}
function admValOpen(id){
  var it=admValGet(id);if(!it)return;
  var u=admDoc(it.util),c=admDoc(it.circ,it.queue),v=it.vsd||{};
  var h='<div class="avd"><div class="avd-n">'+esc(it.name||('GTIN '+it.gtin))+'</div>'
    +'<div class="avd-m"><span><b>'+it.km+'</b> КМ</span>'+(it.kg?'<span><b>'+kg(it.kg*1000)+'</b> кг</span>':'')+(it.prod?'<span>произв. <b>'+dmy(it.prod)+'</b></span>':'')+'</div>'
    +'<div class="avd-s">'+hm(it.date)+(it.user?' · '+esc(it.user):'')+(it.gtin?' · GTIN '+esc(it.gtin):'')+'</div>'
    +'<div class="avd-st"><div class="d-'+u[1]+'"><span>Нанесение</span><b>'+u[0]+'</b>'+(it.util&&it.util.status?'<small>'+esc(it.util.status)+'</small>':'')+'</div>'
    +'<div class="d-'+c[1]+'"><span>Ввод в оборот</span><b>'+c[0]+'</b>'+(it.circ&&it.circ.status?'<small>'+esc(it.circ.status)+'</small>':it.queueError?'<small>'+esc(it.queueError)+'</small>':'')+'</div></div>';
  /* ВСД: текущий и выбор из всех на дату (занятые другими — помечены) */
  var opts=v.options||(v.found?[{uuid:v.uuid,volume:v.volume,unit:v.unit}]:[]);
  h+='<div class="fl-t">ВСД'+(v.total>1?' · '+v.total+' на дату':'')+(v.found?(v.manual?' · выбран вручную':' · подобран по весу'):'')+'</div>';
  if(!opts.length)h+='<div class="adm-note">'+(v.removed?'ВСД убран из отчёта.':'ВСД на эту дату и товар не найден.')+'</div>';
  else h+='<div class="avd-vsd">'+opts.map(function(o){var on=!!v.found&&o.uuid===v.uuid;
    return '<button type="button" class="avd-o'+(on?' on':'')+(o.busy&&!on?' busy':'')+'" data-u="'+esc(o.uuid)+'"><span class="avd-r"></span><span class="avd-u">'+esc(o.uuid)+(o.busy&&!on?'<em>уже в другом отчёте</em>':'')+'</span>'
      +'<span class="avd-k">'+(o.volume?esc(String(o.volume).replace('.',','))+' '+esc(o.unit||''):'')+'</span></button>'}).join('')+'</div>';
  if(v.found||v.removed)h+='<div class="avd-va">'+(v.removed?'<button type="button" class="btn btn-g" data-u="">Подобрать ВСД</button>'
    :'<button type="button" class="btn btn-g" data-u="-">Убрать ВСД</button>'+(v.manual?'<button type="button" class="btn btn-g" data-u="">Подобрать заново</button>':''))+'</div>';
  if(it.sendReq)h+='<div class="adm-note c-req">Запрошена отправка '+hm(it.sendReq.at)+(it.sendReq.byName?' · '+esc(it.sendReq.byName):'')+(it.sendReq.device?' · «'+esc(it.sendReq.device)+'»':'')+'</div>';
  h+='</div>';
  var left=(u[1]!=='ok'&&u[1]!=='wait')||(c[1]!=='ok'&&c[1]!=='wait');
  var btns=[{t:'Закрыть'}];
  if(it.sendReq)btns.push({t:'Отменить запрос',fn:function(){admRequest('val',[it.id],true)}});
  else if(left)btns.push({t:'Запросить отправку',cls:'btn-p',fn:function(){admRequest('val',[it.id],false)}});
  dlg('Отчёт валидации',h,btns);
  $('dlgX').onclick=function(e){var b=e.target.closest('[data-u]');if(!b||b.classList.contains('on'))return;var uu=b.getAttribute('data-u');
    if(b.classList.contains('busy')){dlg('ВСД уже в другом отчёте','Этот ВСД уже стоит в другом отчёте валидации. Поставить его и в этот отчёт?',
      [{t:'Отмена',fn:function(){setTimeout(function(){admValOpen(id)},0)}},{t:'Поставить',cls:'btn-p',fn:function(){admVsdSet(it,uu);return false}}]);return}
    admVsdSet(it,uu)};
}
function admVsdSet(it,uu){
  api('/api/tsd/admin/val/'+encodeURIComponent(it.id)+'/vsd',{method:'PUT',body:{uuid:uu}}).then(function(j){
    if(j&&j.ok===false){toast(j.error||'Не сохранено',true);return}
    toast(uu==='-'?'ВСД убран из отчёта':uu?'ВСД выбран':'ВСД подобран заново');dlgClose();
    admValLoad(true);
  }).catch(function(e){toast(e.status?e.message:'Нет связи с сервером',true)});
}
/* Отчёт магазина: причина, дата, состав; запрос на отправку */
function admShopOpen(id){
  dlg('Отчёт магазина','<div class="nofind"><span class="spin"></span><b>Загрузка…</b></div>',[{t:'Закрыть'}]);
  api('/api/tsd/admin/shop/'+encodeURIComponent(id),{timeout:20000}).then(function(j){
    var r=j.report||{},cs=j.codes||[],g=cs.reduce(function(a,c){return a+(+c.weightG||0)},0);
    var h='<div class="avd"><div class="avd-n">'+esc(r.shopName||r.login||'Магазин')+'</div>'
      +'<div class="avd-m"><span><b>'+cs.length+'</b> КМ</span>'+(g?'<span><b>'+kg(g)+'</b> кг</span>':'')+'<span>вывод <b>'+dmy(r.actionDate)+'</b></span></div>'
      +'<div class="avd-s">'+esc(r.actionName||r.action||'')+(r.other?' · '+esc(r.other):'')+' · '+hm(r.createdAt)+(r.kpp?' · КПП '+esc(r.kpp):'')+'</div>'
      +(r.sendReq?'<div class="adm-note c-req">Запрошена отправка '+hm(r.sendReq.at)+(r.sendReq.byName?' · '+esc(r.sendReq.byName):'')+'</div>':'')
      /* Коды по одному — дело администратора на ПК (как у отчётов валидации): здесь — итог по товарам */
      +'<div class="fl-t">Товары</div><div class="avd-codes">'+(function(){
        var by={},ord=[],out=0;cs.forEach(function(c){var k=c.gtin||'';if(!by[k]){var cc=cat[k]||cat[String(k).replace(/^0/,'')];by[k]={name:(cc&&cc.name)||c.name||'',gtin:k,n:0,g:0};ord.push(k)}by[k].n++;by[k].g+=+c.weightG||0;if(c.out)out++});
        return ord.map(function(k){var x=by[k];
          return '<div class="avd-c"><span class="avd-cn"><b>'+esc(x.name||('GTIN '+x.gtin))+'</b>'+(x.name?'<span class="mono">GTIN '+esc(x.gtin)+'</span>':'')+'</span>'
            +'<span class="avd-k">'+x.n+' КМ'+(x.g?' · '+kg(x.g).replace('.',',')+' кг':'')+'</span></div>'}).join('')
          +(out?'<div class="adm-note">уже выбыли из оборота: '+out+' КМ</div>':'');
      })()+'</div></div>';
    var btns=[{t:'Закрыть'}];
    if(r.status==='new'){if(r.sendReq)btns.push({t:'Отменить запрос',fn:function(){admRequest('shop',[id],true)}});
      else btns.push({t:'Запросить отправку',cls:'btn-p',fn:function(){admRequest('shop',[id],false)}})}
    dlg('Отчёт магазина',h,btns);
  }).catch(function(e){dlgClose();toast(e.status?e.message:'Нет связи с сервером',true)});
}

/* ── главный экран ── */
var ST={open:'Не завершён',ready:'Ждёт передачи',sent:'Передан',error:'Ошибка передачи'};
/* статус отчёта магазина на сервере: у администратора → отправлен в ГИС МТ → выбыл */
/* В приложении у отчёта два состояния: отправлен на сервер или нет. Что дальше
   (нанесение, ввод в оборот, вывод) — решает администратор в программе на ПК. */
function stLabel(s){return s.status==='sent'?'Отправлен на сервер':'Не отправлен'}
/* Подсветка: зелёный — отправлен на сервер, красный — не отправлен */
function hlOf(s){return s.status==='sent'?'done':'new'}
/* Отметка вида отчёта — у администратора (у него и валидация, и вывод из оборота) */
function kindTag(s){
  if(s.kind==='upd')return '<span class="it-k k-val">Сборка для УПД</span>';
  if(!(feat('val')&&feat('wd')))return '';
  return s.kind==='wd'?'<span class="it-k k-wd"><i class="i i-tag"></i>Вывод из оборота</span>'
    :'<span class="it-k k-val"><i class="i i-scan"></i>Валидация</span>';
}
var STI={open:'i-scan',ready:'i-upload',sent:'i-check',error:'i-alert'};
function isToday(iso){var d=new Date(iso),n=new Date();return d.getFullYear()===n.getFullYear()&&d.getMonth()===n.getMonth()&&d.getDate()===n.getDate()}
function home(){
  show('scrHome');
  var u=boot&&boot.user;
  $('homeUser').textContent=u?(u.name||u.login):'—';
  $('homeDev').textContent=cfg.device?cfg.device:'';
  updUi();
  var fv=feat('val'),fw=feat('wd'),fc=feat('check');
  /* что делаем — плитки по роли */
  $('tiles').className='tiles n'+(tilesFor().length+(fv||fw?1:0));
  $('tiles').innerHTML=tilesFor().map(function(t,i){
    var open=t.k!=='check'&&t.k!=='agg'&&all().filter(function(s){return s.status==='open'&&(s.kind||'val')===t.k&&s.report.length})[0];
    var off=t.k==='check'&&net===false;
    var badge=t.bTxt?'<em class="'+(t.bCls||'')+'">'+esc(t.bTxt)+'</em>':(open?'<em>Продолжить: '+open.report.length+' КМ</em>':'');
    return '<button type="button" class="tile t-'+t.k+(i===0&&t.k!=='val'?' main':'')+(off?' off':'')+'" data-k="'+t.k+'">'
      +'<span class="tile-ic"><i class="i '+t.ic+'"></i></span>'
      +'<span class="tile-t"><b>'+t.t+'</b>'+(off?'<span>нет сети</span>':'')
      +badge+'</span><i class="i i-back tile-go"></i></button>';
  }).join('')+(fv||fw?mineTile():'');
  var sh=boot&&boot.shop,w=$('homeWarn');
  if(fw&&sh&&(!sh.kpp||!sh.fiasId)){w.style.display='';w.innerHTML='<i class="i i-alert"></i><span><b>Нет КПП или ФИАС ID магазина</b>Сервер не примет отчёты о выводе — попросите администратора заполнить их в карточке пользователя.</span>'}
  else if(catAgeH()>=24){w.style.display='';w.innerHTML='<i class="i i-alert"></i><span><b>Каталог не обновлялся '+catAgeTxt()+'</b>Проверки веса и цены могут быть устаревшими — подключитесь к Wi-Fi или обновите каталог в меню.</span>'}
  else w.style.display='none';
  netUi();
  if(cur==='scrHome')viewFrom='';
}
/* Плитка «Мои отчёты» на главном: что требует внимания, иначе — итог за сегодня */
function mineTile(){
  var fv=feat('val'),fw=feat('wd');
  var list=all().filter(function(s){return feat(s.kind||'val')});
  var bad=list.filter(function(s){return s.status==='error'}).length,wait=list.filter(function(s){return s.status==='ready'}).length;
  var td=list.filter(function(s){return isToday(s.date)}),km=0;td.forEach(function(s){km+=s.report.length});
  var em=bad?'<em class="m-bad">Не принято сервером: '+bad+'</em>':wait?'<em class="m-wait">Ждут передачи: '+wait+'</em>'
    :td.length?'<em class="m-ok">Сегодня: '+td.length+' '+plural(td.length,'отчёт','отчёта','отчётов')+' · '+km+' КМ</em>':'';
  return '<button type="button" class="tile t-mine" data-k="mine"><span class="tile-ic"><i class="i i-doc"></i></span>'
    +'<span class="tile-t"><b>Мои отчёты</b><span>'+(list.length?list.length+' на устройстве · передача на сервер':'передача на сервер')+'</span>'+em+'</span><i class="i i-back tile-go"></i></button>';
}
/* «Мои отчёты»: передача на сервер, сегодня, поиск и список отчётов на устройстве */
var viewFrom='';
function mine(){show('scrMine');viewFrom='mine';mineUi()}
function mineUi(){
  var fv=feat('val'),fw=feat('wd');
  var list=all().filter(function(s){return feat(s.kind||'val')});
  $('mineSub').textContent=(cfg.device?cfg.device+' · ':'')+list.length+' '+plural(list.length,'отчёт','отчёта','отчётов')+' на устройстве';
  /* сегодня: отчёты, коды, масса */
  var td=list.filter(function(s){return isToday(s.date)}),km=0,g=0;
  td.forEach(function(s){km+=s.report.length;g+=sessMassG(s)});
  var nd=new Date();
  $('today').innerHTML=list.length?'<div class="today-h">Сегодня<span>'+nd.getDate()+' '+MONG[nd.getMonth()]+', '+WDN[nd.getDay()]+'</span></div>'
    +'<div class="today-g"><div><b>'+td.length+'</b><span>'+plural(td.length,'отчёт','отчёта','отчётов')+'</span></div>'
    +'<div class="ok"><b>'+km+'</b><span>КМ</span></div><div class="kg"><b>'+kg(g).replace('.',',')+'</b><span>кг</span></div></div>':'';
  $('today').style.display=list.length?'':'none';
  /* поиск по отчётам: товар, время, причина; скан кода на главном находит его отчёт */
  $('homeQw').style.display=list.length>4||homeQ?'':'none';
  if($('homeQ').value!==homeQ)$('homeQ').value=homeQ;
  var q=homeQ.trim().toLowerCase();
  if(q)list=list.filter(function(s){
    return (sessName(s)+' '+hm(s.date)+' '+(s.kind==='wd'&&s.action?wdName(s.action):'')+' '+stLabel(s)).toLowerCase().indexOf(q)>=0
      || (s.kind==='upd'&&s.report.some(function(r){return (assemblyProduct(r)+' '+r.gtin).toLowerCase().indexOf(q)>=0}))});
  /* фильтр списка: все / в работе / переданы */
  var nw=list.filter(function(s){return s.status!=='sent'}).length,ns=list.length-nw;
  if(!list.length||!ns||!nw)homeF='all';
  $('homeSeg').style.display=list.length&&ns&&nw?'':'none';
  $('homeSeg').innerHTML=[['all','Все',list.length],['work','В работе',nw],['sent','Переданы',ns]].map(function(f){
    return '<button type="button" data-f="'+f[0]+'"'+(homeF===f[0]?' class="on"':'')+'>'+f[1]+'<em>'+f[2]+'</em></button>'}).join('');
  var shown=list.filter(function(s){return homeF==='all'||(homeF==='sent'?s.status==='sent':s.status!=='sent')});
  var wait=list.filter(function(s){return s.status==='ready'||s.status==='error'}).length;
  var bad=list.filter(function(s){return s.status==='error'});
  var lastSync=load('tsd.lastSync','');
  var sc=$('syncCard'),t,sub,ic;
  if(bad.length){t='Не принято сервером: '+bad.length;sub=bad[0].error||'откройте отчёт, чтобы узнать причину';ic='i-alert';sc.className='sync bad'}
  else if(wait&&net===false){t='Нет сети · ждут: '+wait;sub='повторю сам · подробнее ›';ic='i-cloud-off';sc.className='sync has'}
  else if(wait){t='Ждут передачи: '+wait;sub='передадутся сами · подробнее ›';ic='i-upload';sc.className='sync has'}
  else{t='Все отчёты переданы';sub=net===false?'нет связи с сервером':(lastSync?'последняя передача '+hm(lastSync):'передач ещё не было');ic=net===false?'i-cloud-off':'i-cloud';sc.className='sync'+(net===false?' off':'')}
  sc.querySelector('.sync-ic .i').className='i '+ic;$('syncTitle').textContent=t;$('syncSub').textContent=sub;
  $('btnSync').style.display=wait||net!==false?'':'none';$('btnSync').className='btn btn-s'+(wait?'':' ico');
  /* Без длинной портянки: требующие внимания группы — первые 5, переданные —
     по дням (сегодня раскрыт, прошлые дни свёрнуты), в дне — первые 10;
     дальше — «Показать ещё». */
  var groups=[['open','Не завершены'],['error','Не приняты сервером'],['ready','Ждут передачи']];
  var h='';
  function byDate(a,b){return String(b.date||'').localeCompare(String(a.date||''))}
  function rows(it,key,lim){
    var n=homeMore[key]||lim,out='';
    it.slice(0,n).forEach(function(s){out+=itHtml(s)});
    if(it.length>n){var r=it.length-n;out+='<button type="button" class="more" data-more="'+key+'">Показать ещё '+Math.min(r,20)+(r>20?' из '+r:'')+'<i class="i i-down"></i></button>'}
    return out;
  }
  groups.forEach(function(gr){
    var it=shown.filter(function(s){return s.status===gr[0]}).sort(byDate);if(!it.length)return;
    h+='<div class="grp">'+gr[1]+'<em>'+it.length+'</em></div>'+rows(it,gr[0],5);
  });
  var sent=shown.filter(function(s){return s.status==='sent'}).sort(byDate);
  if(sent.length){
    h+='<div class="grp">Переданы<em>'+sent.length+'</em></div>';
    var days=[],dm={};
    sent.forEach(function(s){var k=dayKey(s.date);if(!dm[k]){dm[k]=[];days.push(k)}dm[k].push(s)});
    var tk=dayKey(new Date().toISOString());
    days.forEach(function(k,i){
      var it=dm[k],open=homeDay[k]!==undefined?homeDay[k]:(k===tk||(i===0&&days.length===1)),km2=0,g2=0;
      it.forEach(function(s){km2+=s.report.length;g2+=sessMassG(s)});
      h+='<button type="button" class="day'+(open?' on':'')+'" data-day="'+k+'"><i class="i i-down"></i><b>'+esc(dayName(k))+'</b>'
        +'<span>'+it.length+' '+plural(it.length,'отчёт','отчёта','отчётов')+' · '+km2+' КМ'+(g2?' · '+kg(g2).replace('.',',')+' кг':'')+'</span></button>';
      if(open)h+='<div class="day-l">'+rows(it,'d'+k,10)+'</div>';
    });
  }
  if(q&&!h)h='<div class="nofind"><i class="i i-search"></i><b>Ничего не найдено</b><span>по запросу «'+esc(homeQ)+'»</span></div>';
  if(!list.length)h='<div class="nofind"><i class="i i-doc"></i><b>Отчётов на устройстве нет</b><span>они появятся после сканирования</span></div>';
  $('homeList').innerHTML=h;
}
var homeF='all',homeDay={},homeMore={},homeQ='';
function catAgeH(){return boot&&boot.at?(Date.now()-new Date(boot.at).getTime())/36e5:0}
function catAgeTxt(){var h=Math.floor(catAgeH());return h<48?h+' '+plural(h,'час','часа','часов'):Math.floor(h/24)+' '+plural(Math.floor(h/24),'день','дня','дней')}
/* код на главном: в каком отчёте на устройстве он лежит */
function findCode(raw){
  var k=key24(normalize(raw)),cis=updCis(raw),hit=null;
  all().some(function(s){return feat(s.kind||'val')&&s.report.some(function(r,i){if(s.kind==='upd'?r.scanned===cis:key24(r.scanned)===k){hit={s:s,i:i};return true}})});
  return hit;
}
function hhmm(iso){var d=new Date(iso);return isNaN(d)?'':pad(d.getHours())+':'+pad(d.getMinutes())}
function dayKey(iso){var d=new Date(iso);return isNaN(d)?'':d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())}
function dayName(k){
  var t=new Date(),y=new Date(Date.now()-864e5);
  if(k===dayKey(t.toISOString()))return 'Сегодня';
  if(k===dayKey(y.toISOString()))return 'Вчера';
  var m=k.match(/(\d{4})-(\d\d)-(\d\d)/),d=new Date(+m[1],+m[2]-1,+m[3]);
  return (+m[3])+' '+MONG[+m[2]-1]+', '+WDN[d.getDay()];
}
function itHtml(s){
  var m=sessMassG(s);
  return '<button class="it st-'+s.status+' hl-'+hlOf(s)+'" data-id="'+s.tsdId+'">'
    +'<div class="it-ic"><i class="i '+STI[s.status]+'"></i></div>'
    +'<div class="it-m"><div class="it-n">'+esc(sessName(s))+'</div>'
    +'<div class="it-s">'+(s.status==='sent'?hhmm(s.date):hm(s.date))+(s.kind==='wd'?(s.action?' · '+esc(wdName(s.action)):''):(s.productionDate?' · произв. '+dmy(s.productionDate):''))+'</div>'
    +'<div class="it-c">'+kindTag(s)+'<span class="it-st">'+stLabel(s)+'</span></div></div>'
    +'<div class="it-v"><b>'+s.report.length+'<small> КМ</small></b>'+(m?'<span>'+kg(m)+' кг</span>':'')+'</div></button>';
}
/* плитки «что делаем» — по функциям роли */
function tilesFor(){
  var t=[];
  if(feat('val'))t.push({k:'val',ic:'i-scan',t:'Валидация',d:'Сканируйте коды товара — отчёт сохранится и без сети'});
  if(feat('upd'))t.push({k:'upd',ic:'i-box',t:'Сборка для УПД'});
  if(feat('agg')){
    var p=aggPending(),op=aggStoreLoad().local.filter(function(b){return b.status==='open'})[0];
    t.push({k:'agg',ic:'i-layers',t:'Агрегация (КИТУ)',bCls:p.length?'m-wait':(op&&op.codes&&op.codes.length?'m-ok':''),
      bTxt:p.length?('Ждут сети: '+p.length):(op&&op.codes&&op.codes.length?('В сборке: '+op.codes.length+' КМ'):'')});
  }
  if(feat('wd'))t.push({k:'wd',ic:'i-tag',t:'Вывод из оборота',d:isAdm()?'Магазин, причина, коды и дата — подпись и отправка на ПК':'Причина, коды и дата — администратор отправит в ГИС МТ'});
  if(feat('check'))t.push({k:'check',ic:'i-search',t:'Проверка КМ',d:'Статус кода в ГИС МТ: в обороте, выбыл, не найден'});
  if(feat('admin'))t.push({k:'admin',ic:'i-chart',t:'Панель',d:'Сводка, отчёты, магазины, товары, остаток КМ'});
  return t;
}
function startNew(kind){
  var open=all().filter(function(s){return s.status==='open'&&(s.kind||'val')===kind})[0];
  if(open&&open.report.length){dlg('Есть незавершённый отчёт','«'+esc(sessName(open))+'» — '+open.report.length+' КМ. Продолжить его или начать новый?',[
    {t:'Новый',fn:function(){setTimeout(function(){startScan(null,kind)},0)}},{t:'Продолжить',cls:'btn-p',fn:function(){setTimeout(function(){startScan(open)},0)}}]);return}
  if(open)delS(open.tsdId);startScan(null,kind);
}
$('tiles').addEventListener('click',function(e){var b=e.target.closest('.tile');if(!b)return;var k=b.getAttribute('data-k');if(k==='check')checkOpen();else if(k==='admin')admOpen();else if(k==='agg')aggOpen();else if(k==='mine')mine();else startNew(k)});
$('homeSeg').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;homeF=b.getAttribute('data-f');mineUi()});
function plural(n,a,b,c){n=Math.abs(n)%100;var k=n%10;return n>10&&n<20?c:k>1&&k<5?b:k===1?a:c}
$('homeList').addEventListener('click',function(e){
  var d=e.target.closest('[data-day]');
  if(d){var k=d.getAttribute('data-day');homeDay[k]=!d.classList.contains('on');mineUi();return}
  var m=e.target.closest('[data-more]');
  if(m){var mk=m.getAttribute('data-more');homeMore[mk]=(homeMore[mk]||(mk.charAt(0)==='d'?10:5))+20;mineUi();return}
  var b=e.target.closest('.it');if(b)view(b.getAttribute('data-id'))});
function netUi(){
  var d=$('homeNet');d.className='pill'+(net===true?' on':net===false?' off':'');
  d.querySelector('.dot').className='dot'+(net===true?' on':net===false?' off':'');
  d.querySelector('em').textContent=net===true?'онлайн':net===false?'без сети':'проверка…';
}

/* ── просмотр отчёта ── */
var viewId='';
function view(id){
  var s=getS(id);if(!s)return home();
  if(s.status==='open'){startScan(s);return}
  viewId=id;show('scrView');
  var m=sessMassG(s);
  $('viewTitle').textContent=sessName(s);$('viewSub').textContent=s.kind==='upd'?'Сборка для УПД':s.report.length&&s.report[0].gtin?'GTIN '+s.report[0].gtin:'';
  function row(k,v,c){return '<div><dt>'+k+'</dt><dd'+(c?' class="'+c+'"':'')+'>'+v+'</dd></div>'}
  var wd=s.kind==='wd';
  var HS={sent:['Отправлен на сервер',(s.sentAt?hm(s.sentAt)+' · ':'')+(s.kind==='upd'?'отчёт доступен администратору в разделе «Сборка для УПД»':wd?'в ГИС МТ отправит администратор':'отчёт есть в «Отчётах валидации»')],
    ready:['Не отправлен',net===false?'нет сети — отправится на сервер, когда появится Wi-Fi':'отправится на сервер автоматически'],
    error:['Не отправлен — сервер не принял',s.error||'попробуйте отправить ещё раз']};
  var hs=HS[s.status]||['',''];
  var sum=0;(s.report||[]).forEach(function(r){sum+=+r.costKop||0});
  $('viewBody').innerHTML='<div class="vh st-'+s.status+'"><div class="vh-ic"><i class="i '+STI[s.status]+'"></i></div><div><b>'+hs[0]+'</b><span>'+esc(hs[1])+'</span></div></div>'
    +'<div class="sum"><div class="met ok"><b>'+s.report.length+'</b><span>КМ</span></div>'
    +(s.kind==='upd'?'<div class="met kg"><b>'+sessGtins(s)+'</b><span>позиций</span></div>'
      :'<div class="met kg"><b>'+(m?kg(m):'—')+'</b><span>кг</span></div>')+'</div>'
    +'<dl class="kv">'+(wd?row('Причина',esc(wdName(s.action))+(s.other?'<br><small>'+esc(s.other)+'</small>':''))+row('Дата вывода',dmy(s.actionDate)||'—')+(sum?row('Сумма',rub(sum)):'')
      :s.kind==='upd'?'':row('Дата производства',dmy(s.productionDate)||'—'))+row('Создан',hm(s.date))
    +(s.sentAt?row('Передан',hm(s.sentAt)):'')
    +(s.prior?row('Коды уже отправлялись',esc(s.prior),'warn'):s.inOther?row('Уже есть в других отчётах',s.inOther+' КМ','warn'):'')
+'</dl>'
    +'<div class="codes-h"><span>Коды</span><em>'+(s.report.length>200?'последние 200 из '+s.report.length:s.report.length+' шт')+'</em></div>'
    +s.report.slice(-200).reverse().map(function(r,i){return '<div class="cd"><span class="cd-n">'+(s.report.length-i)+'</span><span class="cd-c">'+scanRowLabel(r,s.kind)+'</span>'
      +(s.kind==='upd'?'':'<span class="cd-w">'+rowW(r)+'</span>')+'</div>'}).join('');
  var f=$('viewFt');f.innerHTML='';
  function btn(t,cls,fn,ic){var b=document.createElement('button');b.className='btn '+cls;b.innerHTML=(ic?'<i class="i '+ic+'"></i>':'')+(t?'<span>'+esc(t)+'</span>':'');if(!t)b.setAttribute('aria-label','Удалить');b.onclick=fn;f.appendChild(b)}
  if(s.status==='error'&&s.dups&&s.dups.length){
    var d24={};s.dups.forEach(function(c){d24[key24(c)]=1});
    btn('Убрать повторы ('+s.dups.length+')','btn-p',function(){s.report=s.report.filter(function(r){return !d24[key24(r.scanned)]});s.dups=[];s.error='';
      if(!s.report.length){delS(id);toast('Все коды уже были в других отчётах — отчёт удалён');home();return}
      s.status='ready';putS(s);toast('Повторы убраны — отчёт передаётся');sync(true);view(id)},'i-trash');
    btn('Дополнить','btn-g',function(){s.status='open';s.error='';putS(s);startScan(s)});
  }else if(s.status!=='sent'){
    btn('','btn-d btn-ico',function(){dlg('Удалить отчёт с устройства?','Отчёт ещё не передан на сервер — коды пропадут.',[{t:'Отмена'},{t:'Удалить',cls:'btn-d',fn:function(){delS(id);home()}}])},'i-trash');
    btn('Дополнить','btn-g',function(){s.status='open';s.error='';putS(s);startScan(s)});
    btn('Передать','btn-p',function(){sync(false)},'i-sync');
  }else btn('Удалить с устройства','btn-g',function(){delS(id);home()},'i-trash');
}

/* ── связь с сервером ── */
function api(path,opt){
  opt=opt||{};
  var ctl=window.AbortController?new AbortController():null;
  var t=setTimeout(function(){if(ctl)ctl.abort()},opt.timeout||20000);
  var h={'X-TSD-Key':cfg.key||''};if(opt.body)h['Content-Type']='application/json';
  /* о себе — для списка устройств в программе (имя — в URL-кодировке: заголовок только ASCII) */
  var ss=all(),pend=ss.filter(function(x){return x.status==='ready'||x.status==='error'}).length,
    opn=ss.filter(function(x){return x.status==='open'&&x.report.length}).length;
  h['X-TSD-Id']=cfg.devId||'';h['X-TSD-Device']=encodeURIComponent(cfg.device||'');h['X-TSD-Ver']=appVer();
  h['X-TSD-Model']=encodeURIComponent(devModel());h['X-TSD-Pending']=String(pend);h['X-TSD-Open']=String(opn);
  return fetch(srv()+path,{method:opt.method||'GET',headers:h,body:opt.body?JSON.stringify(opt.body):undefined,signal:ctl?ctl.signal:undefined,cache:'no-store'})
    .then(function(r){clearTimeout(t);return r.json().catch(function(){return{}}).then(function(j){
      if(!r.ok){var e=new Error(j.detail||j.error||('ошибка сервера '+r.status));e.status=r.status;throw e}
      return j})})
    .catch(function(e){clearTimeout(t);if(!e.status){net=false;netUi()}throw e});
}
function setBoot(j){
  var prev=boot||{};
  var keepCat=j.catalogUnchanged&&Array.isArray(prev.catalog)&&prev.catalog.length>0;
  boot={
    user:j.user,features:j.features||['val'],shop:j.shop||null,shops:j.shops||[],
    aggPrint:j.aggPrint!==undefined?j.aggPrint:(prev.aggPrint||null),
    rules:j.rules!==undefined?j.rules:(keepCat?prev.rules||null:null),
    catalog:keepCat?prev.catalog:(j.catalog||[]),
    catHash:j.catHash||prev.catHash||'',
    at:new Date().toISOString(),apk:j.apkVersion||''
  };
  /* имя устройства, заданное администратором в программе */
  if(j.deviceName&&j.deviceName!==cfg.device){cfg.device=j.deviceName;save('tsd.cfg',cfg);var hd=$('homeDev');if(hd)hd.textContent=cfg.device}
  save('tsd.boot',boot);if(!keepCat)catIdx();updUi();
}

/* ── обновление приложения ──
 * Сервер сообщает актуальную версию (bootstrap → apkVersion). Если она новее
 * установленной — на главном экране карточка «Обновить»: APK качает системный
 * загрузчик Android (SglTsd.update), по окончании открывается установка. */
function appVer(){try{return A&&A.version?String(A.version()):VER}catch(e){return VER}}
function devModel(){
  try{if(A&&A.model)return String(A.model())}catch(e){}
  var m=navigator.userAgent.match(/Android ([\d.]+);\s*([^;)]+)/);return m?(m[2].replace(/\s*Build\/.*$/,'')+' · Android '+m[1]):'браузер';
}
function verCmp(a,b){a=String(a||'').split('.');b=String(b||'').split('.');
  for(var i=0;i<Math.max(a.length,b.length);i++){var x=+a[i]||0,y=+b[i]||0;if(x!==y)return x>y?1:-1}return 0}
var UPD={st:'',pct:0};
function updAvail(){return !!(boot&&boot.apk&&verCmp(boot.apk,appVer())>0)}
function updCan(){return !!(A&&typeof A.update==='function')}
function updStart(){
  if(!updCan()||UPD.st==='run')return;
  UPD={st:'run',pct:0};updUi();
  try{A.update(srv()+'/tsd/sglmark-tsd.apk?v='+encodeURIComponent(boot&&boot.apk||''))}catch(e){UPD={st:'fail',pct:0};updUi()}
}
window.tsdUpd=function(st,pct){
  UPD={st:st,pct:+pct||0};updUi();
  if(st==='fail'){play(SND.err);toast('Не удалось скачать обновление — проверьте Wi-Fi',true)}
  else if(st==='install')play(SND.ok);
};
function updUi(){
  var el=$('homeUpd');if(!el)return;
  if(!updCan()||(!updAvail()&&UPD.st!=='install')){el.style.display='none';return}
  var nv=esc(boot&&boot.apk||''),t,sub,btn='',bar='';
  if(UPD.st==='run'){t='Загрузка обновления…';sub='Версия '+nv+' · '+UPD.pct+'%';bar='<i class="upd-bar"><i style="width:'+UPD.pct+'%"></i></i>'}
  else if(UPD.st==='install'){t='Установите обновление';sub='Нажмите «Установить» в окне Android';btn='<button type="button" class="btn btn-p" data-u="inst"><span>Установить</span></button>'}
  else if(UPD.st==='browser'){t='Скачайте обновление';sub='Открыт браузер: скачайте файл и установите';btn='<button type="button" class="btn btn-g" data-u="go"><span>Ещё раз</span></button>'}
  else if(UPD.st==='fail'){t='Обновление не скачалось';sub='Проверьте Wi-Fi и повторите';btn='<button type="button" class="btn btn-p" data-u="go"><span>Повторить</span></button>'}
  else{t='Доступна версия '+nv;sub='Установлена '+esc(appVer());btn='<button type="button" class="btn btn-p" data-u="go"><i class="i i-dl"></i><span>Обновить</span></button>'}
  el.className='upd'+(UPD.st?' u-'+UPD.st:'');el.style.display='';
  el.innerHTML='<div class="upd-ic"><i class="i i-dl"></i></div><div class="upd-t"><b>'+t+'</b><span>'+sub+'</span>'+bar+'</div>'+btn;
}
function _bootUrl(){
  var h=(boot&&boot.catHash&&Array.isArray(boot.catalog)&&boot.catalog.length)?boot.catHash:'';
  return '/api/tsd/bootstrap'+(h?'?catHash='+encodeURIComponent(h):'');
}
function bootstrap(){
  return api(_bootUrl()).then(function(j){setBoot(j);net=true;netUi();return j});
}
var syncing=false;
function wdBody(s){return {tsdId:s.tsdId,action:s.action,other:s.other||'',actionDate:s.actionDate,shop:s.shop||'',
  codes:s.report.map(function(r){return {code:r.scanned,name:r.name||(cat[r.gtin]&&cat[r.gtin].name)||'',weightG:+r.weight||0,costKop:+r.costKop||0}})}}
/* Отчёты валидации → /sync, отчёты магазина → /shop-sync; затем статусы
   отчётов магазина с сервера (у администратора / отправлен / выбыл). */
function sync(quiet){
  if(syncing)return Promise.resolve();
  flushS();
  /* Отклонённые сервером (ошибка в самом отчёте) в автоповторе — не чаще раза в 5 минут;
     кнопкой «Передать» — сразу все. */
  var now0=Date.now();
  var list=all().filter(function(s){return s.status==='ready'||(s.status==='error'&&(!quiet||!s.tryAt||now0-s.tryAt>=3e5))});
  Q.last=now0;
  var lv=list.filter(function(s){return (s.kind||'val')==='val'}),lw=list.filter(function(s){return s.kind==='wd'});
  var needCat=!boot||!boot.at||(Date.now()-new Date(boot.at).getTime()>3600e3);
  var hasAgg=aggPending().length>0;
  if(!list.length&&!hasAgg&&!needCat){if(!quiet)refreshNet().then(function(){toast(net?'Все отчёты уже переданы':'Нет связи с сервером',!net)});return Promise.resolve()}
  syncing=true;spin($('btnSync'),true);
  var ok=0,bad=0,other=0,firstErr='',pri='';
  function apply(j){
    net=true;
    (j.results||[]).forEach(function(r){
      var s=getS(r.tsdId);if(!s)return;
      if(r.ok){s.status='sent';s.sentAt=s.sentAt||new Date().toISOString();s.serverId=r.id;s.error='';if(r.status)s.srvStatus=r.status;s.inOther=r.inOther||0;s.prior=r.prior||'';other+=r.inOther||0;if(r.prior)pri=pri||r.prior;ok++}
      else{s.status='error';s.error=r.error||'не принят';s.dups=r.dups||[];s.tryAt=Date.now();bad++;firstErr=firstErr||s.error}
      putS(s);
    });
  }
  var p=needCat?bootstrap().catch(function(){}):Promise.resolve();
  return p.then(function(){
    if(lv.length)return api('/api/tsd/sync',{method:'POST',body:{device:cfg.device||'',sessions:lv},timeout:60000}).then(apply);
  }).then(function(){
    if(lw.length)return api('/api/tsd/shop-sync',{method:'POST',body:{device:cfg.device||'',reports:lw.map(wdBody)},timeout:60000}).then(apply);
  }).then(function(){
    return list.filter(function(s){return s.kind==='upd'}).reduce(function(previous,s){
      return previous.then(function(){
        var body={tsdId:s.tsdId,device:cfg.device||'',codes:s.report.map(function(r){return r.scanned})};
        return api('/api/tsd/upd-sync',{method:'POST',body:body,timeout:60000})
          .then(function(result){apply({results:[result]})},function(e){
            if(e.status!==409&&e.status!==422)throw e;
            apply({results:[{tsdId:s.tsdId,ok:false,error:e.message}]});
          });
      });
    },Promise.resolve());
  }).then(function(){
    if(aggPending().length)return aggSync(quiet);
  }).then(function(){
    if(list.length)save('tsd.lastSync',new Date().toISOString());
    Q.wait=Q_MIN;
    if(ok||bad)toast(ok?('Передано отчётов: '+ok+(bad?', не принято: '+bad+' — '+firstErr:'')+(pri?' · '+pri:other?' · '+other+' КМ уже были в других отчётах':'')):('Сервер не принял: '+firstErr),!!bad||!!other||!!pri);
  }).catch(function(e){
    if(e.status===401||e.status===403){toast(e.message,true)}
    else{Q.wait=Math.min(Q.wait*2,Q_MAX);if(!quiet)toast('Нет связи с сервером — отчёты передадутся сами, как появится сеть',true)}
  }).then(function(){syncing=false;spin($('btnSync'),false);purge();qUi();if(cur==='scrHome')home();if(cur==='scrMine')mineUi();if(cur==='scrView'&&viewId)view(viewId);
    if($('dlg').classList.contains('on')&&$('dlgX').querySelector('.qlist'))queueOpen()});
}
/* Статусы отчётов магазина: у администратора → отправлен в ГИС МТ → выбыл */
function refreshNet(){
  if(!cfg.key||!srv())return Promise.resolve();
  return api(_bootUrl(),{timeout:8000}).then(function(j){
    setBoot(j);
    net=true;netUi();
  }).then(function(){if(cur==='scrHome')home();if(cur==='scrMine')mineUi()}).catch(function(){netUi()});
}
/* Переданные отчёты храним сутки после подтверждения сервера, потом удаляем —
   память ТСД (localStorage) ограничена. */
function purge(){var edge=Date.now()-864e5;all().forEach(function(s){if(s.status==='sent'&&new Date(s.sentAt||s.date).getTime()<edge)delS(s.tsdId)})}
/* Очередь передачи: есть что передать — попытка каждые 15 с, без связи
   интервал растёт до 2 минут; появилась сеть — сразу. Нечего передавать —
   на главном раз в минуту проверяем связь. */
var Q_MIN=15000,Q_MAX=120000,Q={last:0,wait:Q_MIN,ping:0};
function qPending(){return all().filter(function(s){return s.status==='ready'||s.status==='error'})}
setInterval(function(){
  var now=Date.now();
  if(qPending().some(function(s){return s.status==='ready'||!s.tryAt||now-s.tryAt>=3e5})||aggPending().length){if(now-Q.last>=Q.wait)sync(true)}
  else if((cur==='scrHome'||cur==='scrMine')&&now-Q.ping>=60000){Q.ping=now;refreshNet()}
  qUi();
},5000);
window.addEventListener('online',function(){Q.wait=Q_MIN;sync(true)});
/* Значок очереди в шапке сканирования: сколько отчётов ждут передачи */
function qUi(){
  var el=$('scanQ');if(!el)return;
  var p=qPending(),bad=p.filter(function(s){return s.status==='error'}).length;
  el.style.display=p.length?'':'none';
  el.className='qchip'+(bad?' bad':net===false?' off':'');
  el.querySelector('b').textContent=p.length;
}
function qNext(){var ms=Math.max(0,Q.wait-(Date.now()-Q.last));return ms<1500?'сейчас':'через '+Math.ceil(ms/1000)+' с'}
/* Окно «Передача отчётов»: что ждёт, что не принято и почему, когда следующая попытка */
function queueOpen(){
  var p=qPending().sort(function(a,b){return String(b.date||'').localeCompare(String(a.date||''))});
  var last=load('tsd.lastSync','');
  var head='<div class="qhead'+(net===false?' off':'')+'"><i class="i '+(net===false?'i-cloud-off':'i-cloud')+'"></i><span><b>'
    +(net===false?'Нет связи с сервером':net===true?'Сервер на связи':'Проверка связи…')+'</b>'
    +(p.length?'Следующая попытка — '+qNext()+(net===false?' · повторяю сам, пока не появится сеть':''):'Передавать нечего')
    +(last?'<br>Последняя передача: '+hm(last):'')+'</span></div>';
  var rows=p.map(function(s){var m=sessMassG(s);
    return '<button type="button" class="qit '+(s.status==='error'?'bad':'')+'" data-id="'+s.tsdId+'"><i class="i '+STI[s.status]+'"></i>'
      +'<span class="qit-m"><b>'+esc(sessName(s))+'</b><span>'+hm(s.date)+' · '+s.report.length+' КМ'+(m?' · '+kg(m)+' кг':'')+'</span>'
      +(s.status==='error'?'<em>Не принят: '+esc(s.error||'причина не указана')+(s.tryAt?' · повтор через '+Math.max(1,Math.ceil((3e5-(Date.now()-s.tryAt))/6e4))+' мин':'')+'</em>':'<em class="w">Ждёт передачи</em>')
      +'</span></button>'}).join('');
  dlg('Передача отчётов',head+'<div class="qlist">'+(rows||'<div class="qempty"><i class="i i-check"></i>Все отчёты переданы</div>')+'</div>',
    [{t:'Закрыть'},{t:'Передать сейчас',cls:'btn-p',fn:function(){sync(false);return false}}]);
  $('dlgX').querySelector('.qlist').onclick=function(e){var b=e.target.closest('.qit');if(!b)return;dlgClose();view(b.getAttribute('data-id'))};
}
$('syncCard').addEventListener('click',function(e){if(e.target.closest('#btnSync'))return;queueOpen()});
$('scanQ').addEventListener('click',function(e){e.stopPropagation();var p=qPending();
  toast(p.length+' '+plural(p.length,'отчёт ждёт','отчёта ждут','отчётов ждут')+' передачи — '+(net===false?'нет сети, передадутся сами':'передаются автоматически'),p.some(function(x){return x.status==='error'}))});

/* ── проверка КМ (онлайн): статус кода в ГИС МТ — как «Проверка КМ» в программе ── */
var CK=[];
var LIFE={EMITTED:['Эмитирован','wait'],APPLIED:['Нанесён','wait'],INTRODUCED:['В обороте','ok'],RETIRED:['Выбыл','out'],WRITTEN_OFF:['Списан','bad']};
var TONE_SIG={ok:'ok',out:'miss',wait:'dup',bad:'err',info:'info'};
var TONE_IC={ok:'i-check',out:'i-undo',wait:'i-clock',bad:'i-x',info:'i-search'};
function ckErr(x){var k=(x&&x.kind)||'';return k==='format'?'Не DataMatrix':k==='offline'?'Нет связи с «Честным ЗНАКом»':k==='refused'?'«Честный ЗНАК» отклонил запрос':'Нет ответа ГИС МТ'}
function ckSum(x,gtin){
  if(!x||!x.ok)return {tone:'bad',label:x&&x.net?'Нет связи с сервером':ckErr(x),name:'',err:(x&&x.error)||''};
  if(!x.found)return {tone:'bad',label:'Не найден',name:'',err:'Код не выпускался или считан не полностью'};
  var g=x.gis||{},life=null;
  if(g.ok&&g.found&&!g.closed)life={ru:g.statusRu||'—',tone:g.tone||'info',sub:g.withdrawReasonRu||''};
  else if(LIFE[x.lifeStatus])life={ru:LIFE[x.lifeStatus][0],tone:LIFE[x.lifeStatus][1],sub:''};
  return {tone:life?life.tone:(x.tone||'info'),label:life?life.ru:(x.statusRu||'—'),name:x.productName||('GTIN '+(x.gtin||gtin)),
    sub:life&&life.sub,cz:x.statusRu,owner:g.ownerName,ownerInn:g.ownerInn,producer:x.producer||g.producerName,producerInn:x.producerInn||g.producerInn,
    exp:x.expireDate||g.expirationDate,prod:g.producedDate,applied:g.applicationDate||x.applicationDate,introduced:g.introducedDate,emitted:g.emissionDate,
    gisEx:g.statusExRu,blocked:!!(x.blocked||g.markWithdraw)};
}
function checkOpen(){
  if(!boot){toast('Сначала подключитесь к серверу',true);return}
  show('scrCheck');banner('','Готов к проверке',net===false?'Нет связи с сервером':'','i-search');ckUi();
}
function checkKm(raw){
  var code=normalize(raw),flat=code.replace(/\x1d/g,'');
  if(/[А-Яа-яЁё]/.test(code)){signal('err','Сканер в русской раскладке — код повреждён');return}
  var m=flat.match(/^01(\d{14})(?:3103\d{6})?21/);
  if(!m){signal('err','Не код маркировки DataMatrix');return}
  var k=key24(code),dup=CK.filter(function(h){return h.k===k})[0];
  if(dup){signal('dup','Этот код уже проверен — '+esc(dup.sum?dup.sum.label:'проверка…'));ckUi(dup.id);return}
  var h={id:Date.now()+Math.random(),k:k,code:code,gtin:m[1],at:new Date(),sum:null,open:false};
  CK.unshift(h);ckUi();
  banner('info','ЗАПРОС В ГИС МТ…',esc(short(code)),'i-sync');
  api('/api/tsd/check',{method:'POST',body:{code:code},timeout:25000}).then(function(x){return x},function(e){return {ok:false,net:!e.status,error:e.message}})
    .then(function(x){
      h.sum=ckSum(x,h.gtin);ckUi(h.id);
      if(CK[0]===h&&cur==='scrCheck'){var sm=h.sum,t=TONE_SIG[sm.tone]||'info';
        banner(t,sm.label.toUpperCase(),esc(sm.name||sm.err||''),TONE_IC[sm.tone]);
        var sc=$('scrCheck');sc.className=sc.className.replace(/\s*fx(-\w+)?/g,'');void sc.offsetWidth;sc.className+=' fx fx-'+t;
        play(SND[t]);buzz(BUZZ[t]);}
    });
}
/* Код по группам — 01 GTIN · 21 серийный · 93 крипто-хвост · 3103 вес: читается
   и переносится целиком, без многоточий */
/* Части кода: [{ai, name, v, txt}] — 01 GTIN · 21 серийный · 93/91/92 крипто-хвост · 3103 вес.
   gs — перед частью в коде стоит разделитель GS. */
function kmParts(code){
  var parts=String(code||'').split('\x1d'),out=[],p0=parts[0],m=p0.match(/^01(\d{14})((?:3103\d{6})?)21(.*)$/);
  var W=function(v,gs){var g=+v;out.push({ai:'3103',name:'Вес нетто',v:v,txt:g?kg(g).replace('.',',')+' кг':'',gs:gs})};
  if(m){out.push({ai:'01',name:'GTIN — код товара',v:m[1]});if(m[2])W(m[2].slice(4));out.push({ai:'21',name:'Серийный номер',v:m[3]})}
  else out.push({ai:'',name:'Код',v:p0});
  parts.slice(1).forEach(function(p){var mm=p.match(/^(93|91|92|3103)(.*)$/);
    if(!mm){out.push({ai:'',name:'',v:p,gs:true});return}
    if(mm[1]==='3103')W(mm[2],true);
    else out.push({ai:mm[1],name:mm[1]==='93'?'Код проверки':mm[1]==='91'?'Ключ проверки':'Электронная подпись',v:mm[2],gs:true});
  });
  return out;
}
function kmWeightG(code){var w=kmParts(code).filter(function(x){return x.ai==='3103'})[0];return w?+w.v:0}
/* Код в одну строку: группы с номерами AI и разделители GS */
function codeHtml(code){
  return kmParts(code).map(function(x){
    return (x.gs?'<i class="gs">GS</i>':'')+'<span class="ai">'+(x.ai?'<i>'+x.ai+'</i>':'')+esc(x.v)+'</span>'}).join('');
}
/* Структура кода — по строке на часть: AI, что это, значение */
function codeStruct(code){
  return '<div class="ks">'+kmParts(code).map(function(x){
    return (x.gs?'<div class="ks-gs"><i class="gs">GS</i><span>разделитель групп</span></div>':'')
      +'<div class="ks-r"><span class="ks-ai">'+(x.ai||'—')+'</span><span class="ks-n">'+esc(x.name||'')+'</span>'
      +'<span class="ks-v">'+esc(x.v)+(x.txt?'<b>'+esc(x.txt)+'</b>':'')+'</span></div>'}).join('')+'</div>';
}
function ckUi(hl){
  var ok=0,out=0,bad=0;CK.forEach(function(h){if(!h.sum)return;if(h.sum.tone==='ok')ok++;else if(h.sum.tone==='out')out++;else bad++});
  fit($('cOk'),ok);fit($('cOut'),out);fit($('cBad'),bad);$('cBad').parentNode.className='met bad'+(bad?' has':'');
  $('chkCnt').textContent=CK.length?CK.length+' шт':'';
  $('chkList').innerHTML=CK.map(function(h){
    var sm=h.sum,tone=sm?sm.tone:'load',t=pad(h.at.getHours())+':'+pad(h.at.getMinutes())+':'+pad(h.at.getSeconds());
    var D=function(v){return v?dmy(String(v).slice(0,10)):''},c=cat[h.gtin]||cat[String(h.gtin).replace(/^0/,'')]||null;
    /* вес: из кода (3103), у штучного — вес штуки из карточки товара */
    var wg=kmWeightG(h.code),unitG=c?+c.unitG||0:0,wTxt=wg?kg(wg).replace('.',',')+' кг':unitG?kg(unitG).replace('.',',')+' кг':'1 шт';
    var name=sm?(sm.name&&sm.name.indexOf('GTIN ')!==0?sm.name:(c&&c.name)||sm.name||'Код не найден в ГИС МТ'):((c&&c.name)||'Запрос в ГИС МТ…');
    /* развёрнуто — все сведения, и пустые: видно, чего ГИС МТ не прислал */
    var rows=[['Статус в ГИС МТ',sm?(sm.label+(sm.gisEx&&sm.gisEx!==sm.label?' · '+sm.gisEx:'')):''],['Статус «Честного ЗНАКа»',sm&&sm.cz],
      ['Заблокирован',sm&&sm.blocked?'да':''],['Причина выбытия',sm&&sm.sub],
      ['Товар',name],['GTIN',h.gtin],['Вес',wg?kg(wg).replace('.',',')+' кг (в коде)':unitG?kg(unitG).replace('.',',')+' кг — штучный, по карточке':'штучный, вес в карточке не указан'],
      ['Дата производства',sm&&D(sm.prod)],['Годен до',sm&&D(sm.exp)],['Нанесён',sm&&D(sm.applied)],['Введён в оборот',sm&&D(sm.introduced)],['Эмитирован',sm&&D(sm.emitted)],
      ['Производитель',sm&&sm.producer?sm.producer+(sm.producerInn?' · ИНН '+sm.producerInn:''):''],
      ['Владелец',sm&&sm.owner?sm.owner+(sm.ownerInn?' · ИНН '+sm.ownerInn:''):''],['Проверено',t]];
    if(sm&&sm.err)rows.push(['Что случилось',sm.err]);
    return '<button type="button" class="ck ck1 t-'+tone+(h.id===hl?' new':'')+(h.open?' open':'')+'" data-id="'+h.id+'">'
      /* свёрнуто — одна строка: значок, товар, статус, вес */
      +'<div class="ck-line"><span class="ck-ic">'+(sm?'<i class="i '+(TONE_IC[tone]||'i-search')+'"></i>':'<i class="spin"></i>')+'</span>'
        +'<b class="ck-nm">'+esc(name)+'</b>'
        +'<span class="ck-tags"><span class="ck-st">'+esc(sm?sm.label:'проверка')+'</span>'
        +'<span class="ck-wt'+(wg||unitG?'':' u')+'">'+esc(wTxt)+'</span></span>'
        +'<i class="i i-down ck-chev"></i></div>'
      +(h.open?'<div class="ck-sec">Код</div><div class="ck-code">'+codeHtml(h.code)+'</div>'
        +'<div class="ck-sec">Структура кода</div>'+codeStruct(h.code)
        +'<div class="ck-sec">Сведения</div><dl class="ck-d">'+rows.map(function(r){return '<div'+(r[1]?'':' class="no"')+'><dt>'+r[0]+'</dt><dd>'+esc(r[1]||'—')+'</dd></div>'}).join('')+'</dl>':'')
      +'</button>';
  }).join('')||'<div class="empty"><i class="i i-search"></i><b>Кодов пока нет</b></div>';
  if(hl&&$('scrCheck').scrollTop>0)$('scrCheck').scrollTop=0;
}
$('chkList').addEventListener('click',function(e){var b=e.target.closest('.ck');if(!b)return;var h=CK.filter(function(x){return String(x.id)===b.getAttribute('data-id')})[0];if(h&&h.sum){h.open=!h.open;ckUi()}});

/* ── камера телефона ──
 * Обычный телефон без встроенного сканера: видео с камеры (getUserMedia; в
 * приложении разрешение даёт MainActivity) → кадр → ZXing (zxing.min.js,
 * грузится при первом включении) → тот же tsdScan(), что и у сканера Urovo.
 * DataMatrix — на экранах сканирования и проверки, QR — на экране подключения.
 * Код, пока он в кадре, второй раз не передаётся. В браузере камера работает
 * только по https (или в приложении SglMark). */
var CAM={on:false,stream:null,timer:0,seen:{},fmt:'dm',reader:null,hints:null,cv:null,n:0,resume:false,zoom:null};
/* Встроенный сканер (ТСД): камеру не предлагаем вовсе. Признак — приложение
   (служба сканера, производитель ТСД) или уже пришедший скан со сканера. */
function hasScanner(){return !!(cfg.scanSeen||(A&&A.hasScanner&&A.hasScanner()))}
function scannerSeen(){if(cfg.scanSeen)return;cfg.scanSeen=true;save('tsd.cfg',cfg);camClose();camUi()}
function camUi(){document.body.classList.toggle('has-scanner',hasScanner())}
function camAuto(){return !!A&&!hasScanner()}
/* Рамка захвата — доля меньшей стороны окна камеры; зум — если камера умеет.
   Сохраняются на устройстве: у разных телефонов разная камера и фокус. */
function camFr(){var f=+cfg.camFrame;return f>=.3&&f<=.95?f:.7}
/* Распознавание: zxing-cpp (WebAssembly, zxw.js + zxw-bin.js) — заметно лучше
   читает мелкие и нечёткие коды; нет WebAssembly — запасной ZXing на JS. */
function camScript(src){return new Promise(function(ok,bad){var s=document.createElement('script');s.src=src;s.onload=ok;s.onerror=function(){bad(new Error('модуль камеры не загрузился'))};document.head.appendChild(s)})}
var camEngine=null;
function camLib(){
  if(camEngine)return camEngine;
  var wasm=window.WebAssembly?camScript('zxw-bin.js').then(function(){return camScript('zxw.js')}).then(function(){
    var s=atob(window.ZXW_BIN),u=new Uint8Array(s.length);for(var i=0;i<s.length;i++)u[i]=s.charCodeAt(i);window.ZXW_BIN=null;
    return ZXingWASM.prepareZXingModule({overrides:{wasmBinary:u.buffer},fireImmediately:true});
  }).then(function(){return 'wasm'}):Promise.reject(new Error('нет WebAssembly'));
  camEngine=wasm.catch(function(){return camScript('zxing.min.js').then(function(){return 'js'})});
  camEngine.catch(function(){camEngine=null});
  return camEngine;
}
function camSlot(){
  var sc=$(cur);if(!sc)return null;
  /* телефон в портрете: экран листается целиком, камера — сразу под шапкой
     и стоит на месте (sticky, tsd.css), листается всё остальное */
  if((cur==='scrScan'||cur==='scrCheck'||cur==='scrAgg')&&matchMedia('(max-width:599px)').matches){
    var hd=sc.querySelector('.hd');sc.style.setProperty('--hdh',hd.offsetHeight+'px');return [sc,hd.nextSibling]}
  if(cur==='scrScan')return [sc.querySelector('.scan-top'),$('scanLast')];
  if(cur==='scrCheck')return [sc.querySelector('.scan-top'),$('chkLast')];
  if(cur==='scrAgg')return [$('aggScanTop'),$('aggLast')];
  if(cur==='scrSetup'){var st=sc.querySelector('.steps');return [st.parentNode,st.nextSibling]}
  return null;
}
function camFrame(){
  var b=$('cam'),f=b.querySelector('.cam-frame'),d=Math.round(Math.min(b.clientHeight,b.clientWidth)*camFr());
  f.style.width=f.style.height=d+'px';$('camFv').textContent=Math.round(camFr()*100)+'%';
}
function camZoomUi(){
  var z=CAM.zoom;$('camZoomG').style.display=z?'':'none';
  if(z)$('camZv').textContent=(Math.round(z.v*10)/10)+'×';
}
function camZoomSet(v){
  var z=CAM.zoom,tr=CAM.stream&&CAM.stream.getVideoTracks()[0];if(!z||!tr)return;
  z.v=Math.max(z.min,Math.min(z.max,v));tr.applyConstraints({advanced:[{zoom:z.v}]}).catch(function(){});
  cfg.camZoom=z.v;save('tsd.cfg',cfg);camZoomUi();
}
$('camCtl').addEventListener('click',function(e){
  e.stopPropagation();var b=e.target.closest('button');if(!b)return;var c=b.getAttribute('data-c');
  if(c==='f-'||c==='f+'){cfg.camFrame=Math.round(Math.max(.3,Math.min(.95,camFr()+(c==='f+'?.05:-.05)))*100)/100;save('tsd.cfg',cfg);camFrame()}
  else if(CAM.zoom){var z=CAM.zoom,st=Math.max(z.step||0,(z.max-z.min)/12);camZoomSet(z.v+(c==='z+'?st:-st))}
});
/* касание кадра — фокус на код (если камера умеет фокусироваться по запросу) */
$('camVideo').addEventListener('click',function(){
  var tr=CAM.stream&&CAM.stream.getVideoTracks()[0],caps=tr&&tr.getCapabilities?tr.getCapabilities():{};
  if(!tr||!caps.focusMode)return;
  if(caps.focusMode.indexOf('single-shot')>=0)tr.applyConstraints({advanced:[{focusMode:'single-shot'}]}).then(function(){
    setTimeout(function(){if(caps.focusMode.indexOf('continuous')>=0)tr.applyConstraints({advanced:[{focusMode:'continuous'}]}).catch(function(){})},1200)}).catch(function(){});
});
window.addEventListener('resize',function(){if(CAM.on)camFrame()});
function camMsg(t){var m=$('camMsg');m.textContent=t||'';m.style.display=t?'':'none'}
function camOpen(){
  var sl=camSlot();if(!sl)return;
  if(hasScanner()){camUi();return}
  if(!(navigator.mediaDevices&&navigator.mediaDevices.getUserMedia)){
    toast(A?'Камера недоступна на этом устройстве':'Камера работает в приложении SglMark или на сайте по https',true);return}
  if(CAM.on)return;
  var box=$('cam');sl[0].insertBefore(box,sl[1]);box.style.display='';$(cur).classList.add('cam-on');
  if(sl[0]===$(cur))sl[0].style.setProperty('--camh',box.offsetHeight+'px');
  CAM.on=true;CAM.fmt=cur==='scrSetup'?'qr':'dm';CAM.seen={};camMsg('Включаю камеру…');
  camFrame();
  camBtns();
  camLib().then(function(eng){
    if(!CAM.on)return;
    CAM.eng=eng;
    if(eng==='js'){CAM.reader=CAM.fmt==='qr'?new ZXing.QRCodeReader():new ZXing.DataMatrixReader();
      CAM.hints=new Map();CAM.hints.set(ZXing.DecodeHintType.TRY_HARDER,true)}
    /* высокое разрешение — мелкий код в кадре получает больше точек */
    return navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080}}});
  }).then(function(st){
    if(!st)return;
    if(!CAM.on){st.getTracks().forEach(function(t){t.stop()});return}
    CAM.stream=st;var v=$('camVideo');v.srcObject=st;var p=v.play();if(p&&p.catch)p.catch(function(){});
    camMsg('');
    var tr=st.getVideoTracks()[0],caps=tr&&tr.getCapabilities?tr.getCapabilities():{};
    $('camTorch').style.display=caps&&caps.torch?'':'none';CAM.torch=false;$('camTorch').classList.remove('on');
    /* непрерывный автофокус; зум — сохранённый для этого телефона */
    if(caps.focusMode&&caps.focusMode.indexOf('continuous')>=0)tr.applyConstraints({advanced:[{focusMode:'continuous'}]}).catch(function(){});
    tr.applyConstraints({advanced:[{pointsOfInterest:[{x:.5,y:.5}]}]}).catch(function(){});
    CAM.zoom=null;
    if(caps.zoom&&caps.zoom.max>caps.zoom.min){var s0=tr.getSettings?tr.getSettings():{};
      CAM.zoom={min:caps.zoom.min,max:caps.zoom.max,step:caps.zoom.step||0,v:s0.zoom||caps.zoom.min};
      camZoomSet(+cfg.camZoom||Math.min(CAM.zoom.max,Math.max(CAM.zoom.min,2)))}
    camZoomUi();camFrame();
    camLoop();
  }).catch(function(e){
    var why=e&&e.name==='NotAllowedError'?'Нет разрешения на камеру — разрешите его в настройках Android (Приложения → SglMark → Разрешения)':
      e&&e.name==='NotFoundError'?'Камера не найдена':'Камера не включилась: '+((e&&e.message)||e);
    camClose();toast(why,true);
  });
}
function camClose(){
  clearTimeout(CAM.timer);
  if(CAM.stream){CAM.stream.getTracks().forEach(function(t){try{t.stop()}catch(e){}});CAM.stream=null}
  var v=$('camVideo');if(v)v.srcObject=null;
  var was=CAM.on;CAM.on=false;$('cam').style.display='none';
  ['scrScan','scrCheck','scrSetup'].forEach(function(s){$(s).classList.remove('cam-on');$(s).style.setProperty('--camh','0px')});
  if(was)camBtns();
}
function camBtns(){[].forEach.call(document.querySelectorAll('.cam-btn'),function(b){b.classList.toggle('on',CAM.on)})}
function camLoop(){clearTimeout(CAM.timer);CAM.timer=setTimeout(camTick,CAM.eng==='wasm'?40:(CAM.fmt==='qr'?220:110))}
function camTick(){
  if(!CAM.on)return;
  var v=$('camVideo');
  if(v.readyState<2||$('dlg').classList.contains('on')||$('menu').classList.contains('on'))return camLoop();
  var vw=v.videoWidth,vh=v.videoHeight;if(!vw||!vh)return camLoop();
  /* распознаём только то, что внутри рамки: окно показывает видео «с обрезкой»
     (object-fit: cover) — пересчитываем рамку из точек экрана в точки кадра */
  var b=$('cam'),bw=b.clientWidth,bh=b.clientHeight,sc=Math.max(bw/vw,bh/vh),d=Math.min(bw,bh)*camFr();
  var side=Math.min(vw,vh,d/sc),sx=(vw-side)/2,sy=(vh-side)/2;
  var k=Math.min(1,(CAM.eng==='wasm'?1100:720)/side);
  var c=CAM.cv||(CAM.cv=document.createElement('canvas'));c.width=c.height=Math.round(side*k);
  var g=c.getContext('2d',{willReadFrequently:true});g.filter='none';g.drawImage(v,sx,sy,side,side,0,0,c.width,c.height);
  if(CAM.eng!=='wasm'){
    try{var bmp=new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(new ZXing.HTMLCanvasElementLuminanceSource(c)));camHit(CAM.reader.decode(bmp,CAM.hints).getText())}
    catch(e){/* кода в кадре нет */}
    return camLoop();
  }
  /* zxing-cpp: несколько приёмов по очереди — обычная бинаризация, общая
     гистограмма (неровный свет, блики), а для мелкого кода — увеличение
     с контрастом и подавлением шума (размытый, не в фокусе) */
  var fmt=CAM.fmt==='qr'?['QRCode']:['DataMatrix'],n=CAM.n++;
  var tries=[{},{binarizer:'GlobalHistogram'}];
  if(n%2)tries.push({up:true,tryDenoise:true});
  var img=g.getImageData(0,0,c.width,c.height);
  (function next(i){
    if(!CAM.on)return;
    if(i>=tries.length)return camLoop();
    var t=tries[i],data=img;
    if(t.up){
      var u=CAM.cv2||(CAM.cv2=document.createElement('canvas')),m=Math.min(2,1400/c.width);u.width=u.height=Math.round(c.width*m);
      var ug=u.getContext('2d',{willReadFrequently:true});ug.filter='contrast(1.5)';ug.imageSmoothingEnabled=true;ug.drawImage(c,0,0,u.width,u.height);
      data=ug.getImageData(0,0,u.width,u.height);
    }
    var o={formats:fmt,tryHarder:true,tryRotate:true,tryInvert:false,textMode:'Plain',maxNumberOfSymbols:1};
    if(t.binarizer)o.binarizer=t.binarizer;if(t.tryDenoise)o.tryDenoise=true;
    ZXingWASM.readBarcodes(data,o).then(function(r){
      var x=r&&r[0];
      if(x&&x.isValid!==false&&x.text){camHit(x.text);return camLoop()}
      next(i+1);
    },function(){next(i+1)});
  })(0);
}
function camHit(t){
  if(!t)return;
  var now=Date.now(),was=CAM.seen[t];CAM.seen[t]=now;
  if(was&&now-was<2500)return;          /* тот же код ещё в кадре */
  var f=$('cam');f.classList.remove('hit');void f.offsetWidth;f.classList.add('hit');
  window.tsdScan(t);
}
$('camOff').onclick=function(e){e.stopPropagation();camClose()};
$('camTorch').onclick=function(e){
  e.stopPropagation();var tr=CAM.stream&&CAM.stream.getVideoTracks()[0];if(!tr)return;
  CAM.torch=!CAM.torch;tr.applyConstraints({advanced:[{torch:CAM.torch}]}).catch(function(){});this.classList.toggle('on',CAM.torch);
};
function camToggle(){if(CAM.on)camClose();else camOpen()}
$('btnCamScan').onclick=camToggle;$('btnCamChk').onclick=camToggle;$('btnCamSetup').onclick=camToggle;$('btnCamAgg').onclick=camToggle;

/* ── подключение ── */
function setupFromScan(raw){
  var t=String(raw||'').trim(),m=t.match(/^(https?:\/\/[^\/?#\s]+)[^?#\s]*\?(?:.*&)?key=([^&#\s]+)/i);
  if(!m){$('setupErr').textContent='Это не QR подключения. Нужен QR «2. Подключить» из карточки пользователя.';play(SND.err);buzz(BUZZ.err);return}
  $('cfgServer').value=m[1];$('cfgKey').value=decodeURIComponent(m[2]);
  connect();
}
/* Имя устройства — само: модель и 4 цифры (DT50-4821); в программе видно в
   «Настройки → Устройства → ТСД и телефоны». */
function autoName(){
  var m=devModel().split(' · ')[0].trim().split(/\s+/).pop()||'';
  if(!m||m==='браузер')m='Устройство';
  return m+'-'+Math.floor(1000+Math.random()*9000);
}
function connect(){
  var sv=$('cfgServer').value.trim(),k=$('cfgKey').value.trim();
  /* QR, считанный сканером-клавиатурой прямо в поле адреса: http://сервер/?key=… */
  var lm=sv.match(/^(https?:\/\/[^\/?#\s]+)[^?#\s]*\?(?:.*&)?key=([^&#\s]+)/i);
  if(lm){sv=lm[1];k=decodeURIComponent(lm[2]);$('cfgServer').value=sv;$('cfgKey').value=k}
  if(!k){$('setupErr').textContent='Отсканируйте QR подключения или введите ключ вручную';$('manBox').open=true;return}
  var old=cfg;cfg={server:sv,key:k,device:cfg.device||autoName()};
  ['devId','loud','theme','lastAction','scanSeen','camFrame','camZoom'].forEach(function(f){if(old[f]!==undefined)cfg[f]=old[f]});
  if(!srv()){$('setupErr').textContent='Укажите адрес сервера';$('manBox').open=true;return}
  $('setupErr').textContent='Подключение…';$('btnConnect').disabled=true;
  bootstrap().then(function(){
    save('tsd.cfg',cfg);$('setupErr').textContent='';play(SND.ok);toast('Подключено: '+(boot.user.name||boot.user.login));home();sync(true);
  }).catch(function(e){$('setupErr').textContent=e.status?e.message:'Сервер не отвечает: проверьте адрес и Wi-Fi';$('manBox').open=true})
    .then(function(){$('btnConnect').disabled=false});
}
function setup(){
  $('cfgServer').value=cfg.server||(/^https?:/.test(location.protocol)?location.origin:'');
  $('cfgKey').value=cfg.key||'';$('setupErr').textContent='';
  var sw=!!(cfg.key&&boot);
  $('btnSetupCancel').style.display=sw?'':'none';
  if($('setupTitle'))$('setupTitle').textContent=sw?'Смена пользователя':'Подключение';
  if($('setupPrompt'))$('setupPrompt').textContent=sw?'Отсканируйте QR нового пользователя':'Отсканируйте QR подключения';
  if($('btnConnectTxt'))$('btnConnectTxt').textContent=sw?'Войти':'Подключить';
  show('scrSetup');
}

/* ── кнопки ── */
$('btnConnect').onclick=connect;
$('btnSetupCancel').onclick=home;
$('btnChkBack').onclick=home;$('btnChkDone').onclick=home;
$('btnChkClear').onclick=function(){CK=[];ckUi()};
$('btnSync').onclick=function(){sync(false)};
$('homeUpd').onclick=function(e){var b=e.target.closest('[data-u]');if(!b)return;
  if(b.getAttribute('data-u')==='inst'){try{A.installUpdate()}catch(x){}}else updStart()};
$('miUpd').onclick=function(){
  $('menu').classList.remove('on');
  if(!updCan()){toast('Обновление — установкой нового APK',true);return}
  if(updAvail()){home();updStart();return}
  refreshNet().then(function(){if(updAvail()){home();updStart()}else toast(net?'Установлена последняя версия '+appVer():'Нет связи с сервером',!net)});
};
$('btnScanBack').onclick=leaveScan;
$('btnFinish').onclick=finish;
$('wdBar').onclick=function(){pickReason()};
$('wdShop').onclick=function(){pickShop()};
$('btnDel').onclick=pickRemove;
$('scanList').onclick=function(e){var c=e.target.closest('.cd[data-i]');if(c)askRemove(+c.getAttribute('data-i'))};
$('btnViewBack').onclick=function(){if(viewFrom==='mine')mine();else home()};
$('btnMenu').onclick=function(){
  $('miCatalogSub').textContent=boot&&boot.at?(((boot.catalog||[]).length)+' тов. · '+hm(boot.at)):'';
  loudUi();
  $('miUpdSub').textContent=updAvail()?'доступна '+boot.apk:appVer()+' · последняя';
  $('miUpd').classList.toggle('hot',updAvail());
  var u=boot&&boot.user||{},RL={operator:'Оператор',shop:'Магазин',admin:'Администратор'};
  $('menuMe').innerHTML='<div class="me-a">'+esc(String(u.name||u.login||'?').trim().charAt(0).toUpperCase())+'</div>'
    +'<div class="me-t"><b>'+esc(u.name||u.login||'—')+'</b><span>'+esc(RL[u.role]||u.role||'')+(boot&&boot.shop&&boot.shop.name?' · '+esc(boot.shop.name):'')+'</span>'
    +'<span>'+esc(cfg.device||'')+' · '+esc(srv().replace(/^https?:\/\//,''))+'</span><span>Версия '+esc(A&&A.version?A.version():VER)+'</span></div>';
  $('menu').classList.add('on')};
$('menuClose').onclick=function(){$('menu').classList.remove('on')};
/* Тема оформления: светлая · тёмная · как в системе (cfg.theme) */
var THEMES={light:'светлая',dark:'тёмная',auto:'как в системе'};
function themeApply(){
  var t=cfg.theme||'light',d=t==='dark'||(t==='auto'&&window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.className=d?'dark':'';
  var m=document.querySelector('meta[name=theme-color]');if(m)m.setAttribute('content',d?'#0b0d10':'#16181d');
  if($('miThemeSub'))$('miThemeSub').textContent=THEMES[t];
}
if(window.matchMedia){try{matchMedia('(prefers-color-scheme: dark)').addEventListener('change',themeApply)}catch(e){}}
function loudUi(){$('miSoundSub').textContent=cfg.loud===false?'как в системе':'максимум'}
function loudApply(){if(A&&A.setLoud){try{A.setLoud(cfg.loud!==false)}catch(e){}}}
$('miSound').onclick=function(){cfg.loud=cfg.loud===false;save('tsd.cfg',cfg);loudApply();loudUi();play(SND.ok)};
$('miTheme').onclick=function(){var o=['light','dark','auto'],t=cfg.theme||'light';cfg.theme=o[(o.indexOf(t)+1)%3];save('tsd.cfg',cfg);themeApply()};
$('homeQ').addEventListener('input',function(){homeQ=this.value;mineUi()});
$('homeQx').onclick=function(){homeQ='';mineUi()};
$('btnMineBack').onclick=home;
$('miTest').onclick=function(){
  ['ok','dup','miss','err'].forEach(function(k,i){setTimeout(function(){play(SND[k]);buzz(BUZZ[k]);toast((i+1)+'/4 · '+SIG[k][1],k==='err')},i*1100)});
};
$('miCatalog').onclick=function(){$('menu').classList.remove('on');bootstrap().then(function(){toast('Каталог обновлён: '+boot.catalog.length+' товаров')}).catch(function(e){toast(e.status?e.message:'Нет связи с сервером',true)})};
$('miSettings').onclick=function(){$('menu').classList.remove('on');setup()};
$('miClean').onclick=function(){$('menu').classList.remove('on');var n=0;all().forEach(function(s){if(s.status==='sent'){delS(s.tsdId);n++}});toast('Удалено переданных: '+n);home()};

/* ── голос: счётчик кодов (SglTsd.speak, в браузере — speechSynthesis) ── */
var VOICE={off:'выключен','10':'каждые 10 кодов','25':'каждые 25 кодов','50':'каждые 50 кодов'};
function voiceStep(){var v=cfg.voice==null?'10':String(cfg.voice);return v==='off'?0:(+v||0)}
function say(t){
  if(A&&A.speak){try{A.speak(t)}catch(e){}return}
  try{if(window.speechSynthesis&&window.SpeechSynthesisUtterance){var u=new SpeechSynthesisUtterance(t);u.lang='ru-RU';u.rate=1.1;speechSynthesis.cancel();speechSynthesis.speak(u)}}catch(e){}
}
function voiceCount(n){var st=voiceStep();if(st&&n>0&&n%st===0)setTimeout(function(){say(String(n))},120)}
function voiceDone(n){if(voiceStep())say(n+' '+plural(n,'код','кода','кодов')+'. Отчёт сохранён')}
function ttsState(){try{return A&&A.ttsState?String(A.ttsState()):''}catch(e){return ''}}
function voiceUi(){
  var v=cfg.voice==null?'10':String(cfg.voice),st=ttsState();
  $('miVoiceSub').textContent=(VOICE[v]||VOICE['10'])+(v!=='off'&&st==='nolang'?' · нет русского голоса':v!=='off'&&st==='none'?' · синтез речи недоступен':'');
}
$('miVoice').onclick=function(){
  var o=['off','10','25','50'],v=cfg.voice==null?'10':String(cfg.voice);cfg.voice=o[(o.indexOf(v)+1)%o.length];save('tsd.cfg',cfg);
  if(cfg.voice!=='off'){if(A&&A.ttsReset&&ttsState()!=='ok'){try{A.ttsReset()}catch(e){}}say('Голос: каждые '+cfg.voice)}
  voiceUi();
  setTimeout(function(){voiceUi();var st=ttsState();
    if(cfg.voice!=='off'&&st==='nolang')toast('На устройстве нет русского голоса — установите «Синтезатор речи Google» или RHVoice и выберите его: Настройки Android → Язык и ввод → Синтез речи',true);
    else if(cfg.voice!=='off'&&st==='none')toast('На устройстве нет синтеза речи — голосовой счётчик недоступен',true)},2500);
};

/* ── Агрегация коробок (КИТУ) на ТСД (оператор и администратор, онлайн + офлайн) ── */
var AGG={boxes:[],box:null,prns:[],tpls:[],defTpl:'',defCap:10,busy:false,syncing:false,flt:'open'};
var AGG_ST={open:['собирается','is-open'],closed:['собрана','is-closed'],error:['отказ ГИС МТ','is-err']};
function aggStoreKey(){return 'tsd.agg.store.'+((boot&&boot.user&&boot.user.id)||'-')}
function aggStoreLoad(){
  var d=load(aggStoreKey(),null);
  if(!d||typeof d!=='object')return {local:[],cached:[]};
  return {local:Array.isArray(d.local)?d.local:[],cached:Array.isArray(d.cached)?d.cached:[]};
}
function aggStoreSave(d){save(aggStoreKey(),{local:d.local||[],cached:d.cached||[]})}
function aggPending(){return aggStoreLoad().local.filter(function(b){return !!b.dirty})}
function aggBoxSummary(b){
  var codes=b.codes||[],grams=0,gtins=[],names=[],og={},on={};
  codes.forEach(function(c){
    grams+=(+c.grams||0);
    if(c.gtin&&!og[c.gtin]){og[c.gtin]=1;gtins.push(c.gtin)}
    if(c.name&&!on[c.name]&&names.length<3){on[c.name]=1;names.push(c.name)}
  });
  return {
    id:b.id,clientId:b.clientId||'',kitu:b.kitu||'',status:b.status||'open',pg:b.pg||'',
    capacity:b.capacity||0,createdAt:b.createdAt||'',count:codes.length,grams:grams,
    gtins:gtins,names:names,dirty:!!b.dirty,offline:!!b.offline,syncError:b.syncError||''
  };
}
function aggMergedList(){
  var st=aggStoreLoad(),byId={},out=[];
  st.local.forEach(function(b){
    var s=aggBoxSummary(b);byId[s.id]=1;out.push(s);
  });
  st.cached.forEach(function(b){
    if(b&&b.id&&!byId[b.id])out.push(b);
  });
  out.sort(function(a,b){return String(b.createdAt||'').localeCompare(String(a.createdAt||''))});
  return out;
}
function aggSaveLocalBox(box){
  var st=aggStoreLoad(),idx=-1;
  for(var i=0;i<st.local.length;i++){
    if(st.local[i].id===box.id||(box.clientId&&st.local[i].clientId===box.clientId)){idx=i;break}
  }
  if(idx>=0)st.local[idx]=box;else st.local.unshift(box);
  aggStoreSave(st);
  AGG.boxes=aggMergedList();
}
function aggFindLocalBox(id){
  var st=aggStoreLoad();
  for(var i=0;i<st.local.length;i++){
    if(st.local[i].id===id||st.local[i].clientId===id)return st.local[i];
  }
  return null;
}
function aggParseCode(raw){
  var clean=normalize(raw),ki=updCis(raw);
  if(!ki){
    var m=clean.replace(/\x1d/g,'').match(/^01(\d{14})(?:3103\d{6})?21(.+?)(?:93.{4}|91.{4}92.{44})?(?:3103\d{6})?$/);
    if(m)ki='01'+m[1]+'21'+m[2];
  }
  if(!/^01\d{14}21./.test(ki))return null;
  var gtin=ki.slice(2,16),card=cat[gtin]||{};
  var mw=clean.replace(/\x1d/g,'').match(/3103(\d{6})$/);
  var grams=mw?parseInt(mw[1],10):(+card.unitG||0);
  return {
    ki:ki,code:clean,gtin:gtin,name:card.name||'',grams:grams||0,
    pg:card.productGroup||'',at:new Date().toISOString()
  };
}
function aggFindDupLocal(ki,skipId){
  var st=aggStoreLoad();
  for(var i=0;i<st.local.length;i++){
    var b=st.local[i];
    if(b.id===skipId||(b.status!=='open'&&b.status!=='closed'))continue;
    if((b.codes||[]).some(function(c){return c.ki===ki}))return b;
  }
  return null;
}
function aggSync(quiet){
  if(AGG.syncing)return Promise.resolve({ok:true,synced:0});
  var pend=aggPending();
  if(!pend.length)return Promise.resolve({ok:true,synced:0});
  AGG.syncing=true;
  var payload=pend.map(function(b){
    return {
      id:b.id,clientId:b.clientId||b.id,status:b.status==='closed'?'closed':'open',
      capacity:b.capacity||AGG.defCap||10,pg:b.pg||'',createdAt:b.createdAt||'',
      codes:b.codes||[]
    };
  });
  return api('/api/tsd/agg/sync',{method:'POST',body:{boxes:payload},timeout:30000}).then(function(j){
    net=true;aggApplyOpts(j);
    var st=aggStoreLoad(),synced=0,errs=0,firstErr='';
    (j.results||[]).forEach(function(r){
      for(var i=0;i<st.local.length;i++){
        var lb=st.local[i];
        if((lb.clientId||lb.id)!==r.clientId&&lb.id!==r.clientId)continue;
        if(r.ok&&r.box){
          synced++;
          var oldId=lb.id,srvBox=r.box;
          srvBox.dirty=false;srvBox.offline=false;srvBox.syncError='';
          st.local[i]=srvBox;
          st.cached=st.cached.filter(function(cb){return cb.id!==srvBox.id&&cb.id!==oldId});
          st.cached.unshift(r.summary||aggBoxSummary(srvBox));
          if(AGG.box&&(AGG.box.id===oldId||(AGG.box.clientId&&AGG.box.clientId===r.clientId)))AGG.box=srvBox;
        }else{
          errs++;firstErr=firstErr||(r.error||'ошибка синхронизации');
          lb.syncError=r.error||'ошибка синхронизации';
        }
        break;
      }
    });
    aggStoreSave(st);
    AGG.boxes=aggMergedList();
    if(!quiet){
      if(synced&&!errs)toast('Синхронизировано коробок КИТУ: '+synced);
      else if(errs)toast(firstErr,true);
    }
    return {ok:!errs,synced:synced,errors:errs,error:firstErr};
  }).catch(function(e){
    if(!quiet)toast(e.status?e.message:'Нет связи с сервером — коробки сохранены офлайн',true);
    return {ok:false,error:e.message||'нет связи'};
  }).then(function(res){
    AGG.syncing=false;
    if(cur==='scrAgg')aggUi();
    if(cur==='scrHome')home();
    return res;
  });
}
function aggPrefKey(){return 'tsd.aggpref.'+((boot&&boot.user&&boot.user.id)||'-')}
function aggPref(){return load(aggPrefKey(),{})||{}}
function aggPrefSave(p){var curP=aggPref();if(p.prn!==undefined)curP.prn=p.prn;if(p.tpl!==undefined)curP.tpl=p.tpl;save(aggPrefKey(),curP)}
function aggSelPrn(){
  var p=aggPref(),id=p.prn;
  if(id&&AGG.prns.some(function(x){return x.id===id}))return id;
  return AGG.prns.length===1?AGG.prns[0].id:'';
}
function aggSelTpl(){
  var p=aggPref(),id=p.tpl;
  if(id&&AGG.tpls.some(function(x){return x.id===id}))return id;
  if(AGG.defTpl&&AGG.tpls.some(function(x){return x.id===AGG.defTpl}))return AGG.defTpl;
  return AGG.tpls.length===1?AGG.tpls[0].id:'';
}
function aggApplyOpts(o){
  if(!o)return;
  AGG.prns=o.printers||[];AGG.tpls=o.templates||[];
  AGG.defTpl=o.defaultTemplateId||'';AGG.defCap=o.defaultCapacity||10;
}
function aggCfgUi(){
  var pid=aggSelPrn(),tid=aggSelTpl();
  var p=AGG.prns.filter(function(x){return x.id===pid})[0];
  var t=AGG.tpls.filter(function(x){return x.id===tid})[0];
  var pb=$('aggPrnBtn'),tb=$('aggTplBtn');
  if(pb)pb.classList.toggle('none',!p);
  if(tb)tb.classList.toggle('none',!t);
  $('aggPrnT').textContent=p?p.name:(AGG.prns.length?'— выберите —':'нет доступа');
  $('aggTplT').textContent=t?t.name:(AGG.tpls.length?'— выберите —':'нет с КИТУ');
}
function aggUi(){
  aggCfgUi();
  var scr=$('scrAgg'),lv=$('aggListView'),bv=$('aggBoxView'),ft=$('aggFt'),camB=$('btnCamAgg');
  if(scr)scr.classList.toggle('agg-in-box',!!AGG.box);
  if(!AGG.box){
    lv.style.display='';bv.style.display='none';camB.style.display='none';
    $('aggTitle').textContent='Агрегация (КИТУ)';
    $('aggSub').textContent='принтер и шаблон КИТУ';
    var h='',pend=aggPending();
    if(pend.length){
      h+='<div class="agg-sync-bar"><i class="i i-upload"></i><span>Офлайн-коробок ждёт сети: '+pend.length+' · печать после синхронизации</span></div>';
    }
    if(!AGG.prns.length||!AGG.tpls.length){
      h+='<div class="agg-warn">'
        +(!AGG.prns.length?'Нет доступных принтеров этикеток (администратор назначает в карточке пользователя). ':'')
        +(!AGG.tpls.length?'Нет доступных шаблонов с полем «Код коробки (КИТУ)» (доступ и поле задаются в редакторе шаблонов).':'')
        +'</div>';
    }
    var segs=[['open','Открытые'],['closed','Собранные'],['','Все']];
    h+='<div class="seg agg-seg">'+segs.map(function(s){
      var n=s[0]?AGG.boxes.filter(function(b){return b.status===s[0]}).length:AGG.boxes.length;
      return '<button type="button" data-af="'+s[0]+'"'+(AGG.flt===s[0]?' class="on"':'')+'>'+s[1]+' <em>'+n+'</em></button>';
    }).join('')+'</div>';
    var items=AGG.boxes.filter(function(b){return !AGG.flt||b.status===AGG.flt});
    if(!items.length){
      h+='<div class="empty"><i class="i i-layers"></i><b>Коробок нет</b><span>Нажмите «Новая коробка», чтобы начать сборку КИТУ</span></div>';
    }else{
      h+='<div class="agg-box-list">'+items.map(function(b){
        var st=AGG_ST[b.status]||[b.status,''],cap=b.capacity||0,pct=cap?Math.min(100,Math.round((b.count||0)/cap*100)):0;
        var nm=(b.names&&b.names.length)?b.names.join(', '):'Пустая коробка';
        var wait=!!b.dirty||!!b.offline;
        var kituLabel=b.kitu||'Офлайн-коробка (КИТУ при сети)';
        var stHtml=wait?'<span class="agg-st is-wait">ждёт сети</span>':'<span class="agg-st '+st[1]+'">'+esc(st[0])+'</span>';
        return '<div class="agg-card">'
          +'<div class="agg-card-top"><b>'+esc(kituLabel)+'</b>'+stHtml+'</div>'
          +'<div class="agg-card-meta"><span>'+esc(nm)+'</span><em>'+(b.count||0)+(cap?' / '+cap:'')+' шт'+(b.grams?' · '+kg(b.grams)+' кг':'')+'</em></div>'
          +(b.syncError?'<div class="agg-warn" style="margin:6px 0 0;padding:6px 9px">'+esc(b.syncError)+'</div>':'')
          +'<span class="agg-bar"><i style="width:'+pct+'%"></i></span>'
          +'<div class="agg-card-acts">'
            +'<button type="button" class="btn btn-g agg-open-btn" data-ao="'+esc(b.id)+'"><span>'+(b.status==='open'?'Сканировать':'Открыть')+'</span></button>'
            +'<button type="button" class="btn btn-s" data-ap="'+esc(b.id)+'"><i class="i i-printer"></i><span>Печать КИТУ</span></button>'
          +'</div></div>';
      }).join('')+'</div>';
    }
    lv.innerHTML=h;
    ft.innerHTML='<button type="button" class="btn btn-p btn-grow" id="btnAggNew"><i class="i i-plus"></i><span>Новая коробка</span></button>';
    $('btnAggNew').onclick=aggNewBox;
    return;
  }
  lv.style.display='none';bv.style.display='';
  var b=AGG.box,codes=b.codes||[],open=(b.status==='open'),cap=b.capacity||0;
  var grams=codes.reduce(function(s,c){return s+(+c.grams||0)},0);
  var isWait=!!b.dirty||!!b.offline;
  camB.style.display=open?'':'none';camUi();
  $('aggTitle').textContent='Коробка КИТУ';
  $('aggSub').textContent=(b.pg?pgName(b.pg)+' · ':'')+(codes.length+(cap?' из '+cap:'')+' шт')+(isWait?' · офлайн':'');
  $('aggKituTxt').textContent=b.kitu||'КИТУ присвоится при сети';
  var st=AGG_ST[b.status]||[b.status,''];
  var stEl=$('aggBoxSt');
  if(isWait){stEl.textContent='ждёт сети';stEl.className='agg-st is-wait'}
  else{stEl.textContent=st[0];stEl.className='agg-st '+st[1]}
  $('aggBoxBar').style.width=(cap?Math.min(100,Math.round(codes.length/cap*100)):0)+'%';
  $('aKm').textContent=codes.length;$('aCap').textContent=cap?('/ '+cap):'шт';$('aKg').textContent=kg(grams);
  $('aCnt').textContent=codes.length?codes.length+' шт':'';
  $('aggCodes').innerHTML=codes.length?codes.slice().reverse().map(function(c,idx){
    var num=codes.length-idx;
    return '<button type="button" class="cd" data-aki="'+esc(c.ki)+'">'
      +'<span class="cd-n">'+num+'</span>'
      +'<span class="cd-c">'+(c.name?'<strong class="cd-product">'+esc(c.name)+'</strong>':'')+gsHtml(c.code||c.ki)+'</span>'
      +'<span class="cd-w">'+(c.grams?kg(c.grams)+' кг':'1 шт')+'</span>'
      +(open?'<span class="cd-x">×</span>':'')+'</button>';
  }).join(''):'<div class="empty"><i class="i i-scan"></i><b>Коробка пустая</b><span>Сканируйте коды маркировки товара</span></div>';
  if(open){
    ft.innerHTML='<button type="button" class="btn btn-g" id="btnAggPrn"><i class="i i-printer"></i><span>Печать КИТУ</span></button>'
      +'<button type="button" class="btn btn-p btn-grow" id="btnAggClose"><i class="i i-check"></i><span>'+(isWait&&net===false?'Закрыть':'Закрыть и печать')+'</span></button>';
    $('btnAggPrn').onclick=function(){aggPrintBox(b.id)};
    $('btnAggClose').onclick=function(){aggCloseAndPrint(b.id)};
  }else{
    ft.innerHTML='<button type="button" class="btn btn-g" id="btnAggReopen"><span>Открыть</span></button>'
      +'<button type="button" class="btn btn-p btn-grow" id="btnAggPrn"><i class="i i-printer"></i><span>Печать КИТУ</span></button>';
    $('btnAggReopen').onclick=function(){aggSetStatus(b.id,'open')};
    $('btnAggPrn').onclick=function(){aggPrintBox(b.id)};
  }
}
function aggLoad(){
  if(AGG.busy)return Promise.resolve();
  AGG.busy=true;spin($('btnAggRef'),true);
  AGG.boxes=aggMergedList();
  return aggSync(true).then(function(){
    return api('/api/tsd/agg/boxes',{timeout:15000});
  }).then(function(j){
    aggApplyOpts(j);net=true;
    var st=aggStoreLoad();
    st.cached=j.boxes||[];
    var srvIds={};st.cached.forEach(function(b){if(b&&b.id)srvIds[b.id]=1});
    st.local=st.local.filter(function(b){return b.dirty||srvIds[b.id]});
    aggStoreSave(st);
    AGG.boxes=aggMergedList();
    if(AGG.box&&!AGG.box.dirty&&!AGG.box.offline){
      return api('/api/tsd/agg/boxes/'+encodeURIComponent(AGG.box.id),{timeout:15000}).then(function(jb){
        if(jb.ok&&jb.box){
          AGG.box=jb.box;aggSaveLocalBox(jb.box);
        }
      }).catch(function(){});
    }
  }).catch(function(e){
    AGG.boxes=aggMergedList();
    if(e.status)toast(e.message,true);
  }).then(function(){AGG.busy=false;spin($('btnAggRef'),false);if(cur==='scrAgg')aggUi()});
}
function aggOpen(){
  if(!feat('agg')){toast('Агрегация недоступна вашей роли',true);return}
  AGG.box=null;if(boot&&boot.aggPrint)aggApplyOpts(boot.aggPrint);
  AGG.boxes=aggMergedList();
  show('scrAgg');aggUi();aggLoad();
}
function aggBackToList(){AGG.box=null;camClose();aggUi();aggLoad()}
function aggOpenBox(id){
  var lb=aggFindLocalBox(id);
  if(lb&&(lb.dirty||lb.offline||net===false)){
    AGG.box=lb;show('scrAgg');
    var ln=(lb.codes||[]).length;
    if(lb.status!=='open')banner('info','Коробка собрана',ln?'В коробке '+ln+' КМ · нажмите «Открыть» для изменений':'Пустая коробка');
    else banner('',ln?'Продолжайте':'Сканируйте КМ в коробку',ln?'В коробке '+ln+' КМ':'Наведите сканер на код маркировки');
    aggUi();
    return;
  }
  spin($('btnAggRef'),true);
  api('/api/tsd/agg/boxes/'+encodeURIComponent(id),{timeout:15000}).then(function(j){
    if(!j.ok||!j.box){toast(j.error||'Коробка не найдена',true);return}
    AGG.box=j.box;aggSaveLocalBox(j.box);show('scrAgg');
    var n=(AGG.box.codes||[]).length;
    if(AGG.box.status!=='open'){
      banner('info','Коробка собрана',n?'В коробке '+n+' КМ · нажмите «Открыть» для изменений':'Пустая коробка');
    }else{
      banner('',n?'Продолжайте':'Сканируйте КМ в коробку',n?'В коробке '+n+' КМ':'Наведите сканер на код маркировки');
    }
    aggUi();
  }).catch(function(e){
    if(lb){AGG.box=lb;show('scrAgg');aggUi();return}
    toast(e.status?e.message:'Нет связи с сервером — откройте офлайн-коробку или создайте новую',true);
  }).then(function(){spin($('btnAggRef'),false)});
}
function aggCreateOfflineBox(cap){
  var cid=uuid();
  var box={
    id:'loc_'+cid,clientId:cid,kitu:'',status:'open',pg:'',capacity:cap,
    createdAt:new Date().toISOString(),codes:[],dirty:true,offline:true,syncError:''
  };
  aggSaveLocalBox(box);AGG.box=box;show('scrAgg');
  banner('','Офлайн-коробка создана','Собирайте КМ — КИТУ и печать при появлении сети');
  aggUi();
}
function aggNewBox(){
  var cap=AGG.defCap||10;
  dlg('Новая коробка КИТУ','<label class="fl"><span>Ёмкость коробки (шт)</span><input id="aggCapIn" type="number" min="1" max="10000" class="inp" value="'+cap+'"></label>',[
    {t:'Отмена'},
    {t:'Создать',cls:'btn-p',fn:function(){
      var v=Math.max(1,parseInt($('aggCapIn').value,10)||cap);
      if(net===false){aggCreateOfflineBox(v);return}
      api('/api/tsd/agg/boxes',{method:'POST',body:{capacity:v},timeout:5000}).then(function(j){
        if(!j.ok||!j.box){toast(j.error||'Коробка не создана',true);return}
        aggSaveLocalBox(j.box);AGG.box=j.box;banner('','Коробка создана','КИТУ '+j.box.kitu);aggUi();aggLoad();
      }).catch(function(e){
        if(!e.status){aggCreateOfflineBox(v);return}
        toast(e.message,true);
      });
    }}
  ]);
}
function aggPickPrn(){
  if(!AGG.prns.length){toast('Нет доступных принтеров — проверьте доступ у администратора',true);return}
  var curP=aggSelPrn();
  dlg('Принтер этикеток','<div class="acts acts-full">'+AGG.prns.map(function(p){
    return '<button type="button" data-pid="'+esc(p.id)+'"'+(p.id===curP?' class="on"':'')+'><span class="shp-t"><b>'+esc(p.name)+'</b></span><i class="i i-check"></i></button>';
  }).join('')+'</div>',[{t:'Закрыть'}]);
  $('dlgX').querySelector('.acts').onclick=function(e){var b=e.target.closest('button');if(!b)return;aggPrefSave({prn:b.getAttribute('data-pid')});dlgClose();aggUi()};
}
function aggPickTpl(){
  if(!AGG.tpls.length){toast('Нет доступных шаблонов с полем КИТУ',true);return}
  var curT=aggSelTpl();
  dlg('Шаблон этикетки КИТУ','<div class="acts acts-full">'+AGG.tpls.map(function(t){
    return '<button type="button" data-tid="'+esc(t.id)+'"'+(t.id===curT?' class="on"':'')+'><span class="shp-t"><b>'+esc(t.name)+'</b><small>'+t.widthMm+'×'+t.heightMm+' мм</small></span><i class="i i-check"></i></button>';
  }).join('')+'</div>',[{t:'Закрыть'}]);
  $('dlgX').querySelector('.acts').onclick=function(e){var b=e.target.closest('button');if(!b)return;aggPrefSave({tpl:b.getAttribute('data-tid')});dlgClose();aggUi()};
}
function aggAddLocalScan(code){
  var b=AGG.box,entry=aggParseCode(code);
  if(!entry){signal('err','Это не код маркировки');return false}
  b.codes=b.codes||[];
  if(b.codes.some(function(c){return c.ki===entry.ki})){signal('dup','Код уже в этой коробке');return false}
  var other=aggFindDupLocal(entry.ki,b.id);
  if(other){signal('dup','Код уже в коробке '+(other.kitu||'офлайн'));return false}
  b.codes.push(entry);
  if(!b.pg&&entry.pg)b.pg=entry.pg;
  b.dirty=true;b.syncError='';
  aggSaveLocalBox(b);
  signal('ok',(b.offline?'Офлайн · в ':'В ')+'коробке '+b.codes.length+(b.capacity?' из '+b.capacity:'')+' КМ');
  aggUi();
  if(b.capacity&&b.codes.length>=b.capacity){toast(net===false?'Коробка заполнена — можно закрыть (печать при сети)':'Коробка заполнена — нажмите «Закрыть и печать»');return 'full'}
  return true;
}
function aggScan(raw){
  if(!AGG.box){
    var q=String(raw||'').trim();if(!q)return;
    var hit=AGG.boxes.filter(function(b){return b.kitu&&String(b.kitu)===q})[0];
    if(hit){play(SND.ok);buzz(BUZZ.ok);aggOpenBox(hit.id);return}
    toast('Откройте коробку или нажмите «Новая коробка»',true);return;
  }
  if(AGG.box.status!=='open'){signal('err','Коробка закрыта — нажмите «Открыть» для добавления кодов');return}
  var parts=split(raw);if(!parts.length)parts=[String(raw||'').trim()];
  (function next(i){
    if(i>=parts.length)return;
    var code=normalize(parts[i]);
    if(AGG.box.offline||AGG.box.dirty||net===false){
      var st=aggAddLocalScan(code);
      if(st===true)next(i+1);
      return;
    }
    api('/api/tsd/agg/boxes/'+encodeURIComponent(AGG.box.id)+'/codes',{method:'POST',body:{code:code}}).then(function(j){
      if(!j.ok){
        signal(j.dup?'dup':'err',esc(j.error||'Код не добавлен'));
        return;
      }
      if(j.codes)AGG.box.codes=j.codes;
      if(j.box){AGG.box.pg=j.box.pg||AGG.box.pg;AGG.box.status=j.box.status||AGG.box.status}
      aggSaveLocalBox(AGG.box);
      signal('ok','В коробке '+(j.box?j.box.count:(AGG.box.codes||[]).length)+(AGG.box.capacity?' из '+AGG.box.capacity:'')+' КМ');
      aggUi();
      if(j.full){toast('Коробка заполнена — нажмите «Закрыть и печать»');return}
      next(i+1);
    }).catch(function(e){
      if(!e.status){
        var st=aggAddLocalScan(code);
        if(st===true)next(i+1);
        return;
      }
      signal('err',esc(e.message));
    });
  })(0);
}
function aggRemoveCode(ki){
  if(!AGG.box||AGG.box.status!=='open')return;
  var c=(AGG.box.codes||[]).filter(function(x){return x.ki===ki})[0];
  function removeLocal(){
    AGG.box.codes=(AGG.box.codes||[]).filter(function(x){return x.ki!==ki});
    AGG.box.dirty=true;aggSaveLocalBox(AGG.box);
    signal('info','Код убран из коробки');aggUi();
  }
  dlg('Убрать КМ из коробки?',c?'<div class="rm-c">'+gsHtml(c.code||c.ki)+'</div>':'',[
    {t:'Отмена'},
    {t:'Убрать',cls:'btn-d',fn:function(){
      if(AGG.box.offline||AGG.box.dirty||net===false){removeLocal();return}
      api('/api/tsd/agg/boxes/'+encodeURIComponent(AGG.box.id)+'/remove',{method:'POST',body:{ki:ki}}).then(function(j){
        if(!j.ok){toast(j.error||'Не удалось убрать код',true);return}
        if(j.codes)AGG.box.codes=j.codes;
        aggSaveLocalBox(AGG.box);
        signal('info','Код убран из коробки');aggUi();
      }).catch(function(e){
        if(!e.status){removeLocal();return}
        toast(e.message,true);
      });
    }}
  ]);
}
function aggSetStatus(id,st){
  var b=(AGG.box&&AGG.box.id===id)?AGG.box:aggFindLocalBox(id);
  function applyLocal(){
    if(!b)return false;
    b.status=st;b.dirty=true;aggSaveLocalBox(b);
    if(AGG.box&&AGG.box.id===id){
      if(st==='closed')banner('info','Коробка собрана',net===false?'Печать КИТУ станет доступна при появлении сети':'Можно печатать этикетку КИТУ');
      else if(st==='open')banner('','Коробка открыта','Сканируйте КМ в коробку');
    }
    aggUi();return true;
  }
  if(b&&(b.offline||b.dirty||net===false))return Promise.resolve(applyLocal());
  return api('/api/tsd/agg/boxes/'+encodeURIComponent(id)+'/status',{method:'POST',body:{status:st}}).then(function(j){
    if(!j.ok){toast(j.error||'Статус не изменён',true);return false}
    if(AGG.box&&AGG.box.id===id){
      AGG.box.status=st;aggSaveLocalBox(AGG.box);
      if(st==='closed')banner('info','Коробка собрана','Можно печатать этикетку КИТУ');
      else if(st==='open')banner('','Коробка открыта','Сканируйте КМ в коробку');
    }
    aggUi();aggLoad();return true;
  }).catch(function(e){
    if(!e.status&&b)return applyLocal();
    toast(e.status?e.message:'Нет связи с сервером',true);return false;
  });
}
function aggPrintBox(id){
  var pid=aggSelPrn(),tid=aggSelTpl();
  if(!pid){toast('Выберите принтер сверху',true);aggPickPrn();return Promise.resolve(false)}
  if(!tid){toast('Выберите шаблон КИТУ сверху',true);aggPickTpl();return Promise.resolve(false)}
  var lb=aggFindLocalBox(id);
  if(lb&&(lb.dirty||lb.offline)){
    var cid=lb.clientId||lb.id;
    return aggSync(false).then(function(sr){
      if(!sr||!sr.ok){
        toast('Нет связи с сервером — коробка сохранена офлайн, печать станет доступна при сети',true);
        return false;
      }
      var synced=aggFindLocalBox(cid)||aggFindLocalBox(id);
      if(!synced||synced.offline){
        toast('Коробка ещё не синхронизирована с сервером',true);return false;
      }
      return aggPrintBox(synced.id);
    });
  }
  return api('/api/tsd/agg/boxes/'+encodeURIComponent(id)+'/print',{method:'POST',body:{printerId:pid,templateId:tid}}).then(function(j){
    if(!j.ok){toast(j.error||'Ошибка печати КИТУ',true);return false}
    play(SND.ok);buzz(BUZZ.ok);toast('Этикетка КИТУ отправлена на печать');return true;
  }).catch(function(e){toast(e.status?e.message:'Нет связи с сервером — печать станет доступна при сети',true);return false});
}
function aggCloseAndPrint(id){
  aggSetStatus(id,'closed').then(function(ok){
    if(!ok)return;
    var b=(AGG.box&&AGG.box.id===id)?AGG.box:aggFindLocalBox(id);
    if(b&&(b.offline||b.dirty)){
      aggSync(true).then(function(sr){
        if(sr&&sr.ok){
          var nb=aggFindLocalBox(b.clientId||b.id);
          if(nb&&!nb.offline){aggPrintBox(nb.id);return}
        }
        toast('Коробка закрыта офлайн — печать КИТУ станет доступна при появлении сети');
      });
      return;
    }
    aggPrintBox(id);
  });
}
$('btnAggBack').onclick=function(){if(AGG.box)aggBackToList();else home()};
$('btnAggRef').onclick=aggLoad;
$('aggPrnBtn').onclick=aggPickPrn;
$('aggTplBtn').onclick=aggPickTpl;
$('aggListView').addEventListener('click',function(e){
  var sg=e.target.closest('[data-af]');if(sg){AGG.flt=sg.getAttribute('data-af');aggUi();return}
  var ao=e.target.closest('[data-ao]');if(ao){aggOpenBox(ao.getAttribute('data-ao'));return}
  var ap=e.target.closest('[data-ap]');if(ap){aggPrintBox(ap.getAttribute('data-ap'));return}
});
$('aggCodes').addEventListener('click',function(e){
  var row=e.target.closest('[data-aki]');if(row)aggRemoveCode(row.getAttribute('data-aki'));
});

/* ── старт ── */
try{LS.removeItem('tsd.css.txt');LS.removeItem('tsd.css.hash');LS.removeItem('tsd.css.ver')}catch(e){}
loudApply();camUi();themeApply();voiceUi();
purge();
var restored=draftRestore();
if(!cfg.key||!boot)setup();else{
  home();sync(true);qUi();
  /* незавершённый отчёт — предложить продолжить сразу при запуске */
  var openS=all().filter(function(x){return x.status==='open'&&x.report.length&&feat(x.kind||'val')}).sort(function(a,b){return String(b.date||'').localeCompare(String(a.date||''))})[0];
  if(openS)dlg(restored?'Отчёт восстановлен':'Незавершённый отчёт',
    (restored?'После сбоя восстановлено кодов: <b>'+restored+'</b>.<br>':'')+'«'+esc(sessName(openS))+'» — <b>'+openS.report.length+'</b> КМ, начат '+hm(openS.date)+'. Продолжить сканирование?',
    [{t:'Позже'},{t:'Продолжить',cls:'btn-p',fn:function(){setTimeout(function(){startScan(openS)},0)}}]);
}
})();
