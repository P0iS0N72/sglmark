/* ══ СКЕЛЕТОНЫ ВМЕСТО «Загрузка...» ══
   Заглушки «Загрузка…» в таблицах и списках автоматически заменяются
   мерцающими полосками. */
function skelLines(n){
  var h='';for(var i=0;i<(n||3);i++)h+='<div class="sk-row"><span class="sk sk-a"></span><span class="sk sk-b"></span><span class="sk sk-c"></span></div>';
  return '<div class="sk-wrap">'+h+'</div>';
}
function _skelize(root){
  (root||document).querySelectorAll('tr.tbl-empty td,td.pn-empty,.sc2-muted,#valSavedList>.empty').forEach(function(el){
    if(el._sk)return;
    if(!/Загрузка/.test(el.textContent||''))return;
    el._sk=true;
    el.innerHTML=skelLines(el.tagName==='TD'?4:2);
  });
}
document.addEventListener('DOMContentLoaded',function(){
  _skelize();
  var t=null;
  new MutationObserver(function(){clearTimeout(t);t=setTimeout(function(){_skelize()},10)}).observe(document.body,{childList:true,subtree:true});
});

/* ══ ПУСТЫЕ СОСТОЯНИЯ — единая заглушка во всех разделах ══
   Простая строка раздела («Пусто», «Ничего не найдено», «❌ …») превращается
   в заглушку одного из трёх видов: пусто, не найдено по фильтру, ошибка.
   Загрузку рисует _skelize. */
var _ES_SEC={
  'catalog':      {ic:'box',      s:'Добавьте товар вручную или загрузите карточки из Национального каталога', a:'Добавить товар', f:'cm(1)', admin:1},
  'orders':       {ic:'clipboard',s:'Создайте заказ на эмиссию кодов маркировки в СУЗ', a:'Создать заказ', f:'om(1)', admin:1},
  'stock':        {ic:'stack',    s:'Коды появятся здесь после заказа и получения в СУЗ', op:{t:'Нет доступных товаров', s:'Администратор ещё не открыл вам доступ к остатку'}},
  'hist-dl':      {ic:'download', s:'Здесь появятся выгрузки кодов с весов'},
  'hist-util':    {ic:'chart',    s:'Отчёты появятся после отправки нанесения'},
  'hist-circ':    {ic:'cycle',    s:'Отчёты появятся после ввода кодов в оборот'},
  'hist-withdraw':{ic:'undo',     s:'Отчёты появятся после вывода кодов из оборота'},
  'hist-valrep':  {ic:'clipboard',s:'Отчёт появится после сохранения проверки КМ'},
  'party':        {ic:'batch',    s:''},
  'vsd':          {ic:'doc',      s:''},
  'settings':     {ic:'db',       s:''},
  'labels':       {ic:'printer',  s:''},
  'report':       {ic:'chart',    s:''},
  'circ':         {ic:'cycle',    s:''},
  'circ-out':     {ic:'undo',     s:''}
};
function esResetFilters(btn){
  var card=btn.closest('.card')||btn.closest('.section');if(!card)return;
  card.querySelectorAll('.flt-bar input,.flt-bar select,.date-flt input').forEach(function(el){
    if(el.type==='checkbox'||el.type==='radio')return;
    if(el.tagName==='SELECT'){if(el.selectedIndex!==0){el.selectedIndex=0;el.dispatchEvent(new Event('change',{bubbles:true}))}}
    else if(el.value){el.value='';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}
  });
  /* Остаток: активная плитка KPI тоже фильтр */
  var on=card.closest('.section')&&card.closest('.section').querySelector('.st-kpi.on');
  if(on&&on!==card.closest('.section').querySelector('.st-kpi'))on.click();
}
function esRetry(btn){
  var card=btn.closest('.card');if(!card)return;
  var r=card.querySelector('.card-h .btn-refresh,.card-h button .ic-refresh');
  if(r)(r.closest('button')||r).click();
}
function esHtml(kind,ic,t,s,act){
  return '<div class="es es-'+kind+'"><div class="es-ic"><i class="ic ic-'+ic+'"></i></div>'
    +'<div class="es-t">'+t+'</div>'+(s?'<div class="es-s">'+s+'</div>':'')
    +(act?'<div class="es-a">'+act+'</div>':'')+'</div>';
}
function _emptyize(root){
  (root||document).querySelectorAll('tr.tbl-empty>td,td.pn-empty,#valSavedList>.empty,.card-b>.empty,.section .empty').forEach(function(el){
    if(el._es===el.innerHTML)return;
    if(el.querySelector('.es,.sk-wrap'))return;
    var txt=(el.textContent||'').replace(/\s+/g,' ').trim();
    if(!txt||/Загрузка|⏳|Запрос в|обрабатывается/.test(txt))return;
    var sec=el.closest('.section');var sid=sec?sec.id.replace(/^s-/,''):'';
    var cfg=_ES_SEC[sid]||{ic:'grid',s:''};
    var isOp=document.documentElement.getAttribute('data-role')==='operator'||(window._currentUser&&_currentUser.role==='operator');
    var isErr=/❌|Ошибка|Не удалось|ошибк/.test(txt)||!!el.querySelector('[style*="--red"]')||/--red/.test(el.getAttribute('style')||'');
    var isFlt=/Ничего не найдено|не найден|под этот фильтр|с такой дат|в этой категории/i.test(txt);
    var html;
    var card=el.closest('.card');
    if(isErr){
      var hasR=card&&card.querySelector('.card-h .btn-refresh,.card-h button .ic-refresh');
      html=esHtml('err','close',esc(txt.replace(/^❌\s*/,'')),'Проверьте подключение и попробуйте ещё раз',
        hasR?'<button type="button" class="btn btn-g btn-sm" onclick="esRetry(this)"><i class="ic ic-refresh"></i> Повторить</button>':'');
    }else if(isFlt){
      var ft=txt,fs='Измените условия поиска или сбросьте фильтры',fd=txt.indexOf(' — ');if(fd>0){ft=txt.slice(0,fd);fs=txt.slice(fd+3);fs=fs.charAt(0).toUpperCase()+fs.slice(1)}
      html=esHtml('flt','search',esc(ft),esc(fs),
        '<button type="button" class="btn btn-g btn-sm" onclick="esResetFilters(this)"><i class="ic ic-broom"></i> Сбросить фильтр</button>');
    }else{
      var t=txt,s=cfg.s,act='';
      if(isOp&&cfg.op){t=cfg.op.t;s=cfg.op.s}
      if(/^Пусто$/.test(t))t='Здесь пока ничего нет';
      var dash=t.indexOf(' — ');if(dash>0){var tail=t.slice(dash+3);t=t.slice(0,dash);s=tail.charAt(0).toUpperCase()+tail.slice(1)}
      if(cfg.a&&!isOp)act='<button type="button" class="btn btn-p btn-sm" onclick="'+cfg.f+'"><i class="ic ic-plus"></i> '+cfg.a+'</button>';
      var oi=el.querySelector('.empty-i .ic,i.ic');var ic=cfg.ic;
      if(oi){var m=/ic-([a-z0-9-]+)/.exec(oi.className.baseVal||oi.className||'');if(m&&m[1]!=='ic')ic=m[1]}
      html=esHtml('none',ic,esc(t),s,act);
    }
    if(el.classList.contains('empty')){el.classList.add('es-host')}
    el.innerHTML=html;el._es=el.innerHTML;
    if(el.tagName==='TD'){el.removeAttribute('style');el.classList.add('es-td')}
  });
}
document.addEventListener('DOMContentLoaded',function(){
  _emptyize();
  var t=null;
  new MutationObserver(function(){clearTimeout(t);t=setTimeout(function(){_emptyize()},30)}).observe(document.body,{childList:true,subtree:true});
});

/* ══ КРУПНЫЙ РЕЖИМ ОПЕРАТОРА ══
   Для сенсорного экрана: интерфейс увеличивается пропорционально.
   Запоминается на устройстве, а не в учётной записи. Масштаб — по ширине
   экрана (~1200 px), от 1,2 до 1,8; окна — пока помещаются по высоте. */
function _opZoomCalc(){
  var w=window.innerWidth||1280,h=window.innerHeight||800;
  var z=Math.max(1.2,Math.min(1.8,w/1200));
  var tz=Math.max(1.12,Math.min(1.5,w/1350));
  var mz=Math.max(1.05,Math.min(z,h/780));
  var r=document.documentElement.style;
  r.setProperty('--opz',z.toFixed(3));r.setProperty('--opz-tb',tz.toFixed(3));r.setProperty('--opz-m',mz.toFixed(3));
}
_opZoomCalc();window.addEventListener('resize',_opZoomCalc);
function _opBigApply(on){
  _opZoomCalc();
  document.documentElement.classList.toggle('op-big',!!on);
  setTimeout(_tbH,0);
  var b=$('umBigBtn');if(b){b.classList.toggle('on',!!on);b.setAttribute('aria-checked',on?'true':'false')}
}
function opBigToggle(){
  var on=!document.documentElement.classList.contains('op-big');
  _opBigApply(on);
  try{localStorage.setItem('sgOpBig',on?'1':'0')}catch(e){}
  toast(on?'Крупный режим включён':'Крупный режим выключен','s');
}
(function(){var on=false;try{on=localStorage.getItem('sgOpBig')==='1'}catch(e){}
  if(on)document.documentElement.classList.add('op-big');
  document.addEventListener('DOMContentLoaded',function(){_opBigApply(on)});})();

/* Клик по логотипу (кроме кнопки сворачивания меню) — на главную. */
function logoHome(e){
  if(e&&e.target&&e.target.closest&&e.target.closest('.sidebar-toggle'))return;
  nav(_currentUser&&_currentUser.role==='admin'?'dash':'home');
}

/* ══ ШАПКА РАЗДЕЛА: ИКОНКА И «ХЛЕБНЫЕ КРОШКИ» ══
   Иконка — как у пункта бокового меню, группа — из заголовка его группы. */
var _TB_EXTRA={dash:['ic-grid','Главная'],home:['ic-grid','Главная'],'shop-home':['ic-grid','Главная'],shop:['ic-undo','Вывод из оборота'],'shop-reps':['ic-clipboard-check','Мои отчёты'],'shop-check':['ic-km-check','Проверка КМ'],settings:['ic-gear','Настройки']};
function _tbHead(n){
  var ic=$('tIc'),cr=$('tCrumbs');if(!ic||!cr)return;
  var item=$('n-'+n),icon='',group='';
  if(item){var i=item.querySelector('.ni .ic');if(i)icon=(i.className.baseVal||i.className).replace(/\bic\b/,'').trim();
    var sec=item.closest('.nav-group')&&item.closest('.nav-group').querySelector('.nav-section-t');if(sec)group=sec.textContent.trim()}
  if(!icon&&_TB_EXTRA[n])icon=_TB_EXTRA[n][0];
  ic.className='tb-ic sec-'+n;ic.innerHTML=icon?'<i class="ic '+icon+'"></i>':'';
  var isAdmin=!!(_currentUser&&_currentUser.role==='admin');
  if(!isAdmin||n==='home'||!SEC[n]){cr.innerHTML='';cr.style.display='none';return}
  cr.style.display='';
  /* На главной строка тоже есть — чтобы шапка не меняла высоту. */
  if(n==='dash'){cr.innerHTML='<b>Главная</b>';return}
  cr.style.display='';
  var t=(SEC[n]&&SEC[n][0])||'';
  cr.innerHTML='<a href="#" onclick="event.preventDefault();nav(\'dash\')">Главная</a>'+(group?'<span class="tb-sep">›</span><span>'+esc(group.charAt(0)+group.slice(1).toLowerCase())+'</span>':'')+'<span class="tb-sep">›</span><b>'+esc(t)+'</b>';
}

/* ══ ЭКРАН ВХОДА: ПРИВЕТСТВИЕ И ФОН ══ */
document.addEventListener('DOMContentLoaded',function(){
  var h=new Date().getHours(),hi=$('lgHi');
  if(hi)hi.textContent=h<5?'Доброй ночи':h<12?'Доброе утро':h<18?'Добрый день':'Добрый вечер';
  _lgFill($('lgBg'),26);_lgFill($('appBg'),30);
});
function _lgFill(bg,n){
  if(!bg||bg.childNodes.length)return;
  var html='';
  for(var i=0;i<n;i++){
    var sz=6+Math.round(Math.random()*22),x=Math.random()*100,y=Math.random()*100,d=14+Math.random()*22,dl=-Math.random()*d,o=.05+Math.random()*.16,r=Math.random()<.5;
    html+='<span style="left:'+x.toFixed(1)+'%;top:'+y.toFixed(1)+'%;width:'+sz+'px;height:'+sz+'px;opacity:'+o.toFixed(2)+';animation-duration:'+d.toFixed(1)+'s;animation-delay:'+dl.toFixed(1)+'s'+(r?';animation-direction:reverse':'')+'"></span>';
  }
  bg.innerHTML=html;
}

/* ══ ТАБЛИЦЫ: закреплённая шапка, подсветка колонки, сортировка по клику ══
   Кроме карточек истории (.hc-table), остатка (#stockTB) и таблиц в окнах.
   Сортируются строки текущей страницы; сортировка переживает перерисовку. */
function _tblEligible(t){
  return t.closest('.section')&&!t.closest('.overlay')&&!t.classList.contains('hc-table')&&!t.classList.contains('sh-tbl')&&!t.classList.contains('cw-tbl')
    &&!t.querySelector('#stockTB')&&t.tHead&&t.tBodies.length;
}
function _cellVal(td){
  if(!td)return '';
  var tx=(td.innerText||td.textContent||'').replace(/\s+/g,' ').trim();
  var m=/^(\d{2})\.(\d{2})\.(\d{2,4})(?:,?\s+(\d{1,2}):(\d{2}))?/.exec(tx);
  if(m){var y=m[3].length===2?'20'+m[3]:m[3];return {n:+(y+m[2]+m[1]+(m[4]||'00').padStart(2,'0')+(m[5]||'00'))}}
  var num=tx.replace(/[\s ]/g,'').replace(',','.');
  if(/^-?\d+(\.\d+)?/.test(num)&&!/^\d{13,}/.test(num)){var f=parseFloat(num);if(!isNaN(f))return {n:f}}
  return {s:tx.toLowerCase()};
}
function _tblSort(t){
  var st=t._sort;if(!st)return;
  var tb=t.tBodies[0];var rows=[].slice.call(tb.rows).filter(function(r){return !r.classList.contains('tbl-empty')&&r.cells.length>st.i});
  if(rows.length<2)return;
  rows.sort(function(a,b){var x=_cellVal(a.cells[st.i]),y=_cellVal(b.cells[st.i]);
    var r=(x.n!==undefined&&y.n!==undefined)?x.n-y.n:String(x.s!==undefined?x.s:x.n).localeCompare(String(y.s!==undefined?y.s:y.n),'ru',{numeric:true});
    return st.d*r});
  var cur=[].slice.call(tb.rows).filter(function(r){return rows.indexOf(r)>=0});
  if(cur.every(function(r,k){return r===rows[k]}))return;
  rows.forEach(function(r){tb.appendChild(r)});
  if(t._mo)t._mo.takeRecords();
}
function _tblInit(t){
  if(t._ui||!_tblEligible(t))return;t._ui=true;
  t.classList.add('ui-tbl');
  var ths=[].slice.call(t.tHead.rows[0]?t.tHead.rows[0].cells:[]);
  ths.forEach(function(th,i){
    var txt=(th.textContent||'').trim();
    if(!txt||th.querySelector('input,select,button'))return;
    th.classList.add('th-sort');th.title='Сортировать';
    th.addEventListener('click',function(){
      var d=(t._sort&&t._sort.i===i)?-t._sort.d:1;
      t._sort={i:i,d:d};
      ths.forEach(function(x){x.classList.remove('sort-asc','sort-desc')});
      th.classList.add(d>0?'sort-asc':'sort-desc');
      t.classList.add('is-sorted');
      _tblSort(t);
    });
  });
  /* После перерисовки строк — та же сортировка */
  t._mo=new MutationObserver(function(){if(t._sort){clearTimeout(t._st);t._st=setTimeout(function(){_tblSort(t)},20)}});
  t._mo.observe(t.tBodies[0],{childList:true});
  _tblSticky(t);
}
/* Закреплённая шапка: обёртки с прокруткой мешают position:sticky, поэтому
   на широком экране такие обёртки получают overflow:visible/clip. */
var _clipOK=!!(window.CSS&&CSS.supports&&CSS.supports('overflow','clip'));
function _tblSticky(t){
  if(!_clipOK||window.innerWidth<1100)return;
  var main=document.querySelector('.main');
  for(var el=t.parentElement;el&&el!==main;el=el.parentElement){
    var cs=getComputedStyle(el);
    if(cs.overflowX==='auto'||cs.overflowX==='scroll'||cs.overflowY==='auto'||cs.overflowY==='scroll'){
      if(el.scrollWidth>el.clientWidth+2||el.scrollHeight>el.clientHeight+2)return;   /* у обёртки своя прокрутка (шире или выше) — оставляем её */
      el.classList.add('tbl-unscroll');
    }else if(cs.overflowX==='hidden'||cs.overflowY==='hidden')el.classList.add('tbl-clip');
  }
  t.classList.add('th-sticky');
  var card=t.closest('.card');if(card)_chSticky(card);
}
/* Шапка карточки (заголовок, фильтры) закрепляется вместе с thead;
   её высота — в --ch-h, на неё сдвигается thead. */
function _chSticky(card){
  if(card._chs||!_clipOK||window.innerWidth<1100||card.closest('.overlay'))return;
  var ch=null;for(var i=0;i<card.children.length;i++){if(card.children[i].classList.contains('card-h')){ch=card.children[i];break}}
  if(!ch)return;
  var main=document.querySelector('.main');
  for(var el=card;el&&el!==main;el=el.parentElement){
    var cs=getComputedStyle(el);
    if(cs.overflowY==='auto'||cs.overflowY==='scroll'){if(el.scrollHeight>el.clientHeight+2)return;el.classList.add('tbl-unscroll')}
    else if(cs.overflowX==='hidden'||cs.overflowY==='hidden')el.classList.add('tbl-clip');
  }
  card._chs=true;ch.classList.add('ch-sticky');card.classList.add('has-ch-sticky');
  var upd=function(){card.style.setProperty('--ch-h',ch.offsetHeight+'px')};upd();
  if(window.ResizeObserver)new ResizeObserver(upd).observe(ch);
}
function _tbH(){var tb=document.querySelector('.topbar');var h=tb?Math.round(tb.getBoundingClientRect().height):0;if(h)document.documentElement.style.setProperty('--tb-h',h+'px')}
document.addEventListener('DOMContentLoaded',function(){
  _tbH();window.addEventListener('resize',_tbH);
  /* высота шапки меняется (вход, раздел, ширина окна) — следим за ней */
  var tbe=document.querySelector('.topbar');if(tbe&&window.ResizeObserver)new ResizeObserver(_tbH).observe(tbe);
  var t=null;
  var scan=function(){
    document.querySelectorAll('.section.active table').forEach(_tblInit);
    /* списки-карточки (история и т.п.) без шапки таблицы — закрепляем шапку карточки */
    document.querySelectorAll('.section.active .card').forEach(function(c){if(!c._chs&&c.querySelector('.hc-table,.vr-wrap,#valSavedList,.hc'))_chSticky(c)});
    /* остаток: без сортировки (порядок задаёт сам раздел), но шапки закрепляем */
    var stb=document.querySelector('.section.active #stockTB');var st=stb&&stb.closest('table');
    if(st&&!st._sticky){st._sticky=true;_tblSticky(st)}
  };
  new MutationObserver(function(){clearTimeout(t);t=setTimeout(scan,120)}).observe(document.body,{childList:true,subtree:true});
  scan();
});

/* Выгрузки этого пользователя за последние 3 дня без даты производства
   (окно закрыли вместе со вкладкой, ПК перезагрузили и т.п.) — спрашиваем
   дату при входе и после каждой выгрузки. */
var _pdChecking=false;
async function pdCheckMissing(){
  if(_pdChecking||!_currentUser)return;_pdChecking=true;
  try{
    var list=await(await fetch('/api/downloads')).json();
    var since=Date.now()-3*86400000,me=_currentUser.login;
    var miss=(list||[]).filter(function(d){return (d.fileType||0)>0&&!d.productionDate&&d.user_login===me&&Date.parse(d.createdAt||'')>since});
    for(var i=0;i<miss.length;i++){
      var pd=await askProdDateModal(miss[i].id,'',_pdInfo(miss[i]));
      var x=(typeof dlHist!=='undefined'?dlHist:[]).find(function(y){return y.id===miss[i].id});if(x&&pd)x.productionDate=pd;
    }
    if(miss.length)lDlHist();
  }catch(e){}finally{_pdChecking=false}
}

/* ══ СОСТОЯНИЕ СИСТЕМЫ (Настройки → «Состояние системы») ══
   /api/system/status — всё из своей базы, внешние системы не опрашиваются;
   пока экран открыт, обновляется раз в 10 минут. Итог — и на плитке настроек. */
var _sysT=null,_SYS_EVERY=600000;
var _SYS_ST={ok:{ic:'ic-check',t:'В порядке'},warn:{ic:'ic-clock',t:'Замечание'},bad:{ic:'ic-x-circle',t:'Неполадка'},off:{ic:'ic-minus',t:'Не настроено'}};
function _sysPl(n,a,b,c){n=Math.abs(n)%100;var i=n%10;return n>10&&n<20?c:i>1&&i<5?b:i===1?a:c}
function _sysTitle(r){return r.state==='bad'?'Есть неполадки':r.state==='warn'?'Есть замечания':'Всё работает'}
function _sysChips(c){
  return [['bad',c.bad,_sysPl(c.bad,'неполадка','неполадки','неполадок')],['warn',c.warn,_sysPl(c.warn,'замечание','замечания','замечаний')],
          ['ok',c.ok,'в порядке'],['off',c.off,'не настроено']]
    .filter(function(x){return x[1]}).map(function(x){return '<span class="sy-chip is-'+x[0]+'"><i></i><b>'+x[1]+'</b> '+x[2]+'</span>'}).join('');
}
/* Кольцо: сколько проверок в порядке (без ненастроенного) */
function _sysRing(c){
  var tot=(c.ok||0)+(c.warn||0)+(c.bad||0)||1,pc=function(n){return Math.round((n||0)*100/tot)};
  return '<span class="sy-ring" style="--ok:'+pc(c.ok)+';--warn:'+pc(c.warn)+';--bad:'+pc(c.bad)+'"></span>'
    +'<span class="sy-ring-t"><b>'+(c.ok||0)+'/'+tot+'</b><span>в порядке</span></span>';
}
async function _sysFetch(){
  return (await fetch('/api/system/status?actor='+encodeURIComponent(_currentUser?_currentUser.login:''))).json();
}
/* Плитка в «Настройках»: цвет, итог, счётчики, кольцо */
function _sysTile(r){
  var t=document.querySelector('.settings-tile[data-tab="sys"]');if(!t||!r||!r.ok)return;
  t.classList.remove('is-ok','is-warn','is-bad');t.classList.add('is-'+r.state);
  var sub=$('sysTileSub');if(sub)sub.textContent=_sysTitle(r);
  var ch=$('sysTileChips');if(ch)ch.innerHTML=_sysChips(r.counts||{});
  var rg=$('sysTileRing');if(rg)rg.innerHTML=_sysRing(r.counts||{});
  t.querySelectorAll('.st-ic .ic,.st-bg').forEach(function(ic){ic.className=ic.className.replace(/ic-[\w-]+/,_SYS_ST[r.state].ic)});
}
async function sysTileLoad(){try{_sysTile(await _sysFetch())}catch(e){}}
async function sysLoad(quiet){
  clearTimeout(_sysT);
  var head=$('sysHead'),body=$('sysBody');if(!head||!body)return;
  if(!quiet&&!body.innerHTML)body.innerHTML='<div class="sy-load"><span class="vb-spin"></span>Проверяю…</div>';
  var r,fail=function(t,d){head.innerHTML='<div class="sy-hero is-bad"><span class="sy-hic"><i class="ic ic-x-circle"></i></span><div class="sy-ht"><small>Состояние системы</small><b>'+t+'</b><span>'+esc(d||'')+'</span></div></div>'};
  try{r=await _sysFetch()}catch(e){fail('Сервер не ответил',e.message);return}
  if(!r||!r.ok){fail('Нет доступа',r&&r.detail);return}
  var st=r.state,c=r.counts||{},at=new Date(r.at),hm=isNaN(at)?'':at.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
  head.innerHTML='<div class="sy-hero is-'+st+'"><i class="ic '+_SYS_ST[st].ic+' sy-bg"></i>'
    +'<span class="sy-hic"><i class="ic '+_SYS_ST[st].ic+'"></i></span>'
    +'<div class="sy-ht"><small>Состояние системы</small><b>'+_sysTitle(r)+'</b><span>Проверено в '+esc(hm)+' · обновляется само раз в 10 минут</span>'
    +'<div class="sy-chips">'+_sysChips(c)+'</div></div>'
    +'<div class="sy-side"><span class="sy-ring-w">'+_sysRing(c)+'</span>'
    +'<button type="button" class="btn btn-sm sy-ref" onclick="sysLoad()"><i class="ic ic-refresh"></i><span>Обновить</span></button></div></div>';
  var order={bad:0,warn:1,ok:2,off:3};
  body.innerHTML=(r.groups||[]).map(function(g){
    var rows=(r.items||[]).filter(function(x){return x.group===g.key});if(!rows.length)return '';
    var gs=rows.reduce(function(a,x){return order[x.state]<order[a]?x.state:a},'off');
    var nb=rows.filter(function(x){return x.state==='bad'||x.state==='warn'}).length;
    var pill=gs==='bad'||gs==='warn'?nb+' '+_sysPl(nb,'требует внимания','требуют внимания','требуют внимания'):_SYS_ST[gs].t;
    return '<section class="sy-card g-'+esc(g.key)+'"><header class="sy-ch"><span class="sy-cic"><i class="ic '+esc(g.icon||'ic-gear')+'"></i></span>'
      +'<b>'+esc(g.title)+'</b><span class="sy-pill is-'+gs+'">'+pill+'</span></header><div class="sy-rows">'
      +rows.map(function(x){
        return '<div class="sy-row is-'+x.state+'"><span class="sy-dot" title="'+_SYS_ST[x.state].t+'"><i class="ic '+_SYS_ST[x.state].ic+'"></i></span>'
          +'<div class="sy-m"><div class="sy-top"><span class="sy-t">'+esc(x.title)+'</span><span class="sy-v'+(x.key==='build'?' is-mono':'')+'">'+esc(x.value)+'</span></div>'
          +(x.detail?'<div class="sy-d">'+esc(x.detail)+'</div>':'')+'</div></div>'}).join('')
    +'</div></section>'}).join('');
  _sysTile(r);
  _sysT=setTimeout(function(){var p=$('s-sys');if(p&&p.classList.contains('active')&&$('s-settings').classList.contains('active'))sysLoad(true)},_SYS_EVERY);
}
