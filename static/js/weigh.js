/* ══ ВЗВЕШИВАНИЕ И ПЕЧАТЬ (весовой терминал «Тензо-М» серии ТВ) ══
 * Терминалы — «Настройки → Устройства → Терминалы «Тензо-М»» (app/routers/terminals.py).
 * Экран s-weigh: живой вес с терминала → по кнопке (или сам, при стабильном весе)
 * код из «Остатка КМ» + AI 3103 с весом → этикетка на термопринтер.
 * Напечатанное копится в списке (localStorage) → «Сформировать отчёт валидации». */

var terms=[],eTerm=null,_termPingT=null;

/* ── Настройки → Устройства → Терминалы ── */
async function lTerminals(){
  var r=await Promise.all([fetch('/api/terminals').then(function(x){return x.json()}).catch(function(){return []}),
    fetch('/api/labels').then(function(x){return x.json()}).catch(function(){return []}),
    fetch('/api/printers').then(function(x){return x.json()}).catch(function(){return []})]);
  terms=r[0]||[];
  _termNames.tpl={};(r[1]||[]).forEach(function(x){_termNames.tpl[x.id]=x.name});
  _termNames.prn={};(r[2]||[]).forEach(function(x){_termNames.prn[x.id]=x.name});
  rTerminals();
}
/* Карточка терминала: связь, живой вес (обновляется, пока список на экране),
   подключение, тары, шаблон и принтер. Индикатор .dot — для сводки _dvcWatch. */
function rTerminals(){
  var g=$('termGrid');if(!g)return;
  _dvcWatch('termGrid','termSum');
  if(!terms.length){
    g.innerHTML='<div class="tmc-empty"><span class="tmc-empty-ic"><i class="ic ic-term"></i></span><b>Терминалов пока нет</b>'
      +'<span>Добавьте весовой терминал «Тензо-М» — вес с него можно будет печатать на этикетках с кодом маркировки</span>'
      +'<button type="button" class="btn btn-p" onclick="termModal(1)"><i class="ic ic-plus"></i> Добавить терминал</button></div>';
    $('termSum').innerHTML='';return}
  var kg=function(gm){return (gm/1000).toFixed(3).replace('.',',')};
  g.innerHTML=terms.map(function(t){
    var id=esc(t.id),tares=t.tares||[];
    var row=function(ic,k,v,cls){return '<div class="tmc-r"><span><i class="ic ic-'+ic+'"></i>'+k+'</span><b'+(cls?' class="'+cls+'"':'')+'>'+v+'</b></div>'};
    return '<div class="tmc" onclick="termModal(2,\''+id+'\')">'
      +'<div class="tmc-h"><span class="tmc-ic"><i class="ic ic-term"></i></span>'
        +'<div class="tmc-t"><b title="'+esc(t.name)+'">'+esc(t.name)+'</b><span class="tm">'+esc(t.ip)+':'+esc(String(t.port))+'</span></div>'
        +'<span class="tmc-st" id="tmst-'+id+'"><span class="dot dot-x" id="tms-'+id+'"></span><em>проверка…</em></span></div>'
      +'<div class="tmc-lcd" id="tml-'+id+'"><span>НЕТТО</span><b id="tmw-'+id+'">—</b><small>кг</small></div>'
      +'<div class="tmc-rows">'
        +row('link','Подключение',_termIsRealCom(t.port)?'Real COM · '+(t.baud||9600):'TCP-сервер')
        +row('dm','Адрес терминала',String(t.addr||1))
        +row('scale','Мин. вес для печати',kg(+t.minGrams||50)+' кг')
        +row('tag','Шаблон',t.templateId?esc(_termNames.tpl[t.templateId]||'удалён'):'выбор при печати',t.templateId?'':'is-dim')
        +row('printer','Принтер',t.printerId?esc(_termNames.prn[t.printerId]||'удалён'):'выбор при печати',t.printerId?'':'is-dim')
      +'</div>'
      +'<div class="tmc-tares">'+(tares.length?tares.map(function(x){return '<span><i class="ic ic-box"></i>'+esc(x.name)+' · '+kg(x.grams)+' кг</span>'}).join('')
        :'<span class="is-dim"><i class="ic ic-box"></i>тары не заданы</span>')+'</div>'
      +'<div class="tile-bar" onclick="event.stopPropagation()">'+_tileBtn('link','Проверить',"termPing('"+id+"',1)")
        +_tileBtn('pencil','Изменить',"termModal(2,'"+id+"')")+_tileBtn('trash','Удалить',"termDel('"+id+"')",'is-del')+'</div>'
    +'</div>'}).join('');
  terms.forEach(function(t){termPing(t.id)});
  /* Живой вес на карточках — раз в 3 с, пока список виден. */
  clearTimeout(_termPingT);
  (function tick(){_termPingT=setTimeout(function(){
    var gr=$('termGrid');if(!gr||gr.offsetParent===null||document.hidden)return;
    terms.forEach(function(t){termPing(t.id,0,true)});tick()},3000)})();
}
function _wgKgTxt(r){return (r.negative?'−':'')+Number(r.kg||0).toFixed(3).replace('.',',')+' кг'}
async function termPing(id,loud,quiet){
  var d=$('tms-'+id);if(d&&!quiet)d.className='dot dot-y';
  var r;try{r=await(await fetch('/api/terminals/'+id+'/weight'+(quiet?'':'?fresh=true'))).json()}catch(e){r={ok:false,error:e.message}}
  d=$('tms-'+id);if(d){d.className=r.ok?'dot dot-g':'dot dot-r';d.title=r.ok?'В сети':(r.error||'Нет ответа')}
  var st=$('tmst-'+id);if(st){st.className='tmc-st '+(r.ok?'is-on':'is-off');st.querySelector('em').textContent=r.ok?'в сети':'нет связи';st.title=r.ok?'':(r.error||'')}
  var w=$('tmw-'+id);if(w)w.textContent=r.ok?(r.negative?'−':'')+Number(r.kg||0).toFixed(3).replace('.',','):'—';
  var l=$('tml-'+id);if(l)l.className='tmc-lcd'+(r.ok?(r.stable?' is-stable':' is-moving'):' is-off');
  if(loud)toast(r.ok?'На терминале '+_wgKgTxt(r)+(r.stable?'':' (вес не успокоился)'):''+(r.error||'Терминал не отвечает'),r.ok?'s':'e',r.ok?3000:6000,true);
}
function _termIsRealCom(p){p=+p;return p>=950&&p<=965}
function termBaudVis(){var w=$('tmBaudW');if(w)w.style.display=_termIsRealCom($('tmP').value)?'':'none'}
/* Тары в окне терминала: строки «название · вес, кг». */
function _termTareRow(x){
  return '<div class="tm-tare"><input class="inp" placeholder="Название, например: Ящик пластиковый" aria-label="Название тары" value="'+esc(x&&x.name||'')+'">'
    +'<div class="tm-tare-w"><input class="inp pm-mono" type="number" min="0" step="0.001" placeholder="0,000" aria-label="Вес тары, кг" value="'+(x&&x.grams?(x.grams/1000).toFixed(3):'')+'"><span>кг</span></div>'
    +'<button type="button" class="tm-tare-del" onclick="this.parentNode.remove();_termTareEmpty()" aria-label="Удалить тару" title="Удалить"><i class="ic ic-trash"></i></button></div>';
}
function _termTareEmpty(){var b=$('tmTares');if(b)b.classList.toggle('is-empty',!b.children.length)}
function termTareAdd(){
  var b=$('tmTares');b.insertAdjacentHTML('beforeend',_termTareRow(null));_termTareEmpty();
  var r=b.lastElementChild;if(r)r.querySelector('input').focus();
}
function _termTares(){
  var out=[],bad='';
  document.querySelectorAll('#tmTares .tm-tare').forEach(function(r){
    var i=r.querySelectorAll('input'),n=i[0].value.trim(),g=Math.round((parseFloat(String(i[1].value).replace(',','.'))||0)*1000);
    if(!n&&!g)return;
    if(!n||g<=0)bad=bad||(n||'без названия');
    out.push({name:n,grams:g});
  });
  return bad?{error:'Заполните название и вес тары «'+bad+'»'}:{tares:out};
}
/* Шаблоны и принтеры для окна терминала (без перерисовки разделов «Шаблоны»/«Принтеры»). */
async function _termPrintOpts(t){
  var q=_currentUser&&_currentUser.role!=='admin'?'?user_id='+encodeURIComponent(_currentUser.id||''):'';
  var r=await Promise.all([
    fetch('/api/labels'+q).then(function(x){return x.json()}).catch(function(){return []}),
    fetch('/api/printers').then(function(x){return x.json()}).catch(function(){return []})]);
  var opt=function(list,val,empty){return '<option value="">'+empty+'</option>'+list.map(function(o){
    return '<option value="'+esc(o.id)+'"'+(o.id===val?' selected':'')+'>'+esc(o.name)+'</option>'}).join('')};
  $('tmTpl').innerHTML=opt(r[0]||[],t&&t.templateId||'','— выбрать на экране печати —');
  $('tmPrn').innerHTML=opt(r[1]||[],t&&t.printerId||'','— выбрать на экране печати —');
  _termNames.tpl={};(r[0]||[]).forEach(function(x){_termNames.tpl[x.id]=x.name});
}
var _termNames={tpl:{},prn:{}};
function termModal(mode,id){
  if(mode===0){$('termModal').classList.remove('open');return}
  var t=mode===2&&terms.find(function(x){return x.id===id});
  eTerm=t?t.id:null;
  $('tmT').textContent=t?'Изменить терминал':'Добавить терминал';
  $('tmN').value=t?t.name:'';$('tmI').value=t?t.ip:'';
  $('tmP').value=t?t.port:4001;$('tmA').value=t?(t.addr||1):1;
  $('tmB').value=String(t&&t.baud||9600);termBaudVis();
  $('tmMin').value=((t&&t.minGrams||50)/1000).toFixed(3);
  $('tmTares').innerHTML=(t&&t.tares||[]).map(_termTareRow).join('');_termTareEmpty();
  $('tmTest').innerHTML='';
  _termPrintOpts(t);
  $('termModal').classList.add('open');
}
function _termBody(){
  return {name:$('tmN').value.trim().replace(/\s+/g,' '),ip:$('tmI').value.trim(),
    port:+$('tmP').value||4001,addr:+$('tmA').value||1,baud:+$('tmB').value||9600,
    minGrams:Math.round((parseFloat(String($('tmMin').value).replace(',','.'))||0.05)*1000),
    templateId:$('tmTpl').value||'',printerId:$('tmPrn').value||''};
}
function _termCheck(b,needName){
  if(needName&&!b.name){toast('Укажите название','e');$('tmN').focus();return false}
  if(!isValidIp(b.ip)){toast('Неверный IP-адрес. Пример: 192.168.1.50','e');$('tmI').focus();return false}
  if(b.port<1||b.port>65535){toast('Порт должен быть от 1 до 65535','e');return false}
  if(b.addr<1||b.addr>159){toast('Адрес терминала — от 1 до 159','e');return false}
  return true;
}
async function termTest(){
  var b=_termBody();if(!_termCheck(b,false))return;
  var box=$('tmTest');box.className='tm-test';box.innerHTML='<i class="ic ic-refresh"></i> Запрашиваю вес…';
  var r;
  try{
    var resp=await fetch('/api/terminals/test?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.assign({},b,{name:b.name||'test'}))});
    r=resp.ok?await resp.json():{ok:false,error:await apiErrText(resp)};
  }catch(e){r={ok:false,error:e.message}}
  box.className='tm-test '+(r.ok?'is-ok':'is-err');
  box.innerHTML=r.ok
    ?'<i class="ic ic-check"></i><span>Терминал отвечает: <b>'+_wgKgTxt(r)+'</b>'+(r.stable?' · стабильно':' · вес не успокоился')+(r.overload?' · перегруз':'')+'</span>'
    :'<i class="ic ic-close"></i><span>'+esc(r.error||'Нет ответа')+'</span>';
}
async function termDetect(){
  var b=_termBody();if(!_termCheck(b,false))return;
  var box=$('tmTest'),btn=$('tmDetect');btn.disabled=true;
  box.className='tm-test';box.innerHTML='<i class="ic ic-refresh"></i><span>Подбираю скорость: 9600, 19200, 4800, 2400, 38400, 57600, 115200, 1200… до 30 секунд</span>';
  var r;
  try{
    var resp=await fetch('/api/terminals/detect-baud?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.assign({},b,{name:b.name||'test'}))});
    r=resp.ok?await resp.json():{ok:false,error:await apiErrText(resp)};
  }catch(e){r={ok:false,error:e.message}}
  btn.disabled=false;
  box.className='tm-test '+(r.ok?'is-ok':'is-err');
  if(r.ok){
    $('tmB').value=String(r.baud);
    box.innerHTML='<i class="ic ic-check"></i><span>Терминал отвечает на скорости <b>'+r.baud+'</b>: '+_wgKgTxt(r)+'. Скорость подставлена — сохраните терминал. '
      +'Чтобы работала и программа на ПК: в MOXA → Serial Settings → Baud Rate = '+r.baud+', затем Operating Settings → Max connection = 2 и Save/Restart.</span>';
  }else box.innerHTML='<i class="ic ic-close"></i><span>'+esc(r.error||'Не удалось')+'</span>';
}
async function termSave(){
  var b=_termBody();if(!_termCheck(b,true))return;
  var tr=_termTares();if(tr.error){toast(tr.error,'e');return}
  b.tares=tr.tares;
  var actor=encodeURIComponent(_currentUser?_currentUser.login:'');
  try{
    var resp=await fetch((eTerm?'/api/terminals/'+eTerm:'/api/terminals')+'?actor='+actor,
      {method:eTerm?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});
    if(!resp.ok){toast(''+(await apiErrText(resp)),'e');return}
  }catch(e){toast(''+(e.message||e),'e');return}
  termModal(0);await lTerminals();toast('Сохранено','s');
}
async function termDel(id){
  if(!await confirmDialog('Удалить терминал?'))return;
  await fetch('/api/terminals/'+id+'?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),{method:'DELETE'});
  await lTerminals();
}

/* ── Экран «Взвешивание и печать» ── */
var WG_KEY='sglmark.weigh',_wg={log:[]},_wgTimer=null,_wgLast=null,_wgBusy=false,_wgPool={};
function _wgLoad(){try{_wg=JSON.parse(localStorage.getItem(WG_KEY)||'{}')||{}}catch(e){_wg={}}if(!Array.isArray(_wg.log))_wg.log=[]}
function _wgStore(){try{localStorage.setItem(WG_KEY,JSON.stringify(_wg))}catch(e){}}
/* Размер этикетки — как при обычной печати (lblPrintMediaRefresh/_lblMediaForTpl):
   рулон принтера того же размера, что шаблон; нет такого — размер принтера по
   умолчанию. «Как в шаблоне» — последний пункт, вручную. */
var WG_MEDIA_TPL='__template__';
function wgMediaAuto(){
  var sel=$('wgMedia');if(!sel)return;
  var p=(lblPrinters||[]).find(function(x){return x.id===$('wgPrn').value});
  var t=lblTemplates.find(function(x){return x.id===$('wgTpl').value});
  var media=(p&&p.media)||[],same=function(m){return t&&Math.abs((+m.widthMm||0)-(+t.widthMm||0))<0.05&&Math.abs((+m.heightMm||0)-(+t.heightMm||0))<0.05};
  var hit=media.find(same),first=media[0]||{};
  var sameAsFirst=p&&media.length&&Number(first.widthMm)===Number(p.widthMm)&&Number(first.heightMm)===Number(p.heightMm);
  var opts=(p&&!sameAsFirst?'<option value="">По умолчанию принтера — '+(p.widthMm||'?')+'×'+(p.heightMm||'?')+' мм</option>':'')
    +media.map(function(m){return '<option value="'+esc(m.name)+'">'+esc(m.name)+' — '+m.widthMm+'×'+m.heightMm+' мм</option>'}).join('')
    +(t&&t.widthMm&&t.heightMm&&!hit&&!(p&&Number(p.widthMm)===Number(t.widthMm)&&Number(p.heightMm)===Number(t.heightMm))?'<option value="'+WG_MEDIA_TPL+'">Как в шаблоне — '+t.widthMm+'×'+t.heightMm+' мм</option>':'');
  sel.innerHTML=opts||'<option value="">—</option>';
  sel.value=hit?hit.name:sel.options[0].value;
  wgSave();_wgFieldsUi();
}
/* Время производства и номер партии — только если такие поля есть в шаблоне. */
function _wgTplObj(){var v=$('wgTpl')&&$('wgTpl').value;return lblTemplates.find(function(x){return x.id===v})}
function _wgTplHas(b){var t=_wgTplObj();return !!(t&&(t.fields||[]).some(function(f){return f.binding===b}))}
function _wgFieldsUi(){
  var tw=$('wgTimeWrap'),pw=$('wgPartyWrap');
  if(tw)tw.hidden=!_wgTplHas('productionTime');
  if(pw){var was=!pw.hidden;pw.hidden=!_wgTplHas('partyNumber');if(!pw.hidden&&!was)wgPartyRefresh()}
}
/* Резерв номеров из «Партионного учёта»: GTIN-14 + ГГММДД + серия. */
var _wgPartySeq=0;
async function wgPartyRefresh(force){
  var pw=$('wgPartyWrap'),sel=$('wgParty'),note=$('wgPartyNote');
  if(!pw||!sel||pw.hidden)return;
  var card=_wgCard(),iso=$('wgDate').value||'';
  if(!card){sel.innerHTML='<option value="">— сначала выберите товар —</option>';note.textContent='';return}
  if(!iso){sel.innerHTML='<option value="">— укажите дату производства —</option>';note.textContent='';return}
  var g14=String(card.gtin).replace(/\D/g,'');while(g14.length<14)g14='0'+g14;
  var ymd=iso.substring(2,4)+iso.substring(5,7)+iso.substring(8,10);
  var my=++_wgPartySeq,keep=_wg.party||'';
  sel.innerHTML='<option value="">Загрузка…</option>';note.textContent='';
  try{
    var r=await(await fetch('/api/party-numbers'+(force?'?refresh=true':''))).json();
    if(my!==_wgPartySeq)return;
    if(!r.ok){sel.innerHTML='<option value="__none__">Без номера партии</option>';
      note.innerHTML='<span style="color:var(--red)">Не удалось получить резерв: '+esc(r.error||'')+'</span>';wgSave();return}
    var rows=(r.rows||[]).map(function(x){return String(x.partyNumber||'')})
      .filter(function(n){return n.substring(0,14)===g14&&n.substring(14,20)===ymd});
    var opts=rows.map(function(n){return '<option value="'+esc(n)+'">'+esc(n)+'</option>'}).join('')+'<option value="__none__">Без номера партии</option>';
    if(!rows.length){
      sel.innerHTML=opts;sel.value='__none__';
      note.innerHTML='<span style="color:var(--yellow)">На '+esc(iso.split('-').reverse().join('.'))+' нет зарезервированных номеров — зарезервируйте в «Партионном учёте».</span>';
    }else if(rows.length===1){
      sel.innerHTML=opts;sel.value=rows[0];note.textContent='Подставлен автоматически — единственный номер на эту дату.';
    }else{
      sel.innerHTML='<option value="">— выберите номер партии —</option>'+opts;
      sel.value=rows.indexOf(keep)>=0?keep:'';
      note.innerHTML=sel.value?'':'<span style="color:var(--yellow)">На эту дату в резерве '+rows.length+' номера — выберите нужный.</span>';
    }
  }catch(e){
    if(my!==_wgPartySeq)return;
    sel.innerHTML='<option value="__none__">Без номера партии</option>';
    note.innerHTML='<span style="color:var(--red)">Ошибка связи</span>';
  }
  wgSave();
}
/* Номер партии для печати: '' — без номера; null — номер не выбран. */
function _wgParty(){
  var pw=$('wgPartyWrap');if(!pw||pw.hidden)return '';
  var v=$('wgParty').value;return v==='__none__'?'':(v||null);
}
/* Время производства — часы и минуты списками, как в окне «Печать». */
function _wgTimeFill(hm){
  var h=$('wgTimeH'),m=$('wgTimeM');if(!h||!m)return;
  var opt=function(n){var o='';for(var i=0;i<n;i++){var v=String(i).padStart(2,'0');o+='<option value="'+v+'">'+v+'</option>'}return o};
  if(!h.options.length)h.innerHTML=opt(24);
  if(!m.options.length)m.innerHTML=opt(60);
  var p=String(hm||'08:00').split(':');h.value=(p[0]||'08').padStart(2,'0');m.value=(p[1]||'00').padStart(2,'0');
  if(!h.value)h.value='08';if(!m.value)m.value='00';
}
function _wgTimeVal(){var h=$('wgTimeH'),m=$('wgTimeM');return h&&m&&h.value&&m.value?h.value+':'+m.value:'08:00'}
function wgSave(){
  _wg.term=$('wgTerm').value;_wg.gtin=$('wgGtin').value;_wg.tpl=$('wgTpl').value;_wg.prn=$('wgPrn').value;
  _wg.date=$('wgDate').value;_wg.media=$('wgMedia')?$('wgMedia').value:'';_wg.auto=$('wgAuto').checked;_wg.time=_wgTimeVal();if($('wgParty')&&$('wgParty').value)_wg.party=$('wgParty').value;_wg.hold=$('wgHold')?$('wgHold').value:'1';
  _wgStore();_wgUi();_wgKeepAlive(!!_wg.auto);_wgLSum();
}
/* Шаблон · принтер · размер — одной строкой; раскрывается по клику.
   Не выбран шаблон или принтер — раскрыто сразу. */
function _wgSelTxt(id){var s=$(id);return s&&s.selectedOptions[0]&&s.value!==''?s.selectedOptions[0].textContent:''}
function _wgLSum(){
  var b=$('wgLSum'),c=$('wgLCfg');if(!b||!c)return;
  var t=_wgSelTxt('wgTpl'),p=_wgSelTxt('wgPrn'),m=$('wgMedia')&&$('wgMedia').selectedOptions[0];
  var mm=m?String(m.textContent).replace(/^.*—\s*/,''):'';
  if(!t||!p)c.hidden=false;
  b.setAttribute('aria-expanded',String(!c.hidden));
  b.classList.toggle('is-open',!c.hidden);
  b.innerHTML='<span class="wg-lsum-i"><i class="ic ic-tag"></i><b>'+esc(t||'шаблон не выбран')+'</b></span>'
    +'<span class="wg-lsum-i"><i class="ic ic-printer"></i><b>'+esc(p||'принтер не выбран')+'</b></span>'
    +(mm?'<span class="wg-lsum-i wg-lsum-m">'+esc(mm)+'</span>':'')
    +'<span class="wg-lsum-e">'+(c.hidden?'изменить':'свернуть')+'<i class="ic ic-down"></i></span>';
}
function wgLblCfg(){var c=$('wgLCfg');if(!c)return;if(!c.hidden&&(!_wgSelTxt('wgTpl')||!_wgSelTxt('wgPrn')))return;c.hidden=!c.hidden;_wgLSum()}
function _wgOpts(sel,items,val,empty){
  var el=$(sel);if(!el)return;
  el.innerHTML=(items.length?'':'<option value="">'+empty+'</option>')+items.map(function(o){
    return '<option value="'+esc(o.v)+'"'+(o.v===val?' selected':'')+'>'+esc(o.t)+'</option>'}).join('');
  if(items.length&&!items.some(function(o){return o.v===val}))el.value=items[0].v;
}
function _wgCard(){var g=$('wgGtin')&&$('wgGtin').value;return g?(cat||[]).find(function(c){return c.gtin===g}):null}
function _wgTodayIso(){var d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
async function wgPop(){
  _wgLoad();
  var role=_currentUser?_currentUser.role:'',uid=_currentUser?_currentUser.id:'';
  var q=_currentUser&&_currentUser.role!=='admin'?'?user_id='+encodeURIComponent(uid):'';
  var res=await Promise.all([
    fetch('/api/terminals'+(_currentUser&&_currentUser.role!=='admin'?'?user_id='+encodeURIComponent(uid):'')).then(function(r){return r.json()}).catch(function(){return []}),
    fetch('/api/labels'+q).then(function(r){return r.json()}).catch(function(){return []}),
    lLblPrinters().catch(function(){}),
    fetch('/api/pool/summary?userId='+encodeURIComponent(uid)+'&role='+encodeURIComponent(role)).then(function(r){return r.json()}).catch(function(){return []})
  ]);
  terms=res[0]||[];lblTemplates=res[1]||[];
  _wgPool={};(res[3]||[]).forEach(function(r){_wgPool[r.gtin]=r});
  _wgOpts('wgTerm',terms.map(function(t){return {v:t.id,t:t.name}}),_wg.term,'Нет терминалов — добавьте в Настройках');
  /* Весовые товары (variableWeight) — вес идёт в код (AI 3103). */
  var goods=(cat||[]).filter(function(c){return _catIsVar(c)&&c.gtin&&_wgPool[c.gtin]})
    .sort(function(a,b){return String(a.name).localeCompare(String(b.name),'ru')});
  _wgOpts('wgGtin',goods.map(function(c){return {v:c.gtin,t:c.name+' · '+(_wgPool[c.gtin].count||0)+' КМ'}}),_wg.gtin,'Нет весовых товаров с доступом к остатку');
  _wgOpts('wgTpl',lblTemplates.map(function(t){return {v:t.id,t:t.name}}),_wg.tpl,'Нет шаблонов');
  _wgOpts('wgPrn',(lblPrinters||[]).map(function(p){return {v:p.id,t:p.name}}),_wg.prn,'Нет принтеров');
  $('wgDate').value=_wg.date||_wgTodayIso();
  _wgTimeFill(_wg.time||'08:00');
  _wgTermDefaults();
  wgMediaAuto();
  _wgTareRender();
  wgPartyRefresh();
  $('wgAuto').checked=!!_wg.auto;if($('wgHold'))$('wgHold').value=_wg.hold||'1';_wgAutoReset();
  wgSave();wgGtinChanged(false);_wgRenderLog();_wgShow(null);
  _wgBoxInit();
  wgScanMode(_wg.scan||'prod',true);
  _wgPoll();
}
/* ── Тара: список у терминала (Настройки), выбранная вычитается из веса ── */
function _wgTerm(){return terms.find(function(x){return x.id===$('wgTerm').value})}
function _wgTareG(){
  var t=_wgTerm(),sel=(_wg.tare||{})[t&&t.id];
  var x=t&&(t.tares||[]).find(function(z){return z.name===sel});
  return x?x.grams:0;
}
function _wgApplyTare(r){
  var T=_wgTareG();
  if(!r||!r.ok||!T)return r;
  var g=(r.negative?-1:1)*r.grams-T;
  return Object.assign({},r,{grams:Math.abs(g),kg:Math.abs(g)/1000,negative:g<0,tare:T});
}
function _wgTareRender(){
  var box=$('wgTares');if(!box)return;
  var t=_wgTerm(),tares=t&&t.tares||[],sel=(_wg.tare||{})[t&&t.id]||'';
  if(!tares.length){box.innerHTML='';box.hidden=true;$('wgTareOn').hidden=true;return}
  box.hidden=false;
  var kg=function(gm){return (gm/1000).toFixed(3).replace('.',',')};
  box.innerHTML='<span class="wg-tares-l"><i class="ic ic-box"></i> Тара</span>'
    +'<button type="button" class="wg-tare'+(sel?'':' on')+'" onclick="wgTare(\'\')">Без тары</button>'
    +tares.map(function(x){return '<button type="button" class="wg-tare'+(x.name===sel?' on':'')+'" onclick="wgTare(this.dataset.n)" data-n="'+esc(x.name)+'">'
      +esc(x.name)+'<small>'+kg(x.grams)+' кг</small></button>'}).join('');
  var T=_wgTareG(),on=$('wgTareOn');on.hidden=!T;on.textContent=T?'− тара '+kg(T)+' кг':'';
}
function wgTare(name){
  var t=_wgTerm();if(!t)return;
  _wg.tare=_wg.tare||{};_wg.tare[t.id]=name||'';_wgStore();_wgTareRender();
  _wgA.holdSince=0;
  if(_wgRaw)_wgLast=_wgApplyTare(_wgRaw);_wgShow(_wgLast);
}
var _wgRaw=null;
/* Шаблон и принтер, заданные у терминала (Настройки → Терминалы), — по умолчанию. */
function _wgTermDefaults(){
  var t=terms.find(function(x){return x.id===$('wgTerm').value});if(!t)return;
  if(t.templateId&&lblTemplates.some(function(x){return x.id===t.templateId}))$('wgTpl').value=t.templateId;
  if(t.printerId&&(lblPrinters||[]).some(function(x){return x.id===t.printerId}))$('wgPrn').value=t.printerId;
}
function wgTermChanged(){_wgLast=null;_wgRaw=null;_wgAutoReset();_wgTermDefaults();wgMediaAuto();_wgTareRender();_wgShow(null);_wgWsClose();_wgPoll()}
function wgGtinChanged(party){
  wgSave();if(party!==false)wgPartyRefresh();
  var c=_wgCard(),box=$('wgProd');if(!box)return;
  if(!c){box.innerHTML='';_wgRange();return}
  var p=_wgPool[c.gtin]||{},n=p.count||0;
  box.innerHTML='<div class="wg-pchips"><span class="wg-pc wg-pc-g" title="GTIN">'+esc(c.gtin)+'</span><span class="wg-pc wg-pc-n"><i class="ic ic-stack"></i>В остатке <b>'+n+'</b> КМ</span>'
    +(c.shelfLife?'<span class="wg-pc"><i class="ic ic-clock"></i>Годен '+esc(c.shelfLife)+'</span>':'')
    +((+c.weightMin||+c.weightMax)?'<span class="wg-pc wg-pc-lim'+(_wg.nolim?' is-off':'')+'"><i class="ic ic-scale"></i><s>'+_wgKgS(+c.weightMin||0)+' – '+(+c.weightMax?_wgKgS(+c.weightMax):'∞')+' кг</s></span>'
      +'<label class="wg-nolim'+(_wg.nolim?' is-on':'')+'" title="Печатать любой вес, без проверки диапазона из карточки товара"><input type="checkbox" id="wgNoLim"'+(_wg.nolim?' checked':'')+' onchange="wgNoLimChanged(this.checked)"><span>Без ограничения веса</span></label>':'')+'</div>';
  box.classList.toggle('is-low',n<=(p.minStock||0)||n<10);
  _wgRange();
}
function wgAutoChanged(){
  /* Включили с товаром на весах — его не печатаем, ждём следующий. */
  _wgA.state=(_wgLast&&_wgLast.ok&&!_wgLast.negative&&_wgLast.grams>=_wgMinG())?'done':'ready';
  _wgA.holdSince=0;_wgA.emptySince=0;wgSave();_wgAutoUi();
}
/* Минимальный вес для печати — из настроек терминала (по умолчанию 50 г). */
function _wgMinG(){var t=_wgTerm();return t&&+t.minGrams>0?+t.minGrams:50}
/* Допустимый диапазон веса из карточки (weightMin/Max, в граммах). */
function _wgLim(){var c=_wgCard();return c&&!_wg.nolim?{min:+c.weightMin||0,max:+c.weightMax||0}:{min:0,max:0}}
/* Крыжик «Без ограничения веса»: диапазон из карточки не проверяется. */
function wgNoLimChanged(on){
  _wg.nolim=!!on;_wgStore();
  var ch=document.querySelector('#wgProd .wg-pc-lim');if(ch)ch.classList.toggle('is-off',_wg.nolim);
  var lb=document.querySelector('#wgProd .wg-nolim');if(lb)lb.classList.toggle('is-on',_wg.nolim);
  _wgA.holdSince=0;_wgRange();_wgShow(_wgLast);
}
/* Шкала под табло: допустимый вес товара (weightMin/Max карточки) и где сейчас вес. */
function _wgKgS(g){return (g/1000).toFixed(3).replace('.',',')}
function _wgRange(){
  var g=$('wgGauge');if(!g)return;var l=_wgLim();
  if(!l.min&&!l.max){g.hidden=true;return}
  g.hidden=false;
  var top=l.max?l.max*1.25:l.min*2;g._top=top;
  $('wgZone').style.left=(l.min/top*100)+'%';
  $('wgZone').style.width=((l.max||top)-l.min)/top*100+'%';
  $('wgGMin').textContent='от '+_wgKgS(l.min)+' кг';
  $('wgGMax').textContent=l.max?'до '+_wgKgS(l.max)+' кг':'без ограничения';
  _wgMark();
}
function _wgMark(){
  var g=$('wgGauge'),m=$('wgMark');if(!g||g.hidden||!m)return;
  var r=_wgLast,ok=r&&r.ok&&!r.negative;
  m.style.opacity=ok?1:0;
  if(ok)m.style.left=Math.min(100,Math.max(0,r.grams/(g._top||1)*100))+'%';
}
/* Почему по этому весу печатать нельзя ('' — можно). */
function _wgWhyNot(r){
  if(!r||!r.ok)return 'нет связи с терминалом';
  if(r.overload)return 'перегруз';
  if(r.negative)return r.tare?'вес меньше тары':'отрицательный вес';
  if(!r.stable)return 'вес не успокоился';
  if(r.grams<_wgMinG()||r.grams<=0)return 'на весах пусто';
  var l=_wgLim();
  if(l.min&&r.grams<l.min)return 'меньше допустимого для товара';
  if(l.max&&r.grams>l.max)return 'больше допустимого для товара';
  if(r.grams>999999)return 'вес больше 999,999 кг';
  return '';
}
function _wgShow(r){
  var disp=$('wgDisp');if(!disp)return;
  var t=terms.find(function(x){return x.id===$('wgTerm').value});
  $('wgKind').textContent=t&&t.gross?'БРУТТО':'НЕТТО';
  var link=$('wgLink'),st=$('wgSt');
  link.className='wg-link '+(r?(r.ok?'is-on':'is-off'):'');
  link.querySelector('span').textContent=r?(r.ok?(t?t.ip+':'+t.port:'в сети'):'нет связи'):(t?'подключение…':'нет терминала');
  if(!r||!r.ok){
    $('wgKg').textContent='—';disp.className='wg-disp is-off';
    st.className='wg-st';st.querySelector('span').textContent=r?(r.error||'терминал не отвечает'):(t?'ожидание терминала':'выберите терминал');
  }else{
    $('wgKg').textContent=(r.negative?'−':'')+Number(r.kg).toFixed(3).replace('.',',');
    var why=_wgWhyNot(r);
    disp.className='wg-disp'+(r.stable?' is-stable':' is-moving')+(why&&r.stable?' is-bad':'');
    st.className='wg-st '+(why?(r.stable?'is-bad':'is-moving'):'is-ok');
    st.querySelector('span').textContent=why?(why==='вес не успокоился'?'вес меняется…':why)
      :($('wgAuto').checked&&_wgA.state==='done'?'этикетка напечатана — снимите товар':'стабильно — можно печатать');
  }
  _wgMark();
  _wgUi();
}
function _wgUi(){
  var b=$('wgPrintBtn');if(!b)return;
  var ready=$('wgGtin').value&&$('wgTpl').value&&$('wgPrn').value;
  b.disabled=_wgBusy||!ready||!!_wgWhyNot(_wgLast);
  b.classList.toggle('is-busy',_wgBusy);
  $('wgPrintT').textContent=_wgBusy?'Печатаю…':($('wgAuto').checked?'Напечатать сейчас':'Печать этикетки');
  $('wgScale').classList.toggle('is-auto',$('wgAuto').checked);
}
/* Опрос идёт, пока открыт раздел. Окно свёрнуто — только при автопечати. */
function _wgActive(){var s=$('s-weigh');return !!(s&&s.classList.contains('active'))&&(!document.hidden||$('wgAuto').checked)}
/* Таймер опроса — в Web Worker: в свёрнутом окне браузер душит setTimeout
   страницы (до раза в минуту), а таймеры воркера идут в своём темпе. */
var _wgW=null,_wgWSeq=0;
function _wgTimerWorker(){
  if(_wgW!==null)return _wgW;
  try{
    var src='var t=null;onmessage=function(e){clearTimeout(t);if(e.data.ms>=0)t=setTimeout(function(){postMessage(e.data.id)},e.data.ms)}';
    _wgW=new Worker(URL.createObjectURL(new Blob([src],{type:'text/javascript'})));
    _wgW.onmessage=function(e){if(e.data===_wgWSeq){_wgTimer=null;_wgPoll()}};
  }catch(e){_wgW=false}
  return _wgW;
}
function _wgStopTimer(){clearTimeout(_wgTimer);_wgTimer=null;_wgWSeq++;if(_wgW)_wgW.postMessage({id:_wgWSeq,ms:-1})}
function _wgSchedule(ms){
  _wgStopTimer();
  var w=_wgTimerWorker();
  if(w){_wgTimer=-1;w.postMessage({id:_wgWSeq,ms:ms})}
  else _wgTimer=setTimeout(_wgPoll,ms);
}
/* Пока включена автопечать — держим Web Lock: вкладку с блокировкой браузер
   не «замораживает» в фоне. */
var _wgLockFree=null;
function _wgKeepAlive(on){
  if(on&&!_wgLockFree&&navigator.locks&&navigator.locks.request){
    navigator.locks.request('sglmark-weigh-auto',function(){return new Promise(function(res){_wgLockFree=res})}).catch(function(){});
  }else if(!on&&_wgLockFree){_wgLockFree();_wgLockFree=null}
}
/* Опрос весов: приоритет — WebSocket (/api/terminals/{id}/ws), запасной путь — HTTP-опрос. */
var _wgInFlight=false,_wgWs=null,_wgWsId='',_wgWsRetryAt=0;
function _wgWsClose(){
  if(_wgWs){try{_wgWs.onclose=_wgWs.onerror=_wgWs.onmessage=null;_wgWs.close()}catch(e){}_wgWs=null}
  _wgWsId='';
}
function _wgApplyData(id,r){
  if(!_wgActive()||$('wgTerm').value!==id)return;
  _wgRaw=r;r=_wgApplyTare(r);_wgLast=r;_wgShow(r);_wgAutoStep(r);
}
function _wgWsOpen(id){
  if(!window.WebSocket||!_wgActive()||!id)return false;
  if(_wgWs&&_wgWsId===id&&(_wgWs.readyState===0||_wgWs.readyState===1))return true;
  if(Date.now()<_wgWsRetryAt)return false;
  _wgWsClose();
  try{
    var p=location.protocol==='https:'?'wss':'ws';
    var ws=new WebSocket(p+'://'+location.host+'/api/terminals/'+encodeURIComponent(id)+'/ws');
    _wgWs=ws;_wgWsId=id;
    ws.onmessage=function(ev){
      _wgStopTimer();
      try{_wgApplyData(id,JSON.parse(ev.data))}catch(e){}
    };
    ws.onerror=function(){try{ws.close()}catch(e){}};
    ws.onclose=function(){
      if(_wgWs===ws){_wgWs=null;_wgWsId=''}
      _wgWsRetryAt=Date.now()+10000;
      if(_wgActive()&&$('wgTerm').value===id&&!_wgTimer)_wgSchedule(400);
    };
    return true;
  }catch(e){_wgWsRetryAt=Date.now()+10000;return false}
}
async function _wgPoll(){
  _wgStopTimer();
  if(!_wgActive()){_wgWsClose();return}
  var id=$('wgTerm').value;
  if(id&&_wgWsOpen(id))return;
  if(_wgInFlight)return;
  if(id){
    _wgInFlight=true;
    var r;try{r=await(await fetch('/api/terminals/'+id+'/weight')).json()}catch(e){r={ok:false,error:'нет связи с сервером'}}
    _wgInFlight=false;
    if(!_wgActive())return;
    _wgApplyData(id,r);
  }
  _wgSchedule(id&&_wgLast&&_wgLast.ok?($('wgAuto').checked?300:400):2000);
}
document.addEventListener('visibilitychange',function(){if(_wgActive()&&(!_wgTimer||!_wgWs))_wgPoll();else if(!_wgActive())_wgWsClose()});
/* Ушли с экрана взвешивания в другой раздел — сброс: автопечать выключается,
   опрос останавливается, табло и состояние автопечати — с нуля. */
function wgLeave(){
  if(!$('wgAuto'))return;
  _wgStopTimer();_wgWsClose();
  if($('wgAuto').checked){$('wgAuto').checked=false;_wg.auto=false;_wgStore()}
  _wgKeepAlive(false);
  _wgLast=null;_wgRaw=null;_wgAutoReset();
}
/* ── Автопечать ──
   ready — платформа была пустой (ниже «мин. веса») не меньше WG_EMPTY_MS: можно
   печатать следующую; вес стабилен и держится в пределах допуска «выдержку» —
   печать; дальше done — пока товар не снимут, вторая этикетка не выйдет.
   Между этикетками — не меньше WG_GAP_MS. Перед печатью вес перечитывается
   без кэша и сверяется с удержанным. */
var WG_EMPTY_MS=500,WG_GAP_MS=1500;
var _wgA={state:'ready',emptySince:0,holdSince:0,holdG:0,lastAt:0};
function _wgHoldMs(){return Math.round((parseFloat($('wgHold')&&$('wgHold').value)||1)*1000)}
function _wgTol(g){return Math.max(2,Math.round(g*0.002))}
function _wgAutoReset(){_wgA.state='done';_wgA.emptySince=0;_wgA.holdSince=0;_wgAutoUi()}
function _wgAutoStep(r){
  var now=Date.now(),A=_wgA;
  if(!r||!r.ok){A.holdSince=0;_wgAutoUi();return}
  if(r.grams<_wgMinG()||r.negative){
    A.holdSince=0;
    if(!A.emptySince)A.emptySince=now;
    if(A.state!=='ready'&&now-A.emptySince>=WG_EMPTY_MS)A.state='ready';
    _wgAutoUi();return;
  }
  A.emptySince=0;
  if(!$('wgAuto').checked||_wgBusy||A.state!=='ready'||_wgWhyNot(r)){A.holdSince=0;_wgAutoUi();return}
  if(!A.holdSince||Math.abs(r.grams-A.holdG)>_wgTol(A.holdG)){A.holdSince=now;A.holdG=r.grams}
  if(now-A.holdSince>=_wgHoldMs()&&now-A.lastAt>=WG_GAP_MS){A.state='printing';A.holdSince=0;wgPrint(true)}
  _wgAutoUi();
}
/* Состояние автопечати — подпись в блоке и прогресс выдержки на кнопке. */
function _wgAutoUi(){
  var box=$('wgAutoSt'),btn=$('wgPrintBtn');if(!box||!btn)return;
  var on=$('wgAuto').checked,A=_wgA,r=_wgLast,p=0,t='',cls='';
  if(!on){t='';}
  else if(_wgBusy||A.state==='printing'){t='Печатаю…';cls='is-run'}
  else if(A.state==='done'){t='Готово — снимите товар с весов';cls='is-done'}
  else if(!r||!r.ok){t='Нет веса с терминала';cls='is-bad'}
  else if(r.grams<_wgMinG()||r.negative){t='Положите товар на весы';cls='is-wait'}
  else if(_wgWhyNot(r)){var w=_wgWhyNot(r);t=w==='вес не успокоился'?'Вес успокаивается…':'Не печатаю: '+w;cls=w==='вес не успокоился'?'is-wait':'is-bad'}
  else if(A.holdSince){var left=Math.max(0,_wgHoldMs()-(Date.now()-A.holdSince));p=1-left/_wgHoldMs();
    t='Печать через '+(left/1000).toFixed(1).replace('.',',')+' с';cls='is-hold'}
  box.textContent=t;box.className='wg-auto-st '+cls;box.hidden=!on;
  btn.style.setProperty('--p',on?p:0);btn.classList.toggle('is-hold',on&&p>0);
}
/* Выбор номенклатуры сканером ШК: символы пачкой (<120 мс между ними) и Enter.
   Ловим раньше пробела/Enter печати (capture), чтобы Enter скана не печатал. */
var _wgScanBuf='',_wgScanLast=0;
document.addEventListener('keydown',function(e){
  if(!_wgActive())return;
  if(document.querySelector('.overlay.open'))return;
  var t=e.target;if(t&&t.closest&&t.closest('input:not([type=checkbox]),textarea,[contenteditable="true"]'))return;
  var now=Date.now();
  if(now-_wgScanLast>120)_wgScanBuf='';
  if(e.key==='Enter'){
    var code=_wgScanBuf;_wgScanBuf='';
    if(code.length>=8){e.preventDefault();e.stopImmediatePropagation();_wgScanResolve(code)}
    return;
  }
  if(e.key==='Tab'){if(_wgScanBuf){e.preventDefault();_wgScanBuf+=' ';_wgScanLast=now}return}
  var ch=typeof Scanner!=='undefined'?Scanner.charFor(e):(e.key&&e.key.length===1?e.key:null);
  if(!ch||(ch===' '&&!_wgScanBuf))return;   /* одиночный пробел — печать */
  _wgScanBuf+=ch;_wgScanLast=now;
  e.preventDefault();e.stopImmediatePropagation();
},true);
/* ── Валидация сканером на этом же экране ──
   Скан этикетки из списка «Напечатано»: код найден и вес в коде (AI 3103)
   совпал с напечатанным — строка «проверена». Сравнение без GS: сканер его
   часто не передаёт; ключ — 01 GTIN 21 серия. */
function _wgNorm(x){return String(x||'').replace(/[^\x21-\x7e]/g,'')}
function _wgKmKey(code){return _wgNorm(String(code||'').split('\x1d')[0])}
function _wgIsKm(raw){return /^01\d{14}21./.test(_wgNorm(raw).replace(/[()]/g,''))}
var _wgAud=null;
function _wgBeep(ok){
  try{
    _wgAud=_wgAud||new (window.AudioContext||window.webkitAudioContext)();
    var t=_wgAud.currentTime;
    (ok?[[1320,0,.09]]:[[330,0,.16],[330,.22,.16]]).forEach(function(b){
      var o=_wgAud.createOscillator(),g=_wgAud.createGain();
      o.frequency.value=b[0];o.type=ok?'sine':'square';g.gain.value=ok?.18:.12;
      o.connect(g);g.connect(_wgAud.destination);o.start(t+b[1]);o.stop(t+b[1]+b[2]);
    });
  }catch(e){_wgAud=null}
}
function _wgValMsg(kind,html){
  var el=$('wgValMsg');if(!el)return;
  el.className='wg-valmsg is-'+kind;el.innerHTML=html;el.hidden=false;
  clearTimeout(el._t);el._t=setTimeout(function(){el.hidden=true},kind==='ok'?4000:8000);
}
/* true — скан был проверкой этикетки (успешной или нет), false — не наш код. */
function _wgVerify(raw){
  var log=_wg.log||[],s=_wgNorm(Scanner&&Scanner.unescapeEntities?Scanner.unescapeEntities(raw):raw).replace(/[()]/g,'');
  var i=log.findIndex(function(x){var k=_wgKmKey(x.code);return k&&s.indexOf(k)===0});
  if(i<0){
    var g=s.substring(2,16),cur=_wgCard();
    if(log.some(function(x){return String(x.gtin).padStart(14,'0')===g})||(cur&&String(cur.gtin).padStart(14,'0')===g)){
      _wgBeep(false);_wgValMsg('err','<i class="ic ic-x-circle"></i><span><b>Код не из списка напечатанного</b> '+esc(s.substring(0,31))+'</span>');
      return true;
    }
    return false;
  }
  var x=log[i],n=log.length-i,want='3103'+String(x.grams).padStart(6,'0'),mw=/3103(\d{6})$/.exec(s);
  if(!mw||s.slice(-10)!==want){
    _wgBeep(false);x.bad=1;_wgStore();_wgRenderLog(i);
    _wgValMsg('err','<i class="ic ic-x-circle"></i><span><b>№'+n+': вес в коде не совпадает</b> — в коде '+(mw?(+mw[1]/1000).toFixed(3).replace('.',',')+' кг':'нет веса')+', напечатано '+_wgKgS(x.grams)+' кг</span>');
    return true;
  }
  if(x.ok){_wgBeep(false);_wgValMsg('warn','<i class="ic ic-redo"></i><span><b>№'+n+' уже проверена</b> — повторный скан</span>');_wgRenderLog(i);return true}
  x.ok=1;delete x.bad;_wgStore();_wgBeep(true);_wgRenderLog(i);
  var done=log.filter(function(y){return y.ok}).length;
  _wgValMsg('ok','<i class="ic ic-check"></i><span><b>№'+n+' проверена</b> · '+esc(x.name)+' · '+_wgKgS(x.grams)+' кг · проверено '+done+' из '+log.length+'</span>');
  return true;
}
/* Режим сканера: 'prod' — скан выбирает товар; 'val' — скан проверяет напечатанную этикетку. */
function wgScanMode(m,quiet){
  m=m==='val'?'val':'prod';_wg.scan=m;if(!quiet)_wgStore();
  var s=$('s-weigh');if(s)s.classList.toggle('wg-val-on',m==='val');
  [['wgModeP','prod'],['wgModeV','val']].forEach(function(x){var b=$(x[0]);if(b){b.classList.toggle('is-on',m===x[1]);b.setAttribute('aria-checked',String(m===x[1]))}});
  var el=$('wgValMsg');if(el&&!quiet)el.hidden=true;
  _wgScanHint();
}
function _wgScanHint(){
  var t=$('wgScanT');if(!t)return;
  if(_wg.scan!=='val'){t.innerHTML='Отсканируйте <b>штрихкод</b> или <b>код маркировки</b> товара — он выберется в поле «Товар».';return}
  var log=_wg.log||[];
  t.innerHTML=log.length?'Сканируйте <b>напечатанные этикетки</b> — код и вес сверятся со списком «Напечатано» (зелёная рамка ниже).'
    :'Список «Напечатано» пока пуст — сначала напечатайте этикетки, потом сканируйте их здесь.';
}
function _wgScanResolve(raw){
  if(_wg.scan==='val'){
    if(!_wgIsKm(raw)){_wgBeep(false);_wgValMsg('err','<i class="ic ic-x-circle"></i><span><b>Это не код маркировки с этикетки.</b> Чтобы выбрать товар, переключите сканер на «Выбор товара».</span>');return}
    if(!_wgVerify(raw)){_wgBeep(false);_wgValMsg('err','<i class="ic ic-x-circle"></i><span><b>Код не из списка «Напечатано»</b> '+esc(_wgNorm(raw).substring(0,31))+'</span>')}
    return;
  }
  if(_wgIsKm(raw)){
    var s=_wgNorm(raw).replace(/[()]/g,''),log=_wg.log||[];
    var i=log.findIndex(function(x){var k=_wgKmKey(x.code);return k&&s.indexOf(k)===0});
    if(i>=0){_wgBeep(false);_wgValMsg('warn','<i class="ic ic-redo"></i><span>Это напечатанная этикетка №'+(log.length-i)+'. Чтобы проверить её, включите <b>«Проверка этикеток»</b>.</span>');return}
  }
  var g=_extractGtin(raw);
  if(!g){toast('Код не распознан','e',3000,true);return}
  var norm=function(x){return String(x||'').padStart(14,'0').slice(-14)};
  g=norm(g);
  var sel=$('wgGtin'),opt=[].slice.call(sel.options).find(function(o){return o.value&&norm(o.value)===g});
  if(!opt){
    var c=(cat||[]).find(function(x){return norm(x.gtin)===g});
    toast(!c?'Товар не найден: '+g:!_catIsVar(c)?'«'+String(c.name||g).slice(0,40)+'» — не весовой товар':'«'+String(c.name||g).slice(0,40)+'» — нет кодов в остатке','e',4000,true);
    return;
  }
  if(sel.value!==opt.value){sel.value=opt.value;_wgAutoReset();wgGtinChanged()}
  if(document.activeElement&&document.activeElement.blur)document.activeElement.blur();
  var card=_wgCard();toast('Товар: '+String(card?card.name:g).slice(0,50),'s',2500,true);
}
document.addEventListener('keydown',function(e){
  if(!_wgActive()||e.repeat)return;
  if(e.code!=='Space'&&e.key!=='Enter')return;
  var t=e.target;if(t&&t.closest&&t.closest('input,select,textarea,button,[contenteditable="true"]'))return;
  if(document.querySelector('.overlay.open'))return;
  e.preventDefault();wgPrint(false);
});
function _wgRelease(rid){
  if(!rid)return;
  fetch('/api/pool/release',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({reservationId:rid,actor:_currentUser?_currentUser.login:''})}).catch(function(){});
}
/* Запись для шаблона: те же поля, что даёт «Печать» из остатка (_lblParseBatch). */
function _wgRecord(code,card,grams,prodIso){
  var rec=_lblEnrichFromCatalog({code:code,name:card.name,gtin:card.gtin});
  rec.weight=_lblFormatWeightKg(grams,'г');
  if(prodIso){
    var hm=_wgTimeVal();
    rec.productionDate=_lblFormatDateRu(prodIso);
    rec.productionTime=hm.slice(0,5)+':00';
    var days=card.shelfLife?_parseShelfLifeDays(card.shelfLife):null;
    if(days)rec.expiryDate=_lblFormatDateRu(_lblAddDaysIso(prodIso,days));
    rec.productionDateShort=_lblFormatDateShort(prodIso);
    var g13=_lblGtin13(card.gtin);
    if(g13)rec.gtinDate=g13+rec.productionDateShort;
  }
  var pn=_wgParty();if(pn)rec.partyNumber=pn;
  return rec;
}
async function wgPrint(auto){
  if(_wgBusy)return;
  var card=_wgCard(),tid=$('wgTpl').value,pid=$('wgPrn').value,termId=$('wgTerm').value;
  if(!termId||!card||!tid||!pid){if(!auto)toast('Выберите терминал, товар, шаблон и принтер','e');_wgA.state='ready';return}
  if(_wgParty()===null){toast('Выберите номер партии','e');if(auto){$('wgAuto').checked=false;wgSave()}_wgA.state='ready';return}
  _wgBusy=true;_wgUi();_wgAutoUi();
  var printed=false;
  var actor=_currentUser?_currentUser.login:'',rid=null;
  try{
    /* Вес — свежим запросом, не из табло: товар могли успеть снять. */
    var w=_wgApplyTare(await(await fetch('/api/terminals/'+termId+'/weight?fresh=true')).json());
    var why=_wgWhyNot(w);
    if(why){if(!auto)toast('Нельзя печатать: '+why,'e');return}
    /* Автопечать: вес за время выдержки не должен был уйти. */
    if(auto&&Math.abs(w.grams-_wgA.holdG)>_wgTol(_wgA.holdG))return;
    var rr=await(await fetch('/api/pool/reserve',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({gtin:card.gtin,quantity:1,userId:_currentUser?_currentUser.id:'',role:_currentUser?_currentUser.role:''})})).json();
    if(!rr.ok){toast(''+(rr.error||'Нет кодов в остатке'),'e');$('wgAuto').checked=false;wgSave();return}
    rid=rr.reservationId;
    var code=String(rr.codes[0]).replace(/[\s\u0000-\u001c\u001e\u001f]+/g,'').replace(/\u001d+$/,'')+'\u001d3103'+String(w.grams).padStart(6,'0');
    var rec=_wgRecord(code,card,w.grams,$('wgDate').value);
    var r=await(await fetch('/api/labels/'+tid+'/print?actor='+encodeURIComponent(actor),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({printerId:pid,records:[rec],copies:1,reservationId:rid,mediaName:$('wgMedia')?$('wgMedia').value:''})})).json();
    rid=null; /* бронь закрыта сервером */
    if(!r.ok){toast(''+(r.error||'Ошибка печати'),'e',6000);$('wgAuto').checked=false;wgSave();return}
    var tplO=lblTemplates.find(function(x){return x.id===tid});
    _wg.log.unshift({at:new Date().toISOString(),code:code,gtin:card.gtin,name:card.name,grams:w.grams,tare:w.tare||0,date:$('wgDate').value,party:rec.partyNumber||'',tpl:tplO?tplO.name:''});
    _wgStore();_wgRenderLog();
    var p=_wgPool[card.gtin];if(p){p.count=Math.max(0,(p.count||0)-1);wgGtinChanged(false)}
    _wgFlash();printed=true;
    wgBoxPut(code,w.grams,card.name);
  }catch(e){toast(''+(e.message||e),'e');_wgRelease(rid)}
  finally{
    _wgBusy=false;
    /* Напечатали — следующая только после того, как товар снимут. */
    if(printed){_wgA.state='done';_wgA.lastAt=Date.now()}
    else if(_wgA.state==='printing')_wgA.state='ready';
    _wgA.holdSince=0;_wgUi();_wgAutoUi();
  }
}
function _wgFlash(){var d=$('wgDisp');if(!d)return;d.classList.remove('is-printed');void d.offsetWidth;d.classList.add('is-printed')}
function _wgTime(iso){var d=new Date(iso);return isNaN(d)?'':String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')+':'+String(d.getSeconds()).padStart(2,'0')}
function _wgRenderLog(hit){
  var box=$('wgList');if(!box)return;
  var log=_wg.log||[],tot=log.reduce(function(s,x){return s+(x.grams||0)},0);
  var okN=log.filter(function(x){return x.ok}).length;
  $('wgCnt').textContent=log.length||'';
  $('wgTot').innerHTML=log.length?'<b>'+log.length+'</b> шт · <b>'+(tot/1000).toFixed(3).replace('.',',')+'</b> кг':'';
  var vb=$('wgValProg');
  if(vb){vb.hidden=!log.length;vb.className='wg-valprog'+(log.length&&okN===log.length?' is-all':okN?' is-part':'');
    vb.innerHTML='<i class="ic ic-check"></i> Проверено <b>'+okN+'</b> из <b>'+log.length+'</b>'
      +'<span class="wg-valbar"><i style="width:'+(log.length?okN/log.length*100:0)+'%"></i></span>'}
  $('wgValBtn').disabled=!log.length;
  _wgScanHint();
  $('wgKCnt').textContent=log.length;
  $('wgKSum').textContent=_wgKgS(tot);
  $('wgKAvg').textContent=log.length?_wgKgS(tot/log.length):'—';
  $('wgKLast').textContent=log.length?_wgKgS(log[0].grams)+' кг':'—';
  $('wgKLastT').textContent=log.length?_wgTime(log[0].at):'';
  if(!log.length){box.innerHTML='<div class="wg-empty"><i class="ic ic-tag"></i><span>Этикетки, напечатанные с этого экрана, появятся здесь. Отсканируйте напечатанную этикетку — код и вес сверятся со списком, затем сформируйте отчёт валидации.</span></div>';return}
  box.innerHTML=log.slice(0,300).map(function(x,i){
    return '<div class="wg-row'+(x.ok?' is-ok':x.bad?' is-bad':'')+(i===hit?' is-hit':'')+'"><span class="wg-n">'+(x.ok?'<i class="ic ic-check" title="Проверена сканером"></i>':x.bad?'<i class="ic ic-close" title="Вес в коде не совпал"></i>':'')+(log.length-i)+'</span><time>'+_wgTime(x.at)+'</time>'
      +'<span class="wg-nm" title="'+esc(x.name)+(x.tpl?' · шаблон «'+esc(x.tpl)+'»':'')+'">'+esc(x.name)+(x.tpl?'<small>'+esc(x.tpl)+'</small>':'')+'</span>'
      +'<b class="wg-w">'+(x.grams/1000).toFixed(3).replace('.',',')+' кг'+(x.tare?'<small>тара '+(x.tare/1000).toFixed(3).replace('.',',')+'</small>':'')+'</b>'
      +'<span class="wg-c tm" title="'+esc(x.code)+'">'+_gsHtml(x.code)+'</span>'
      +'<button type="button" class="btn btn-g btn-sm btn-sq wg-del" onclick="wgDelRow('+i+')" title="Удалить из списка" aria-label="Удалить из списка"><i class="ic ic-trash"></i></button></div>'}).join('')
    +(log.length>300?'<div class="wg-more">… и ещё '+(log.length-300)+'</div>':'');
  if(hit!=null&&hit<300){var r=box.children[hit];if(r&&r.scrollIntoView)r.scrollIntoView({block:'nearest'})}
}
async function wgDelRow(i){
  var log=_wg.log||[],x=log[i];if(!x)return;
  if(!await confirmDialog('Удалить из списка этикетку №'+(log.length-i)+' — '+(x.grams/1000).toFixed(3).replace('.',',')+' кг?',{okText:'Удалить',okClass:'btn-d'}))return;
  if(_wg.log[i]!==x)return;
  _wg.log.splice(i,1);_wgStore();_wgRenderLog();
}
async function wgClear(){
  if(!(_wg.log||[]).length)return;
  if(!await confirmDialog('Очистить список напечатанного? Отчёт валидации по нему уже не сформировать.',{okText:'Очистить',okClass:'btn-d'}))return;
  _wg.log=[];_wgStore();_wgRenderLog();
}
async function wgValReport(){
  var all=_wg.log||[];if(!all.length)return;
  /* Проверенные сканером — в отчёт идут только они; не проверяли ни одной — все. */
  var okN=all.filter(function(x){return x.ok}).length,log=all;
  if(okN&&okN<all.length){
    if(!await confirmDialog('Проверено сканером '+okN+' из '+all.length+'. В отчёт валидации войдут только проверенные, остальные останутся в списке.',{title:'Отчёт валидации',okText:'Сформировать по '+okN,okClass:'btn-p'}))return;
    log=all.filter(function(x){return x.ok});
  }else if(!okN&&!await confirmDialog('Этикетки не проверены сканером. Сформировать отчёт по всем '+all.length+' напечатанным?',{title:'Отчёт валидации',okText:'Сформировать',okClass:'btn-p'}))return;
  var dates=log.map(function(x){return x.date}).filter(function(v,i,a){return v&&a.indexOf(v)===i});
  if(dates.length>1){toast('В списке разные даты производства ('+dates.map(_lblFormatDateRu).join(', ')+') — отчёт формируется по одной дате','e',6000);return}
  var parties=log.map(function(x){return x.party||''}).filter(function(v,i,a){return a.indexOf(v)===i});
  if(parties.length>1){toast('В списке разные номера партии — отчёт формируется по одной партии','e',6000);return}
  var t=terms.find(function(x){return x.id===$('wgTerm').value});
  var btn=$('wgValBtn');btn.disabled=true;
  try{
    var resp=await fetch('/api/val-sessions/from-print?actor='+encodeURIComponent(_currentUser?_currentUser.login:''),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({records:log.slice().reverse().map(function(x){return {code:x.code,name:x.name,gtin:x.gtin}}),
        productionDate:dates[0]||'',partyNumber:parties[0]||'',device:'Тензо-М · '+(t?t.name:'терминал'),userId:_currentUser?_currentUser.id:''})});
    var r=resp.ok?await resp.json():{ok:false,error:await apiErrText(resp)};
    if(!r.ok){toast(''+(r.error||'Отчёт не сформирован'),'e',6000);return}
    toast('Отчёт валидации сформирован: '+(r.count||log.length)+' КМ','s',5000);
    _wg.log=log===all?[]:all.filter(function(x){return !x.ok});_wgStore();
  }catch(e){toast(''+(e.message||e),'e')}
  finally{_wgRenderLog()}
}

/* ══ Коробки (агрегация) на экране взвешивания ══
   Включено — каждая напечатанная этикетка ложится в текущую коробку; набралась
   ёмкость — коробка закрывается и печатается её этикетка на тот же принтер,
   шаблон — из настроек агрегации. Отправка в ГИС МТ — раздел «Агрегация». */
var _wgBoxQ=Promise.resolve(),_wgBoxSum=null;
async function _wgBoxInit(){
  $('wgBoxOn').checked=!!_wg.boxOn;
  $('wgBoxCap').value=_wg.boxCap||10;
  _wgBoxSum=null;
  if(_wg.boxId){
    try{var r=await(await fetch('/api/agg/boxes/'+encodeURIComponent(_wg.boxId))).json();
      if(r.ok&&r.box.status==='open')_wgBoxSum=r.summary;else{_wg.boxId='';_wgStore()}}catch(e){/* покажем без коробки */}
  }
  _wgBoxUi();
}
function wgBoxChanged(){
  _wg.boxOn=$('wgBoxOn').checked;
  _wg.boxCap=Math.max(1,parseInt($('wgBoxCap').value,10)||10);
  _wgStore();_wgBoxUi();
}
function _wgBoxUi(){
  var on=!!_wg.boxOn,b=_wgBoxSum;
  $('wgBox').classList.toggle('is-on',on);
  $('wgBoxF').hidden=!on;
  var cap=_wg.boxCap||10;
  $('wgBoxCur').hidden=!on;
  $('wgBoxCur').innerHTML=!on?'':b&&b.count?'<span>Коробка</span><b>'+b.count+' / '+cap+'</b><i class="ag-mini"><i style="width:'+Math.min(100,b.count/cap*100)+'%"></i></i><span class="ag-kitu">'+esc(b.kitu)+'</span>'
    :'<span>новая коробка откроется с первой этикетки</span>';
  $('wgBoxCloseBtn').hidden=!(on&&b&&b.count);
}
async function _wgBoxPost(url,body){
  var r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
  return r.json();
}
async function _wgBoxNew(){
  var r=await _wgBoxPost('/api/agg/boxes',{capacity:_wg.boxCap||10,terminalId:$('wgTerm').value,actor:_currentUser?_currentUser.login:''});
  if(!r.ok)throw new Error(r.error||'коробка не создана');
  _wg.boxId=r.box.id;_wgStore();_wgBoxSum=r.summary;
}
/* Закрыть текущую коробку и напечатать её этикетку. */
async function _wgBoxFinish(){
  var id=_wg.boxId;if(!id)return;
  _wg.boxId='';_wgStore();
  var r=await _wgBoxPost('/api/agg/boxes/'+encodeURIComponent(id)+'/status',{status:'closed',actor:_currentUser?_currentUser.login:''});
  if(!r.ok){toast('Коробка: '+(r.error||'не закрыт'),'e',6000);return}
  var sum=r.box;_wgBoxSum=null;_wgBoxUi();
  var pid=$('wgPrn').value;
  if(pid&&typeof agPrintLabel==='function'){
    if(await agPrintLabel(sum,'',pid))toast('Коробка '+sum.count+' шт закрыта — этикетка → принтер «'+$('wgPrn').selectedOptions[0].textContent+'»','s',3500,true);
  }else toast('Коробка '+sum.count+' шт закрыта','s',3000,true);
}
function wgBoxPut(code,grams,name){
  if(!_wg.boxOn)return;
  _wgBoxQ=_wgBoxQ.then(async function(){
    try{
      if(!_wg.boxId)await _wgBoxNew();
      var body={code:code,grams:grams,name:name,actor:_currentUser?_currentUser.login:''};
      var r=await _wgBoxPost('/api/agg/boxes/'+encodeURIComponent(_wg.boxId)+'/codes',body);
      /* коробку закрыли в разделе «Агрегация» — открываем новую */
      if(!r.ok&&/закрыт|не найден/i.test(r.error||'')){await _wgBoxNew();r=await _wgBoxPost('/api/agg/boxes/'+encodeURIComponent(_wg.boxId)+'/codes',body)}
      if(!r.ok){toast('Коробка: '+(r.error||'код не добавлен'),'e',6000);return}
      _wgBoxSum=r.box;_wgBoxUi();
      if(r.box.count>=(_wg.boxCap||10))await _wgBoxFinish();
    }catch(e){toast('Коробка: '+(e.message||e),'e',6000)}
  });
}
function wgBoxCloseNow(){_wgBoxQ=_wgBoxQ.then(_wgBoxFinish)}
