/* static/js/labels-templates.js — часть 2/6: список шаблонов, экспорт/импорт/копирование.
 * Модуль «этикетки» — шесть классических <script> без системы модулей, общая глобальная
 * область: порядок подключения в index.html не менять, имена function/var уникальны
 * по всем шести файлам (дубль молча перезапишет объявление). */
/* ══ СПИСОК ШАБЛОНОВ ══ */
async function lLblTemplates(){
  /* Оператору — только доступные ему шаблоны (operators[]); админу — все. */
  var q='';
  if(_currentUser&&_currentUser.role!=='admin')
    q='?user_id='+encodeURIComponent(_currentUser.id||'');
  try{lblTemplates=await(await fetch('/api/labels'+q)).json();rLblTemplates()}catch(e){}
}
function _lblIsAdmin(){return !!(_currentUser&&_currentUser.role==='admin')}
/* Окно доступа операторов к шаблону. */
var _lblAccessTid=null;
async function lblTplAccessOpen(tid){
  var t=lblTemplates.find(function(x){return x.id===tid});if(!t)return;
  _lblAccessTid=tid;
  $('lblAccessT').textContent='Доступ: '+(t.name||'шаблон');
  var list=$('lblAccessList');
  list.innerHTML='<span style="color:var(--text-dim);font-size:11px">Загрузка…</span>';
  $('lblAccessModal').classList.add('open');
  var users=[];
  try{users=(await(await fetch('/api/users')).json()).filter(function(u){return u.role==='operator'})}catch(e){}
  if(!users.length){
    list.innerHTML='<span style="color:var(--text-dim);font-size:11px">Операторов пока нет — создайте их в «Пользователях»</span>';return;
  }
  var ops=t.operators||[];
  list.innerHTML=users.map(function(u){return userPickRow(u,'lbl-acc-chk',ops.indexOf(u.id)>=0)}).join('');
}
function lblAccessAll(sel){
  document.querySelectorAll('.lbl-acc-chk').forEach(function(c){c.checked=sel});
}
async function lblTplAccessSave(){
  var t=lblTemplates.find(function(x){return x.id===_lblAccessTid});if(!t)return;
  var ops=Array.from(document.querySelectorAll('.lbl-acc-chk:checked')).map(function(c){return c.value});
  var actor=(_currentUser?_currentUser.login:'');
  try{
    var body={name:t.name,widthMm:t.widthMm,heightMm:t.heightMm,dpi:t.dpi,
              fields:t.fields||[],rotate180:!!t.rotate180,operators:ops};
    var r=await fetch('/api/labels/'+t.id+'?actor='+encodeURIComponent(actor),
      {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!r.ok)throw new Error('сервер ответил '+r.status);
    $('lblAccessModal').classList.remove('open');
    await lLblTemplates();
    toast(ops.length?('Доступ: '+ops.length+' операт.'):'Доступ снят у всех','s');
  }catch(e){toast(''+(e.message||e),'e')}
}
/* Схематичная SVG-миниатюра шаблона, размеры полей — грубая оценка без сервера. */
function _lblTplThumb(t){
  var W=+t.widthMm||58,H=+t.heightMm||40,out=[];
  (t.fields||[]).forEach(function(f){
    var x=+f.xMm||0,y=+f.yMm||0,w,h,k=f.type;
    if(k==='datamatrix'){w=h=(f.moduleMm||0.3)*24}
    else if(k==='qr'){w=h=(f.moduleMm||0.25)*29}
    else if(k==='barcode'){h=f.heightMm||8;w=Math.min(W-x,h*3.5)}
    else if(k==='line'){w=f.widthMm||10;h=Math.max(0.3,f.heightMm||0.3)}
    else if(k==='image'){w=f.widthMm||20;h=f.heightMm||20}
    else{var fs=f.fontMm||4,txt=String(f.text||f.binding||'Текст');
      w=f.widthMm||Math.min(W-x,Math.max(fs*2,txt.length*fs*0.5));h=f.heightMm||fs*1.25}
    if(f.rotation===90||f.rotation===270){var tt=w;w=h;h=tt}
    w=Math.max(0.6,Math.min(w,W-x));h=Math.max(0.3,Math.min(h,H-y));
    out.push('<rect class="lt-f lt-'+k+'" x="'+x.toFixed(2)+'" y="'+y.toFixed(2)+'" width="'+w.toFixed(2)+'" height="'+h.toFixed(2)+'" rx="'+(k==='text'?0.5:0.3)+'"/>');
  });
  return '<svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="xMidYMid meet" aria-hidden="true">'
    +'<defs><pattern id="ltDm" width="2" height="2" patternUnits="userSpaceOnUse"><rect width="1" height="1"/><rect x="1" y="1" width="1" height="1"/></pattern>'
    +'<pattern id="ltBc" width="1.6" height="4" patternUnits="userSpaceOnUse"><rect width=".6" height="4"/><rect x="1" width=".3" height="4"/></pattern>'
    +'<pattern id="ltTx" width="4" height="1.6" patternUnits="userSpaceOnUse"><rect width="4" height=".7" rx=".3"/></pattern></defs>'
    +'<rect class="lt-paper" x="0" y="0" width="'+W+'" height="'+H+'" rx="'+Math.min(2,W/20)+'"/>'+out.join('')+'</svg>';
}
/* Настоящее превью (POST /api/labels/{id}/preview-image) с образцами данных;
   до ответа — _lblTplThumb. Кэш в памяти, запросы по очереди. */
var _lblTplPrev={},_lblTplPrevQ=[],_lblTplPrevBusy=false;
function _lblTplSampleRecord(t){
  /* КИТУ — образец в формате кода (в DataMatrix/штрихкод «{подпись}» не кодируется) */
  var rec={code:'0104601234567890\x1d21ABCDEFGH\x1d93XXXX',gtin:'04650337950453',internalEan13:LBL_INTERNAL_EAN13_SAMPLE,productionDateShort:'270826',gtinDate:'4650337950453270826',
    kitu:'0077000000002611200000000000000001',boxCount:'10',boxWeight:'12,450'};
  /* EAN-128 кодирует только SSCC (00 + 18 цифр) — образец под него */
  if(t&&(t.fields||[]).some(function(f){return f.type==='barcode'&&f.binding==='kitu'&&f.symbology==='ean128'}))rec.kitu='00146500000000000017';
  (typeof LBL_TEXT_BINDINGS!=='undefined'?LBL_TEXT_BINDINGS:[]).forEach(function(b){
    if(b==='static'||rec[b])return;
    rec[b]='{'+((typeof LBL_BINDING_LABELS!=='undefined'&&LBL_BINDING_LABELS[b])||b)+'}';
  });
  return rec;
}
function _lblTplPrevKey(t){return t.id+'|'+t.widthMm+'x'+t.heightMm+'|'+t.dpi+'|'+JSON.stringify(t.fields||[])}
function _lblTplPrevPump(){
  if(_lblTplPrevBusy||!_lblTplPrevQ.length)return;
  var t=_lblTplPrevQ.shift(),k=_lblTplPrevKey(t);
  if(_lblTplPrev[k]){_lblTplPrevPut(t.id,_lblTplPrev[k]);_lblTplPrevPump();return}
  _lblTplPrevBusy=true;
  fetch('/api/labels/'+encodeURIComponent(t.id)+'/preview-image',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({record:_lblTplSampleRecord(t),scale:2})})
    .then(function(r){return r.json()}).then(function(r){
      if(r&&r.ok&&r.imagePng){_lblTplPrev[k]='data:image/png;base64,'+r.imagePng;_lblTplPrevPut(t.id,_lblTplPrev[k])}
    }).catch(function(){}).then(function(){_lblTplPrevBusy=false;_lblTplPrevPump()});
}
function _lblTplPrevPut(tid,src){
  var box=document.querySelector('.lt-thumb[data-tid="'+tid+'"] .lt-img');if(!box)return;
  box.innerHTML='<img src="'+src+'" alt="Превью этикетки">';box.classList.add('is-real');
}
function rLblTemplates(){
  var g=$('lblTplGrid');if(!g)return;
  if(!lblTemplates.length){g.innerHTML='<div class="empty"><div class="empty-i"><i class="ic ic-tag"></i></div><div class="empty-t">Нет шаблонов — создайте первый</div></div>';return}
  var adm=_lblIsAdmin();
  g.innerHTML=lblTemplates.map(function(t){
    var n=(t.fields||[]).length,ops=t.operators||[];
    var acc=!adm?'':(ops.length?'<span class="lt-acc"><i class="ic ic-users"></i>Операторам: <b>'+ops.length+'</b></span>'
      :'<span class="lt-acc is-warn"><i class="ic ic-lock"></i>Не выдан операторам</span>');
    return '<div class="lt-card">'
      +'<div class="lt-thumb" data-tid="'+t.id+'" onclick="lblEditorOpen(\''+t.id+'\')" title="Открыть в редакторе"><div class="lt-img">'
        +(_lblTplPrev[_lblTplPrevKey(t)]?'<img src="'+_lblTplPrev[_lblTplPrevKey(t)]+'" alt="Превью этикетки">':_lblTplThumb(t))+'</div>'
        +'<span class="lt-size">'+t.widthMm+' × '+t.heightMm+' мм</span></div>'
      +'<div class="lt-body">'
        +'<div class="lt-name" title="'+esc(t.name)+'">'+esc(t.name)+'</div>'
        +'<div class="lt-meta"><span>'+n+' '+_lblPlural(n,'поле','поля','полей')+'</span>'+acc+'</div>'
      +'</div>'
      +'<div class="tile-bar">'
        +_tileBtn('pencil','Изменить',"lblEditorOpen('"+t.id+"')",'is-main')
        +(adm?_tileBtn('users','Доступ',"lblTplAccessOpen('"+t.id+"')"):'')
        +_tileBtn('copy','Копия',"lblTplDuplicate('"+t.id+"')")
        +_tileBtn('download','Скачать',"lblTplExport('"+t.id+"')")
        +_tileBtn('trash','Удалить',"lblTplDel('"+t.id+"')",'is-del')
      +'</div>'
    +'</div>'}).join('');
  _lblTplPrevQ=lblTemplates.filter(function(t){return !_lblTplPrev[_lblTplPrevKey(t)]}).slice();
  _lblTplPrevPump();
}
/* ══ ЭКСПОРТ / ИМПОРТ / КОПИРОВАНИЕ ШАБЛОНОВ ══
 * Файл — JSON шаблонов в обёртке {kind, version, exportedAt, templates}.
 * id вырезается: импорт всегда создаёт новую запись, чтобы не затереть чужой шаблон. */
/* kind при импорте не сверяется — _lblParseImport смотрит на структуру. */
var LBL_EXPORT_KIND='sglmark.label-templates';
var LBL_EXPORT_VERSION=1;
function _lblTplClean(t){
  var c=JSON.parse(JSON.stringify(t));
  delete c.id;
  return c;
}
function _lblDownloadJson(filename,data){
  var blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
  var url=URL.createObjectURL(blob);
  var a=document.createElement('a');
  a.href=url;a.download=filename;
  document.body.appendChild(a);a.click();
  document.body.removeChild(a);
  /* revoke с задержкой: немедленный может отменить скачивание. */
  setTimeout(function(){URL.revokeObjectURL(url)},2000);
}
/* Безопасное имя файла: всё, кроме букв, цифр, «-» и «_», заменяем. */
function _lblSafeFileName(name){
  return (String(name||'shablon').trim().replace(/[^\wа-яёА-ЯЁ-]+/g,'_').replace(/^_+|_+$/g,'')||'shablon').slice(0,60);
}
function lblTplExport(id){
  var t=lblTemplates.find(function(x){return x.id===id});
  if(!t){toast('Шаблон не найден','e');return}
  _lblDownloadJson('etiketka_'+_lblSafeFileName(t.name)+'.json',
    {kind:LBL_EXPORT_KIND,version:LBL_EXPORT_VERSION,exportedAt:new Date().toISOString(),
     templates:[_lblTplClean(t)]});
}
function lblTplExportAll(){
  if(!lblTemplates.length){toast('Шаблонов пока нет','e');return}
  _lblDownloadJson('etiketki_'+new Date().toISOString().slice(0,10)+'.json',
    {kind:LBL_EXPORT_KIND,version:LBL_EXPORT_VERSION,exportedAt:new Date().toISOString(),
     templates:lblTemplates.map(_lblTplClean)});
}
/* Понимает обёртку {templates:[...]}, голый массив и одиночный шаблон. */
function _lblParseImport(data){
  var list=null;
  if(data&&Array.isArray(data.templates))list=data.templates;
  else if(Array.isArray(data))list=data;
  else if(data&&typeof data==='object'&&(data.fields||data.widthMm))list=[data];
  if(!list)return null;
  return list.filter(function(t){return t&&typeof t==='object'});
}
/* Нормализация импортируемого шаблона: имя и размеры, недостающее — умолчаниями. */
function _lblNormalizeImported(t){
  var w=_lblNum(t.widthMm),h=_lblNum(t.heightMm),d=_lblNum(t.dpi);
  return {
    name:String(t.name||'Импортированный шаблон').slice(0,120),
    widthMm:isFinite(w)&&w>0?w:58,
    heightMm:isFinite(h)&&h>0?h:40,
    dpi:isFinite(d)&&d>0?Math.round(d):203,
    fields:Array.isArray(t.fields)?t.fields:[],
    rotate180:!!t.rotate180
  };
}
/* Уникальное имя: "Ценник" -> "Ценник (2)". Импорт/копия не перезаписывают шаблоны. */
function _lblUniqueName(name){
  var taken={};
  lblTemplates.forEach(function(t){taken[String(t.name||'').trim().toLowerCase()]=true});
  var base=String(name||'Шаблон').trim()||'Шаблон';
  if(!taken[base.toLowerCase()])return base;
  for(var i=2;i<1000;i++){
    var cand=base+' ('+i+')';
    if(!taken[cand.toLowerCase()])return cand;
  }
  return base+' ('+Date.now().toString(36)+')';
}
async function _lblCreateTemplate(body){
  var actor=(_currentUser?_currentUser.login:'');
  var r=await fetch('/api/labels?actor='+encodeURIComponent(actor),
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!r.ok)throw new Error('сервер ответил '+r.status);
  return await r.json();
}
async function lblTplDuplicate(id){
  var t=lblTemplates.find(function(x){return x.id===id});
  if(!t){toast('Шаблон не найден','e');return}
  try{
    var body=_lblNormalizeImported(_lblTplClean(t));
    body.name=_lblUniqueName(String(t.name||'Шаблон')+' (копия)');
    await _lblCreateTemplate(body);
    await lLblTemplates();
    toast('Создана копия: '+body.name,'s');
  }catch(e){toast('Не удалось скопировать: '+e.message,'e')}
}
async function lblTplImportFiles(files){
  if(!files||!files.length)return;
  var added=0,skipped=0,errors=[];
  for(var i=0;i<files.length;i++){
    var file=files[i];
    try{
      var data=JSON.parse(await file.text());
      var list=_lblParseImport(data);
      if(!list||!list.length){errors.push(file.name+': не похоже на файл шаблонов');continue}
      for(var j=0;j<list.length;j++){
        var body=_lblNormalizeImported(list[j]);
        if(!body.fields.length&&!list[j].fields){skipped++;continue}
        body.name=_lblUniqueName(body.name);
        await _lblCreateTemplate(body);
        /* Учесть имя в уникальности для следующих шаблонов того же файла. */
        lblTemplates.push({id:'',name:body.name,widthMm:body.widthMm,heightMm:body.heightMm,fields:body.fields});
        added++;
      }
    }catch(e){errors.push(file.name+': '+e.message)}
  }
  await lLblTemplates();
  if(added)toast('Импортировано шаблонов: '+added+(skipped?' (пропущено: '+skipped+')':''),'s');
  if(errors.length)toast(''+errors.join('; '),'e');
  else if(!added)toast('Ничего не импортировано','e');
}
async function lblTplDel(id){
  if(!await confirmDialog('Удалить шаблон этикетки?'))return;
  var actor=(_currentUser?_currentUser.login:'');
  await fetch('/api/labels/'+id+'?actor='+encodeURIComponent(actor),{method:'DELETE'});
  await lLblTemplates();
}
function lblTplNew(){
  lblTpl={id:null,name:'Новый шаблон',widthMm:58,heightMm:40,dpi:203,fields:[]};
  lblSelField=null;lblOpenEditorUI();
  _lblRefreshPrintersForEditor();
}
function lblEditorOpen(id){
  var t=lblTemplates.find(function(x){return x.id===id});if(!t)return;
  lblTpl=JSON.parse(JSON.stringify(t));lblSelField=null;lblOpenEditorUI();
  _lblRefreshPrintersForEditor();
}
/* Размеры этикеток в редакторе берутся из принтеров — перезапрашиваем их
   при каждом входе, чтобы не показывать устаревший список. */
async function _lblRefreshPrintersForEditor(){
  await lLblPrinters();
  _lblRenderSizeSelect();
}

