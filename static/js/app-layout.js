/* ══ СВОРАЧИВАНИЕ БОКОВОГО МЕНЮ ══
 * Группа пунктов — под свой заголовок; всё меню — в рельсу из значков.
 * Оба состояния запоминаются в localStorage. */
var _NAV_COLLAPSED_KEY='sglmark.nav.collapsed';
var _NAV_GROUPS_KEY='sglmark.nav.groups';

function _navGroupName(el){
  var t=el.querySelector('.nav-section-t');
  return (t?t.textContent:'').trim();
}

function toggleNavGroup(head){
  var g=head.closest('.nav-group');
  if(!g)return;
  g.classList.toggle('collapsed');
  var closed=[];
  document.querySelectorAll('.nav-group.collapsed .nav-section').forEach(function(h){
    var n=_navGroupName(h); if(n)closed.push(n);
  });
  try{localStorage.setItem(_NAV_GROUPS_KEY,JSON.stringify(closed))}catch(e){}
}

function toggleSidebar(ev){
  /* Кнопка внутри логотипа — гасим всплытие. */
  if(ev)ev.stopPropagation();
  var app=document.querySelector('.app');
  if(!app)return;
  var on=app.classList.toggle('nav-collapsed');
  try{localStorage.setItem(_NAV_COLLAPSED_KEY,on?'1':'0')}catch(e){}
  var btn=document.querySelector('.sidebar-toggle');
  if(btn)btn.title=on?'Развернуть меню':'Свернуть меню';
}

function _navRestore(){
  try{
    if(localStorage.getItem(_NAV_COLLAPSED_KEY)==='1'){
      var app=document.querySelector('.app');
      if(app)app.classList.add('nav-collapsed');
    }
    var closed=JSON.parse(localStorage.getItem(_NAV_GROUPS_KEY)||'[]');
    if(closed.length){
      document.querySelectorAll('.nav-group .nav-section').forEach(function(h){
        if(closed.indexOf(_navGroupName(h))>=0)h.closest('.nav-group').classList.add('collapsed');
      });
    }
  }catch(e){}
  /* На свёрнутой рельсе логотип разворачивает меню. */
  var logo=document.querySelector('.sidebar .logo');
  if(logo)logo.addEventListener('click',function(e){
    var app=document.querySelector('.app');
    if(app&&app.classList.contains('mob-nav-open')){closeMobNav();return}
    if(app&&app.classList.contains('nav-collapsed')&&window.innerWidth>760)toggleSidebar(e);
  });
  /* В мобильном выдвижном меню выбор любого раздела сразу закрывает шторку. */
  var sb=document.querySelector('.sidebar');
  if(sb)sb.addEventListener('click',function(e){
    if(e.target&&e.target.closest('.nav-item'))closeMobNav();
  });
}
function toggleMobNav(){
  var app=document.querySelector('.app');
  if(!app)return;
  var on=app.classList.toggle('mob-nav-open');
  document.body.classList.toggle('mob-nav-lock',on);
  var btn=$('mobMenuBtn');
  if(btn)btn.setAttribute('aria-expanded',on?'true':'false');
}
function closeMobNav(){
  var app=document.querySelector('.app');
  if(!app||!app.classList.contains('mob-nav-open'))return;
  app.classList.remove('mob-nav-open');
  document.body.classList.remove('mob-nav-lock');
  var btn=$('mobMenuBtn');
  if(btn)btn.setAttribute('aria-expanded','false');
}
document.addEventListener('keydown',function(e){if(e.key==='Escape')closeMobNav()});
window.addEventListener('resize',function(){if(window.innerWidth>760)closeMobNav()});
document.addEventListener('DOMContentLoaded',_navRestore);

/* ── Меню пользователя (настройки, выход) ── */
function umToggle(){
  var m=$('umMenu'),b=$('umBtn');if(!m)return;
  var open=m.classList.toggle('open');
  if(b)b.setAttribute('aria-expanded',open?'true':'false');
  /* В сайдбаре — fixed по кнопке, иначе прокручиваемый сайдбар обрежет меню. */
  var w=m.closest('.um-wrap');
  if(w&&w.classList.contains('in-sb')&&b){var r=b.getBoundingClientRect();
    m.style.position='fixed';m.style.left=Math.round(r.left)+'px';m.style.width=Math.max(Math.round(r.width),236)+'px';m.style.bottom=Math.round(window.innerHeight-r.top+8)+'px';m.style.top='auto';m.style.right='auto';}
  else{m.style.position=m.style.left=m.style.bottom=m.style.top=m.style.right=m.style.width='';}
  if(open){
    setTimeout(function(){
      document.addEventListener('click',umOutside,{once:true});
    },0);
  }
}

function umOutside(e){
  var w=document.querySelector('.um-wrap');
  if(w&&w.contains(e.target)){
    /* Клик внутри меню — одноразовый слушатель вешаем заново. */
    document.addEventListener('click',umOutside,{once:true});
    return;
  }
  umClose();
}

function umClose(){
  var m=$('umMenu'),b=$('umBtn');
  if(m)m.classList.remove('open');
  if(b)b.setAttribute('aria-expanded','false');
}

function umGo(section){umClose();nav(section)}

function umLogout(){umClose();doLogout()}

/* Строка выбора пользователя в окнах выдачи доступа (шаблоны, остаток КМ). */
function userPickRow(u,cls,checked){
  /* Показываем логин: name у старых записей мог остаться от прежнего логина. */
  var name=u.login||u.name||'';
  return '<label class="user-pick" title="'+esc(name)+'">'
    +'<input type="checkbox" class="'+cls+'" value="'+esc(u.id)+'"'+(checked?' checked':'')+'>'
    +'<span class="user-pick-t"><span class="user-pick-n">'+esc(name)+'</span></span></label>';
}

/* IPv4 вида 192.168.0.10 — для весов и принтеров (сервер проверяет так же,
   см. app/core/validators.py). */
function isValidIp(s){
  var m=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(s||'').trim());
  if(!m)return false;
  for(var k=1;k<5;k++){if(+m[k]>255||(m[k].length>1&&m[k][0]==='0'))return false}
  return !(+m[1]===0||+m[4]===255||+m[1]>=224);
}
/* Текст ошибки сервера: {"detail":"…"} от FastAPI или {"error":"…"}. */
async function apiErrText(resp){
  try{var b=await resp.json();
    if(typeof b.detail==='string')return b.detail;
    if(Array.isArray(b.detail))return 'Проверьте заполнение полей';
    if(b.error)return b.error;
  }catch(e){}
  return 'Ошибка сохранения (HTTP '+resp.status+')';
}

/* ══ ПЛИТКИ И ПЕРЕКЛЮЧАТЕЛИ ВМЕСТО ВЫПАДАЮЩИХ СПИСКОВ ══
   scBind(selectId, boxId, kind): кнопки по <option> скрытого <select>,
   значение живёт в самом <select>. kind: 'dev' — плитки весов, 'seg' — переключатель. */
function scBind(selId,boxId,kind){
  var sel=$(selId),box=$(boxId);if(!sel||!box||sel._scBound)return;
  sel._scBound=true;
  function render(){
    var opts=Array.prototype.filter.call(sel.options,function(o){return o.value!==''&&!o.hidden&&!o.disabled});
    if(kind==='seg'){box.style.display=opts.length<2?'none':''}
    if(!opts.length){box.innerHTML='<div class="sc-empty">'+(kind==='dev'?'Нет доступных весов':'—')+'</div>';return}
    box.innerHTML=opts.map(function(o){
      if(kind==='dev'){
        var d=(typeof devs!=='undefined'?devs:[]).find(function(x){return x.id===o.value});
        return '<button type="button" class="sc-dev" data-v="'+esc(o.value)+'"><span class="sc-dev-ic"><i class="ic ic-scale"></i></span>'
          +'<span class="sc-dev-t"><b>'+esc(o.text)+'</b><span>'+(d?esc(d.ip+':'+d.port):'')+'</span><em class="sc-dev-st" data-dev="'+esc(o.value)+'">проверяю…</em></span><span class="sc-dev-ok"><i class="ic ic-check"></i></span></button>';
      }
      return '<button type="button" data-v="'+esc(o.value)+'">'+esc(o.text)+'</button>';
    }).join('');
    /* Связь с весами проверяем только на открытой странице загрузки/выгрузки
       (список рисуется и при входе в программу, когда он скрыт). */
    if(kind==='dev'&&box.offsetParent!==null)opts.forEach(function(o){scDevCheck(o.value)});
    sync();
  }
  function sync(){box.querySelectorAll('button[data-v]').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-v')===sel.value)})}
  box.addEventListener('click',function(e){
    var b=e.target.closest('button[data-v]');if(!b)return;
    sel.value=b.getAttribute('data-v');
    sel.dispatchEvent(new Event('change',{bubbles:true}));
    sync();
  });
  sel.addEventListener('change',sync);
  new MutationObserver(render).observe(sel,{childList:true,subtree:true,attributes:true});
  /* value меняют скриптом без события change (uPop/dlPop) — подхватываем. */
  var last=sel.value;setInterval(function(){if(sel.value!==last){last=sel.value;sync()}},400);
  render();
}
document.addEventListener('DOMContentLoaded',function(){
  scBind('uDev','uDevTiles','dev');scBind('dlDev','dlDevTiles','dev');scBind('uSrc','uSrcSeg','seg');
});

/* Связь с весами — для плиток: «в сети» / «не в сети» / «занята».
   Результат кешируется на 20 с, чтобы не долбить весы при каждой перерисовке. */
var _scDevCache={};
function _scDevPaint(id){
  var r=_scDevCache[id];if(!r)return;
  document.querySelectorAll('.sc-dev-st[data-dev="'+id+'"]').forEach(function(el){
    el.className='sc-dev-st '+(r.busy?'is-busy':r.ok?'is-ok':'is-bad');
    el.textContent=r.busy?'занята':r.ok?'в сети':'не в сети';
  });
  scStatsUpd();
}
/* При открытии «Загрузка КМ в весы» / «Выгрузка с весов» — проверка связи
   с весами, показанными на странице (см. nav). */
function scDevCheckVisible(){
  document.querySelectorAll('.sc-dev-st[data-dev]').forEach(function(el){if(el.offsetParent!==null)scDevCheck(el.getAttribute('data-dev'),true)});
}
async function scDevCheck(id,force){
  var c=_scDevCache[id];
  if(c&&!force&&(Date.now()-c.t<20000)){_scDevPaint(id);return}
  if(c&&c.pending)return;
  _scDevCache[id]=Object.assign({},c||{},{pending:true});
  var res={ok:false,busy:false};
  try{
    var r=await(await fetch('/api/devices/'+encodeURIComponent(id)+'/ping')).json();res.ok=!!r.ok;res.busy=!!r.busy;
  }catch(e){}
  res.t=Date.now();_scDevCache[id]=res;_scDevPaint(id);
}

/* ══ СВОДКА СПРАВА: весы · объём · статус ══ */
function _scSet(id,v,cls){var el=$(id);if(!el)return;el.textContent=v;if(cls!==undefined)el.className=el.className.replace(/\bis-\w+/g,'').trim()+(cls?' '+cls:'')}
function _scDevInfo(selId){
  var sel=$(selId);if(!sel||!sel.value)return null;
  var d=(typeof devs!=='undefined'?devs:[]).find(function(x){return x.id===sel.value});
  return {id:sel.value,name:d?d.name:sel.options[sel.selectedIndex].text,ip:d?d.ip:''};
}
var _scDlLastSeq=0;
function scStatsUpd(){
  [['uDev','u'],['dlDev','dl']].forEach(function(p){
    var d=_scDevInfo(p[0]);
    if(!d){_scSet(p[1]+'StDev','не выбраны','is-dim');_scSet(p[1]+'StDevS','');return}
    _scSet(p[1]+'StDev',d.name,'');
    var r=_scDevCache[d.id];
    _scSet(p[1]+'StDevS',r&&r.t?(r.busy?'● занята':r.ok?'● в сети':'● не в сети'):'проверяю…',r&&r.t?(r.busy?'is-warn':r.ok?'is-ok':'is-bad'):'');
  });
  /* Загрузка: сколько кодов и какого товара */
  var src=$('uSrc')&&$('uSrc').value;
  if(src==='file'){
    var f=$('dTxt')&&$('dTxt').textContent||'';
    _scSet('uStQty',typeof selFile!=='undefined'&&selFile?'Excel-файл':'файл не выбран',typeof selFile!=='undefined'&&selFile?'':'is-dim');
    _scSet('uStQtyS',typeof selFile!=='undefined'&&selFile?(selFile.name||''):'');
  }else{
    var pk=(typeof _uPick!=='undefined')?_uPick:null;
    var q=pk?pk.qty:0;
    var p=pk?{name:pk.name,count:pk.count}:null;
    _scSet('uStQty',q?(q.toLocaleString('ru-RU')+' шт.'):'не указано',q?'':'is-dim');
    _scSet('uStQtyS',p?p.name:'');
    if(p&&q>p.count)_scSet('uStQtyS','больше, чем в остатке ('+p.count+')','is-bad');
  }
  _scDlLast();
}
async function _scDlLast(){
  var d=_scDevInfo('dlDev');
  if(!d){_scSet('dlStLast','—','is-dim');_scSet('dlStLastS','');return}
  var my=++_scDlLastSeq;
  try{
    var list=(typeof dlHist!=='undefined'&&dlHist&&dlHist.length)?dlHist:await(await fetch('/api/downloads'+(_currentUser&&_currentUser.role==='operator'?'?user_id='+_currentUser.id:''))).json();
    if(my!==_scDlLastSeq)return;
    var last=(list||[]).filter(function(x){return x.device===d.name&&(x.fileType||0)>0}).sort(function(a,b){return String(b.createdAt).localeCompare(String(a.createdAt))})[0];
    if(!last){_scSet('dlStLast','ещё не было','is-dim');_scSet('dlStLastS','');return}
    var dt=new Date(last.createdAt);
    var when=isNaN(dt)?String(last.createdAt).slice(0,16):(dt.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'})+' '+dt.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}));
    _scSet('dlStLast',(last.count||0)+' КМ','');
    _scSet('dlStLastS',when+(last.name?' · '+last.name:''),'');
  }catch(e){}
}
/* Статус операции — из того же прогресса, что и полоса (sProg). */
(function(){
  var orig=sProg;
  sProg=function(b,t,p,v,tx){
    orig(b,t,p,v,tx);
    var pfx=b==='uBar'?'u':b==='dlBar'?'dl':'';if(!pfx)return;
    var pc=Math.round(v*100),txt=String(tx||($(t)&&$(t).textContent)||'');
    var err=/❌|ошибк|нет связи|не в сети|не удалось/i.test(txt);
    if(err){_scSet(pfx+'StSt','Ошибка','is-bad');_scSet(pfx+'StStS',txt.replace(/^❌\s*/,''));}
    else if(pc>=100){_scSet(pfx+'StSt','Готово','is-ok');_scSet(pfx+'StStS',txt);}
    else if(pc>0||/\.\.\.$/.test(txt)&&!/Ожидание/.test(txt)){_scSet(pfx+'StSt','Идёт · '+pc+'%','is-warn');_scSet(pfx+'StStS',txt);}
    else{_scSet(pfx+'StSt','Ожидание','');_scSet(pfx+'StStS','готово к запуску');}
  };
})();
document.addEventListener('change',function(e){if(e.target&&e.target.closest&&e.target.closest('#s-upload,#s-download'))scStatsUpd()});
document.addEventListener('input',function(e){if(e.target&&e.target.id==='uPoolQty')scStatsUpd()});
document.addEventListener('click',function(e){if(e.target&&e.target.closest&&e.target.closest('#s-upload .sc-qchips,#s-upload .sc-dev,#s-download .sc-dev'))setTimeout(scStatsUpd,0)});

/* ══ АДАПТИВНЫЕ ТАБЛИЦЫ ══
   Ячейкам — data-label с заголовком колонки; на телефоне CSS (table.rt)
   превращает строку в карточку. Таблицы со своей мобильной вёрсткой исключены. */
function _rtLabel(t){
  if(!t||t.closest('#s-stock,#lbl-editor,.no-rt')||t.classList.contains('hc-table'))return;
  var ths=t.tHead?Array.prototype.map.call(t.tHead.rows[t.tHead.rows.length-1]?.cells||[],function(th){return (th.textContent||'').replace(/\s+/g,' ').trim()}):[];
  if(!ths.length)return;
  t.classList.add('rt');
  Array.prototype.forEach.call(t.tBodies,function(tb){
    Array.prototype.forEach.call(tb.rows,function(tr){
      var c=0;
      Array.prototype.forEach.call(tr.cells,function(td){
        var lbl=ths[c]||'';
        if(td.getAttribute('data-label')!==lbl)td.setAttribute('data-label',lbl);
        c+=td.colSpan||1;
      });
    });
  });
}
var _rtT=null;
function _rtAll(){clearTimeout(_rtT);_rtT=setTimeout(function(){document.querySelectorAll('.section table').forEach(_rtLabel)},60)}
document.addEventListener('DOMContentLoaded',function(){
  _rtAll();
  new MutationObserver(function(ms){
    for(var i=0;i<ms.length;i++){var t=ms[i].target;if(t&&(t.tagName==='TBODY'||t.tagName==='TABLE'||t.tagName==='TR'||(t.querySelector&&t.querySelector('table')))){_rtAll();return}}
  }).observe(document.body,{childList:true,subtree:true});
});

/* ══ ЗНАЧОК ЗАГОЛОВКА КАРТОЧКИ — В ЦВЕТНОЙ КВАДРАТИК (.ct-ic) ══
   Скриптом: заголовки разбросаны по index.html и шаблонам в js. */
function _ctWrap(root){
  (root||document).querySelectorAll('.card-t > i.ic').forEach(function(ic){
    if(ic.parentNode.classList.contains('ct-ic'))return;
    var w=document.createElement('span');w.className='ct-ic';
    ic.parentNode.insertBefore(w,ic);w.appendChild(ic);
  });
  /* Кнопка только с иконкой — квадратная (.btn-sq). */
  (root||document).querySelectorAll('.btn').forEach(function(b){
    var sq=!!b.querySelector('.ic')&&!b.textContent.trim();
    if(sq!==b.classList.contains('btn-sq'))b.classList.toggle('btn-sq',sq);
  });
}
/* ══ ШАПКА РАЗДЕЛА АДМИНИСТРАТОРА — как у «Вывода из оборота» ══
   Первая карточка раздела получает крупный значок цвета раздела и подзаголовок
   (.ch-hero). Цвет — переменная --sc раздела (css/app/11-admin-sections.css). */
var _HERO_SUB={
  catalog:'Карточки товаров: GTIN, товарная группа, масса и цены',
  orders:'Заказы на эмиссию кодов маркировки в СУЗ и их статус',
  stock:'Остатки по товарам, сроки годности и пороги',
  vsd:'Производственные ветеринарные документы из «Меркурия»',
  'hist-dl':'Результаты взвешивания, полученные с весов',
  'hist-valrep':'Сохранённые результаты проверки кодов сканером',
  'hist-util':'Отправленные в ГИС МТ отчёты о нанесении',
  'hist-circ':'Отправленные в ГИС МТ документы ввода в оборот',
  'hist-withdraw':'Отправленные в ГИС МТ документы вывода из оборота',
  'shop-admin':'Проверка и отправка в ГИС МТ'
};
/* ══ КРЕСТИК «ОЧИСТИТЬ» В ПОЛЯХ ПОИСКА ══
   Поле поиска — input.inp с подписью/подсказкой «Поиск…» (и поиск каталога,
   магазинов). Поля выбора товара со списком (list=…) — не поиск, не трогаем.
   Крестик виден, только когда в поле есть текст; нажатие очищает поле и
   шлёт input/change — список перестраивается как при ручном стирании. */
var _SRCH_SEL='input.inp:not([list]):not([type=checkbox]):not([type=date]):not([type=number])';
function _isSearchInput(el){
  if(el.dataset.srch)return false;
  if(el.id==='cSrch'||el.id==='shAdmQ')return true;
  var a=(el.getAttribute('aria-label')||'')+'|'+(el.getAttribute('placeholder')||'');
  return el.type==='search'||/(^|\|)Поиск/i.test(a);
}
function _srchSync(el){
  var w=el.parentNode;if(w&&w.classList)w.classList.toggle('srch-has',!!el.value);
}
var _inpValDesc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
function _srchAttach(el){
  el.dataset.srch='1';
  var host=el.parentNode;
  /* поле со значком в своей обёртке (каталог, магазины) — крестик туда же;
     иначе — обёртка, которая забирает ширину поля из его inline-стиля */
  if(!(host&&host.matches&&host.matches('.ct-search,.sh-search'))){
    host=document.createElement('span');host.className='srch-w';
    ['width','maxWidth','flex','minWidth'].forEach(function(k){
      if(el.style[k]){host.style[k]=el.style[k];el.style[k]='';}
    });
    el.parentNode.insertBefore(host,el);host.appendChild(el);
  }
  host.classList.add('srch-host');
  var x=document.createElement('button');
  x.type='button';x.className='srch-x';x.title='Очистить поиск';x.tabIndex=-1;
  x.setAttribute('aria-label','Очистить поиск');
  x.innerHTML='<i class="ic ic-close"></i>';
  x.addEventListener('mousedown',function(e){e.preventDefault()});
  x.addEventListener('click',function(e){
    e.preventDefault();e.stopPropagation();
    el.value='';
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    el.focus();
  });
  host.appendChild(x);
  el.addEventListener('input',function(){_srchSync(el)});
  /* значение, заданное из кода («Сбросить фильтр»), тоже прячет/показывает крестик */
  if(_inpValDesc&&_inpValDesc.set){
    try{Object.defineProperty(el,'value',{configurable:true,
      get:function(){return _inpValDesc.get.call(this)},
      set:function(v){_inpValDesc.set.call(this,v);_srchSync(this)}});}catch(e){}
  }
  _srchSync(el);
}
function _srchScan(root){
  (root||document).querySelectorAll(_SRCH_SEL).forEach(function(el){
    if(_isSearchInput(el))_srchAttach(el);
  });
}
function _srchClearInit(){
  _srchScan(document);
  /* поля, появившиеся позже (окна, перерисованные панели) */
  var t=0;
  new MutationObserver(function(){
    if(t)return;
    t=setTimeout(function(){t=0;_srchScan(document)},250);
  }).observe(document.body,{childList:true,subtree:true});
}
/* ══ ОКНА — ОДНОГО ВИДА ══
   У простых окон заголовок становится шапкой-полосой (как у карточки товара):
   значок в цветной плитке, заголовок, крестик справа. Крестик нажимает
   «Отмена/Закрыть» самого окна, чтобы сработала его логика закрытия; у окна
   без такой кнопки крестика нет. Окна со своей шапкой не трогаются. */
var _MODAL_OWN_HEAD='.cm-modal,.pm-modal,.sc2-modal,.sq-modal,.vb-modal,.cf-modal';
function _modalUnify(){
  document.querySelectorAll('.overlay>.modal').forEach(function(md){
    if(md.matches(_MODAL_OWN_HEAD)||md.dataset.mu)return;
    var t=md.querySelector(':scope>.modal-t, :scope>.modal-h .modal-t, :scope>.modal-h>.modal-t');
    if(!t)return;
    md.dataset.mu='1';
    var h=t.closest('.modal-h');
    if(!h||h.parentNode!==md){
      h=document.createElement('div');h.className='modal-h';
      md.insertBefore(h,md.firstChild);h.appendChild(t);
    }
    h.classList.add('mh-band');
    var ic=t.querySelector(':scope>.ic');
    if(ic&&!t.querySelector('.mh-ic')){
      var box=document.createElement('span');box.className='mh-ic';
      t.insertBefore(box,t.firstChild);box.appendChild(ic);
    }
    if(!h.querySelector('.close')){
      /* Окна без «Отмены» (обязательный выбор) крестик не получают */
      var cancel=Array.prototype.find.call(md.querySelectorAll('.modal-f .btn'),function(b){
        return /^(Отмена|Закрыть|Отменить)$/i.test((b.textContent||'').trim());
      });
      if(!cancel)return;
      var x=document.createElement('button');x.type='button';x.className='close mh-x';x.title='Закрыть';
      x.innerHTML='<i class="ic ic-close"></i>';
      x.onclick=function(){cancel.click()};
      h.appendChild(x);
    }
  });
}
function _heroWrap(){
  Object.keys(_HERO_SUB).forEach(function(id){
    var sec=document.getElementById('s-'+id);if(!sec)return;
    var t=sec.querySelector('.card-h > .card-t');if(!t||t.querySelector('.ct-tx'))return;
    var ic=t.querySelector('.ct-ic');if(!ic)return;
    t.parentNode.classList.add('ch-hero');
    var tx=document.createElement('span');tx.className='ct-tx';
    var nm=document.createElement('span');nm.className='ct-name';
    Array.prototype.slice.call(t.childNodes).forEach(function(n){if(n!==ic)nm.appendChild(n)});
    var sub=document.createElement('span');sub.className='ct-sub';sub.textContent=_HERO_SUB[id];
    tx.appendChild(nm);tx.appendChild(sub);t.appendChild(tx);
  });
}
/* ══ ШАПКА СПИСКА БЕЗ ПОВТОРА НАЗВАНИЯ ══
   Если заголовок первой карточки раздела повторяет заголовок страницы
   («Каталог товаров» дважды), он прячется (класс ch-dup), а полоса фильтров
   под шапкой встаёт в ту же строку, что поиск и кнопки: слева фильтры,
   справа инструменты; не помещаются — переносятся. Вид оператора (op-kiosk)
   не меняется — у него своя крупная шкала. */
function _normT(t){return String(t||'').replace(/\s+/g,' ').replace(/[«»"]/g,'').trim().toLowerCase()}
function _dupHeads(){
  if(typeof SEC!=='object')return;
  Object.keys(SEC).forEach(function(id){
    var sec=document.getElementById('s-'+id);if(!sec)return;
    var h=sec.querySelector('.card>.card-h');if(!h||h.dataset.dup)return;
    var t=h.querySelector(':scope>.card-t');if(!t)return;
    var nm=t.querySelector('.ct-name');
    var txt=_normT(nm?nm.textContent:Array.prototype.filter.call(t.childNodes,function(n){return n.nodeType===3}).map(function(n){return n.textContent}).join(' '));
    /* в этих разделах заголовок карточки — то же название, другими словами */
    var same={'hist-circ':1,'hist-withdraw':1,'hist-dl':1,orders:1};
    if(!txt||(txt!==_normT(SEC[id][0])&&!same[id]))return;
    h.dataset.dup='1';h.classList.add('ch-dup');
    var bar=h.nextElementSibling;
    if(bar&&bar.matches('.ct-bar,.lf-bar')){
      h.insertBefore(bar,h.firstChild);bar.classList.add('in-head');
    }
  });
}
/* ══ «обновлено …» — рядом с кнопкой обновления ══
   Подпись времени последней загрузки (ВСД, партии) стояла отдельно в углу
   шапки и обрезалась. Переносим её в панель инструментов, прямо перед
   кнопкой «Обновить», — видно, к чему она относится. */
function _syncNearRefresh(){
  document.querySelectorAll('.card-h>.pn-sync').forEach(function(sy){
    var tools=sy.parentNode.querySelector(':scope>.pn-tools,:scope>.flt-bar');if(!tools)return;
    var btn=tools.querySelector('[id$="RefreshBtn"],.btn:last-child');
    tools.insertBefore(sy,btn||null);sy.classList.add('in-tools');
  });
}
/* ══ Закреплённая шапка списков (.lf-stick): шапка карточки и полоса фильтров
   прилипают под верхней панелью страницы. Их высоты — в CSS-переменные
   --tb-h и --ch-h (ResizeObserver: меняются при переносе строк и смене экрана). */
function _stickInit(){
  var root=document.documentElement;
  function upd(){
    var tb=document.querySelector('.topbar');
    root.style.setProperty('--tb-h',(tb&&getComputedStyle(tb).position==='sticky'?tb.offsetHeight:0)+'px');
    document.querySelectorAll('.lf-stick').forEach(function(c){var h=c.querySelector(':scope>.card-h');if(h&&h.offsetHeight)c.style.setProperty('--ch-h',h.offsetHeight+'px')});
  }
  if(window.ResizeObserver){
    var ro=new ResizeObserver(upd);
    var tb=document.querySelector('.topbar');if(tb)ro.observe(tb);
    document.querySelectorAll('.lf-stick>.card-h').forEach(function(h){ro.observe(h)});
  }
  window.addEventListener('resize',upd);upd();
}
document.addEventListener('DOMContentLoaded',function(){
  _ctWrap();_heroWrap();_dupHeads();_syncNearRefresh();_modalUnify();_srchClearInit();_stickInit();
  var t=null;
  new MutationObserver(function(){clearTimeout(t);t=setTimeout(function(){_ctWrap()},80)}).observe(document.body,{childList:true,subtree:true});
});

/* ══ КАРТОЧКИ ИСТОРИИ (выгрузки, нанесение, ввод/вывод из оборота) ══
   Строка таблицы с карточкой во всю ширину внутри (галочки и пагинация
   работают как у таблицы). Цвет: зелёный — подтверждён, красный — ошибка,
   жёлтый — в работе. */
/* ══ ПОЛОСА ФИЛЬТРОВ НАД СПИСКОМ — как в «Каталоге товаров» ══
   «Все» — выбрать все на странице; переключатель — фильтр со счётчиками.
   lfBar(hostId,key,{all:{id,onchange},segs:[[значение,подпись,число,тон]],go:'код после выбора'})
   Текущее значение — LF[key]; go перерисовывает список с первой страницы. */
var LF={};
function lfSet(key,v){LF[key]=v}
function lfVal(key){return LF[key]||''}
function lfBar(hostId,key,o){
  var host=$(hostId);if(!host)return;
  if(!o){host.style.display='none';host.innerHTML='';return}
  var cur=LF[key]||'';
  if(cur&&!o.segs.some(function(s){return s[0]===cur}))cur=LF[key]='';
  var allH=o.all?'<label class="ct-all ct-all-ic" title="Выбрать все на странице"><input type="checkbox" id="'+o.all.id+'" aria-label="Выбрать все на странице" onchange="'+o.all.onchange+'"></label>':'';
  var seg='<div class="um-seg ct-seg lf-seg" role="tablist">'+o.segs.map(function(s){
    return '<button type="button" role="tab" class="'+(s[0]===cur?'on':'')+'" data-v="'+s[0]+'"'+(s[3]?' data-tone="'+s[3]+'"':'')
      +' onclick="lfSet(\''+key+'\',\''+s[0]+'\');'+o.go.replace(/"/g,'&quot;')+'">'+s[1]+' <b>'+(s[2]||0)+'</b></button>'}).join('')+'</div>';
  host.innerHTML=allH+seg;
  host.style.display='';
}
/* Счётчики по ключу: {'':всего, ok:N, …} */
function lfCount(list,fn){var c={'':list.length};list.forEach(function(x){var k=fn(x);c[k]=(c[k]||0)+1});return c}
function hcState(cls){return cls==='b-g'?'ok':cls==='b-r'?'bad':'wait'}
/* Поле «кто отправил»: подпись слева, имя справа (icon — значок устройства
   вместо значка пользователя). Общее для
   карточек истории, «Отчётов валидации» и отчётов магазинов. */
function hcSender(label,who,icon){
  label=label||'Отправил';
  return '<span class="hc-sender" title="'+esc(label+': '+who)+'"><span class="hc-sl"><i class="ic '+(icon||'ic-users')+'"></i>'+esc(label)+'</span>'
    +'<span class="hc-sn"><b>'+esc(who)+'</b></span></span>';
}
function hcRow(o){
  var mets=(o.mets||[]).map(function(m){var t=String(m.v).replace(/<[^>]*>/g,'');
    return '<div class="hc-m'+(m.c?' '+m.c:'')+(t==='—'?' is-empty':'')+'" style="--n:'+t.length+'" title="'+esc(t)+' '+esc(String(m.k))+'"><b>'+m.v+'</b><span>'+m.k+'</span></div>'}).join('');
  /* Статус документа — плиткой, как шаги в «Отчётах валидации»: значок,
     название шага, статус. Кто отправил — строкой ниже, справа, рядом с
     маленькой кнопкой удаления. */
  var sts=(o.status||[]).map(function(s){
    var tone=s.cls==='ok'?'ok':s.cls==='bad'?'bad':s.cls==='wait'?'wait':'none';
    var ic=tone==='ok'?'ic-check':tone==='bad'?'ic-close':tone==='wait'?'ic-clock':'ic-doc';
    /* s.onclick — плитка-кнопка (например «Обработка» в выгрузках с весов) */
    var tag=s.onclick?'button':'div';
    return '<'+tag+(s.onclick?' type="button" onclick="'+s.onclick+'"':'')+' class="hc-fl is-'+tone+(s.label?'':' is-only')+(s.onclick?' hc-fl-btn':'')+'"'+(s.tip?' title="'+esc(s.tip)+'"':'')+'><span class="hc-fl-ic"><i class="ic '+(s.ic||ic)+'"></i></span>'
      +'<span class="hc-fl-t">'+(s.label?'<b>'+s.label+'</b><span>'+s.txt+'</span>':'<b class="hc-fl-only">'+s.txt+'</b>')+'</span>'
      +(s.go?'<span class="hc-fl-go">'+s.go+'</span>':'')
    +'</'+tag+'>'}).join('');
  var ws=(o.status||[]).filter(function(s){return s.who})[0];
  var who=ws?hcSender(ws.whoLabel,ws.who):'';
  /* Ряд под статусом: прочие действия слева, справа — кто отправил и маленькая корзина */
  var acts=String(o.acts||''),del='';
  acts=acts.replace(/<button[^>]*class="hc-ib is-del"[^>]*>[\s\S]*?<\/button>/,function(m){del=m;return ''});
  var row=acts||who||del?'<div class="hc-acts hc-acts3">'+(acts?'<div class="hc-acts3-l">'+acts+'</div>':'')+who+del+'</div>':'';
  var noSide=!sts&&!row;
  return '<tr class="hc-tr"><td colspan="12"><div class="hc hc2 hc-'+(o.state||'none')+(noSide?' hc-noside':'')+(o.chk?'':' hc-nochk')+'" onclick="'+o.onclick+'">'
    +(o.chk?'<label class="hc-chk" onclick="event.stopPropagation()">'+o.chk+'</label>':'')
    +'<div class="hc-main"><div class="hc-name" title="'+esc(o.titleText||'')+'">'+o.title+'</div>'
      +(o.tags&&o.tags.length?'<div class="hc-tags">'+o.tags.join('')+'</div>':'')
      +(o.sub&&o.sub.length?'<div class="hc-sub">'+o.sub.join('')+'</div>':'')
    +'</div>'
    +'<div class="hc-mets">'+mets+'</div>'
    +(noSide?'':'<div class="hc-side" onclick="event.stopPropagation()">'+(sts?'<div class="hc-flow">'+sts+'</div>':'')+row+'</div>')
    /* Пояснение ошибки — отдельной строкой во всю ширину карточки */
    +(o.note?'<div class="hc-note" onclick="event.stopPropagation()">'+o.note+'</div>':'')
  +'</div></td></tr>';
}
/* Отметки галочками переживают перерисовку списка (фоновая проверка статусов
   и т.п.): запоминаем отмеченные до замены содержимого и возвращаем после. */
function _hcKeepSel(tb,allId){
  var on={};if(tb)tb.querySelectorAll('input[type=checkbox]:checked').forEach(function(c){on[c.dataset.idx||c.dataset.id||c.value]=1});
  return function(){
    if(!tb)return;var boxes=tb.querySelectorAll('input[type=checkbox]'),n=0;
    boxes.forEach(function(c){if(on[c.dataset.idx||c.dataset.id||c.value]){c.checked=true;n++}});
    var a=allId&&$(allId);if(a)a.checked=boxes.length>0&&n===boxes.length;
    if(n){var cls=[].slice.call(boxes[0].classList).find(function(x){return x.indexOf('hChk-')===0});if(cls&&typeof hChkUpd==='function')hChkUpd(cls.slice(5))}
  };
}
function hcTable(tb){var t=tb&&tb.closest&&tb.closest('table');if(t){t.classList.add('hc-table');t.classList.remove('rt');if(t.parentElement)t.parentElement.classList.add('hc-wrap');var cb=t.closest('.card-b');if(cb)cb.classList.add('hc-body')}}
/* Вес одной штуки из карточки, г (0 — переменный вес, нет карточки или веса). */
var _UNIT_TO_G={'мг':0.001,'г':1,'гр':1,'g':1,'кг':1000,'kg':1000};
function _cardUnitG(gtin){
  if(!gtin||typeof cat==='undefined')return 0;
  var c=cat.find(function(x){return x.gtin===gtin});
  if(!c||String(c.variableWeight)==='true')return 0;
  var m=String(c.weight||'').replace(',','.').match(/\d+(?:\.\d+)?/);
  var k=_UNIT_TO_G[String(c.unit||'г').trim().toLowerCase()];
  return (m&&k)?parseFloat(m[0])*k:0;
}
/* Тип товара по GTIN: 'weight' | 'unit' | '' (нет карточки). */
function _goodsTypeOf(gtin){
  var c=gtin&&typeof cat!=='undefined'?cat.find(function(x){return x.gtin===gtin}):null;
  return c?(String(c.variableWeight)==='true'?'weight':'unit'):'';
}
/* Плашка «Переменный вес» / «Штучный» для списков отчётов; cls — vr-tag или hc-tag. */
function goodsTag(type,cls){
  if(type!=='weight'&&type!=='unit')return '';
  return '<span class="'+cls+' gt-tag gt-'+type+'"><i class="ic '+(type==='weight'?'ic-scale':'ic-box')+'"></i>'+(type==='weight'?'Товар с переменным весом':'Товар с фиксированным весом')+'</span>';
}
function hcGroup(alias){
  var gn=(typeof pgs!=='undefined'?pgs:[]).find(function(g){return g.alias===alias});
  var name=gn?gn.name:(alias||'');if(!name)return '';
  return pgBadge(alias,name);
}
function hcDate(iso){iso=String(iso||'');return iso?(iso.substring(8,10)+'.'+iso.substring(5,7)+'.'+iso.substring(2,4)+', '+iso.substring(11,16)):''}
