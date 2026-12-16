/* ══ АГРЕГАЦИЯ: коробки (КИТУ) ══
   Сборка коробок, этикетка коробки, документ «Формирование упаковки»
   (AGGREGATION_DOCUMENT) и «Расформирование» в ГИС МТ — app/routers/aggregation.py.
   Коробки собирают и здесь (сканером), и на экране «Взвешивание» (weigh.js). */
var _ag={boxes:[],flt:'',sel:{},settings:null,inn:'',box:null,tpls:[],prns:[]};
var AG_ST={
  open:['Собирается','warn','ic-layers'],closed:['Собран','acc','ic-check'],sent:['Отправлен в ГИС МТ','wait','ic-clock'],
  done:['Сформирован в ГИС МТ','ok','ic-check'],error:['Ошибка ГИС МТ','bad','ic-close'],
  unpacking:['Расформировывается','wait','ic-clock'],unpacked:['Расформирован','dim','ic-undo'],
  reagg:['Состав меняется в ГИС МТ','wait','ic-clock']
};
var AG_FLT=[['','Все коробки','ic-layers','all'],['open','Собираются','ic-box','warn'],['closed','Готовы к отправке','ic-check','acc'],
  ['sent','В обработке ГИС МТ','ic-clock','wait'],['done','Сформированы','ic-km-check','ok'],['error','Ошибки','ic-x-circle','bad']];
var AG_PREF_KEY='sglmark.agg.print';

function _agKg(g){return ((+g||0)/1000).toFixed(3).replace('.',',')}
function _agActor(){return _currentUser?_currentUser.login:''}
function _agDt(s){s=String(s||'');return s?s.substring(8,10)+'.'+s.substring(5,7)+' '+s.substring(11,16):''}
async function _agJson(url,opt){
  try{var r=await fetch(url,opt);return await r.json()}catch(e){return {ok:false,error:'Нет связи с сервером'}}
}
function _agPost(url,body){return _agJson(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})})}

async function agPop(){
  var s=await _agJson('/api/agg/settings');
  if(s.ok){_ag.settings=s.settings;_ag.inn=s.inn}
  _agPrnBar();
  await agLoad();
  /* отправленные — сразу узнать статус */
  if(_ag.boxes.some(function(b){return b.status==='sent'||b.status==='unpacking'||b.status==='reagg'}))agRefresh(false);
}
async function agLoad(){
  var r=await _agJson('/api/agg/boxes?limit=1000');
  _ag.boxes=r.ok?r.boxes:[];
  agRender();
}

function _agMatch(b,q){
  if(!q)return true;
  q=q.toLowerCase();
  return String(b.kitu).toLowerCase().indexOf(q)>=0||(b.names||[]).join(' ').toLowerCase().indexOf(q)>=0
    ||(b.gtins||[]).join(' ').indexOf(q)>=0;
}
function agRender(){
  var list=$('agList');if(!list)return;
  var cnt={'':_ag.boxes.length};
  _ag.boxes.forEach(function(b){var k=(b.status==='unpacking'||b.status==='reagg')?'sent':b.status;cnt[k]=(cnt[k]||0)+1});
  $('agKpis').innerHTML=AG_FLT.map(function(f){
    var n=cnt[f[0]]||0;
    return '<button type="button" class="ag-kpi is-'+f[3]+(_ag.flt===f[0]?' on':'')+(n?'':' is-zero')+'" onclick="_ag.flt=\''+f[0]+'\';agRender()">'
      +'<span class="ag-kpi-ic"><i class="ic '+f[2]+'"></i></span><span class="ag-kpi-t"><b>'+n+'</b><span>'+f[1]+'</span></span></button>';
  }).join('');
  var q=($('agQ')&&$('agQ').value||'').trim();
  var rows=_ag.boxes.filter(function(b){
    var st=(b.status==='unpacking'||b.status==='reagg')?'sent':b.status;
    return (!_ag.flt||st===_ag.flt)&&_agMatch(b,q);
  });
  $('agCnt').textContent=rows.length||'';
  /* выбор — только среди видимых */
  var vis={};rows.forEach(function(b){vis[b.id]=1});
  Object.keys(_ag.sel).forEach(function(id){if(!vis[id])delete _ag.sel[id]});
  if(!rows.length){
    list.innerHTML=_ag.boxes.length
      ?'<div class="ag-none"><i class="ic ic-search"></i><b>Нет коробок под этот фильтр</b><button type="button" class="btn btn-g btn-sm" onclick="_ag.flt=\'\';$(\'agQ\').value=\'\';agRender()">Показать все</button></div>'
      :'<div class="ag-none"><span class="ag-none-ic"><i class="ic ic-layers"></i></span><b>Коробок пока нет</b>'
        +'<span>Соберите первую: отсканируйте коды пачек в новую коробку или включите «Коробки» на экране «Взвешивание».</span>'
        +'<button type="button" class="btn btn-p btn-sm" onclick="agNew()"><i class="ic ic-plus"></i> Новая коробка</button></div>';
    agBulkUpd();return;
  }
  list.innerHTML=rows.map(function(b){
    var st=AG_ST[b.status]||[b.status,'dim','ic-doc'];
    var cap=+b.capacity||0,pct=cap?Math.min(100,Math.round(b.count/cap*100)):(b.count?100:0);
    var errs=(b.errors||[]).length?'<div class="ag-row-err"><i class="ic ic-x-circle"></i><span>'+esc(b.errors.slice(0,3).join(' · '))+'</span></div>':'';
    var name=b.names&&b.names.length?esc(b.names.join(', ')):'<span class="ag-dim">пустая коробка</span>';
    var tags=(b.gtins&&b.gtins.length>1?'<span class="ag-tag">'+b.gtins.length+' товара</span>':'')
      +(b.pendingAdd||b.pendingRemove?'<span class="ag-tag is-acc">изменения '+(b.pendingAdd?'+'+b.pendingAdd:'')+(b.pendingAdd&&b.pendingRemove?' ':'')+(b.pendingRemove?'−'+b.pendingRemove:'')+'</span>':'')
      +(b.fromKitu?'<span class="ag-tag" title="Пересобрана из коробки '+esc(b.fromKitu)+'">пересобрана</span>':'');
    return '<div class="ag-row is-'+st[1]+(_ag.sel[b.id]?' is-sel':'')+'" onclick="agBoxOpen(\''+b.id+'\')">'
      +'<label class="ag-chk" onclick="event.stopPropagation()"><input type="checkbox"'+(_ag.sel[b.id]?' checked':'')+' onchange="agSel(\''+b.id+'\',this.checked)"></label>'
      +'<div class="ag-ring" style="--p:'+pct+'" title="'+b.count+(cap?' из '+cap:'')+' шт"><span><b>'+b.count+'</b>'+(cap?'<small>/'+cap+'</small>':'')+'</span></div>'
      +'<div class="ag-row-m">'
        +'<div class="ag-row-t"><span class="ag-row-name">'+name+'</span>'+tags+'</div>'
        +'<div class="ag-row-s"><span class="ag-st is-'+st[1]+'"><i class="ic '+st[2]+'"></i>'+st[0]+'</span>'
          +'<span class="ag-kitu-s" title="КИТУ">'+esc(b.kitu)+'</span>'
          +'<span class="ag-dim">'+esc(_agDt(b.createdAt))+(b.createdBy?' · '+esc(b.createdBy):'')+'</span></div>'+errs
      +'</div>'
      +'<div class="ag-row-w"><b>'+_agKg(b.grams)+'</b><span>кг</span></div>'
      +'<div class="ag-row-a" onclick="event.stopPropagation()">'
        +'<button type="button" class="btn btn-g btn-sm btn-sq" title="Печать этикетки коробки" onclick="agPrintIds([\''+b.id+'\'])"><i class="ic ic-printer"></i></button>'
        +'<button type="button" class="btn btn-g btn-sm btn-sq ag-del" title="Удалить коробку" onclick="agDeleteIds([\''+b.id+'\'])"><i class="ic ic-trash"></i></button>'
      +'</div></div>';
  }).join('');
  agBulkUpd();
}
function agSel(id,on){if(on)_ag.sel[id]=1;else delete _ag.sel[id];agBulkUpd()}
function agSelAll(on){
  _ag.sel={};
  if(on){var q=($('agQ')&&$('agQ').value||'').trim();
    _ag.boxes.forEach(function(b){var st=(b.status==='unpacking'||b.status==='reagg')?'sent':b.status;if((!_ag.flt||st===_ag.flt)&&_agMatch(b,q))_ag.sel[b.id]=1})}
  agRender();
}
function _agSelBoxes(){return _ag.boxes.filter(function(b){return _ag.sel[b.id]})}
function agBulkUpd(){
  var sel=_agSelBoxes(),bar=$('agBulk');if(!bar)return;
  bar.hidden=!_ag.boxes.length;
  $('agSelN').textContent=sel.length?'Выбрано: '+sel.length:'Выбрать все';
  $('agAll').checked=sel.length>0&&sel.length===document.querySelectorAll('#agList .ag-row').length;
  var canSend=sel.length&&sel.every(function(b){return b.status==='closed'||b.status==='error'});
  var canUnpack=sel.length&&sel.every(function(b){return b.status==='done'});
  $('agBSend').disabled=!canSend;$('agBUnpack').disabled=!canUnpack;$('agBPrint').disabled=!sel.length;$('agBDel').disabled=!sel.length;
  $('agBSend').title=canSend?'':'Отправить можно собранные коробки (или с ошибкой)';
  $('agBUnpack').title=canUnpack?'':'Расформировать можно сформированные в ГИС МТ коробки';
}

/* ── Коробка ── */
async function agNew(){
  var r=await _agPost('/api/agg/boxes',{actor:_agActor()});
  if(!r.ok){toast(''+(r.error||'Коробка не создана'),'e');return}
  await agLoad();
  agBoxOpen(r.box.id);
}
async function agBoxOpen(id){
  var r=await _agJson('/api/agg/boxes/'+encodeURIComponent(id));
  if(!r.ok){toast(''+(r.error||'Коробка не найдена'),'e');return}
  _ag.box=r.box;
  await _agPrintOpts();
  _agBoxRender();
  $('abMsg').textContent='';$('abScan').value='';
  $('aggBoxModal').classList.add('open');
  if(typeof Scanner!=='undefined'&&!$('abScan')._scan){Scanner.attachInput($('abScan'));$('abScan')._scan=1}
  if(_ag.box.status==='open')setTimeout(function(){$('abScan').focus()},60);
}
function agBoxClose(){$('aggBoxModal').classList.remove('open');_ag.box=null;agLoad()}
function _agBoxRender(){
  var b=_ag.box;if(!b)return;
  var st=AG_ST[b.status]||[b.status,'dim','ic-doc'],codes=b.codes||[],cap=+b.capacity||0;
  var g=codes.reduce(function(s,c){return s+(+c.grams||0)},0);
  $('abSt').innerHTML='<span class="ag-st is-'+st[1]+'"><i class="ic '+st[2]+'"></i>'+st[0]+'</span>';
  $('abKitu').textContent='КИТУ '+b.kitu;
  $('abN').textContent=codes.length;$('abCap').textContent=cap?' из '+cap+' шт':' шт';
  $('abBar').style.width=(cap?Math.min(100,codes.length/cap*100):0)+'%';
  $('abW').textContent=g?'Вес '+_agKg(g)+' кг':'';
  var errs=b.errors||[];
  $('abErrs').hidden=!errs.length;
  $('abErrs').innerHTML=errs.map(function(e){return '<div><i class="ic ic-x-circle"></i> '+esc(e)+'</div>'}).join('');
  var open=b.status==='open',done=b.status==='done',edit=open||b.status==='closed'||b.status==='error'||done;
  var adds=b.pendingAdd||[],rems={};(b.pendingRemove||[]).forEach(function(k){rems[k]=1});
  $('abScanW').hidden=!(open||done);
  $('abScanL').textContent=done?'Добавить в коробку — отсканируйте код':'Сканируйте коды пачек';
  $('abScan').placeholder=done?'Отсканируйте код — он добавится при отправке изменений':'Отсканируйте код маркировки — он сразу ляжет в коробку';
  $('abEditNote').hidden=!done;
  var row=function(c,n,cls,tag){
    return '<div class="ag-code'+cls+'"><span class="ag-code-n">'+n+'</span><span class="ag-code-k">'+esc(c.ki)+'</span>'
      +'<span class="ag-code-t">'+tag+esc(c.name||'')+'</span>'+(c.grams?'<b>'+_agKg(c.grams)+' кг</b>':'<b></b>')
      +(edit?'<button type="button" class="ag-code-x" title="'+(cls===' is-rem'?'Оставить в коробке':done?'Изъять из коробки':'Убрать из коробки')+'" onclick="agCodeRemove(\''+esc(c.ki).replace(/'/g,"\\'")+'\')"><i class="ic '+(cls===' is-rem'?'ic-undo':'ic-close')+'"></i></button>':'')+'</div>';
  };
  var html=adds.slice().reverse().map(function(c){return row(c,'+',' is-add','<span class="ag-tag is-acc">добавится</span> ')}).join('')
    +codes.slice().reverse().map(function(c,i){return rems[c.ki]?row(c,codes.length-i,' is-rem','<span class="ag-tag is-bad">изымается</span> '):row(c,codes.length-i,'','')}).join('');
  $('abCodes').innerHTML=html||'<div class="ag-empty">Коробка пустая</div>';
  $('abCloseBox').hidden=!open;
  $('abReopen').hidden=!(b.status==='closed'||b.status==='error');
  var nChg=adds.length+Object.keys(rems).length;
  $('abEditSend').hidden=!(done&&nChg);$('abEditCancel').hidden=!(done&&nChg);
  $('abEditSend').innerHTML='<i class="ic ic-send-off"></i> Отправить изменения'+(nChg?' ('+(adds.length?'+'+adds.length:'')+(adds.length&&Object.keys(rems).length?' ':'')+(Object.keys(rems).length?'−'+Object.keys(rems).length:'')+')':'');
  $('abUnpack').hidden=!(done&&!nChg);
  $('abClone').hidden=!(b.status==='unpacked'||b.status==='error');
  $('abDel').hidden=false;
}
async function agScanAdd(){
  var inp=$('abScan'),raw=(inp.value||'').trim();inp.value='';
  if(!raw||!_ag.box)return;
  var code=typeof _valNormalizeScan==='function'?_valNormalizeScan(raw):raw;
  var done=_ag.box.status==='done';
  var r=done?await _agPost('/api/agg/boxes/'+_ag.box.id+'/edit',{op:'add',code:code,actor:_agActor()})
    :await _agPost('/api/agg/boxes/'+_ag.box.id+'/codes',{code:code,actor:_agActor()});
  var msg=$('abMsg');
  if(!r.ok){msg.className='ag-scan-msg is-bad';msg.innerHTML='<i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>'+esc(r.error||'Не добавлен');if(typeof _wgBeep==='function')_wgBeep(false);return}
  if(typeof _wgBeep==='function')_wgBeep(true);
  var full=await _agJson('/api/agg/boxes/'+_ag.box.id);
  if(full.ok)_ag.box=full.box;
  _agBoxRender();
  msg.className='ag-scan-msg is-ok';msg.innerHTML='<i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>'+(done?'Добавится при отправке изменений':'Добавлен · в коробке '+r.box.count+(r.box.capacity?' из '+r.box.capacity:''));
  if(r.full){
    msg.innerHTML='<i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Коробка заполнена ('+r.box.count+' шт) — нажмите «Коробка собрана»';
  }
  inp.focus();
}
async function agCodeRemove(ki){
  if(!_ag.box)return;
  var r=_ag.box.status==='done'?await _agPost('/api/agg/boxes/'+_ag.box.id+'/edit',{op:'remove',ki:ki})
    :await _agPost('/api/agg/boxes/'+_ag.box.id+'/remove',{ki:ki});
  if(!r.ok){toast(''+(r.error||''),'e');return}
  var full=await _agJson('/api/agg/boxes/'+_ag.box.id);if(full.ok)_ag.box=full.box;
  _agBoxRender();
}
async function agBoxStatus(st){
  if(!_ag.box)return;
  var r=await _agPost('/api/agg/boxes/'+_ag.box.id+'/status',{status:st,actor:_agActor()});
  if(!r.ok){toast(''+(r.error||''),'e');return}
  var full=await _agJson('/api/agg/boxes/'+_ag.box.id);if(full.ok)_ag.box=full.box;
  _agBoxRender();
  if(st==='closed'){
    toast('Коробка собрана','s',2500,true);
    if($('abPrn').value&&await confirmDialog('Напечатать этикетку коробки на принтер «'+_agPrnName($('abPrn').value)+'»?',{title:'Коробка собрана',okText:'Печать',okClass:'btn-p'}))agBoxPrint();
  }else setTimeout(function(){$('abScan').focus()},60);
}
async function agBoxEdit(op){
  if(!_ag.box)return;
  var r=await _agPost('/api/agg/boxes/'+_ag.box.id+'/edit',{op:op});
  if(!r.ok){toast(''+(r.error||''),'e');return}
  _ag.box=r.box;_agBoxRender();
}
/* Расформированная коробка — в новую: КИТУ в ГИС МТ уникален навсегда, повторно не используется. */
async function agBoxClone(){
  if(!_ag.box)return;
  var r=await _agPost('/api/agg/boxes/'+_ag.box.id+'/clone',{actor:_agActor()});
  if(!r.ok){toast(''+(r.error||''),'e',6000);return}
  toast('Новая коробка '+r.box.kitu+' — '+(r.box.codes||[]).length+' шт. Проверьте состав и нажмите «Коробка собрана»','s',5000,true);
  await agLoad();agBoxOpen(r.box.id);
}
async function agBoxDelete(){
  if(!_ag.box)return;
  var id=_ag.box.id;
  if(await agDeleteIds([id],true))agBoxClose();
}
/* Удаление коробок. Отправленные в ГИС МТ — отдельным подтверждением:
   из ГИС МТ они не исчезнут (для этого «Расформировать»), удаляется запись в SglMark. */
var _AG_LOCAL_DEL={open:1,closed:1,error:1,unpacked:1};
async function agDeleteIds(ids,noReload){
  var boxes=ids.map(function(id){return _ag.boxes.find(function(b){return b.id===id})||(_ag.box&&_ag.box.id===id?_ag.box:null)}).filter(Boolean);
  if(!boxes.length)return false;
  var sent=boxes.filter(function(b){return !_AG_LOCAL_DEL[b.status]});
  var title=boxes.length===1?'Удалить коробку '+boxes[0].kitu+'?':'Удалить коробки: '+boxes.length+'?';
  var msg='Коды из них можно будет положить в другую коробку.';
  if(sent.length)msg=sent.length+' из них уже отправлены в ГИС МТ. Удаление уберёт их только из SglMark — в ГИС МТ коробки останутся. Чтобы расформировать их в ГИС МТ, используйте «Расформировать».';
  if(!await confirmDialog(msg,{title:title,okText:'Удалить',okClass:'btn-d'}))return false;
  var n=0,err='';
  for(var i=0;i<boxes.length;i++){
    var r=await _agPost('/api/agg/boxes/'+boxes[i].id+'/delete',{actor:_agActor(),force:!_AG_LOCAL_DEL[boxes[i].status]});
    if(r.ok){n++;delete _ag.sel[boxes[i].id]}else err=r.error||err;
  }
  if(err)toast(''+err,'e',6000);
  if(n)toast('Удалено коробок: '+n,'s',2500,true);
  if(!noReload)await agLoad();
  return n>0;
}
function agDeleteSel(){agDeleteIds(_agSelBoxes().map(function(b){return b.id}))}

/* ── Этикетка коробки ── */
async function _agPrintOptsLoad(){
  if(_ag.tpls.length)return;
  var res=await Promise.all([_agJson('/api/labels'),_agJson('/api/printers')]);
  _ag.tpls=Array.isArray(res[0])?res[0]:(res[0].templates||[]);
  _ag.prns=Array.isArray(res[1])?res[1]:(res[1].printers||[]);
}
function _agWithKitu(t){return (t.fields||[]).some(function(f){return f.binding==='kitu'})}
/* Шаблон этикетки коробки — общий, из настроек агрегации; не выбран — первый с полем КИТУ. */
function _agTplId(){
  var want=(_ag.settings||{}).templateId;
  if(want&&_ag.tpls.some(function(t){return t.id===want}))return want;
  var k=_ag.tpls.find(_agWithKitu);return k?k.id:'';
}
/* Принтер рабочего места — свой у каждого пользователя в этом браузере. */
function _agPrefKey(){return AG_PREF_KEY+'.'+(_agActor()||'-')}
function _agPref(){var p={};try{p=JSON.parse(localStorage.getItem(_agPrefKey())||localStorage.getItem(AG_PREF_KEY)||'{}')||{}}catch(e){p={}}return p}
function _agPrnId(){var id=_agPref().prn;if(id&&_ag.prns.some(function(p){return p.id===id}))return id;return _ag.prns.length===1?_ag.prns[0].id:''}
function _agPrnName(id){var p=_ag.prns.find(function(x){return x.id===id});return p?(p.name||p.ip):''}
function agPrnSet(id){
  try{localStorage.setItem(_agPrefKey(),JSON.stringify({prn:id||''}))}catch(e){}
  if($('agPrn'))$('agPrn').value=id||'';if($('abPrn'))$('abPrn').value=id||'';
}
async function _agPrnBar(){
  var sel=$('agPrn');if(!sel)return;
  _ag.tpls=[];await _agPrintOptsLoad();
  sel.innerHTML='<option value="">Принтер не выбран</option>'+_ag.prns.map(function(p){
    return '<option value="'+esc(p.id)+'">'+esc(p.name||p.ip)+'</option>'}).join('');
  sel.value=_agPrnId();
}
async function _agPrintOpts(){
  await _agPrintOptsLoad();
  $('abPrn').innerHTML='<option value="">— выберите —</option>'+_ag.prns.map(function(p){
    return '<option value="'+esc(p.id)+'">'+esc(p.name||p.ip)+'</option>'}).join('');
  $('abPrn').value=_agPrnId();
  var t=_ag.tpls.find(function(x){return x.id===_agTplId()});
  $('abTplN').innerHTML=t?'Шаблон <b>'+esc(t.name)+'</b> — меняется в настройках агрегации (<i class="ic ic-gear"></i>).'
    :'Шаблон этикетки коробки не выбран — укажите его в настройках агрегации (<i class="ic ic-gear"></i>).';
}
function agPrintPrefs(){agPrnSet($('abPrn').value)}
/* Запись для шаблона: КИТУ, количество, вес, товар. */
function agLabelRecord(box){
  var codes=box.codes||[],g=codes.reduce(function(s,c){return s+(+c.grams||0)},0);
  var names=box.names||Array.from(new Set(codes.map(function(c){return c.name}).filter(Boolean)));
  var gt=box.gtins||Array.from(new Set(codes.map(function(c){return c.gtin}).filter(Boolean)));
  var d=new Date(),dd=String(d.getDate()).padStart(2,'0')+'.'+String(d.getMonth()+1).padStart(2,'0')+'.'+d.getFullYear();
  var cnt=box.count!=null?box.count:codes.length,gr=box.grams!=null?box.grams:g;
  return {kitu:box.kitu,boxCount:String(cnt),boxWeight:_agKg(gr),name:names.join(', '),gtin:gt.length===1?gt[0]:'',
    weight:gr?_agKg(gr):'',date:dd,productionDate:dd,code:''};
}
/* Размер этикетки — как в шаблоне коробки: без mediaName сервер берёт рулон
   принтера по умолчанию (другой размер и поля), и поля съезжают. Рулон того же
   размера из карточки принтера — по имени, иначе «как в шаблоне». */
function _agMediaFor(t,p){
  if(!t||!p)return '';
  var eq=function(a,b){return Math.abs((+a||0)-(+b||0))<0.05};
  var m=(p.media||[]).find(function(x){return eq(x.widthMm,t.widthMm)&&eq(x.heightMm,t.heightMm)});
  if(m)return m.name;
  if(eq(p.widthMm,t.widthMm)&&eq(p.heightMm,t.heightMm))return '';
  return '__template__';
}
/* tid пустой — шаблон из настроек агрегации; pid — принтер рабочего места. */
async function agPrintLabel(box,tid,pid){
  if(!pid){toast('Выберите принтер для этикетки коробки','e');return false}
  _ag.tpls=[];await _agPrintOptsLoad();
  if(!tid){
    var s=await _agJson('/api/agg/settings');if(s.ok)_ag.settings=s.settings;
    tid=_agTplId();
    if(!tid){toast('Не выбран шаблон этикетки коробки — укажите его в настройках агрегации','e',6000);return false}
  }
  var t=_ag.tpls.find(function(x){return x.id===tid}),p=_ag.prns.find(function(x){return x.id===pid});
  var r=await _agPost('/api/labels/'+encodeURIComponent(tid)+'/print?actor='+encodeURIComponent(_agActor()),
    {printerId:pid,records:[agLabelRecord(box)],copies:1,mediaName:_agMediaFor(t,p)});
  if(!r.ok){toast('Этикетка коробки: '+(r.error||'не напечатана'),'e',6000);return false}
  return true;
}
async function agBoxPrint(){
  if(!_ag.box)return;
  agPrintPrefs();
  if(await agPrintLabel(_ag.box,'',$('abPrn').value))toast('Этикетка коробки → принтер «'+_agPrnName($('abPrn').value)+'»','s',3000,true);
}
async function agPrintIds(ids){
  await _agPrintOptsLoad();
  var pid=_agPrnId();
  if(!pid){toast('Выберите принтер рабочего места — список с иконкой принтера над коробками','i',5000,true);var s=$('agPrn');if(s)s.focus();return}
  var n=0;
  for(var i=0;i<ids.length;i++){
    var r=await _agJson('/api/agg/boxes/'+encodeURIComponent(ids[i]));
    if(r.ok&&await agPrintLabel(r.box,'',pid))n++;
  }
  if(n)toast('Этикеток коробок: '+n+' → принтер «'+_agPrnName(pid)+'»','s',3000,true);
}
function agPrintSel(){agPrintIds(_agSelBoxes().map(function(b){return b.id}))}

/* ── Отправка в ГИС МТ ── */
async function agSend(kind,only){
  var ids=only||_agSelBoxes().map(function(b){return b.id});if(!ids.length)return;
  var what=kind==='unpack'?'Расформирование упаковки':kind==='reagg'?'Трансформация упаковки':'Формирование упаковки';
  var btn=only?null:(kind==='unpack'?$('agBUnpack'):$('agBSend'));if(btn)btn.disabled=true;
  try{
    var p=await _agPost('/api/agg/prepare',{ids:ids,kind:kind});
    if(!p.ok&&p.checkFailed){
      if(!await confirmDialog(p.error+'\n\nОтправить без проверки? ГИС МТ сам проверит коды и вернёт ошибку, если что-то не так.',{title:what,okText:'Отправить без проверки',okClass:'btn-p'}))return;
      p=await _agPost('/api/agg/prepare',{ids:ids,kind:kind,skipCheck:true});
    }
    if(!p.ok){toast(''+(p.error||'Не удалось подготовить документ'),'e',7000);return}
    if(p.errors&&p.errors.length){
      await confirmDialog('ГИС МТ не примет эти коробки:\n\n• '+p.errors.slice(0,12).join('\n• ')+(p.errors.length>12?'\n… и ещё '+(p.errors.length-12):'')
        +'\n\nУберите эти коды из коробок или дождитесь нужного статуса.',{title:'Проверка кодов',okText:'Понятно',okClass:'btn-p',noCancel:true});
      return;
    }
    if(p.warnings&&p.warnings.length&&!await confirmDialog('• '+p.warnings.join('\n• ')+'\n\nВсё равно отправить?',{title:'Проверка кодов',okText:'Отправить',okClass:'btn-p'}))return;
    var boxes=_ag.boxes.filter(function(b){return ids.indexOf(b.id)>=0}),nKm=boxes.reduce(function(s,b){return s+(b.count||0)},0);
    var info=kind==='reagg'?p.docs.map(function(d){return d.op==='REMOVING'?'изъятие':'добавление'}).join(' и ')+' кодов — '+p.docs.length+' док.'
      :boxes.length+' кор., '+nKm+' КМ';
    if(!await confirmDialog(what+': '+info+'. Документ будет подписан электронной подписью и отправлен в ГИС МТ.',{title:what,okText:'Подписать и отправить',okClass:'btn-p'}))return;
    var certIdx=await _selectCert();if(certIdx<0)return;
    await _ensureFreshTokens(certIdx);
    var okN=0;
    for(var i=0;i<p.docs.length;i++){
      var d=p.docs[i],b64=_utf8ToB64(d.json),r=null;
      for(var attempt=0;attempt<2;attempt++){
        var sig=await _doSign(certIdx,b64,1,1,true);
        r=await _agPost('/api/agg/send',{kind:kind,pg:d.pg,ids:d.ids,productDocument:b64,signature:sig,actor:_agActor()});
        if(!r.ok&&_isTokenExpiredError(r.error||'')&&attempt===0&&await _autoReauth(certIdx))continue;
        break;
      }
      if(r&&r.ok)okN+=kind==='reagg'?1:d.ids.length;
      else toast(''+d.pgName+': '+((r&&r.error)||'не отправлено'),'e',8000);
    }
    if(okN){toast(''+what+' отправлено'+(kind==='reagg'?'':' ('+okN+' кор.)')+' — статус обновится после обработки ГИС МТ','s',5000);if(!only)_ag.sel={}}
    await agLoad();
    if(only&&_ag.box){var fr=await _agJson('/api/agg/boxes/'+_ag.box.id);if(fr.ok){_ag.box=fr.box;_agBoxRender()}}
    if(okN)setTimeout(function(){agRefresh(false)},6000);
  }catch(e){toast(''+(e.message||e),'e',6000)}
  finally{if(btn)btn.disabled=false;agBulkUpd()}
}
async function agRefresh(loud){
  var r=await _agPost('/api/agg/refresh',{});
  if(_ag.box&&$('aggBoxModal').classList.contains('open')){var fr=await _agJson('/api/agg/boxes/'+_ag.box.id);if(fr.ok){_ag.box=fr.box;_agBoxRender()}}
  if(loud){
    if(!r.ok)toast(''+(r.error||''),'e');
    else if(r.errors&&r.errors.length)toast(''+r.errors[0],'e',6000);
    else toast(r.checked?'Статусы обновлены':'Нет коробок в обработке','s',2000,true);
  }
  await agLoad();
}

/* ── Настройки ── */
async function agSettings(open){
  if(!open){$('aggSetModal').classList.remove('open');return}
  var r=await _agJson('/api/agg/settings');
  var s=(r.ok&&r.settings)||{kituFormat:'own',gs1Prefix:'',ssccExt:'1',capacity:10};
  _ag.inn=r.inn||'';
  document.querySelectorAll('input[name=agFmt]').forEach(function(x){x.checked=x.value===s.kituFormat});
  $('agPrefix').value=s.gs1Prefix||'';$('agExt').value=s.ssccExt||'1';$('agCap').value=s.capacity||10;
  _ag.settings=s;_ag.tpls=[];await _agPrintOptsLoad();
  var tpls=_ag.tpls.slice().sort(function(a,b){return _agWithKitu(b)-_agWithKitu(a)});
  $('agTplSel').innerHTML=(tpls.length?'':'<option value="">нет шаблонов</option>')+tpls.map(function(t){
    return '<option value="'+esc(t.id)+'">'+esc(t.name)+(_agWithKitu(t)?'':' (без КИТУ)')+'</option>'}).join('');
  $('agTplSel').value=_agTplId();
  agSetVis();
  $('aggSetModal').classList.add('open');
}
function agSetVis(){
  var f=(document.querySelector('input[name=agFmt]:checked')||{}).value||'own';
  $('agSsccW').hidden=f!=='sscc';
  var inn=String(_ag.inn||'').replace(/\D/g,'').padStart(12,'0').slice(-12);
  var d=new Date(),ymd=String(d.getFullYear()).slice(2)+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0');
  $('agKituEx').textContent=f==='sscc'?'Пример: 00 '+($('agExt').value||'1')+' '+($('agPrefix').value||'ПРЕФИКС')+' …порядковый номер… + контрольная цифра — всего 20 цифр.'
    :'Пример: '+inn+ymd+'0000000000000001';
}
async function agSettingsSave(){
  var f=(document.querySelector('input[name=agFmt]:checked')||{}).value||'own';
  var r=await _agJson('/api/agg/settings',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({kituFormat:f,gs1Prefix:$('agPrefix').value,ssccExt:$('agExt').value,capacity:$('agCap').value,templateId:$('agTplSel').value,actor:_agActor()})});
  if(!r.ok){toast(''+(r.error||''),'e');return}
  _ag.settings=r.settings;agSettings(0);toast('Настройки агрегации сохранены','s',2000,true);
}
