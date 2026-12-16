/* ПАРТИОННЫЙ УЧЁТ «ЧЕСТНОГО ЗНАКА» — раздел «Партии КМ»

   True API 4.4: генерация номеров в ГИС МТ, резервирование своих, просмотр резерва.
   Товарная группа не выбирается — берётся из карточки по GTIN (ГИС МТ сверяет pg
   с группой кода). Лимиты и формат номера — в app/routers/party_numbers.py. */

var _partyRows=[];          /* последний загруженный резерв */
var _partyFree=null;        /* свободных мест, null — неизвестно */

async function partyPop(){
  var dl=$('pnGtinList');
  if(dl)dl.innerHTML=(typeof cat!=='undefined'&&cat.length)
    ?cat.map(function(c){return '<option value="'+c.gtin+' — '+esc(c.name||'')+'"></option>'}).join(''):'';
  var names=partySupportedGroups();
  var gb=$('pnGroups');
  if(gb)gb.innerHTML='<span class="pn-groups-t"><i class="ic ic-batch"></i>Партионный учёт доступен для товарных групп:</span>'
    +Object.keys(names).map(function(a){return pgBadge(a,names[a])}).join('');
  partyGtinChanged();partyOwnBuild();
  await partyLoad();
}

/* Группы партионного учёта: alias → название (MK_RULES, app/core/marking_rules.py) */
function partySupportedGroups(){
  var names={};MK_RULES.partyGroups.forEach(function(a){names[a]=pgName(a)});
  return names;
}

/* ── Товарная группа по выбранному GTIN ── */
function partyGtinOf(raw){
  var v=(raw||'').trim();
  var m=v.match(/^\d{14}/);
  return m?m[0]:'';
}

function partyGroupOf(gtin){
  if(typeof cat==='undefined'||!gtin)return '';
  var card=cat.find(function(c){return c.gtin===gtin});
  return card?(card.productGroup||''):'';
}

async function partyGtinChanged(){
  var el=$('pnPg'),btn=$('pnGenBtn');if(!el)return;
  var names=partySupportedGroups();
  var gtin=partyGtinOf($('pnGtin')?$('pnGtin').value:'');
  if(!gtin){el.className='pn-pg';el.innerHTML='';if(btn)btn.disabled=false;return}
  var pg=partyGroupOf(gtin);
  if(!pg){
    /* Товара нет в каталоге — группу подставит бэкенд, и это может
       оказаться не та группа. Предупреждаем, но не блокируем. */
    el.className='pn-pg';
    el.innerHTML='Товар не найден в каталоге — товарная группа будет определена при отправке';
    if(btn)btn.disabled=false;return;
  }
  if(names[pg]){
    el.className='pn-pg';
    el.innerHTML='Товарная группа: <b>'+esc(names[pg])+'</b>';
    if(btn)btn.disabled=false;
  }else{
    var all=Object.keys(names).map(function(a){return names[a]}).join(', ');
    el.className='pn-pg bad';
    el.innerHTML='Партионный учёт для этого товара не поддерживается ЦРПТ. Доступно: '+esc(all);
    if(btn)btn.disabled=true;
  }
}

/* Подсказка по вставленным вручную номерам: сколько распознано и нет ли
   явно битых — до обращения к ГИС МТ. */
function partyOwnChanged(){
  var el=$('pnOwnCheck');if(!el)return;
  var raw=($('pnOwn')?$('pnOwn').value:'').trim();
  if(!raw){el.innerHTML='';return}
  var nums=raw.split(/[\s;]+/).filter(Boolean);
  var bad=nums.filter(function(n){return !/^\d{20}[0-9A-Za-z/.,\-]{1,12}$/.test(n)});
  if(bad.length)el.innerHTML='<span class="err">Не соответствуют формату: '+bad.length+' из '+nums.length+'</span>';
  else if(nums.length>50)el.innerHTML='<span class="err">'+nums.length+' номеров — за один раз можно до 50</span>';
  else el.innerHTML='<span class="ok">Распознано номеров: '+nums.length+'</span>';
}

/* ── Резерв ── */
/* Резерв из базы (обновляется раз в сутки); refresh=true — сразу из ГИС МТ. */
async function partyLoad(refresh){
  var tb=$('pnBody');
  if(tb&&!_partyRows.length)tb.innerHTML='<tr><td colspan="6" class="pn-empty">Загрузка…</td></tr>';
  try{
    var r=await(await fetch('/api/party-numbers'+(refresh?'?refresh=true':''))).json();
    if(!r.ok){
      _partyRows=[];_partyFree=null;
      if(tb)tb.innerHTML='<tr><td colspan="6" class="pn-empty"><span style="color:var(--red)">'+esc(r.error||'Не удалось получить резерв')+'</span></td></tr>';
      return;
    }
    _partyRows=r.rows||[];_partyFree=r.free;
    var sy=$('pnSync');
    if(sy){var t=String(r.lastSync||'').substring(0,16).split('T');
      sy.textContent=r.lastSync?('обновлено '+(t[0]||'').split('-').reverse().join('.')+' '+(t[1]||'')):'';sy.removeAttribute('data-base');}
    partyRender();
  }catch(e){
    if(tb)tb.innerHTML='<tr><td colspan="6" class="pn-empty"><span style="color:var(--red)">Ошибка связи</span></td></tr>';
  }
}

/* Номер партии тремя группами: GTIN, дата, серия — для сверки глазами. */
function partyNumHtml(n){
  n=n||'';
  if(n.length<21)return '<span class="pn-num">'+esc(n)+'</span>';
  return '<span class="pn-num"><span class="g1">'+esc(n.substring(0,14))+'</span>'
    +'<span class="g2">'+esc(n.substring(14,20))+'</span>'
    +'<span class="g3">'+esc(n.substring(20))+'</span></span>';
}

/* Постраничный вывод резерва — общий для всех списков (pagination.js). */
var _partyPg={page:1};
function partyGoPage(p){_partyPg.page=p;partyRender()}
function partyRender(){
  var tb=$('pnBody');if(!tb)return;
  var q=($('pnFilter')?$('pnFilter').value:'').trim().toLowerCase();
  /* Истёкшие партии (срок годности прошёл) не показываем — ими уже не пользуются. */
  var expired=0;
  var rows=_partyRows.filter(function(x){
    if(partyValidUntil(x).cls==='is-exp'){expired++;return false}
    if(!q)return true;
    return (x.partyNumber||'').toLowerCase().indexOf(q)>=0
        || (x.gtin||'').indexOf(q)>=0
        || (x.name||'').toLowerCase().indexOf(q)>=0;
  });
  var cnt=$('pnCnt');if(cnt)cnt.textContent=_partyRows.length?String(_partyRows.length-expired):'';
  var sy=$('pnSync');if(sy){var base=sy.getAttribute('data-base');if(base===null){base=sy.textContent;sy.setAttribute('data-base',base)}
    sy.textContent=base+(expired?(base?' · ':'')+'истёкших скрыто: '+expired:'')}
  if(!rows.length){
    tb.innerHTML='<tr><td colspan="6" class="pn-empty"><i class="ic ic-batch"></i>'
      +(_partyRows.length?'Ничего не найдено':'Резерв пуст — сгенерируйте номера партий или зарезервируйте свои')+'</td></tr>';
    _renderPagination('pnPagination',_partyPg,1,'partyGoPage');var pe=$('pnPagination');if(pe)pe.innerHTML='';
    return;
  }
  var pg=_paginate(rows,_partyPg),off=(_partyPg.page-1)*(_partyPg.perPage===Infinity?0:(_partyPg.perPage||PAGE_SIZE));
  tb.innerHTML=pg.slice.map(function(x,j){var i=off+j;
    var prod=(x.productionDate||'').substring(0,10).split('-').reverse().join('.');
    var made=(x.createdDateTime||'').substring(0,10).split('-').reverse().join('.');
    var till=partyValidUntil(x);
    return '<tr>'
      +'<td class="tc tm" style="color:var(--text-dim)">'+(i+1)+'</td>'
      +'<td>'+partyNumHtml(x.partyNumber)+'</td>'
      +'<td class="trunc" style="font-size:12px">'+esc(x.name||'—')
        +'<div class="pn-gtin">'+esc(x.gtin||'')+'</div></td>'
      +'<td class="tm" style="font-size:11px;white-space:nowrap">'+esc(prod)+'</td>'
      +'<td class="tm pn-till'+(till.cls?' '+till.cls:'')+'" style="font-size:11px;white-space:nowrap" title="'+esc(till.title)+'">'+esc(till.text)+'</td>'
      +'<td class="tm" style="font-size:11px;white-space:nowrap">'+esc(made)+'</td>'
      +'</tr>';
  }).join('');
  _renderPagination('pnPagination',_partyPg,pg.totalPages,'partyGoPage');
}


/* Действителен до: срок из ГИС МТ, если он пришёл, иначе дата производства
   + срок годности из карточки товара. Истёкшие — красным, ≤ 3 дней — жёлтым. */
function partyValidUntil(x){
  var d=null,src='';
  if(x.expirationDate){d=new Date(String(x.expirationDate).substring(0,10)+'T00:00:00');src='срок из ГИС МТ'}
  else{
    var card=(typeof cat!=='undefined'?cat:[]).find(function(c){return c.gtin===x.gtin});
    var days=(card&&card.shelfLife)?_parseShelfLifeDays(card.shelfLife):null;
    var pd=(x.productionDate||'').substring(0,10);
    if(days&&pd){d=new Date(pd+'T00:00:00');d.setDate(d.getDate()+days);src='дата производства + срок годности из карточки ('+card.shelfLife+')'}
  }
  if(!d||isNaN(d))return {text:'—',title:'Нет срока годности в карточке товара',cls:''};
  var iso=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
  var left=Math.round((d-new Date(new Date().toDateString()))/864e5);
  return {text:iso.split('-').reverse().join('.'),title:src+(left<0?' · истёк':' · осталось дней: '+left),cls:left<0?'is-exp':(left<=3?'is-soon':'')};
}

/* ── Свой номер: товар + дата + серия ── */
var _PN_SER_RE=/^[0-9A-Za-z\/.,\-]{1,12}$/;
function partyOwnNumber(){
  var gtin=partyGtinOf($('pnOwnGtin')?$('pnOwnGtin').value:'');
  var d=$('pnOwnDate')?$('pnOwnDate').value:'';
  var ser=($('pnOwnSer')?$('pnOwnSer').value:'').trim();
  var ymd=d?(d.substring(2,4)+d.substring(5,7)+d.substring(8,10)):'';
  return {gtin:gtin,ymd:ymd,ser:ser,ok:!!(gtin&&ymd&&_PN_SER_RE.test(ser)),num:gtin+ymd+ser};
}
/* Номер собирается прямо в поле списка: подтверждённые номера + текущий
   (последней строкой). Enter в серии фиксирует текущий и начинает следующий. */
var _pnOwnDone=[];
function _pnOwnRender(){
  var ta=$('pnOwn');if(!ta)return;
  var p=partyOwnNumber(),list=_pnOwnDone.slice();
  if(p.ok&&list.indexOf(p.num)<0)list.push(p.num);
  ta.value=list.join('\n');partyOwnChanged();
}
async function partyOwnBuild(){
  var p=partyOwnNumber(),pgEl=$('pnOwnPg'),se=$('pnOwnSerErr');
  var names=partySupportedGroups();
  if(pgEl){
    if(!p.gtin){pgEl.className='pn-pg';pgEl.innerHTML=''}
    else{var pg=partyGroupOf(p.gtin);
      if(pg&&!names[pg]){pgEl.className='pn-pg bad';pgEl.innerHTML='Партионный учёт для этого товара не поддерживается ЦРПТ'}
      else{pgEl.className='pn-pg';pgEl.innerHTML=pg?('Товарная группа: <b>'+esc(names[pg])+'</b>'):'Товар не найден в каталоге'}}
  }
  var serBad=p.ser&&!_PN_SER_RE.test(p.ser);
  if(se){se.className='pn-pg bad';se.textContent=serBad?'В серии только цифры, латинские буквы и «/», «.», «,», «-»':''}
  if(p.ok&&_partyRows.some(function(r){return r.partyNumber===p.num})&&se){se.textContent='Такой номер уже зарезервирован'}
  _pnOwnRender();
}
function partyOwnAdd(){
  var p=partyOwnNumber();if(!p.ok)return;
  if(_partyRows.some(function(r){return r.partyNumber===p.num})){toast('Такой номер уже зарезервирован','e');return}
  if(_pnOwnDone.indexOf(p.num)<0)_pnOwnDone.push(p.num);
  $('pnOwnSer').value='';_pnOwnRender();$('pnOwnSer').focus();
}
/* Ручная правка поля — всё, что в нём, считаем подтверждённым списком. */
function partyOwnManual(){
  _pnOwnDone=($('pnOwn').value||'').split(/[\s;]+/).filter(Boolean);
  if($('pnOwnSer'))$('pnOwnSer').value='';
  partyOwnChanged();
}

/* ── Действия ── */
async function partyGenerate(){
  var gtin=partyGtinOf($('pnGtin')?$('pnGtin').value:'');
  var prod=$('pnProdDate')?$('pnProdDate').value:'';
  var count=parseInt($('pnCount')?$('pnCount').value:'0',10)||0;
  if(!gtin){toast('Выберите товар — GTIN из 14 цифр','e');return}
  if(!prod){toast('Укажите дату производства','e');return}
  if(count<1){toast('Укажите количество партий','e');return}
  if(_partyFree!==null&&count>_partyFree){toast('В резерве осталось мест: '+_partyFree,'e');return}
  var btn=$('pnGenBtn');if(btn)btn.disabled=true;
  $('pnGenRes').innerHTML='<span class="warn">Запрос в ГИС МТ…</span>';
  try{
    var r=await(await fetch('/api/party-numbers/generate',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({gtin:gtin,productionDate:prod,count:count,actor:(_currentUser?_currentUser.login:'')})})).json();
    if(r.ok){
      $('pnGenRes').innerHTML='<span class="ok">Создано партий: '+r.count+'</span>';
      toast('Партии созданы','s');
      if($('pnCount'))$('pnCount').value='';
      await partyLoad();
    }else{
      $('pnGenRes').innerHTML='<span class="err">'+esc(r.error||'Ошибка')+'</span>';
    }
  }catch(e){
    $('pnGenRes').innerHTML='<span class="err">Ошибка связи</span>';
  }finally{if(btn)btn.disabled=false}
}

async function partyReserve(){
  var raw=($('pnOwn')?$('pnOwn').value:'').trim();
  if(!raw){toast('Вставьте номера партий','e');return}
  var btn=$('pnResBtn');if(btn)btn.disabled=true;
  $('pnResRes').innerHTML='<span class="warn">Запрос в ГИС МТ…</span>';
  try{
    var r=await(await fetch('/api/party-numbers/reserve',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({partyNumber:raw,actor:(_currentUser?_currentUser.login:'')})})).json();
    if(r.ok){
      $('pnResRes').innerHTML='<span class="ok">Зарезервировано: '+r.count+'</span>';
      toast('Номера зарезервированы','s');
      if($('pnOwn'))$('pnOwn').value='';
      _pnOwnDone=[];if($('pnOwnSer'))$('pnOwnSer').value='';
      if($('pnOwnCheck'))$('pnOwnCheck').innerHTML='';
      await partyLoad();
    }else{
      $('pnResRes').innerHTML='<span class="err">'+esc(r.error||'Ошибка')+'</span>';
    }
  }catch(e){
    $('pnResRes').innerHTML='<span class="err">Ошибка связи</span>';
  }finally{if(btn)btn.disabled=false}
}

/* ── Помощник для отчёта о нанесении ──
   Только партии с тем же GTIN и датой: дата зашита в номер и должна совпасть с отчётом.  */
async function partyFillSelect(selectEl,gtin,prodDate){
  if(!selectEl)return;
  if(!_partyRows.length){
    try{var r=await(await fetch('/api/party-numbers')).json();if(r.ok){_partyRows=r.rows||[];_partyFree=r.free}}
    catch(e){/* номер можно ввести руками */}
  }
  var ymd='';
  if(prodDate&&prodDate.length>=10)ymd=prodDate.substring(2,4)+prodDate.substring(5,7)+prodDate.substring(8,10);
  var rows=_partyRows.filter(function(x){
    var n=x.partyNumber||'';
    if(gtin&&n.substring(0,14)!==gtin)return false;
    if(ymd&&n.substring(14,20)!==ymd)return false;
    return true;
  });
  var prev=selectEl.value;
  selectEl.innerHTML='<option value="">— без номера партии —</option>'
    +rows.map(function(x){return '<option value="'+esc(x.partyNumber)+'">'+esc(x.partyNumber)+'</option>'}).join('');
  if(prev&&rows.some(function(x){return x.partyNumber===prev}))selectEl.value=prev;
  /* номер из отчёта валидации по печати или единственный на эту дату — подставляем сам */
  else if(selectEl._want&&rows.some(function(x){return x.partyNumber===selectEl._want}))selectEl.value=selectEl._want;
  else if(selectEl._want&&$('rBatchManual')&&selectEl.id==='rBatch'){selectEl.value='';$('rBatchManual').value=selectEl._want}
  else if(rows.length===1)selectEl.value=rows[0].partyNumber;
  if(selectEl.value)rBatchCheck();
  var hint=$('rBatchHint');
  if(hint){
    if(!gtin)hint.textContent='В отчёте коды нескольких номенклатур — номер партии указывается только для одного товара.';
    else if(!rows.length)hint.textContent='Подходящих партий в резерве нет — создайте их в разделе «Партии КМ» или введите номер вручную.';
    else hint.textContent='Партий в резерве на эту дату и товар: '+rows.length;
  }
}
