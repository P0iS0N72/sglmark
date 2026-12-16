var $=function(id){return document.getElementById(id)},esc=function(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')};
var devs=[],fts=[],pgs=[],cat=[],ords=[],suzCfg={},selDev=null,selFile=null,sid=(crypto.randomUUID?crypto.randomUUID():(Math.random().toString(36).slice(2)+Date.now().toString(36))),ws=null,wsM=null,dlId=null,eDev=null,eCat=null;

function _themeIcon(name){
  var b=$('themeBtn'); if(!b) return;
  b.innerHTML='<i class="ic ic-'+name+'"></i>';
  b.classList.remove('turn');
}
function toggleTheme(){
  var light=document.documentElement.getAttribute('data-theme')==='light';
  setUiPref('theme', light?'dark':'light');
}
/* Тема и стиль оформления запоминаются за пользователем и НЕ подстраиваются под систему. */
var _UI_STYLES=['strict','light-blue','emerald','ocean','warm','indigo'];
function _uiPref(key){ return localStorage.getItem('ui.' + key) || 'auto'; }
function _uiTheme(){
  if(typeof _currentUser!=='undefined'&&_currentUser&&(_currentUser.uiTheme==='dark'||_currentUser.uiTheme==='light')) return _currentUser.uiTheme;
  return _uiPref('theme')==='dark'?'dark':'light';
}
function _uiStyle(){
  if(typeof _currentUser!=='undefined'&&_currentUser&&_currentUser.role!=='admin') return 'strict';
  var s=(typeof _currentUser!=='undefined'&&_currentUser&&_currentUser.uiStyle)||localStorage.getItem('ui.style')||'strict';
  return _UI_STYLES.indexOf(s)>=0?s:'strict';
}
function _persistUserUiPrefs(patch){
  if(typeof _currentUser==='undefined'||!_currentUser||!_currentUser.id) return;
  var isAdm=_currentUser.role==='admin';
  if(isAdm&&patch.uiStyle!==undefined) _currentUser.uiStyle=patch.uiStyle;
  if(patch.uiTheme!==undefined) _currentUser.uiTheme=patch.uiTheme;
  if(typeof _sessSet==='function') _sessSet(_currentUser);
  var payload={login:_currentUser.login,uiTheme:_currentUser.uiTheme||_uiTheme()};
  if(isAdm) payload.uiStyle=_currentUser.uiStyle||_uiStyle();
  fetch('/api/users/'+encodeURIComponent(_currentUser.id)+'/prefs',{
    method:'PUT',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(payload)
  }).catch(function(){});
}
function syncUserUiPrefs(u){
  var isAdm=!u||u.role==='admin';
  var st=(isAdm&&u&&_UI_STYLES.indexOf(u.uiStyle)>=0)?u.uiStyle:'strict';
  var th=(u&&u.uiTheme==='dark')?'dark':'light';
  try{
    if(isAdm){
      if(st==='strict') localStorage.removeItem('ui.style'); else localStorage.setItem('ui.style',st);
    }
    localStorage.setItem('ui.theme',th);
  }catch(e){}
  if(!isAdm) styleClose();
  applyTheme();
}

function applyTheme(){
  var light = _uiTheme()!=='dark';
  var st = _uiStyle();
  var h=document.documentElement;
  if(light) h.setAttribute('data-theme','light'); else h.removeAttribute('data-theme');
  if(st==='strict') h.removeAttribute('data-style'); else h.setAttribute('data-style',st);
  var mc=document.querySelector('meta[name="theme-color"]');
  if(mc){
    var tcMap=light
      ?{strict:'#0f172a','light-blue':'#2563eb',emerald:'#0d9488',ocean:'#1d4ed8',warm:'#c2590a',indigo:'#4f46e5'}
      :{strict:'#0b1120','light-blue':'#091122',emerald:'#071416',ocean:'#071021',warm:'#151210',indigo:'#0d0b1a'};
    mc.setAttribute('content', tcMap[st]||tcMap.strict);
  }
  _themeIcon(light?'sun':'moon');
  document.querySelectorAll('#stylePanel .st-opt[data-st]').forEach(function(b){
    var on=b.getAttribute('data-st')===st;
    b.classList.toggle('on',on);
    b.setAttribute('aria-checked',on?'true':'false');
  });
}
function setUiStyle(st){
  if(typeof _currentUser!=='undefined'&&_currentUser&&_currentUser.role!=='admin') return;
  if(_UI_STYLES.indexOf(st)<0) st='strict';
  try{
    if(st==='strict') localStorage.removeItem('ui.style'); else localStorage.setItem('ui.style',st);
  }catch(e){}
  _persistUserUiPrefs({uiStyle:st});
  applyTheme();
  styleClose();
}
function _stOut(e){
  var w=document.querySelector('.st-wrap');
  if(w&&w.contains(e.target)) return;
  styleClose();
}
function _stEsc(e){ if(e.key==='Escape') styleClose(); }
function styleClose(){
  var p=$('stylePanel'),b=$('styleBtn');
  if(p) p.classList.remove('open');
  if(b) b.setAttribute('aria-expanded','false');
  document.removeEventListener('click',_stOut);
  document.removeEventListener('keydown',_stEsc);
}
function styleToggle(){
  if(typeof _currentUser!=='undefined'&&_currentUser&&_currentUser.role!=='admin') return;
  var p=$('stylePanel'),b=$('styleBtn'); if(!p) return;
  if(p.classList.contains('open')){ styleClose(); return; }
  if(typeof umClose==='function') umClose();
  var np=$('ntPanel'); if(np) np.classList.remove('open');
  p.classList.add('open');
  if(b) b.setAttribute('aria-expanded','true');
  setTimeout(function(){
    document.addEventListener('click',_stOut);
    document.addEventListener('keydown',_stEsc);
  },0);
}
/* Автообновление открытой вкладки при выходе новой сборки на сервере (ПК и мобильный браузер). */
var _updLastChk=0,_updBusy=false;
function _appVerSig(srcHtml){
  function pick(re){var m=re.exec(srcHtml);return m?m[1]:''}
  return [pick(/app\.min\.css\?v=([0-9a-zA-Z]+)/),pick(/icons\.min\.css\?v=([0-9a-zA-Z]+)/),
          pick(/app-core\.min\.js\?v=([0-9a-zA-Z]+)/),pick(/app-ui\.min\.js\?v=([0-9a-zA-Z]+)/)].join('|');
}
function _appLoadedSig(){
  function v(sel,re){var el=document.querySelector(sel);var m=el&&re.exec(el.getAttribute('src')||el.getAttribute('href')||'');return m?m[1]:''}
  return [v('link[href*="app.min.css"]',/v=([0-9a-zA-Z]+)/),v('link[href*="icons.min.css"]',/v=([0-9a-zA-Z]+)/),
          v('script[src*="app-core.min.js"]',/v=([0-9a-zA-Z]+)/),v('script[src*="app-ui.min.js"]',/v=([0-9a-zA-Z]+)/)].join('|');
}
async function _checkAppUpdate(force){
  var now=Date.now();
  if(_updBusy||(!force&&now-_updLastChk<60000))return;
  _updBusy=true;_updLastChk=now;
  try{
    var r=await fetch('/?_='+now,{cache:'no-store'});
    if(!r.ok)return;
    var srv=_appVerSig(await r.text()),cur=_appLoadedSig();
    if(!srv.replace(/\|/g,'')||!cur.replace(/\|/g,'')||srv===cur)return;
    if(document.querySelector('.overlay.open'))return;
    if(typeof _valOk!=='undefined'&&_valOk&&Object.keys(_valOk).length)return;
    var tried='';try{tried=sessionStorage.getItem('sgm_reload_ver')||''}catch(e){}
    if(tried===srv)return;
    try{sessionStorage.setItem('sgm_reload_ver',srv)}catch(e){}
    try{if(window.caches&&caches.keys)caches.keys().then(function(ks){ks.forEach(function(k){caches.delete(k)})}).catch(function(){})}catch(e){}
    if(typeof toast==='function')toast('Доступна новая версия — обновляю…','i');
    setTimeout(function(){location.reload()},350);
  }catch(e){}finally{_updBusy=false}
}
document.addEventListener('visibilitychange',function(){if(!document.hidden)_checkAppUpdate(false)});
document.addEventListener('DOMContentLoaded',function(){applyTheme()});
function setUiPref(key,val){
  if(val==='auto') localStorage.removeItem('ui.'+key); else localStorage.setItem('ui.'+key,val);
  if(key==='theme') _persistUserUiPrefs({uiTheme:val==='dark'?'dark':'light'});
  applyTheme();
}
(function(){
  /* Перенос старых ключей настроек (theme → ui.theme, ui.motion не нужен). */
  var old=localStorage.getItem('theme');
  if(old && !localStorage.getItem('ui.theme')){ localStorage.setItem('ui.theme',old); localStorage.removeItem('theme'); }
  localStorage.removeItem('ui.motion');
  setTimeout(function(){applyTheme()},0);
})();
/* Кнопки и пункты меню не забирают фокус при клике мышью: сканер ШК —
   это клавиатура, и при каждом скане на последней нажатой кнопке
   вспыхивало бы кольцо :focus-visible. Tab работает штатно. */
document.addEventListener('mousedown',function(e){
  var t=e.target;
  if(!t||!t.closest)return;
  if(t.closest('input,select,textarea,[contenteditable="true"]'))return;
  if(t.closest('button,.btn,.nav-item'))e.preventDefault();
});

/* Колесо мыши меняет значение number-поля в фокусе — снимаем фокус,
   чтобы вес/срок не портились случайной прокруткой. */
document.addEventListener('wheel',function(e){
  var el=document.activeElement;
  if(el&&el.tagName==='INPUT'&&el.type==='number'){el.blur()}
},{passive:true});
/* ══ CADESPLUGIN LOADER ══ */
window._noCades=true;
function _loadCades(){
  return new Promise(r=>{
    if(typeof cadesplugin!=='undefined'){window._noCades=false;r(true);return}
    const s=document.createElement('script');
    s.src='https://www.cryptopro.ru/sites/default/files/products/cades/cadesplugin_api.js';
    s.onload=()=>{window._noCades=false;console.log('[CAdES] Плагин загружен');r(true)};
    s.onerror=()=>{console.warn('[CAdES] Плагин не доступен');r(false)};
    document.head.appendChild(s);
  });
}

/* ══ NAV ══ */
var SEC={home:['Главная','Выберите, что нужно сделать'],dash:['Главная','Сводка по кодам маркировки'],devices:['Устройства','Управление весовым оборудованием МАССА-К'],suz:['Подключение СУЗ','Настройка интеграции с Честный знак'],catalog:['Каталог товаров','Карточки из национального каталога'],orders:['Заказы КМ','Заказы на эмиссию кодов маркировки'],stock:['Остаток КМ','Коды маркировки, доступные для выгрузки в весы'],upload:['Загрузка КМ в весы','Передача кодов на весовое оборудование'],download:['Выгрузка с весов','Получение результатов взвешивания'],party:['Партионный учёт','Резервирование номеров производственных партий в ГИС МТ'],vsd:['Ветеринарные документы','Производственные ВСД из «Меркурия»'],report:['Отчёт о нанесении','Подтверждение нанесения КМ'],circ:['Ввод в оборот','Финальный этап маркировки'],'circ-out':['Вывод из оборота','Списание, розничная продажа, утилизация и другие причины'],agg:['Агрегация','Коды пачек в коробку с КИТУ — документ «Формирование упаковки» в ГИС МТ'],'hist-dl':['Последние выгрузки с весов','История выгрузок с весов'],validation:['Валидация','Проверка кодов маркировки сканером ШК'],'hist-valrep':['Отчёты валидации','Сохранённые результаты проверки кодов'],'hist-util':['Отчёты о нанесении','История отчётов'],'hist-circ':['Отчёты о вводе в оборот','История ввода в оборот'],'hist-withdraw':['Отчёты о выводе из оборота','История вывода из оборота'],'users':['Пользователи','Управление пользователями системы'],'settings':['Настройки','Устройства, подключение СУЗ и пользователи'],'labels':['Шаблоны','Разметка этикеток для термопринтера — DataMatrix и другие поля'],'weigh':['Взвешивание и печать','Вес с терминала «Тензо-М» → этикетка с кодом маркировки на термопринтер'],'shop-home':['Главная','Отчёты о выводе из оборота'],'shop':['Вывод из оборота','Новый отчёт: сканирование кодов, причина и дата'],'shop-reps':['Мои отчёты','Отчёты о выводе из оборота и их статус отправки'],'shop-check':['Проверка КМ','Статус кода маркировки в ГИС МТ'],'upd':['Сборка для УПД','Отчёты с терминалов сбора данных'],'shop-admin':['Отчёты магазинов','Отчёты о выводе из оборота от магазинов — подпись и отправка в ГИС МТ']};
/* Готовность раздела после nav(): «Нанесение» и «Оборот» заполняют форму
   асинхронно (ждут список выгрузок). Кто сразу выбирает там отчёт или
   выгрузку, сначала ждёт _secReady — иначе заполнение сбросит выбор. */
var _secReady=Promise.resolve();
function _dlReady(){return (typeof dlHist!=='undefined'&&dlHist&&dlHist.length)?Promise.resolve():lDlHist().catch(function(){})}
function nav(n){
  /* Запрещённые разделы оператора. 'labels' не входит: туда ведёт кнопка
     «На принтер» (sqSendToPrinter в orders.js); пункт меню и вкладка
     «Шаблоны» у оператора скрыты через admin-only. */
  /* Магазину доступны только его разделы: главная с плитками, новый отчёт и «Мои отчёты». */
  if(_currentUser&&_currentUser.role==='shop'){if(['shop-home','shop','shop-reps','shop-check'].indexOf(n)<0)n='shop-home';}
  else if(_currentUser&&_currentUser.role==='operator'){
    var opForbidden=['dash','settings','catalog','orders','party','vsd','report','hist-util','circ','hist-circ','circ-out','agg','hist-withdraw','shop-admin','upd'];
    if(opForbidden.indexOf(n)>=0){n='home';}
    /* Без выданных весов разделы загрузки/выгрузки оператору не нужны. */
    if((n==='upload'||n==='download'||n==='hist-dl')&&!((_currentUser.devices||[]).length)){n='home';}
    /* Без выданных терминалов «Тензо-М» нет и экрана взвешивания. */
    if(n==='weigh'&&!((_currentUser.terminals||[]).length)){n='home';}
  }else if(n==='home'){n='dash';}
  if(n==='shop-check'&&_currentUser&&_currentUser.role==='admin'){n='dash';}   /* у администратора проверка кода — на главной */
  if((n==='shop'||n==='shop-reps'||n==='shop-home'||n==='shop-check')&&_currentUser&&_currentUser.role!=='shop'){n=_currentUser.role==='admin'?'shop-admin':'home';}   /* главная с плитками — только у оператора */
  if(n!=='weigh'&&$('s-weigh')?.classList.contains('active')&&typeof wgLeave==='function')wgLeave();   /* ушли с экрана взвешивания — сброс автопечати */
  document.querySelectorAll('.section').forEach(s=>s.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(x=>x.classList.remove('active'));
  $('s-'+n)?.classList.add('active');$('n-'+n)?.classList.add('active');
  document.documentElement.classList.toggle('op-on-home',n==='home'||n==='shop-home');
  document.documentElement.classList.remove('op-boot');   /* см. инлайн-скрипт в <head> */
  $('tT').textContent=SEC[n]?.[0]||'';$('tS').textContent=SEC[n]?.[1]||'';
  _tbHead(n);
  setTimeout(_tbH,0);
  /* Новый раздел открывается с начала, а не в прокрутке прошлого. */
  document.querySelector('.main')?.scrollTo(0,0);
  /* Автообновление заказов, пока раздел открыт: КМ из СУЗ забирает
     фоновая задача сервера (suz_orders.py). */
  if(_ordersRefreshT){clearInterval(_ordersRefreshT);_ordersRefreshT=null;}
  if(n!=='settings')suzTokenWatchStop(); /* индикатор токенов живёт только внутри настроек */
  if(n==='orders'){lOrd();_ordersRefreshT=setInterval(lOrd,15000);}
  if(n==='catalog')rCat();if(n==='stock')lStock();if(n==='upload')uPop();if(n==='download'){dlPop();lDlHist();setTimeout(function(){syncLogCardHeight('dlParamsCard','dlLogCard');},0)}if(n==='party')partyPop();if(n==='vsd')vsdPop();if(n==='report'){_secReady=_dlReady().then(rPop);lUtilHist()};if(n==='circ'){_secReady=_dlReady().then(ccPop);lCircHist()}if(n==='circ-out'){coPop();lWithdrawHist()}if(n==='shop')shopPop();if(n==='shop-home')shopHomeRender();if(n==='shop-reps')shopLoadReports();if(n==='shop-check')shopCkOpen();if(n==='shop-admin')shopAdmLoad();if(n==='upd')updLoad();if(n==='hist-dl'){dlReportClose();lDlHist();}if(n==='validation'){if(_valIsOperator())valFsToggle(true);if(!_valSkipLoad){lDlHist().then(function(){valPop()})}else{_valSkipLoad=false;}};if(n==='hist-util')lUtilHist();if(n==='hist-circ')lCircHist();if(n==='hist-withdraw')lWithdrawHist();if(n==='hist-valrep')lValSessions();if(n==='settings')settingsHome();if(n==='labels')lblPop();if(n==='weigh')wgPop();if(n==='agg')agPop();if(n==='home')opHomeRender();if(n==='dash')dashRender();if(n==='upload'||n==='download')setTimeout(scStatsUpd,300);if(n==='upload'||n==='download')setTimeout(scDevCheckVisible,60);
}
var _ordersRefreshT=null;

/* ══ SETTINGS TABS (Устройства / Подключение СУЗ / Пользователи) ══ */
var _settingsCurTab='devices';
/* Подвкладки «Весы»/«Принтеры»/«ТСД» внутри «Настройки → Устройства»;
   видимость наследуют от #s-settings (admin-only). */
var _devCurTab='scales';
function devTab(tab){
  _devCurTab=tab;
  document.querySelectorAll('.dev-pane').forEach(function(p){p.classList.remove('active');});
  document.querySelectorAll('.dev-tab').forEach(function(t){t.classList.remove('active');});
  var pane=$('dev-'+tab); if(pane) pane.classList.add('active');
  var btn=document.querySelector('.dev-tab[data-tab="'+tab+'"]'); if(btn) btn.classList.add('active');
  if(tab==='scales') lDevs().then(function(){devPingAll()});
  else if(tab==='printers') lLblPrinters();
  else if(tab==='tsd') lTsd();
  else if(tab==='terms') lTerminals();
}
/* Возврат к плитке разделов настроек. */
function settingsHome(){
  document.querySelectorAll('.settings-pane').forEach(function(p){p.classList.remove('active');});
  var tiles=$('settingsTiles'); if(tiles) tiles.style.display='';
  var bar=$('settingsBackBar'); if(bar) bar.style.display='none';
  suzTokenWatchStop();
  if(typeof sysTileLoad==='function')sysTileLoad();
}
function settingsTab(tab){
  _settingsCurTab=tab;
  /* .settings-tab не трогаем: этот класс используется в «Валидации». */
  document.querySelectorAll('.settings-pane').forEach(function(p){p.classList.remove('active');});
  var pane=$('s-'+tab); if(pane) pane.classList.add('active');
  /* Название раздела берём с самой плитки. */
  var tiles=$('settingsTiles'); if(tiles) tiles.style.display='none';
  var bar=$('settingsBackBar'); if(bar) bar.style.display='flex';
  var tile=document.querySelector('.settings-tile[data-tab="'+tab+'"]');
  var nm=$('settingsCurName');
  if(nm) nm.textContent=tile?(tile.querySelector('.settings-tile-name')||{}).textContent||'':'';
  if(tab==='devices') devTab(_devCurTab||'scales');
  else if(tab==='suz'){lSuz();suzTokenWatchStart();}
  else if(tab==='vetis') lVetis();
  else if(tab==='users') lUsers();
  else if(tab==='db') dbLoadStats();
  else if(tab==='log') lLogs();
  else if(tab==='sys') sysLoad();
  if(tab!=='suz')suzTokenWatchStop();
}

/* Дату производства, исправленную вручную, автоподстановка
   (_fillProdDateFromSource в report.js) больше не перезатирает. */
document.addEventListener('input',function(e){
  if(e.target&&(e.target.id==='rProdDate'||e.target.id==='ccProdDate'))e.target.dataset.userEdited='1';
});

/* ══ WS ══ */
function wsInit(){const p=location.protocol==='https:'?'wss':'ws';ws=new WebSocket(`${p}://${location.host}/ws/${sid}`);ws.onclose=()=>setTimeout(wsInit,3000);ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==='log')aLog(wsM==='dl'?'dlLog':'uLog',m.msg);if(m.type==='progress'){wsM==='up'?sProg('uBar','uPT','uPP',m.val,m.text):sProg('dlBar','dlPT','dlPP',m.val,m.text)}if(m.type==='done')wsDone(m)}}
function wsDone(m){if(wsM==='up'){$('uBtn').disabled=false;toast(m.msg,m.ok?'s':'e');{var _dv=$('uDev');var _dn=_dv&&_dv.selectedIndex>=0?_dv.options[_dv.selectedIndex].text:'';var _q=(typeof _uPick!=='undefined'&&_uPick)?_uPick.qty:0;opFlash(m.ok?(_q?('Загружено '+_q+' КМ'):'Загрузка завершена'):'Загрузка не удалась',m.ok?(_dn?('на '+_dn):''):(m.msg||''),m.ok?'ok':'err')}}else if(wsM==='dl'){if(m.ok){dlId=m.download_id;$('dlRes').innerHTML=`<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>${esc(m.msg)}</span>`;toast('Выгрузка завершена','s');if(!dlId)setTimeout(pdCheckMissing,1000);if(dlId){var _did=dlId,_msg=m.msg||'';askProdDateModal(_did).then(function(pd){opFlash('Выгрузка завершена',_msg+' · дата производства '+_fmtDMY(pd),'ok',true);setTimeout(function(){dlShowReport(_did)},2300)})}else opFlash('Выгрузка завершена',m.msg||'','ok',true);}else{$('dlRes').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(m.msg)}</span>`;opFlash('Выгрузка не удалась',m.msg||'','err')}}wsM=null}
function aLog(id,msg){const a=$(id);if(!a)return;const s=String(msg||'');const c=(s.includes('❌')||/ошибк|не удалось|отклон/i.test(s))?'l-err':(s.includes('✅')||/готово|успеш|принят|создан/i.test(s))?'l-ok':(s.includes('⚠')||/вниман|предупрежд/i.test(s))?'l-w':'l-i';const clean=s.replace(/^[\s✅❌⚠️⚠🔄📄🚫🔒📦📥⚖️🛰✔✖]+/u,'');a.insertAdjacentHTML('beforeend',`<span class="${c}">${esc(clean)}</span>\n`);a.scrollTop=a.scrollHeight}
function sProg(b,t,p,v,tx){const pc=Math.round(v*100);$(b).style.width=pc+'%';if(tx)$(t).textContent=tx;$(p).textContent=pc+'%'}
function clr(id){$(id).innerHTML='<span class="l-i">— Очищено —</span>'}
/* Невидимый разделитель GS в кодах маркировки показываем меткой «GS», а не «каракулей». */
function _gsHtml(s){return esc(String(s==null?'':s)).replace(/\x1d/g,'<span class="gs-mark">GS</span>')}
/* plain — без подсказки по ошибкам ГИС МТ (сообщения оборудования: весы, принтеры). */
var _TOAST_IC={s:'ic-check',e:'ic-x-circle',w:'ic-warn',i:'ic-info'};
function toast(m,t='i',ms=3000,plain=false){const e=document.createElement('div');e.className=`toast toast-${t}`;const clean=String(m==null?'':m).replace(/^[\s✅❌⚠️⚠🔄📄🚫🔒📦📥⚖️🛰✔✖]+/u,'');
  const row=document.createElement('div');row.className='toast-row';
  const ic=document.createElement('i');ic.className='ic '+(_TOAST_IC[t]||'ic-info')+' toast-ic';
  const tx=document.createElement('span');tx.className='toast-msg';
  if(/\x1d/.test(clean))tx.innerHTML=_gsHtml(clean);else tx.textContent=clean;
  row.appendChild(ic);row.appendChild(tx);e.appendChild(row);
  /* Ошибка ГИС МТ / СУЗ — под текстом, что это значит и что сделать (gismt-errors.js) */
  if(t==='e'&&!plain&&typeof gmExplain==='function'&&/ГИС|СУЗ|true.?api|http|status|ответ|отклон|не принят|reject|error|ошибк/i.test(clean)){const x=gmExplain(clean);if(x&&!x.unknown){const h=document.createElement('div');h.className='toast-gm';h.innerHTML='<b>'+esc(x.title)+'</b><span>'+esc(x.hint)+'</span>';e.appendChild(h);ms=Math.max(ms,8000)}}
  $('toastArea').appendChild(e);setTimeout(()=>{e.style.opacity='0';setTimeout(()=>e.remove(),300)},ms)}

/* ══ ДИАЛОГ «ДАТА ПРОИЗВОДСТВА ПАРТИИ» ══
   После выгрузки с весов: дата производства может отличаться от даты
   выгрузки, поэтому спрашиваем; дальше она подставляется в «Нанесение»
   и «Ввод в оборот». Поле обязательное. */
/* Окна даты производства идут по очереди: если выгрузок без даты несколько,
   второе окно не перекрывает первое. info — какая это выгрузка (товар, кол-во, время). */
var _pdChain=Promise.resolve();
function _pdInfo(d){
  if(!d)return '';
  var t=(d.createdAt||'').substring(0,16).replace('T',' ');
  return (d.name||d.gtin||'Выгрузка')+(d.count?' · '+d.count+' КМ':'')+(d.totalWeight?' · '+(d.totalWeight/1000).toFixed(3)+' кг':'')+(t?' · выгружено '+_fmtDMY(t.substring(0,10))+' '+t.substring(11,16):'');
}
function askProdDateModal(downloadId,prefill,info){
  var p=_pdChain.then(function(){return _askProdDateOnce(downloadId,prefill,info)});
  _pdChain=p.catch(function(){});
  return p;
}
function _askProdDateOnce(downloadId,prefill,info){
  return new Promise(function(resolve){
    var inf=$('prodDateModalInfo');if(inf){inf.textContent=info||'';inf.style.display=info?'':'none'}
    var tx=$('prodDateModalText');if(tx)tx.textContent=!downloadId?'Укажите дату производства партии.'
      :(info?'У этой выгрузки с весов не указана дата производства. Укажите её — она нужна для отчёта о нанесении и ввода в оборот.'
            :'Выгрузка с весов завершена. Укажите дату производства этой партии — она может отличаться от сегодняшней даты выгрузки.');
    var inp=$('prodDateModalInp');inp.value=prefill||_isoDay(new Date());
    var _m=$('prodDateModal');if(_m&&_m.parentNode!==document.body)document.body.appendChild(_m);
    setTimeout(function(){try{inp.focus()}catch(e){}},60);
    $('prodDateModal').classList.add('open');
    var okBtn=$('prodDateModalOkBtn');
    async function onOk(){
      var val=inp.value;
      if(!val){toast('Укажите дату производства','e');return}
      /* Без downloadId (valSave) дата уходит в сам отчёт валидации. С ним —
         сохраняем на сервере и закрываем окно только при успехе, иначе дата
         терялась молча при сбое сети. */
      if(downloadId){
        okBtn.disabled=true;
        var saved=false;
        try{var r=await(await fetch(`/api/downloads/${downloadId}/production-date`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({productionDate:val})})).json();saved=!!(r&&r.ok)}catch(e){}
        okBtn.disabled=false;
        if(!saved){toast('Дата не сохранена — нет связи с сервером. Нажмите «Сохранить» ещё раз','e',6000);return}
      }
      okBtn.removeEventListener('click',onOk);
      $('prodDateModal').classList.remove('open');
      resolve(val);
    }
    okBtn.addEventListener('click',onOk);
    inp.onkeydown=function(e){if(e.key==='Enter'){e.preventDefault();onOk()}};
  });
}

/* Одна отправка документа за раз: подписание в КриптоПро идёт несколько
   секунд, и повторное нажатие увело бы в ГИС МТ дубль документа. */
var _sendBusy={};
async function _sendOnce(key,fn){
  if(_sendBusy[key]){toast('⏳ Отправка уже идёт — дождитесь результата','i');return}
  _sendBusy[key]=true;
  var btns=document.querySelectorAll('[onclick^="'+key+'("]');
  btns.forEach(function(b){b.disabled=true;b.classList.add('is-busy')});
  try{return await fn()}
  finally{_sendBusy[key]=false;btns.forEach(function(b){b.disabled=false;b.classList.remove('is-busy')})}
}
/* ══ ДИАЛОГ ПОДТВЕРЖДЕНИЯ (замена confirm()) ══
   Вопрос — заголовком, на кнопке — само действие («Удалить 3 отчёта»).
   Esc — отмена, Enter — подтверждение. */
function confirmDialog(message, opts){
  if(typeof opts === 'string'){ message = message + '\n\n' + opts; opts = {}; }
  opts = opts || {};
  var msg=String(message||'');
  var title=opts.title, body='';
  if(!title){
    var nl=msg.indexOf('\n');
    if(nl>0){title=msg.substring(0,nl).trim();body=msg.substring(nl).trim()}
    else if(msg.length<=90){title=msg;body=''}
    else{title='Подтверждение';body=msg}
  }else body=msg;
  var okClass=opts.okClass||'btn-d';
  var kind=okClass==='btn-d'?'danger':okClass==='btn-s'?'ok':'info';
  var okText=opts.okText;
  if(!okText){
    var m=/^(Удалить|Очистить|Объединить|Отправить|Снять|Отметить)/.exec(title);
    if(m){
      var w=title.replace(/[?.!]+$/,'').split(/\s+/);
      okText=/^\d+$/.test(w[1]||'')?w.slice(0,3).join(' '):(w.length<=3?w.join(' '):m[1]);
    }else okText='Подтвердить';
  }
  var icon=opts.icon||(kind==='danger'?(/^Очистить/.test(title)?'ic-broom':'ic-trash'):kind==='ok'?'ic-check':(/^Объединить/.test(title)?'ic-merge':'ic-bell'));
  return new Promise(function(resolve){
    $('confirmTitle').textContent = title;
    $('confirmMsg').textContent = body;
    $('confirmMsg').style.display = body?'':'none';
    var ic=$('confirmIc');
    if(ic){ic.className='cf-ic cf-'+kind;ic.innerHTML='<i class="ic '+icon+'"></i>'}
    var okBtn = $('confirmOkBtn');
    okBtn.textContent = okText;
    var _cb=$('confirmCancelBtn');if(_cb){_cb.textContent=opts.cancelText||'Отмена';_cb.className='btn '+(opts.cancelClass||'btn-g')}
    okBtn.className = 'btn ' + okClass;
    /* Подтверждение всегда поверх любых других окон: в конец body + свой z-index. */
    var cm=$('confirmModal');if(cm.parentNode!==document.body||cm!==document.body.lastElementChild)document.body.appendChild(cm);
    cm.classList.add('open');
    setTimeout(function(){try{okBtn.focus()}catch(e){}},50);
    function cleanup(result){
      $('confirmModal').classList.remove('open');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      document.removeEventListener('keydown', onKey, true);
      resolve(result);
    }
    function onOk(){cleanup(true);}
    function onCancel(){cleanup(false);}
    function onKey(e){
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cleanup('escResult' in opts?opts.escResult:false)}
      else if(e.key==='Enter'){e.preventDefault();e.stopPropagation();cleanup(true)}
    }
    var cancelBtn = $('confirmCancelBtn');
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    document.addEventListener('keydown', onKey, true);
  });
}

/* ══ FILE TYPES ══ */
async function lFT(){try{fts=await(await fetch('/api/file_types')).json();const o=fts.map(f=>`<option value="${f.id}" ${f.id===15?'selected':''}>${esc(f.label)}</option>`).join('');['uFT','dlFT'].forEach(id=>{const e=$(id);if(e){e.innerHTML=o;e.value='15'}})}catch{}}

/* ══ PRODUCT GROUPS ══ */
var _PG_DEFAULT='meat';
/* Справочник групп — MK_RULES.productGroups (app/core/marking_rules.py, вшит в бандл) */
async function lPG(){try{pgs=MK_RULES.productGroups.slice().sort((a,b)=>a.name.localeCompare(b.name,'ru'));const o=pgs.map(g=>`<option value="${g.alias}">${esc(g.name)}</option>`).join('');['sPG','cPG','oGrp'].forEach(id=>{const e=$(id);if(e){e.innerHTML=o;
    /* По умолчанию «Мясные изделия», если такая группа есть. */
    if(pgs.some(g=>g.alias===_PG_DEFAULT))e.value=_PG_DEFAULT;}});const f=$('cFlt');if(f)f.innerHTML='<option value="">Все группы</option>'+o}catch{}}

/* ══ SUZ ══ */
async function lSuz(){try{suzCfg=await(await fetch('/api/suz/config')).json();$('sOms').value=suzCfg.omsId||'';$('sTok').value=suzCfg.clientToken||'';$('sCon').value=suzCfg.connectionId||'';var iEl=$('sInn');if(iEl)iEl.value=suzCfg.inn||'';var pgEl=$('sPG');if(pgEl&&suzCfg.productGroup)pgEl.value=suzCfg.productGroup}catch{}}
/* Проверка ИНН организации перед сохранением/авторизацией (True API v767.0: 10 или 12 цифр). */
function _validateSuzInn(raw){
  const inn=String(raw||'').trim();
  if(inn&&!/^\d{10}(?:\d{2})?$/.test(inn))return 'ИНН организации должен состоять из 10 или 12 цифр';
  return '';
}
async function suzSave(){
  const innVal=$('sInn')?$('sInn').value.trim():(suzCfg.inn||'');
  const innErr=_validateSuzInn(innVal);
  if(innErr){toast(innErr,'e');if($('sInn'))$('sInn').focus();return}
  const c={omsId:$('sOms').value.trim(),connectionId:$('sCon').value.trim(),inn:innVal,productGroup:($('sPG')?$('sPG').value:(suzCfg.productGroup||'milk')),apiUrl:'https://suzgrid.crpt.ru',trueApiUrl:'https://markirovka.crpt.ru'};
  const res=await(await fetch('/api/suz/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(c)})).json();
  if(!res.ok){toast(res.error||'Не удалось сохранить настройки','e');return}
  /* токены сервер не меняет — перечитываем настройки целиком */
  suzCfg=await(await fetch('/api/suz/config',{cache:'no-store'})).json();
  toast('Сохранено','s');
}

/* ══ ТОКЕНЫ ══ */
/* Проактивное обновление токенов ПЕРЕД операцией с ЭЦП: подпись делается
 * до отправки, и 401 после неё заставил бы подписывать заново.
 * true — токены годны или статус проверить не удалось (тогда сработает
 * реактивный _autoReauth). */
async function _ensureFreshTokens(certIdx){
  let st;
  try{
    st=await(await fetch('/api/suz/token-status',{cache:'no-store'})).json();
  }catch(e){
    /* Статус не получен — не блокируем, 401 обработает _autoReauth. */
    console.warn('[token-status]',e);return true;
  }
  if(!st||!st.ok)return true;
  const need=(st.trueApiToken&&st.trueApiToken.needsRefresh)||(st.clientToken&&st.clientToken.needsRefresh);
  if(!need)return true;
  toast('Срок действия токена истекает — обновляю','s');
  return await _autoReauth(certIdx);
}
/* Остаток жизни токена текстом — для индикатора в настройках. */
function _tokenLeftText(sec){
  if(sec==null)return 'срок неизвестен';
  if(sec<=0)return 'истёк';
  const h=Math.floor(sec/3600),m=Math.floor((sec%3600)/60);
  return h?(h+' ч. '+m+' мин.'):(m+' мин.');
}
/* Индикатор срока жизни токенов в «Настройки → Подключение СУЗ».
 * Только показывает: обновление требует ЭЦП (может спросить PIN). */
async function suzRenderTokenStatus(){
  const box=$('sTokenStatus');if(!box)return;
  let st;
  try{st=await(await fetch('/api/suz/token-status',{cache:'no-store'})).json()}
  catch(e){box.innerHTML='';return}
  if(!st||!st.ok){box.innerHTML='';return}
  const fmtBadge=function(fmt){
    if(!fmt)return '';
    if(fmt==='UUID')
      return ' <span style="display:inline-block;padding:0 6px;margin:0 4px;border-radius:4px;font:700 10.5px/16px var(--mono,monospace);background:var(--surface2);border:1px solid var(--border);color:var(--text)" title="Актуальный формат токена True API (UUID)">UUID</span>';
    if(fmt==='JWT')
      return ' <span style="display:inline-block;padding:0 6px;margin:0 4px;border-radius:4px;font:700 10.5px/16px var(--mono,monospace);background:var(--surface2);border:1px solid var(--yellow);color:var(--yellow)" title="Устаревший формат JWT (поддержка до 31.12.2026) — нажмите «Проверить подключение»">JWT</span>';
    return ' <span style="display:inline-block;padding:0 6px;margin:0 4px;border-radius:4px;font:700 10.5px/16px var(--mono,monospace);background:var(--surface2);border:1px solid var(--border);color:var(--text-dim)">'+esc(fmt)+'</span>';
  };
  const row=function(label,t){
    if(!t)return '';
    if(t.notConfigured)return `<div style="color:var(--text-dim)">○ ${label}: не настроен (нет Connection ID)</div>`;
    if(!t.present)return `<div style="color:var(--text-dim)">○ ${label}: не получен</div>`;
    const b=fmtBadge(t.format);
    const jwtWarn=t.format==='JWT'?' (устаревший JWT — переполучите токен)':'';
    if(t.unknownExpiry)
      return `<div style="color:var(--yellow)">● ${label}:${b} срок неизвестен — обновится при следующей операции${jwtWarn}</div>`;
    const left=_tokenLeftText(t.secondsLeft);
    if(t.secondsLeft!=null&&t.secondsLeft<=0)
      return `<div style="color:var(--red)">● ${label}:${b} истёк — нажмите «Проверить подключение»</div>`;
    if(t.needsRefresh)
      return `<div style="color:var(--yellow)">● ${label}:${b} истекает через ${esc(left)} — обновится автоматически при следующей операции${jwtWarn}</div>`;
    return `<div style="color:var(--green)">● ${label}:${b} действителен ещё ${esc(left)}${jwtWarn}</div>`;
  };
  box.innerHTML=row('True API',st.trueApiToken)+row('СУЗ',st.clientToken);
}
/* Сброс токенов СУЗ и True API. Новые — «Проверить подключение» (ЭЦП). */
async function suzTokenClear(){
  if(!await confirmDialog('Сбросить токены СУЗ и True API?\nТокены и их сроки будут удалены. Пока не нажмёте «Проверить подключение» и не подпишете вход, документы в ГИС МТ не отправятся, а проверка КМ покажет статус только по данным «Честного ЗНАКа».',{okText:'Сбросить',okClass:'btn-d'}))return;
  try{
    var r=await(await fetch('/api/suz/token-clear',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({actor:_currentUser?_currentUser.login:''})})).json();
    if(!r.ok)throw new Error(r.detail||r.error||'Не удалось сбросить токены');
    suzCfg=await(await fetch('/api/suz/config',{cache:'no-store'})).json();
    var t=$('sTok');if(t)t.value='';
    var tr=$('sTestResult');if(tr)tr.innerHTML='';
    await suzRenderTokenStatus();
    toast(r.cleared?'Токены сброшены':'Токенов не было','s');
  }catch(e){toast(e.message,'e')}
}
var _suzTokenTimer=null;
function suzTokenWatchStart(){
  clearInterval(_suzTokenTimer);
  suzRenderTokenStatus();
  _suzTokenTimer=setInterval(suzRenderTokenStatus,60000);
}
function suzTokenWatchStop(){clearInterval(_suzTokenTimer);_suzTokenTimer=null}
/* «Похоже, токен истёк» — общая проверка для всех мест с автообновлением токена. */
function _isTokenExpiredError(err){
  err=(err||'').toLowerCase();
  /* 1090/1100 («Проверка учетных данных УОТ не пройдена») — одна из причин
     протухший токен СУЗ, поэтому тоже пробуем одну переавторизацию; если
     не помогло — понятная ошибка, без второй попытки. */
  return err.includes('401')||err.includes('403')||err.includes('1160')||err.includes('1090')||err.includes('1100')||
         err.includes('истек')||err.includes('истёк')||err.includes('expired')||
         err.includes('маркер')||err.includes('действителен')||err.includes('токен')||
         err.includes('unauthorized')||err.includes('авториз')||
         err.includes('данных уот')||err.includes('участник оборота товаров');
}
/* Переавторизация в ГИС МТ. Токенов ДВА, обновляем оба:
   • trueApiToken (без connectionId) — True API: каталог, баланс, проверка кодов;
   • clientToken  (с connectionId)   — СУЗ: заказы, нанесение, оборот.
   certIdx — уже выбранный сертификат, чтобы не спрашивать второй раз.
   Ждём, пока сервер отдаст новые токены, и только потом разрешаем повтор. */
async function _autoReauth(certIdx){
  if(typeof certIdx!=='number'||certIdx<0)certIdx=await _selectCert();
  if(certIdx<0)return false;
  const prevTrue=(suzCfg&&suzCfg.trueApiToken)||'';
  const prevClient=(suzCfg&&suzCfg.clientToken)||'';
  const connId=(suzCfg&&suzCfg.connectionId)||'';
  const innVal=(suzCfg&&suzCfg.inn)||'';
  const innErr=_validateSuzInn(innVal);
  if(innErr){toast(innErr,'e');return false}
  try{
    /* 1) True API */
    const a1=await _getAuthSig(certIdx);
    const r1=await(await fetch('/api/suz/auth-complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuid:a1.uuid,signature:a1.sig,inn:innVal})})).json();
    if(!r1.ok){console.warn('[reauth] True API:',r1.error);toast('True API: '+(r1.error||''),'e');return false}

    /* 2) СУЗ — только если настроен connectionId. */
    let r2=null;
    if(connId){
      const a2=await _getAuthSig(certIdx);
      r2=await(await fetch('/api/suz/auth-complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuid:a2.uuid,signature:a2.sig,connectionId:connId,inn:innVal})})).json();
      if(!r2.ok){console.warn('[reauth] СУЗ:',r2.error);toast('СУЗ: '+(r2.error||''),'e');return false}
    }

    /* 3) Ждём, пока сервер отдаст обновлённый конфиг (до ~3 секунд). */
    for(let i=0;i<10;i++){
      const cfg=await(await fetch('/api/suz/config',{cache:'no-store'})).json();
      const trueOk=cfg&&cfg.trueApiToken&&cfg.trueApiToken!==prevTrue;
      const clientOk=!connId||(cfg&&cfg.clientToken&&cfg.clientToken!==prevClient);
      if(trueOk&&clientOk){suzCfg=cfg;_refreshTokenIndicator();return true}
      await new Promise(function(res){setTimeout(res,300)});
    }
    console.warn('[reauth] новые токены не появились в конфиге за 3 с');
    return false;
  }catch(e){console.warn('[reauth]',e);toast('Обновление токена: '+(e&&e.message||e),'e');return false}
}
/* Обновить индикатор срока токенов, если открыты настройки СУЗ. */
async function _refreshTokenIndicator(){
  if(_settingsCurTab==='suz')await suzRenderTokenStatus();
}

/* Экранная клавиатура (iOS не уменьшает окно): её высота — в --kb,
   шторки поднимаются над ней, а не уходят под неё. */
(function(){
  var vv=window.visualViewport;if(!vv)return;var last='';
  function upd(){var kb=vv.scale>1.05?0:Math.round(innerHeight-vv.height-vv.offsetTop),v=kb>60?kb+'px':'0px';
    if(v!==last){last=v;document.documentElement.style.setProperty('--kb',v)}}
  vv.addEventListener('resize',upd);vv.addEventListener('scroll',upd);
})();
