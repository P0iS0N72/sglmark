/* static/js/labels-printers.js — часть 1/6: общие переменные модуля этикеток, принтеры.
 * Модуль «этикетки» — шесть классических <script> без системы модулей, общая глобальная
 * область: порядок подключения в index.html не менять, имена function/var уникальны
 * по всем шести файлам (дубль молча перезапишет объявление).
 * Шаблон: {id,name,widthMm,heightMm,dpi,fields:[{id,type,xMm,yMm,binding,text,…}]}. */

var lblPrinters=[],lblTemplates=[],lblEditing=null,ePrinter=null;
/* Редактируемый шаблон и id выбранного поля */
var lblTpl=null,lblSelField=null;
var PX_PER_MM=4;

/* ── Раздел ── */
function lblPop(){lblTab('templates')}
function lblTab(tab){
  document.querySelectorAll('.lbl-tab').forEach(function(b){b.classList.toggle('active',b.dataset.tab===tab)});
  document.querySelectorAll('.lbl-pane').forEach(function(p){p.classList.toggle('active',p.id==='lbl-'+tab)});
  if(tab==='templates')lLblTemplates();
  if(tab==='print')lblPrintPop();
}

/* ══ ПРИНТЕРЫ ══
 * Печать по IP напрямую (raw-сокет, обычно 9100), в обход спулера Windows;
 * размеры этикеток и DPI хранятся в записи принтера (драйвера нет). */
async function lLblPrinters(){
  /* Оператору — только принтеры из его профиля (user.printers[]), как у весов. */
  var url='/api/printers';
  if(_currentUser&&_currentUser.role==='operator'){
    var allowed=(_currentUser.printers||[]);
    if(!allowed.length){lblPrinters=[];rLblPrinters();return}
    url='/api/printers?allowed='+allowed.join(',');
  }
  try{lblPrinters=await(await fetch(url)).json();rLblPrinters()}catch(e){}
}
function rLblPrinters(){
  var g=$('lblPrinterGrid');if(!g)return;
  if(!lblPrinters.length){g.innerHTML='<div class="empty"><div class="empty-i"><i class="ic ic-printer"></i></div><div class="empty-t">Нет принтеров</div></div>';return}
  _dvcWatch('lblPrinterGrid','lpSum');
  g.innerHTML=lblPrinters.map(function(p){return _dvcCard({kind:'printer',icon:'printer',name:p.name,onclick:"lblPrinterModal(2,'"+p.id+"')",
    sub:'Термопринтер',ip:p.ip,port:p.port,stId:'lps-'+p.id,
    chips:[(p.widthMm||'?')+'×'+(p.heightMm||'?')+' мм',(p.dpi||'—')+' dpi',String(p.language||'tspl').toUpperCase()],
    acts:_tileBtn('link','Проверить',"lblPrinterTestConn('"+p.id+"')")+_tileBtn('printer','Тест',"lblPrinterTestPrint('"+p.id+"')")
      +_tileBtn('pencil','Изменить',"lblPrinterModal(2,'"+p.id+"')")+_tileBtn('trash','Удалить',"lblPrinterDel('"+p.id+"')",'is-del')})}).join('');
  _lblPingAll();
}
/* Параллельный тихий опрос связи с принтерами при открытии раздела. */
async function _lblPingAll(){
  /* Скрытый список не опрашиваем. */
  var grid=$('lblPrinterGrid');
  if(!grid||grid.offsetParent===null)return;
  lblPrinters.forEach(function(p){
    var d=$('lps-'+p.id);if(!d)return;
    d.className='dot dot-y';d.title='Проверка связи…';
    fetch('/api/printers/'+p.id+'/connect').then(function(r){return r.json()}).then(function(r){
      var el=$('lps-'+p.id);if(!el)return;
      el.className=r.ok?'dot dot-g':'dot dot-r';
      el.title=r.ok?('В сети — '+p.ip+':'+p.port):('Не в сети — '+(r.error||'принтер не отвечает'));
    }).catch(function(){
      var el=$('lps-'+p.id);if(!el)return;
      el.className='dot dot-r';el.title='Принтер не в сети';
    });
  });
}
function lblPrinterModal(mode,id){
  if(mode===0){$('lblPrinterModal').classList.remove('open');return}
  if(mode===1){
    ePrinter=null;$('lpmT').textContent='Добавить принтер';
    $('lpN').value='';$('lpI').value='';$('lpP').value='9100';$('lpDpi').value='203';
    $('lpLang').value='tspl';
    if($('lpCacheGfx'))$('lpCacheGfx').checked=false;
    if($('lpAutoCal'))$('lpAutoCal').checked=false;
    $('lpOffX').value='0';$('lpOffY').value='0';
    _lpOffShow('X');_lpOffShow('Y');
    _lblMedia=_lblMediaPresets();
  }else{
    var p=lblPrinters.find(function(x){return x.id===id});if(!p)return;
    ePrinter=id;$('lpmT').textContent='Редактировать принтер';
    $('lpN').value=p.name;$('lpI').value=p.ip;$('lpP').value=p.port;$('lpDpi').value=p.dpi;
    /* У старых записей поля language нет — tspl. */
    $('lpLang').value=p.language||'tspl';
    if($('lpCacheGfx'))$('lpCacheGfx').checked=!!p.cacheGraphics;
    /* По умолчанию автокалибровка выключена (у старых записей поля нет). */
    if($('lpAutoCal'))$('lpAutoCal').checked=p.autoCalibrate===true;
    $('lpOffX').value=(p.offsetXMm||0);
    $('lpOffY').value=(p.offsetYMm||0);
    _lpOffShow('X');_lpOffShow('Y');
    _lblMedia=JSON.parse(JSON.stringify(p.media||[]));
  }
  _lblRenderMediaList();
  lpTab('conn');lpSyncPicks();lpHeadUpd();
  $('lblPrinterModal').classList.add('open');
}
/* ── Окно принтера: вкладки, кнопки-выбор вместо выпадающих списков ── */
function lpTab(t){
  document.querySelectorAll('#lblPrinterModal .pm-tabs button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-t')===t)});
  $('lpPaneConn').style.display=t==='conn'?'':'none';
  $('lpPaneMedia').style.display=t==='media'?'':'none';
  $('lpPaneCal').style.display=t==='cal'?'':'none';
}
function lpPick(selId,v){
  var sel=$(selId);if(!sel)return;
  sel.value=v;
  lpSyncPicks();
}
function lpSyncPicks(){
  [['lpLang','lpLangOpts'],['lpDpi','lpDpiOpts']].forEach(function(p){
    var sel=$(p[0]),box=$(p[1]);if(!sel||!box)return;
    box.querySelectorAll('button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-v')===String(sel.value))});
  });
  _lpCalDot();
}
function lpHeadUpd(){
  var s=$('lpmS');if(!s)return;
  var n=$('lpN').value.trim(),ip=$('lpI').value.trim();
  s.textContent=(n||'Принтер этикеток')+(ip?' · '+ip:'');
}
/* Точка на вкладке «Калибровка» — задано смещение или включено ускорение ZPL. */
function _lpCalDot(){
  var d=$('lpCalDot');if(!d)return;
  var on=(+($('lpOffX')||{}).value||0)!==0||(+($('lpOffY')||{}).value||0)!==0||!!($('lpCacheGfx')&&$('lpCacheGfx').checked);
  d.style.display=on?'':'none';
}
/* Размеры этикеток редактируемого принтера; отправляются целиком при сохранении. */
var _lblMedia=[];
/* Стандартные рулоны: у нового принтера они уже в списке, у старого — кнопкой
   «Стандартные размеры» (добавятся только недостающие). */
var LBL_MEDIA_PRESETS=[
  {name:'58×74',widthMm:58,heightMm:74,marginLeftMm:1.3,marginRightMm:1.3},
  {name:'21×21',widthMm:21,heightMm:21,marginLeftMm:1,marginRightMm:1}
];
function _lblMediaPresets(){return JSON.parse(JSON.stringify(LBL_MEDIA_PRESETS))}
function lblMediaAddPresets(){
  var added=0;
  _lblMediaPresets().forEach(function(p){
    var has=_lblMedia.some(function(m){return +m.widthMm===p.widthMm&&+m.heightMm===p.heightMm});
    if(!has){_lblMedia.push(p);added++}
  });
  _lblRenderMediaList();
  toast(added?('Добавлено размеров: '+added):'Стандартные размеры уже есть в списке',added?'s':'i');
}
/* «По умолчанию» — первый в списке (его размер уходит в настройки принтера). */
function lblMediaMakeDefault(i){
  if(i<=0||!_lblMedia[i])return;
  var m=_lblMedia.splice(i,1)[0];
  _lblMedia.unshift(m);
  _lblRenderMediaList();
}
function _lblRenderMediaList(){
  var box=$('lpMediaList');if(!box)return;
  var cnt=$('lpMediaCnt');if(cnt)cnt.textContent=_lblMedia.length;
  if(!_lblMedia.length){
    box.innerHTML='<div class="pm-empty"><i class="ic ic-tag"></i><b>Размеров пока нет</b><span>Добавьте рулон, который заправлен в принтер — например 58×40 мм.</span></div>';
    return;
  }
  /* Карточка: слева схема этикетки, справа поля ввода. */
  box.innerHTML=_lblMedia.map(function(m,i){
    return '<div class="lbl-media-card pm-mcard'+(i===0?' is-def':'')+'">'
      +'<div class="pm-mvis" id="pmVis'+i+'">'+_lblMediaVis(i)+'</div>'
      +'<div class="pm-mform">'
        +'<div class="pm-mtop"><input class="inp" value="'+esc(m.name||'')+'" oninput="lblMediaSet('+i+',\'name\',this.value)" aria-label="Название размера">'
          +(i===0?'<span class="pm-ib pm-def-on" title="Размер по умолчанию" aria-label="По умолчанию"><i class="ic ic-check"></i></span>'
            :'<button type="button" class="pm-ib" onclick="lblMediaMakeDefault('+i+')" title="Сделать размером по умолчанию" aria-label="Сделать по умолчанию"><i class="ic ic-up"></i></button>')
          +'<button type="button" class="pm-ib" onclick="lblMediaDup('+i+')" title="Создать копию" aria-label="Копия"><i class="ic ic-copy"></i></button>'
          +'<button type="button" class="pm-ib is-del" onclick="lblMediaDel('+i+')" title="Удалить размер" aria-label="Удалить"><i class="ic ic-trash"></i></button></div>'
        +'<div class="pm-mnums">'
          +_lblMediaNum(i,'widthMm','Ширина',m.widthMm)
          +_lblMediaNum(i,'heightMm','Высота',m.heightMm)
          +_lblMediaNum(i,'marginLeftMm','Поле слева',m.marginLeftMm||0,0)
          +_lblMediaNum(i,'marginRightMm','Поле справа',m.marginRightMm||0,0)
        +'</div></div></div>';
  }).join('');
}
function _lblMediaVis(i){
  var m=_lblMedia[i]||{};
  var w=+m.widthMm||0,h=+m.heightMm||0,ml=+m.marginLeftMm||0,mr=+m.marginRightMm||0;
  var k=w&&h?Math.min(64/w,44/h):1,bw=Math.max(14,w*k),bh=Math.max(10,h*k);
  var pl=w?Math.min(45,ml/w*100):0,pr=w?Math.min(45,mr/w*100):0;
  return '<div class="pm-mbox" style="width:'+bw+'px;height:'+bh+'px"><span style="left:0;width:'+pl+'%"></span><span style="right:0;width:'+pr+'%"></span></div>'
    +'<div class="pm-msz">'+(w||'?')+'×'+(h||'?')+'</div>'+(i===0?'<div class="pm-mdef">по умолчанию</div>':'');
}
function _lblMediaNum(i,key,label,val,min){
  return '<label class="pm-num"><span>'+label+'</span><span class="pm-num-in"><input class="inp" type="number" step="0.1"'+(min!=null?' min="'+min+'"':'')+' value="'+(val||0)+'" oninput="lblMediaSet('+i+',\''+key+'\',_lblNum(this.value))" "><em>мм</em></span></label>';
}
function lblMediaAdd(){
  /* Новый размер — копия параметров последнего; первый — 58×40, поля 1.3 мм. */
  var last=_lblMedia[_lblMedia.length-1];
  _lblMedia.push({name:'',
    widthMm:last?last.widthMm:58, heightMm:last?last.heightMm:40,
    marginLeftMm:last?(last.marginLeftMm||0):1.3, marginRightMm:last?(last.marginRightMm||0):1.3});
  _lblRenderMediaList();
  /* Фокус — в название нового размера. */
  var cards=$('lpMediaList').querySelectorAll('.lbl-media-card');
  var last2=cards[cards.length-1];
  if(last2){var nameInput=last2.querySelector('input');if(nameInput)nameInput.focus();}
}
function lblMediaDup(i){
  var src=_lblMedia[i];if(!src)return;
  var copy=JSON.parse(JSON.stringify(src));
  copy.name=(copy.name||'')+' (копия)';
  _lblMedia.splice(i+1,0,copy);
  _lblRenderMediaList();
}
function lblMediaSet(i,key,val){
  if(!_lblMedia[i])return;
  if(typeof val==='number'&&!isFinite(val))return; /* незаконченный ввод — см. _lblNum */
  _lblMedia[i][key]=val;
  var v=$('pmVis'+i);if(v&&key!=='name')v.innerHTML=_lblMediaVis(i);
}
function lblMediaDel(i){
  var m=_lblMedia[i];
  if(m&&(m.name||m.widthMm)&&!confirm('Удалить размер «'+(m.name||'без названия')+'»?'))return;
  _lblMedia.splice(i,1);_lblRenderMediaList();
}
/* Смещение отпечатка — кнопками, шаг 0,25 мм (2 точки при 203 dpi);
   число хранится в скрытом поле. */
function _lpOffShow(axis){
  var el=$('lpOff'+axis), out=$('lpOff'+axis+'Out');
  if(!el||!out)return;
  var v=+el.value||0;
  out.textContent=(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2).replace('.',',')+' мм';
  out.classList.toggle('is-set',!!v);
  /* Наглядно: «отпечаток» внутри этикетки сдвигается (с усилением ×4). */
  var vis=$('lpOffVis');
  if(vis){var x=+($('lpOffX')||{}).value||0,y=+($('lpOffY')||{}).value||0;
    vis.style.transform='translate('+Math.max(-22,Math.min(22,x*4))+'px,'+Math.max(-16,Math.min(16,y*4))+'px)';
    vis.classList.toggle('is-moved',!!(x||y));}
  _lpCalDot();
}
function lpOffStep(axis,delta){
  var el=$('lpOff'+axis);if(!el)return;
  var v=Math.round(((+el.value||0)+delta)*100)/100;
  el.value=Math.max(-15,Math.min(15,v));
  _lpOffShow(axis);
}
function lpOffReset(){
  var x=$('lpOffX'),y=$('lpOffY');
  if(x)x.value=0;if(y)y.value=0;
  _lpOffShow('X');_lpOffShow('Y');
}
async function lblPrinterSave(){
  /* Сохраняются размеры с шириной и высотой; без названия — «58×40 мм». */
  var media=_lblMedia.filter(function(m){return m.widthMm&&m.heightMm});
  var _used={};
  media=media.map(function(m){
    var nm=(m.name||'').trim();
    if(!nm)nm=(+m.widthMm)+'×'+(+m.heightMm)+' мм';
    /* Размер при печати ищется по имени — повторы разводим числом. */
    if(_used[nm]){_used[nm]++;nm=nm+' ('+_used[nm]+')'}else{_used[nm]=1}
    return Object.assign({},m,{name:nm});
  });
  /* Первый размер списка — умолчание принтера (PrinterIn); пусто — 58×40. */
  var def=media[0];
  var body={name:$('lpN').value.trim(),ip:$('lpI').value.trim(),port:(+$('lpP').value||9100),
    widthMm:def?def.widthMm:58,heightMm:def?def.heightMm:40,dpi:(+$('lpDpi').value||203),
    language:($('lpLang')?$('lpLang').value:'tspl'),
    cacheGraphics:!!($('lpCacheGfx')&&$('lpCacheGfx').checked),
    marginLeftMm:def?(def.marginLeftMm||0):0,marginRightMm:def?(def.marginRightMm||0):0,media:media,
    autoCalibrate:!!($('lpAutoCal')&&$('lpAutoCal').checked),
    offsetXMm:(+($('lpOffX')?$('lpOffX').value:0)||0),
    offsetYMm:(+($('lpOffY')?$('lpOffY').value:0)||0)};
  if(!body.name||!body.ip){toast('Заполните название и IP','e');return}
  body.name=body.name.replace(/\s+/g,' ');
  if(!isValidIp(body.ip)){toast('Неверный IP-адрес. Пример: 192.168.0.20','e');$('lpI').focus();return}
  if(body.port<1||body.port>65535){toast('Порт должен быть от 1 до 65535','e');return}
  var actor=(_currentUser?_currentUser.login:'');
  try{
    var resp=await fetch((ePrinter?'/api/printers/'+ePrinter:'/api/printers')+'?actor='+encodeURIComponent(actor),
      {method:ePrinter?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!resp.ok){
      toast(''+(await apiErrText(resp)),'e');
      return;
    }
    lblPrinterModal(0);await lLblPrinters();toast('Сохранено','s');
  }catch(e){
    toast('Ошибка сохранения: '+e.message,'e');
  }
}
async function lblPrinterDel(id){
  if(!await confirmDialog('Удалить принтер?'))return;
  var actor=(_currentUser?_currentUser.login:'');
  await fetch('/api/printers/'+id+'?actor='+encodeURIComponent(actor),{method:'DELETE'});
  await lLblPrinters();
}
async function lblPrinterTestConn(id){
  var d=$('lps-'+id);d.className='dot dot-y';
  try{var r=await(await fetch('/api/printers/'+id+'/connect')).json();
    d.className=r.ok?'dot dot-g':'dot dot-r';
    toast(r.ok?'Подключено':''+(r.error||'Нет ответа'),r.ok?'s':'e');
  }catch(e){d.className='dot dot-r'}
}
async function lblPrinterCalibrate(id){
  if(!id){toast('Сначала сохраните принтер','e');return}
  if(!await confirmDialog('Принтер прогонит 2–3 пустые этикетки и заново определит их начало. Продолжить?',{title:'Калибровка датчика',okText:'Калибровать',okClass:'btn-p'}))return;
  var actor=(_currentUser?_currentUser.login:'');
  try{
    var r=await(await fetch('/api/printers/'+id+'/calibrate?actor='+encodeURIComponent(actor),{method:'POST'})).json();
    toast(r.ok?'Калибровка запущена — дождитесь, пока принтер остановится':''+(r.error||'Нет связи с принтером'),r.ok?'s':'e',5000);
  }catch(e){toast(''+e.message,'e')}
}
/* Калибровка датчика принтера, выбранного на экране печати. */
function lblPrintCalibrate(){
  var id=$('lblPrintPrinter')&&$('lblPrintPrinter').value;
  if(!id){toast('Выберите принтер','e');return}
  lblPrinterCalibrate(id);
}
async function lblPrinterTestPrint(id){
  if(!id){toast('Сначала сохраните принтер','e');return}
  var actor=(_currentUser?_currentUser.login:'');
  try{
    var r=await(await fetch('/api/printers/'+id+'/test-print?actor='+encodeURIComponent(actor),{method:'POST'})).json();
    toast(r.ok?'Отправлено на печать':''+(r.error||'Ошибка печати'),r.ok?'s':'e');
  }catch(e){toast(''+e.message,'e')}
}

