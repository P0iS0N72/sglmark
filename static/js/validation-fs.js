/* ══ ПОЛНОЭКРАННЫЙ РЕЖИМ СКАНИРОВАНИЯ ══
   Только то, что нужно у упаковочного стола: товар, крупный счётчик,
   прогресс, последний результат и история сканов. Поле сканирования —
   тот же #valInput (со всеми обработчиками сканера): на время режима он
   переносится сюда, при выходе возвращается на место. */
var _valFsHome=null;
/* Слой + Fullscreen API на ВСЮ страницу, а не на слой: иначе диалоги
   поверх него в полном экране не видны. */
function _valIsOperator(){return !(_currentUser&&_currentUser.role==='admin')}
/* Снять все цветовые сигналы: рамку/заливку, подсветку поля и результата. */
function _valSignalClear(){
  var fl=$('valFlash');
  [fl,$('valInput'),$('valResult'),$('valFs'),$('valFsLast')].forEach(function(el){
    if(el)_VAL_SIGNAL_CLS.forEach(function(c){el.classList.remove(c)});
  });
  clearTimeout(_valSigTimer);
}
/* Новый вход в валидацию — статусы прошлой сессии не показываем. */
function _valFsResetStatus(){
  _valSignalClear();
  _valFsHist=[];
  var last=$('valFsLast');if(last)last.textContent='Сканируйте код маркировки';
  var res=$('valResult');if(res)res.innerHTML='';
  var lst=$('valFsList');if(lst)lst.style.display='none';
}
/* «Назад»: администратор — к экрану с таблицей; оператор — закрывает
   сканирование целиком (с вопросом, если есть несохранённые коды). */
async function valFsBack(){
  if(!_valIsOperator()){valFsToggle(false);return}
  var ok=Object.keys(_valOk).length;
  if(ok&&!await confirmDialog('Выйти из валидации без сохранения?','Отсканировано кодов: '+ok+'. Несохранённые результаты пропадут.'))return;
  valFsToggle(false,true);
  _valCloseAfterSave();
  nav('home');
}
/* Часы в шапке полноэкранного режима: часы:минуты и день недели с датой.
   Текст меняется только при смене минуты — без лишних перерисовок. */
var _vfsClockTimer=null;
function _vfsClockTick(){
  var t=$('vfsClockT');if(!t)return;
  var n=new Date(),hh=String(n.getHours()).padStart(2,'0'),mm=String(n.getMinutes()).padStart(2,'0');
  /* Стрелки иконки-циферблата показывают текущее время. */
  var hH=$('vfsHandH'),hM=$('vfsHandM'),mi=n.getMinutes();
  if(hH)hH.setAttribute('transform','rotate('+((n.getHours()%12)*30+mi*0.5).toFixed(1)+' 20 20)');
  if(hM)hM.setAttribute('transform','rotate('+(mi*6+n.getSeconds()*0.1).toFixed(1)+' 20 20)');
  if(t.getAttribute('data-hm')===hh+mm)return;
  t.setAttribute('data-hm',hh+mm);
  t.innerHTML=hh+'<i class="vfs-colon">:</i>'+mm;
  function set(id,v){var el=$(id);if(el)el.textContent=v}
  try{
    set('vfsClockW',n.toLocaleDateString('ru-RU',{weekday:'long'}));
    set('vfsClockD',n.toLocaleDateString('ru-RU',{day:'numeric',month:'long'}));
  }catch(e){}
}
function _vfsClock(on){
  clearInterval(_vfsClockTimer);_vfsClockTimer=null;
  if(on){_vfsClockTick();_vfsClockTimer=setInterval(_vfsClockTick,1000)}
}
function valFsToggle(on,force){
  var fs=$('valFs'),inp=$('valInput'),slot=$('valFsSlot');
  if(!fs||!inp||!slot)return;
  /* Оператор из полноэкранного варианта сам не выходит (Esc/свернуть) —
     только через «Назад» или сохранение отчёта. */
  if(!on&&!force&&_valIsOperator()&&fs.style.display!=='none')return;
  if(on){
    if(fs.style.display!=='none'){_valFsUpdate();return}
    _valFsHome=document.createComment('valInput-home');
    inp.parentNode.insertBefore(_valFsHome,inp);
    slot.appendChild(inp);
    fs.style.display='flex';
    document.body.classList.add('val-fs-open');
    _vfsClock(true);
    try{
      var de=document.documentElement;
      if(!document.fullscreenElement&&de.requestFullscreen)de.requestFullscreen().catch(function(){});
    }catch(e){}
    _valFsUpdate();
    /* повторный расчёт круга, когда раскладка устоится (шрифты, полный экран) */
    requestAnimationFrame(function(){_vfsFit()});setTimeout(_vfsFit,350);
    setTimeout(function(){inp.focus()},50);
  }else{
    if(fs.style.display==='none')return;
    if(_valFsHome&&_valFsHome.parentNode){_valFsHome.parentNode.insertBefore(inp,_valFsHome);_valFsHome.remove()}
    _valFsHome=null;
    fs.style.display='none';
    document.body.classList.remove('val-fs-open');
    _vfsClock(false);
    _valSignalClear();
    var lst=$('valFsList');if(lst)lst.style.display='none';
    /* У оператора весь интерфейс работает в полном экране (см. op-home.js) —
       выход из режима сканирования не должен выкидывать из него. */
    try{if(document.fullscreenElement&&!document.documentElement.classList.contains('op-kiosk'))document.exitFullscreen().catch(function(){})}catch(e){}
  }
}
/* Браузер вышел из полного экрана сам (Esc/F11) — сворачиваем и слой. */
document.addEventListener('fullscreenchange',function(){
  if(!document.fullscreenElement&&$('valFs')&&$('valFs').style.display!=='none')valFsToggle(false);   /* оператору не сработает — см. valFsToggle */
});
/* Сканирование без фокуса в поле: первое нажатие вне полей ввода переводит
   фокус в поле сканирования и вставляет символ (подмена раскладки —
   Scanner.charFor); дальше код идёт прямо в поле, второй обработки нет. */
function _valScanActive(){
  var fs=$('valFs');
  if(fs&&fs.style.display!=='none')return true;
  var sec=$('s-validation'),card=$('valCard');
  return !!(sec&&sec.classList.contains('active')&&card&&card.style.display!=='none');
}
document.addEventListener('keydown',function(e){
  if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey)return;
  if(!_valScanActive())return;
  if(document.querySelector('.overlay.open'))return;          /* открыто окно — не мешаем */
  var t=e.target,tag=(t&&t.tagName)||'';
  if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT'||(t&&t.isContentEditable))return;
  var inp=$('valInput');if(!inp)return;
  var ch=(typeof Scanner!=='undefined'&&Scanner.charFor)?Scanner.charFor(e):((e.key&&e.key.length===1)?e.key:null);
  if(!ch)return;
  e.preventDefault();
  inp.focus();
  try{inp.selectionStart=inp.selectionEnd=(inp.value||'').length}catch(err){}
  var ok=false;
  try{ok=document.execCommand('insertText',false,ch)}catch(err){ok=false}
  if(!ok){inp.value=(inp.value||'')+ch;inp.dispatchEvent(new Event('input',{bubbles:true}))}
});
/* Список провалидированных КМ — поверх полноэкранного режима. */
function valFsListToggle(){
  var lst=$('valFsList');if(!lst)return;
  if(lst.style.display!=='none'){lst.style.display='none';$('valInput').focus();return}
  lst.style.display='flex';
  _valFsListRender();
}
function _valFsListRender(){
  var body=$('valFsListBody');if(!body)return;
  var q=(($('valFsListQ')&&$('valFsListQ').value)||'').trim().toLowerCase();
  var rows=[];
  for(var i=0;i<_valReport.length;i++){
    if(!_valOk[i])continue;
    var r=_valReport[i],code=String(_valOk[i]===true?r.code:(_valOk[i]||r.code||''));
    if(q&&code.toLowerCase().indexOf(q)<0)continue;
    /* Невидимый разделитель GS показываем явной меткой. */
    var codeHtml=esc(code).replace(/[\x1d]/g,'<span class="gs-mark">GS</span>');
    rows.push('<tr><td class="tc">'+(i+1)+'</td><td class="tm" style="word-break:break-all">'+codeHtml+'</td>'
      +'<td class="tr tm">'+(_valUnitMode?'1 шт':((+(r.weight||0))/1000).toFixed(3)+' кг')+'</td></tr>');
  }
  $('valFsListCnt').textContent=Object.keys(_valOk).length;
  body.innerHTML=rows.join('')||'<tr><td colspan="3" style="text-align:center;color:var(--text-dim);padding:16px">'+(q?'Ничего не найдено':'Пока нет провалидированных кодов')+'</td></tr>';
}
var _vfsFitKey='';
function _valFsUpdate(){
  var fs=$('valFs');if(!fs||fs.style.display==='none')return;
  var total=_valReport.length,ok=Object.keys(_valOk).length;
  var fromDl=!(_valMode==='standalone'||_valMode==='unit');
  var wgtG=_valMassG();
  var nm=(_valReport.find(function(r){return r.name})||{}).name||_valDlName||'—';
  $('valFsName').textContent=nm;
  /* Из выгрузки с весов — только штуки, как в обычном экране: «N из M шт».
     Без выгрузки весовой товар — крупно килограммы, штуки мелко под ними;
     штучный — штуки. */
  /* Крупно — штуки, ниже мельче — вес (если весовой). */
  $('valFsOk').textContent=ok;
  /* Кольцо вокруг счётчика: из выгрузки — доля проверенных от строк
     выгрузки; без выгрузки (цели нет) — полное кольцо, «живое» на каждый скан. */
  $('valFsOf').textContent=(fromDl&&total)?('из '+total+' шт'):'шт';
  var ring=$('vfsRing');if(ring){var C=2*Math.PI*96,fr=(fromDl&&total)?Math.min(1,ok/total):(ok?1:0);ring.style.strokeDasharray=C.toFixed(1);ring.style.strokeDashoffset=(C*(1-fr)).toFixed(1)}
  if($('vfsOkN'))$('vfsOkN').textContent=ok;
  $('valFsWgt').textContent=(!_valUnitMode&&wgtG>0)?((wgtG/1000).toFixed(3)+' кг'):'';
  /* Полная подгонка (много замеров) — только когда меняется то, от чего
     зависит раскладка; на обычный скан — лишь строка статуса и цифры. */
  var fk=[window.innerWidth,window.innerHeight,nm,String(ok).length,$('valFsOf').textContent,$('valFsWgt').textContent?1:0].join('|');
  if(fk!==_vfsFitKey){_vfsFitKey=fk;_vfsFit()}
  else{var _nr=window.innerWidth<=900;if(!_vfsFitText($('valFsLast'),_nr?17:21,14,2))_vfsFitText($('valFsLast'),15,12,3);
    var _c=$('valFsOk');if(_c)_vfsCenterDigits(_c,$('valFsOf')&&$('valFsOf').textContent?-($('vfsRingBox')?$('vfsRingBox').offsetWidth:0)*0.07:0)}
  /* Тип товара — в подписи над названием, размеры экрана не меняются. */
  var _fr=_valReport.find(function(r){return r.gtin})||{};
  var _ft=_fr.goodsType||_goodsTypeOf(_fr.gtin)||(_valUnitMode?'unit':'');
  if($('valFsLabel'))$('valFsLabel').textContent='Валидация · '+(_ft==='unit'?'товар с фиксированным весом':_ft==='weight'?'товар с переменным весом':'сканирование');
  $('valFsUnit').textContent='';
  $('valFsFail').textContent=_valFails.length;
  if($('valFsListBtnCnt'))$('valFsListBtnCnt').textContent=ok;
  var lst=$('valFsList');if(lst&&lst.style.display!=='none')_valFsListRender();
  $('valFsDup').textContent=_valDups;
  var h=$('valFsHist');
  if(h)h.innerHTML=_valFsHist.map(function(x){
    var t=_VAL_SIGNAL_TXT[x.kind]||['',''];
    return '<div class="val-fs-h val-sig-'+x.kind+'"><span class="val-fs-h-ic">'+t[0]+'</span>'
      +'<span class="val-fs-h-b"><b>'+t[1].charAt(0)+t[1].slice(1).toLowerCase()+'</b><span class="val-fs-h-t">'+_gsHtml(x.text.replace(/^[✅❌⚠️\s]+/,''))+'</span></span><span class="val-fs-h-tm">'+x.time+'</span></div>';
  }).join('')||'<div class="vfs-hist-empty"><i class="ic ic-qr"></i><span>Здесь появятся результаты сканов</span></div>';
}
document.addEventListener('keydown',function(e){
  /* Esc — выйти из полного экрана (если поверх не открыто другое окно). */
  if(e.key!=='Escape'||!$('valFs')||$('valFs').style.display==='none'||document.querySelector('.overlay.open'))return;
  var lst=$('valFsList');
  if(lst&&lst.style.display!=='none'){lst.style.display='none';return}   /* сначала закрываем список КМ */
  valFsToggle(false);
},true);   /* перехват на фазе захвата: поле сканирования гасит всплытие своих нажатий */
