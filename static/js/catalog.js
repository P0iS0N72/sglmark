/* ══ CATALOG (каталог товаров + загрузка из Национального каталога) ══
 * Использует общие cat/pgs/eCat/_currentUser, $/esc/toast/confirmDialog и
 * _isTokenExpiredError/_autoReauth (из app.js). */
async function lCat(){try{cat=await(await fetch('/api/catalog')).json();rCat()}catch{}}
var _catPageState={page:1},_catLastFilterSig='';
function catGoPage(p){_catPageState.page=p;rCat()}
/* Вид товара для фильтра «Все / Весовые / Штучные / Без цены» */
var _catKind='';
function _catIsVar(c){return c.variableWeight==='true'||c.variableWeight===true}
function _catPrice(c){
  var v=_catIsVar(c);
  var n=(typeof wdNum==='function'?wdNum:function(x){return parseFloat(String(x||'').replace(',','.'))||0})(v?c.retailPricePerKg:c.retailPricePerUnit);
  return {v:n,unit:v?'₽/кг':'₽/шт'};
}
function cKindSet(btn){
  _catKind=btn.getAttribute('data-v')||'';
  document.querySelectorAll('#cKind button').forEach(function(b){b.classList.toggle('on',b===btn)});
  rCat();
}
function rCat(){
  const q=($('cSrch')?.value||'').toLowerCase().trim(),fg=$('cFlt')?.value||'';
  let base=cat;
  if(q)base=base.filter(c=>(c.gtin||'').includes(q)||(c.name||'').toLowerCase().includes(q)||(c.brand||'').toLowerCase().includes(q));
  if(fg)base=base.filter(c=>c.productGroup===fg);
  /* Счётчики на переключателе — по поиску и группе, без учёта вида */
  var nVar=base.filter(_catIsVar).length,nNoP=base.filter(c=>!_catPrice(c).v).length;
  var setN=function(id,n){var el=$(id);if(el)el.textContent=n};
  setN('cKnAll',base.length);setN('cKnVar',nVar);setN('cKnPcs',base.length-nVar);setN('cKnNoPrice',nNoP);
  let f=base;
  if(_catKind==='var')f=f.filter(_catIsVar);
  else if(_catKind==='pcs')f=f.filter(c=>!_catIsVar(c));
  else if(_catKind==='noprice')f=f.filter(c=>!_catPrice(c).v);
  f=f.slice().sort((x,y)=>String(x.name||'').localeCompare(String(y.name||''),'ru'));
  var filterSig=q+'|'+fg+'|'+_catKind;if(filterSig!==_catLastFilterSig){_catPageState.page=1;_catLastFilterSig=filterSig}
  const tb=$('catTB');if(!tb)return;
  var all=$('cSelAll');if(all)all.checked=false;cChkUpd();
  if(!f.length){
    tb.innerHTML='<div class="ct-empty"><span class="ct-empty-ic"><i class="ic ic-box"></i></span><b>'+(cat.length?'Ничего не найдено':'Каталог пуст')+'</b><span>'+(cat.length?'Измените поиск или фильтр':'Загрузите карточки из Национального каталога или добавьте товар вручную')+'</span></div>';
    var pgEl=$('catPagination');if(pgEl)pgEl.innerHTML='';return}
  var pg=_paginate(f,_catPageState);
  const numOnly=v=>{const m=String(v==null?'':v).match(/\d+(?:[.,]\d+)?/);return m?m[0]:''};
  tb.innerHTML=pg.slice.map(c=>{
    const vw=_catIsVar(c),gn=pgName(c.productGroup)||'',open=`cm(2,'${c.id}')`;
    /* Масса: штучный — нетто; переменный вес — диапазон в граммах */
    var wV,wU;
    if(vw){var ru=c.weightRangeUnit||'г',rk=_cmRUk(ru),rv=function(x){var n=numOnly(x);return n?_cmNum(+n/rk):''};
      wV=(c.weightMin||c.weightMax)?esc(rv(c.weightMin)||'0')+'–'+esc(rv(c.weightMax)||'?'):'—';wU=(c.weightMin||c.weightMax)?esc(ru):''}
    else{wV=c.weight?esc(numOnly(c.weight)):'—';wU=c.weight?esc(c.unit||'г'):''}
    var pr=_catPrice(c);
    var pV=pr.v?pr.v.toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}):'';
    /* Второстепенные сведения — спокойной строкой, а не плашками */
    var info=[
      c.brand?'<span title="Бренд"><i class="ic ic-tag"></i>'+esc(c.brand)+'</span>':'',
      c.tnved?'<span title="ТН ВЭД"><em>ТН ВЭД</em>'+esc(c.tnved)+'</span>':'',
      c.declaration?'<span class="ct-decl" title="Декларация о соответствии"><i class="ic ic-doc"></i>'+esc(c.declaration)+'</span>':''
    ].filter(Boolean).join('');
    var noP="event.stopPropagation();cm(2,\'"+c.id+"\');cmTab(\'weight\');setTimeout(function(){var f=$(\'"+(vw?'cPricePerKg':'cPricePerUnit')+"\');if(f)f.focus()},80)";
    return '<div class="ct-item'+(vw?' is-var':'')+'" style="--pgc:'+((PG_META[c.productGroup]||[])[1]||'100,116,139')+'" onclick="'+open+'" title="Открыть карточку товара">'
      +'<label class="ct-chk" onclick="event.stopPropagation()"><input type="checkbox" class="cChk" data-id="'+c.id+'" onchange="cChkUpd()" aria-label="Выбрать"></label>'
      +'<span class="cp-ic">'+pgIcon(c.productGroup,48)+'</span>'
      +'<div class="ct-main">'
        +'<div class="ct-name">'+esc(c.name||'Без названия')+'</div>'
        +(c.category?'<div class="ct-cat">'+esc(c.category)+'</div>':'')
        +'<div class="ct-top">'
          +'<span class="ct-gtin" title="GTIN"><i class="ic ic-barcode"></i>'+esc(c.gtin||'—')+'</span>'
          +(c.productGroup?pgBadge(c.productGroup,gn):'')
          +goodsTag(vw?'weight':'unit','ct-kind')
        +'</div>'
        +(info?'<div class="ct-info">'+info+'</div>':'')
      +'</div>'
      +'<div class="ct-side">'
        +'<div class="ct-spec">'
          +'<div class="ct-sp" style="--n:'+(String(wV).replace(/&[a-z]+;/g,'x').length+String(wU||'').length)+'"><span class="ct-sp-k">'+(vw?'Вес':'Масса')+'</span><b>'+wV+(wU?'<small>'+wU+'</small>':'')+'</b></div>'
          +(pr.v
            ?'<div class="ct-sp is-price" style="--n:'+(pV.length+String(pr.unit||'').length)+'"><span class="ct-sp-k">Цена</span><b>'+pV+'<small>'+pr.unit+'</small></b></div>'
            :'<button type="button" class="ct-sp is-noprice" onclick="'+noP+'" title="Цены нет — нужна для продажи и фасовки. Нажмите, чтобы указать"><span class="ct-sp-k">Цена</span><b><i class="ic ic-plus"></i>указать</b></button>')
        +'</div>'
        +'<div class="ct-acts" onclick="event.stopPropagation()">'
          +'<button type="button" class="vr-ib is-del" onclick="cDel(\''+c.id+'\')" title="Удалить карточку" aria-label="Удалить"><i class="ic ic-trash"></i></button>'
        +'</div>'
      +'</div></div>';
  }).join('');
  _renderPagination('catPagination',_catPageState,pg.totalPages,'catGoPage');
}
function cToggleAll(v){document.querySelectorAll('.cChk').forEach(c=>c.checked=v);cChkUpd()}
function cChkUpd(){const sel=document.querySelectorAll('.cChk:checked').length;const btn=$('cDelSelBtn');if(btn)btn.style.display=sel>0?'':'none';if(btn&&sel>0)btn.innerHTML=`<i class="ic ic-trash"></i> Удалить (${sel})`;document.querySelectorAll('#catTB .ct-item').forEach(function(it){var ch=it.querySelector('.cChk');it.classList.toggle('is-sel',!!(ch&&ch.checked))})}
async function cDelSel(){const ids=[...document.querySelectorAll('.cChk:checked')].map(c=>c.dataset.id);if(!ids.length)return;if(!await confirmDialog(`Удалить ${ids.length} карточек?`))return;const actor=(_currentUser?_currentUser.login:'');for(const id of ids)await fetch(`/api/catalog/${id}?actor=${encodeURIComponent(actor)}`,{method:'DELETE'});await lCat();toast(`Удалено: ${ids.length}`,'s')}
function cVarWeightChanged(){
  var isVar=$('cVarWeight').value==='true';
  $('cPricePerKgDiv').style.display=isVar?'':'none';
  $('cPricePerUnitDiv').style.display=isVar?'none':'';
  $('cWeightMinDiv').style.display=isVar?'':'none';
  $('cWeightMaxDiv').style.display=isVar?'':'none';
  $('cmWGrid').classList.toggle('is-var',isVar);
  // У переменного веса массы нетто нет (только диапазон) — прячем и чистим cW.
  $('cWDiv').style.display=isVar?'none':'';
  if(isVar)$('cW').value='';
  _cmKindSync();
  document.querySelectorAll('#cVarWeightOpts button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-v')===(isVar?'true':'false'))});
  cmHeadUpd();
}
/* ── Карточка товара: вкладки и живая шапка ── */
function cmTab(t){
  document.querySelectorAll('#catModal .cm-nav button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-t')===t)});
  document.querySelectorAll('#catModal .cm-pane').forEach(function(p){p.style.display=p.getAttribute('data-p')===t?'':'none'});
  var body=document.querySelector('#catModal .cm-body');if(body)body.scrollTop=0;
  /* На телефоне вкладки — лента: выбранная прокручивается в видимую часть */
  var on=document.querySelector('#catModal .cm-nav button.on'),nv=on&&on.parentElement;
  if(on&&nv&&nv.scrollWidth>nv.clientWidth){var l=on.offsetLeft-nv.offsetLeft-(nv.clientWidth-on.offsetWidth)/2;nv.scrollTo({left:Math.max(0,l),behavior:'smooth'})}
}
/* Единицы — как в документации True API («variableProperty»): вес (кг, г),
   объём (л, мл), длина (м, мм), количество (шт). Диапазон переменной
   характеристики хранится в согласованной единице (г, мл, мм, шт) и
   показывается в выбранной (поле «Единица»). */
var _cmRU='г';
var _CM_UNIT_BIG={'кг':1000,'л':1000,'м':1000};
var _CM_UNIT_KIND={'г':'вес','кг':'вес','мл':'объём','л':'объём','мм':'длина','м':'длина','шт':'количество'};
function _cmRUk(u){return _CM_UNIT_BIG[u]||1}
function _cmNum(v){v=+(+v).toFixed(3);return String(v)}
function _cmRangeShow(gMin,gMax,u){
  _cmRU=_CM_UNIT_KIND[u]?u:'г';$('cWRU').value=_cmRU;
  var k=_cmRUk(_cmRU);
  $('cWeightMin').value=gMin!==''&&gMin!=null&&!isNaN(+gMin)?_cmNum(+gMin/k):'';
  $('cWeightMax').value=gMax!==''&&gMax!=null&&!isNaN(+gMax)?_cmNum(+gMax/k):'';
}
function _cmRangeG(id){var v=String($(id).value||'').replace(',','.').trim();return v===''||isNaN(+v)?'':_cmNum(+v*_cmRUk(_cmRU))}
function cmRangeUnit(){
  var gMin=_cmRangeG('cWeightMin'),gMax=_cmRangeG('cWeightMax');
  _cmRangeShow(gMin,gMax,$('cWRU').value);cmHeadUpd();
}
/* Единица массы нетто: незнакомую (из старой карточки) — добавить в список */
function _cmUnitSet(u){
  var sel=$('cU');u=u||'г';
  if(!Array.from(sel.options).some(function(o){return o.value===u})){var o=document.createElement('option');o.value=u;o.text=u;sel.add(o)}
  sel.value=u;
}
function _cmKindLabel(isVar,u){
  var w={'вес':['переменным весом','фиксированным весом'],'объём':['переменным объёмом','фиксированным объёмом'],
         'длина':['переменной длиной','фиксированной длиной'],'количество':['переменным количеством','фиксированным количеством']}[_CM_UNIT_KIND[u]||'вес'];
  return 'Товар с '+w[isVar?0:1];
}
/* ── Вес / объём / длина / количество: кнопки поверх скрытых полей cU, cWRU ── */
var _CM_KIND_BASE={wt:'г',vol:'мл',len:'мм',unit:'шт'};
var _CM_KIND_UNITS={wt:['г','кг'],vol:['мл','л'],len:['мм','м'],unit:['шт']};
var _CM_U2K={'г':'wt','кг':'wt','мл':'vol','л':'vol','мм':'len','м':'len','шт':'unit'};
var _CM_KIND_IC={wt:'ic-scale',vol:'ic-drop',len:'ic-ruler',unit:'ic-hash'};
/* [фикс., перемен., подпись значения, шаг 3 фикс., шаг 3 перемен., имя в итоге] */
var _CM_KIND_TXT={
  wt:['Фиксированный вес','Переменный вес','Вес нетто','Вес одной единицы','Диапазон веса','вес'],
  vol:['Фиксированный объём','Переменный объём','Объём','Объём одной единицы','Диапазон объёма','объём'],
  len:['Фиксированная длина','Переменная длина','Длина','Длина одной единицы','Диапазон длины','длина'],
  unit:['Фиксированное количество','Переменное количество','Количество в упаковке','Количество в одной упаковке','Диапазон количества','количество']};
var _cmK=null;
function _cmIsVar(){return $('cVarWeight').value==='true'}
function _cmActiveUnit(){return _cmIsVar()?$('cWRU').value:$('cU').value}
/* Обе единицы (штучного и диапазона) — одной характеристики */
function _cmKindSync(){
  if(!_cmK)_cmK=_CM_U2K[_cmActiveUnit()]||'wt';
  if(_CM_U2K[$('cU').value]!==_cmK)_cmUnitSet(_CM_KIND_BASE[_cmK]);
  if(_CM_U2K[$('cWRU').value]!==_cmK){$('cWRU').value=_CM_KIND_BASE[_cmK];cmRangeUnit()}
  _cmWRender();
}
function cmSetKind(k){_cmK=k;_cmKindSync();cmHeadUpd()}
function cmSetUnit(u){
  if(_cmIsVar()){$('cWRU').value=u;cmRangeUnit()}else _cmUnitSet(u);
  _cmK=_CM_U2K[u]||_cmK;_cmWRender();cmHeadUpd();
}
function _cmWRender(){
  var k=_cmK||'wt',isVar=_cmIsVar(),t=_CM_KIND_TXT[k],u=_cmActiveUnit();
  document.querySelectorAll('#cmKind button').forEach(function(b){var on=b.getAttribute('data-k')===k;b.classList.toggle('on',on);b.setAttribute('aria-checked',on?'true':'false')});
  $('cmOptFixT').textContent=t[0];$('cmOptVarT').textContent=t[1];
  $('cmOptFixS').textContent='У всех единиц одинаково — указано на упаковке';
  $('cmOptVarS').textContent=k==='wt'?'У каждой единицы свой — берётся с весов':'У каждой единицы своё — укажите диапазон';
  var vi=document.querySelector('#cVarWeightOpts [data-v="true"] .cm-opt-ic i');if(vi)vi.className='ic '+_CM_KIND_IC[k];
  $('cWLbl').textContent=t[2];
  $('cmStep3T').textContent=isVar?t[4]:t[3];
  $('cWSuf').textContent=$('cU').value;
  document.querySelectorAll('.cm-ru-suf').forEach(function(e){e.textContent=$('cWRU').value});
  var us=_CM_KIND_UNITS[k],seg=$('cmUSeg');
  seg.parentNode.style.display=us.length>1?'':'none';
  seg.innerHTML=us.map(function(x){return '<button type="button" class="'+(x===u?'on':'')+'" onclick="cmSetUnit(\''+x+'\')">'+x+'</button>'}).join('');
  /* Итог — одной строкой: что попадёт в карточку */
  var sum='';
  if(isVar){
    var a=$('cWeightMin').value,b=$('cWeightMax').value;
    sum=(a||b)?'<i class="ic ic-check"></i><span>'+esc(t[4])+': <b>'+esc(a||'0')+' – '+esc(b||'…')+' '+esc(u)+'</b>'+(k==='wt'?' · вес из кода вне диапазона подсветится при проверке':'')+'</span>'
      :'<i class="ic ic-clock"></i><span>Укажите диапазон — от и до</span>';
  }else{
    var w=$('cW').value.trim();
    sum=w?'<i class="ic ic-check"></i><span>Каждая единица: <b>'+esc(w)+' '+esc(u)+'</b></span>'
      :'<i class="ic ic-clock"></i><span>Укажите '+t[5]+(k==='unit'?' в упаковке':' одной единицы')+'</span>';
  }
  var sm=$('cmWSum');sm.innerHTML=sum;sm.classList.toggle('is-ok',/ic-check/.test(sum));
}
function cmSetVar(v){$('cVarWeight').value=v;cVarWeightChanged()}
/* GTIN: 14 цифр и контрольная цифра GS1 (mod 10) */
function _gtinCheck(g){
  if(!/^\d{14}$/.test(g))return false;
  var sum=0;for(var i=0;i<13;i++)sum+=(+g[i])*(i%2===0?3:1);
  return (10-sum%10)%10===+g[13];
}
function cmInternalEan13Error(){
  var input=$('cInternalEan13'),value=input.value.trim(),status=$('cInternalEan13Chk');
  var error=!value?'':!/^[0-9]{13}$/.test(value)?'Введите ровно 13 цифр':!_gtinCheck('0'+value)?'Неверная контрольная цифра':'';
  status.className='cm-chk'+(error?' is-bad':value?' is-ok':'');
  status.textContent=error||(value?'Контрольная цифра верна':'Необязательно · для этикеток');
  input.setAttribute('aria-invalid',String(!!error));
  return error;
}
function _cmMoney(v){return (+v).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})}
function cmHeadUpd(){
  if(_cmK)_cmWRender();
  var n=$('cNm').value.trim(),g=$('cG').value.trim(),isVar=$('cVarWeight').value==='true';
  $('cmHeadName').textContent=n||'Новый товар';
  $('cmHeadGtin').textContent='GTIN '+(g||'—');
  var pg=$('cPG'),pt=$('cmHeadPg');
  if(pt){var txt=pg&&pg.selectedIndex>=0&&pg.value?pg.options[pg.selectedIndex].text:'';pt.textContent=txt;pt.style.display=txt?'':'none'}
  /* Значок шапки — товарной группы, в её цвете */
  var hi=document.querySelector('#catModal .cm-head-ic');
  if(hi){var al=pg&&pg.value||'';hi.innerHTML=al&&typeof pgIcon==='function'?pgIcon(al,52):'<i class="ic ic-box"></i>';hi.classList.toggle('is-pg',!!al)}
  /* Вид товара — как в отчётах валидации */
  var k=$('cmHeadKind');if(k){k.className='cm-tag cm-tag-kind gt-tag '+(isVar?'gt-weight':'gt-unit');k.innerHTML='<i class="ic '+(isVar?'ic-scale':'ic-box')+'"></i>'+_cmKindLabel(isVar,isVar?$('cWRU').value:$('cU').value)}
  var w=$('cmHeadW');if(w){
    var t='';
    if(isVar){var a=$('cWeightMin').value,b=$('cWeightMax').value;t=(a||b)?(a||'0')+'–'+(b||'?')+' '+$('cWRU').value:''}
    else if($('cW').value.trim())t=$('cW').value.trim()+' '+$('cU').value;
    w.textContent=t;w.style.display=t?'':'none';
  }
  /* Цена */
  var pv=parseFloat(String((isVar?$('cPricePerKg'):$('cPricePerUnit')).value||'').replace(',','.'))||0;
  var hp=$('cmHeadPrice');if(hp){hp.className='cm-tag cm-tag-p'+(pv?'':' is-none');hp.innerHTML='<i class="ic ic-coins"></i>'+(pv?_cmMoney(pv)+(isVar?' ₽/кг':' ₽/шт'):'без цены')}
  /* Проверки полей */
  var gc=$('cGChk'),gOk=_gtinCheck(g);
  if(gc){gc.className='cm-chk'+(g?(gOk?' is-ok':' is-bad'):'');gc.textContent=!g?'':gOk?'Контрольная цифра верна':(g.length<14?'Нужно 14 цифр — сейчас '+g.length:'Неверная контрольная цифра — проверьте GTIN')}
  var tn=$('cTn').value.trim(),tc=$('cTnChk');
  if(tc){tc.className='cm-chk'+(tn?(tn.length===10?' is-ok':' is-bad'):'');tc.textContent=!tn?'':tn.length===10?'10 цифр':'Нужно 10 цифр — сейчас '+tn.length}
  /* Точки у вкладок: красная — обязательное не заполнено, жёлтая — желательно */
  function dot(id,st,tip){var d=$(id);if(d){d.className='cm-dot'+(st?' is-'+st:'');d.title=tip||''}}
  dot('cmDotMain',(!n||!gOk)?'bad':'',(!n?'Нет наименования. ':'')+(!gOk?'GTIN не заполнен или неверен.':''));
  dot('cmDotWeight',pv?'':'warn',pv?'':'Нет розничной цены');
  dot('cmDotShelf',$('cShelfLife').value?'':'warn',$('cShelfLife').value?'':'Не указан срок годности');
  dot('cmDotComp',$('cComposition').value.trim()?'':'dim','');
  dot('cmDotDocs',$('cDecl').value.trim()?'':'dim','');
}
/* Срок годности: подпись для этикетки подставляется, пока её не правили вручную */
function cmShelfInput(){
  var d=$('cShelfLife').value,l=$('cShelfLifeLabel');
  if(l&&(!l.value.trim()||l._auto)&&!l._user&&d){l.value=d+' '+_plural(+d,'сутки','суток','суток');l._auto=true}
  cmHeadUpd();
}
/* Ctrl+S — сохранить, Esc — закрыть карточку */
document.addEventListener('keydown',function(e){
  var m=$('catModal');if(!m||!m.classList.contains('open'))return;
  if((e.ctrlKey||e.metaKey)&&(e.key==='s'||e.key==='S'||e.key==='ы'||e.key==='Ы')){e.preventDefault();cSave();return}
  if(e.key==='Escape'&&!document.querySelector('.overlay.open .cf-modal')){e.preventDefault();cm(0)}
});
function cm(mode,id){if(mode===0){$('catModal').classList.remove('open');return}if(mode===1){eCat=null;$('cmT').textContent='Добавить товар';['cG','cInternalEan13','cNm','cCategory','cBr','cSubBr','cArt','cTn','cW','cInn','cDecl','cDeclDate','cPricePerKg','cPricePerUnit','cShelfLife','cShelfLifeLabel','cWeightMin','cWeightMax','cComposition','cGostTu','cStorageConditions','cEnergyValue','cCalories','cAdditionalInfo','cMinStock'].forEach(x=>{if($(x))$(x).value=''});_cmUnitSet('г');_cmRangeShow('','','г');$('cInner').value='1';$('cPkgType').value='';$('cVarWeight').value='false';if($('cShelfLifeExtra'))$('cShelfLifeExtra').textContent=''}else{const c=cat.find(x=>x.id===id);if(!c)return;eCat=id;$('cmT').textContent='Редактировать';$('cG').value=c.gtin||'';$('cInternalEan13').value=c.internalEan13||'';$('cNm').value=c.name||'';$('cCategory').value=c.category||'';$('cComposition').value=c.composition||'';$('cGostTu').value=c.gostTu||'';$('cStorageConditions').value=c.storageConditions||'';$('cEnergyValue').value=c.energyValue||'';$('cCalories').value=c.calories||'';$('cAdditionalInfo').value=c.additionalInfo||'';$('cPG').value=c.productGroup||'';$('cBr').value=c.brand||'';$('cSubBr').value=c.subBrand||'';$('cArt').value=c.model||c.article||'';$('cTn').value=c.tnved||'';$('cW').value=c.weight||'';_cmUnitSet(c.unit||'г');(function(){var sel=$('cPkgType'),v=c.packageType||'';if(v&&!Array.from(sel.options).some(o=>o.value===v)){var opt=document.createElement('option');opt.value=v;opt.text=v;sel.add(opt)}sel.value=v})();$('cInner').value=c.innerUnitCount||'1';$('cInn').value=c.inn||'';$('cVarWeight').value=String(c.variableWeight||'false');_cmRangeShow(c.weightMin||'',c.weightMax||'',c.weightRangeUnit||'г');$('cDecl').value=c.declaration||c.conformityDeclaration||'';$('cDeclDate').value=c.declarationDate||'';$('cPricePerKg').value=c.retailPricePerKg||'';$('cPricePerUnit').value=c.retailPricePerUnit||'';$('cShelfLife').value=c.shelfLife||'';$('cShelfLifeLabel').value=c.shelfLifeLabel||'';$('cMinStock').value=c.minStock||'';var extraEl=$('cShelfLifeExtra');if(extraEl){var _slAttrs=c.shelfLifeAttrs||[];var _slPrimary=_slAttrs.find(function(m){return m.name.toLowerCase().indexOf('годност')>-1})||_slAttrs[0];var extras=_slAttrs.filter(function(m){return m!==_slPrimary});extraEl.textContent=extras.length?extras.map(function(m){return m.name+': '+m.value}).join('; '):''}}var _sl=$('cShelfLifeLabel');if(_sl){_sl._user=false;_sl._auto=false}_cmK=null;cVarWeightChanged();cmTab('main');cmHeadUpd();cmInternalEan13Error();$('catModal').classList.add('open')}
async function cSave(){
  const b={gtin:$('cG').value.trim(),internalEan13:$('cInternalEan13').value.trim(),name:$('cNm').value.trim(),category:$('cCategory').value.trim(),composition:$('cComposition').value.trim(),gostTu:$('cGostTu').value.trim(),storageConditions:$('cStorageConditions').value.trim(),energyValue:$('cEnergyValue').value.trim(),calories:$('cCalories').value.trim(),additionalInfo:$('cAdditionalInfo').value.trim(),productGroup:$('cPG').value,brand:$('cBr').value.trim(),subBrand:$('cSubBr').value.trim(),model:$('cArt').value.trim(),tnved:$('cTn').value.trim(),weight:$('cW').value.trim(),unit:$('cU').value,packageType:$('cPkgType').value,innerUnitCount:+$('cInner').value||1,inn:$('cInn').value.trim(),variableWeight:$('cVarWeight').value,weightMin:_cmRangeG('cWeightMin'),weightMax:_cmRangeG('cWeightMax'),weightRangeUnit:_cmRU,declaration:$('cDecl').value.trim(),declarationDate:$('cDeclDate').value,retailPricePerKg:$('cPricePerKg').value.trim(),retailPricePerUnit:$('cPricePerUnit').value.trim(),shelfLife:$('cShelfLife').value.trim(),shelfLifeLabel:$('cShelfLifeLabel').value.trim(),minStock:(+$('cMinStock').value||0),actor:(_currentUser?_currentUser.login:'')};
  if(!b.gtin){toast('Укажите GTIN','e');return}
  const eanError=cmInternalEan13Error();
  if(eanError){
    cmTab('main');
    $('cInternalEan13').focus();
    toast('Внутренний GTIN: '+eanError,'e');
    return;
  }
  try{
    const response=await fetch(eCat?`/api/catalog/${eCat}`:'/api/catalog',{
      method:eCat?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)
    });
    if(!response.ok){toast(await apiErrText(response),'e');return}
  }catch(e){toast('Не удалось сохранить товар. Проверьте соединение.','e');return}
  cm(0);
  await lCat();
  toast('Товар сохранён','s');
}
async function cDel(id){if(!await confirmDialog('Удалить карточку товара?'))return;const actor=(_currentUser?_currentUser.login:'');await fetch(`/api/catalog/${id}?actor=${encodeURIComponent(actor)}`,{method:'DELETE'});await lCat()}

/* ══ НАЦ. КАТАЛОГ ══ */
function nkLoad(){$('nkPG').innerHTML=pgs.map(g=>`<option value="${g.alias}">${esc(g.name)}</option>`).join('');$('nkStatus').innerHTML='';$('nkModal').classList.add('open')}
async function nkExec(){
  const mode='group';$('nkBtn').disabled=true;$('nkStatus').innerHTML='<span style="color:var(--yellow)">Загрузка из национального каталога...</span>';
  for(let attempt=0;attempt<2;attempt++){
    try{
      let r;
      if(mode==='group'){
        r=await(await fetch('/api/catalog/load-by-group',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({productGroup:$('nkPG').value,limit:+$('nkLim').value||100,actor:(_currentUser?_currentUser.login:'')})})).json();
      }else{
        const gtins=$('nkGtins').value.split('\n').map(s=>s.trim()).filter(s=>s.length>=8);
        if(!gtins.length){toast('Введите GTIN','e');$('nkBtn').disabled=false;return}
        r=await(await fetch('/api/catalog/load-from-nk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({gtins,actor:(_currentUser?_currentUser.login:'')})})).json();
      }
      if(r.ok){
        $('nkStatus').innerHTML=`<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Добавлено: ${r.added||0}, обновлено: ${r.updated||0}, всего: ${r.totalCards||r.total||0}</span>`;
        toast(`НК: ${r.added||0} новых, ${r.updated||0} обновлено`,'s');await lCat();break;
      }
      const err=r.error||'';
      if(_isTokenExpiredError(err)&&attempt===0){
        $('nkStatus').innerHTML='<span style="color:var(--yellow)"><i class="ic ic-clock" style="vertical-align:-3px;margin-right:4px"></i>Токен истёк, обновляю автоматически...</span>';
        const ok=await _autoReauth();
        if(ok){$('nkStatus').innerHTML='<span style="color:var(--yellow)"><i class="ic ic-clock" style="vertical-align:-3px;margin-right:4px"></i>Токен обновлён, повторная загрузка...</span>';continue}
        $('nkStatus').innerHTML='<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Не удалось обновить токен. Перейдите в «Подключение СУЗ» → «Проверить подключение»</span>';break;
      }
      $('nkStatus').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(err)}</span>`;break;
    }catch(e){$('nkStatus').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(e.message)}</span>`;break}
  }
  $('nkBtn').disabled=false;
}
