/* МЕРКУРИЙ (ВетИС.API) — настройки подключения и список ВСД

   Номер производственного ВСД обязателен во «Вводе в оборот» для молочной и
   мясной продукции. Обмен с ВетИС заявочный и асинхронный (опрашивает бэкенд),
   поэтому запросы долгие — таблица показывает состояние загрузки. */

var _vsdRows=[];
/* Состояние пагинации (pagination.js). */
var _vsdPageState={page:1};
function vsdGoPage(p){_vsdPageState.page=p;vsdRender()}

/* ── Настройки: площадки производства ── */
var _vtSites=[];

function vetisSitesRender(){
  var box=$('vtSites');if(!box)return;
  if(!_vtSites.length)_vtSites=[{name:'',guid:''}];
  box.innerHTML=_vtSites.map(function(x,i){
    return '<div class="vt-site">'
      +'<input class="inp vt-name" value="'+esc(x.name||'')+'" oninput="vetisSiteEdit('+i+',\'name\',this.value)">'
      +'<input class="inp vt-guid" value="'+esc(x.guid||'')+'" oninput="vetisSiteEdit('+i+',\'guid\',this.value)">'
      +'<button type="button" class="btn btn-d" title="Удалить площадку" onclick="vetisDelSite('+i+')"><i class="ic ic-trash"></i></button>'
      +'</div>';
  }).join('');
}

function vetisSiteEdit(i,field,value){if(_vtSites[i])_vtSites[i][field]=value}

function vetisAddSite(){_vtSites.push({name:'',guid:''});vetisSitesRender()}

function vetisDelSite(i){
  _vtSites.splice(i,1);
  if(!_vtSites.length)_vtSites=[{name:'',guid:''}];
  vetisSitesRender();
}

async function lVetis(){
  try{
    var r=await(await fetch('/api/vetis/config')).json();
    if(!r.ok)return;
    var c=r.config||{};
    if($('vtLogin'))$('vtLogin').value=c.login||'';
    if($('vtIssuer'))$('vtIssuer').value=c.issuerId||'';
    if($('vtApiKey'))$('vtApiKey').value=c.apiKey||'';
    if($('vtVLogin'))$('vtVLogin').value=c.vetisLogin||'';
    if($('vtEndpoint'))$('vtEndpoint').value=c.endpoint||'';
    /* Показываем реальный адрес — он зависит от выбранного контура. */
    var ep=$('vtEndpointInUse');
    if(ep)ep.textContent=c.endpointInUse?('ВетИС.API v3.0 — запросы уйдут на '+c.endpointInUse):'ВетИС.API v3.0';
    _vtSites=(c.sites&&c.sites.length)?c.sites.map(function(x){return {name:x.name||'',guid:x.guid||''}}):[{name:'',guid:''}];
    vetisSitesRender();
    if($('vtDemo'))$('vtDemo').checked=!!c.demo;
    if($('vtVPass'))$('vtVPass').value='';
    var st=$('vtPassState');
    /* Пароль сервер не отдаёт — показываем только факт наличия. */
    if(st)st.textContent=c.hasPassword?'Пароль сохранён — поле можно оставить пустым':'Пароль не задан';
  }catch(e){/* настройки просто останутся пустыми */}
}

async function vetisSave(){
  var body={
    /* Незаполненные площадки не отправляем. */
    sites:_vtSites.filter(function(x){return (x.guid||'').trim()})
                  .map(function(x){return {name:(x.name||'').trim(),guid:(x.guid||'').trim()}}),
    login:($('vtLogin')?$('vtLogin').value:'').trim(),
    issuerId:($('vtIssuer')?$('vtIssuer').value:'').trim(),
    apiKey:($('vtApiKey')?$('vtApiKey').value:'').trim(),
    vetisLogin:($('vtVLogin')?$('vtVLogin').value:'').trim(),
    endpoint:($('vtEndpoint')?$('vtEndpoint').value:'').trim(),
    vetisPassword:($('vtVPass')?$('vtVPass').value:''),
    demo:$('vtDemo')?$('vtDemo').checked:false,
    actor:(_currentUser?_currentUser.login:'')
  };
  try{
    var r=await(await fetch('/api/vetis/config',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body)})).json();
    if(r.ok){
      toast('Настройки сохранены','s');
      /* Предупреждения длинные — в блок результата, а не в toast. */
      var out=$('vtTestResult');
      if(out)out.innerHTML=(r.warnings&&r.warnings.length)
        ?'<span style="color:var(--yellow);white-space:pre-line">'+esc(r.warnings.join('\n\n'))+'</span>':'';
      lVetis();
    }
    else toast(r.error||'Не удалось сохранить','e');
  }catch(e){toast('Ошибка связи','e')}
}

async function vetisTest(){
  var btn=$('vtTestBtn'),out=$('vtTestResult');
  if(btn)btn.disabled=true;
  if(out)out.innerHTML='<span style="color:var(--yellow)">Проверка… заявка в ВетИС обрабатывается не мгновенно</span>';
  try{
    var r=await(await fetch('/api/vetis/test',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).json();
    if(out)out.innerHTML=r.ok
      ?'<span style="color:var(--green)">'+esc(r.message||'Связь есть')+'</span>'
      :'<span style="color:var(--red);white-space:pre-line">'+esc(r.error||'Не удалось подключиться')+'</span>';
  }catch(e){
    if(out)out.innerHTML='<span style="color:var(--red)">Ошибка связи</span>';
  }finally{if(btn)btn.disabled=false}
}

/* ── Список ВСД ── */
async function vsdPop(){
  var sel=$('vsdEnt');
  if(sel){
    try{
      var r=await(await fetch('/api/vetis/enterprises')).json();
      var rows=(r.ok&&r.rows)?r.rows:[];
      sel.innerHTML=rows.length
        ?rows.map(function(x){return '<option value="'+esc(x.guid)+'">'+esc(x.name||x.guid)+'</option>'}).join('')
        :'<option value="">— площадка не задана —</option>';
    }catch(e){sel.innerHTML='<option value="">— площадка не задана —</option>'}
  }
  await vsdLoad();
}

async function vsdLoad(fresh){
  var tb=$('vsdBody');if(!tb)return;
  /* Ожидание — только при запросе в «Меркурий»; из базы данные мгновенны (если уже есть строки — показываем сразу). */
  if(fresh)tb.innerHTML='<div class="vd-empty"><span class="vb-spin"></span>Запрос в «Меркурий»… заявка обрабатывается до минуты</div>';
  else if(_vsdRows&&_vsdRows.length)vsdRender();
  /* Только производственные оформленные ВСД — они годятся для ввода в оборот. */
  var p={enterprise:($('vsdEnt')?$('vsdEnt').value:''),
         date_from:($('vsdFrom')?$('vsdFrom').value:''),
         date_to:($('vsdTo')?$('vsdTo').value:'')};
  var btn=$('vsdRefreshBtn');
  if(fresh&&btn)btn.disabled=true;
  try{
    var r;
    if(fresh){
      r=await(await fetch('/api/vetis/vsd/refresh',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(p)})).json();
    }else{
      var q=Object.keys(p).map(function(k){return k+'='+encodeURIComponent(p[k])}).join('&');
      r=await(await fetch('/api/vetis/vsd?'+q)).json();
    }
    if(!r.ok){
      _vsdRows=[];
      tb.innerHTML='<div class="vd-empty is-bad"><i class="ic ic-x-circle"></i>'+esc(r.error||'Не удалось получить ВСД')+'</div>';
      var c0=$('vsdCnt');if(c0)c0.textContent='';_vsdStats();
      return;
    }
    _vsdRows=r.rows||[];
    vsdRender();
    vsdSyncNote(r);
    if(fresh){
      /* Свежая неделя загружена сразу, более ранние — следом, в фоне */
      if(r.warning)toast('Часть периода «Меркурий» не отдал: '+r.warning,'e',8000);
      else toast('ВСД обновлены'+(r.fetched?(': из «Меркурия» '+r.fetched):'')+'. Более ранние дни догружаются в фоне','s',5000);
    }
    /* Отчёты валидации перечитают ВСД при следующем открытии списка */
    if(fresh&&typeof _vsdSyncSeen!=='undefined')_vsdSyncSeen=null;
    /* База пуста, а обновление в фоне — перечитаем сами. */
    if(r.syncing&&!_vsdRows.length)setTimeout(function(){vsdLoad(false)},6000);
  }catch(e){
    tb.innerHTML='<div class="vd-empty is-bad"><i class="ic ic-x-circle"></i>Ошибка связи</div>';
  }finally{if(btn)btn.disabled=false}
}

var _vsdSync=null;
function vsdSyncNote(r){
  _vsdSync=r;
  var el=$('vsdSync');if(!el)return;
  if(r.syncing&&!r.lastSync){el.innerHTML='<i class="vd-dot is-run"></i>идёт первая загрузка из «Меркурия»…';_vsdStats();return}
  if(!r.lastSync){el.textContent='';_vsdStats();return}
  el.innerHTML='<i class="vd-dot'+(r.syncing?' is-run':'')+'"></i>Обновлено '+esc(_vsdDT(r.lastSync))+(r.syncing?' · идёт обновление…':'')
    +' · ВСД обновляются сами по расписанию';
  _vsdStats();
}
function _vsdDT(iso){var d=new Date(iso);return isNaN(d)?String(iso||'').slice(0,16).replace('T',' '):d.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'})}
function _vsdKg(x){var n=parseFloat(String(x.volume||'').replace(',','.'));if(isNaN(n))return 0;
  var u=String(x.unit||'').toLowerCase();return u==='т'||u.indexOf('тонн')===0?n*1000:u==='г'?n/1000:n}
function _vsdNum(n){return n.toLocaleString('ru-RU',{maximumFractionDigits:1})}
/* Сводка над списком */
function _vsdStats(){
  var el=$('vsdStats');if(!el)return;
  var kg=0,prods={},last='';
  _vsdRows.forEach(function(x){kg+=_vsdKg(x);prods[(x.product||'')+'|'+(x.gtin||'')]=1;var d=String(x.productionDate||'').slice(0,10);if(d>last)last=d});
  var st=function(cls,ic,v,t){return '<div class="vd-st '+cls+'"><span class="vd-st-ic"><i class="ic '+ic+'"></i></span><div><b>'+v+'</b><span>'+t+'</span></div></div>'};
  el.innerHTML=st('c1','ic-doc',_vsdRows.length,'ВСД за период')
    +st('c2','ic-scale',_vsdNum(kg)+' <small>кг</small>','общий объём')
    +st('c3','ic-box',Object.keys(prods).length,'видов продукции')
    +st('c4','ic-calendar',last?last.split('-').reverse().join('.'):'—','последняя выработка');
}
var _VSD_ST={CONFIRMED:['ok','Оформлен'],UTILIZED:['off','Погашен'],WITHDRAWN:['bad','Аннулирован'],CREATED:['wait','Создан']};
function vsdCopy(el){var u=el.getAttribute('data-u');
  try{navigator.clipboard.writeText(u).then(function(){toast('Номер ВСД скопирован','s',1600)})}catch(e){}
  el.classList.add('is-copied');setTimeout(function(){el.classList.remove('is-copied')},900)}
function vsdRender(){
  var tb=$('vsdBody');if(!tb)return;
  var q=($('vsdFilter')?$('vsdFilter').value:'').trim().toLowerCase();
  var rows=_vsdRows.filter(function(x){
    if(!q)return true;
    return (x.gtin||'').indexOf(q)>=0
        || (x.product||'').toLowerCase().indexOf(q)>=0
        || (x.uuid||'').toLowerCase().indexOf(q)>=0;
  });
  /* по дням выработки — свежие сверху */
  rows=rows.slice().sort(function(a,b){return String(b.productionDate||'').localeCompare(String(a.productionDate||''))||String(a.product||'').localeCompare(String(b.product||''))});
  var cnt=$('vsdCnt');if(cnt)cnt.textContent=_vsdRows.length?(q?rows.length+' из '+_vsdRows.length:String(_vsdRows.length)):'';
  _vsdStats();
  if(!rows.length){
    tb.innerHTML='<div class="vd-empty"><i class="ic ic-doc"></i>'+(_vsdRows.length?'Ничего не найдено':'ВСД не найдены — проверьте площадку и период')+'</div>';
    _renderPagination('vsdPagination',_vsdPageState,1,'vsdGoPage');
    return;
  }
  var pg=_paginate(rows,_vsdPageState);
  var offset=(_vsdPageState.page-1)*(_vsdPageState.perPage||PAGE_SIZE);
  var dmy=function(v){v=String(v||'').slice(0,10);return v?v.split('-').reverse().join('.'):'—'};
  tb.innerHTML='<table class="vd-t no-rt"><thead><tr><th class="vd-n">№</th><th>Продукция</th><th>Дата выработки</th>'
    +'<th class="tr">Вес</th><th>Статус</th><th>Номер ВСД</th></tr></thead><tbody>'
    +pg.slice.map(function(x,i){
      var st=_VSD_ST[x.status]||['off',x.status||'—'],w=vsdWeight(x),wn=w.replace(/ .*$/,'').replace('.',','),wu=w.indexOf(' ')>0?w.slice(w.indexOf(' ')+1):'';
      return '<tr>'
        +'<td class="vd-n">'+(offset+i+1)+'</td>'
        +'<td class="vd-p"><span class="vd-ic"><i class="ic ic-doc"></i></span><span class="vd-pt"><b>'+esc(x.product||'—')+'</b>'
          +(x.gtin?'<span class="vd-gtin">GTIN '+esc(x.gtin)+'</span>':'<span class="vd-gtin is-no">без GTIN</span>')+'</span></td>'
        +'<td class="vd-d"><b>'+dmy(x.productionDate)+'</b>'+(x.issueDate?'<span>оформлен '+dmy(x.issueDate)+'</span>':'')+'</td>'
        +'<td class="vd-w tr"><b>'+esc(wn)+'</b> <span>'+esc(wu)+'</span></td>'
        +'<td><span class="vd-st-chip is-'+st[0]+'">'+esc(st[1])+'</span></td>'
        +'<td class="vd-u"><button type="button" class="vd-uuid" data-u="'+esc(x.uuid||'')+'" onclick="vsdCopy(this)" title="Скопировать номер ВСД">'
          +esc((x.number?x.number+' · ':'')+(x.uuid||''))+'</button></td>'
      +'</tr>';
    }).join('')+'</tbody></table>';
  _renderPagination('vsdPagination',_vsdPageState,pg.totalPages,'vsdGoPage');
}

/* Новый поиск — с первой страницы. */
var _vsdFltT=null;
function vsdFilterChanged(){
  _vsdPageState.page=1;
  clearTimeout(_vsdFltT);
  _vsdFltT=setTimeout(vsdRender,140);
}

/* Вес партии ВСД: объём + единица, без хвостовых нулей («370», не «370.0»). */
function vsdWeight(x){
  var v=String(x.volume||'').trim();
  if(!v)return '—';
  var n=parseFloat(v.replace(',','.'));
  if(!isNaN(n))v=(Math.round(n*1000)/1000).toString();
  return v+(x.unit?(' '+x.unit):'');
}
