/* static/js/labels-editor-panel.js — часть 5/6: горячие клавиши редактора, панель свойств поля.
 * Модуль «этикетки» — шесть классических <script> без системы модулей, общая глобальная
 * область: порядок подключения в index.html не менять, имена function/var уникальны
 * по всем шести файлам (дубль молча перезапишет объявление). */
/* ══ ГОРЯЧИЕ КЛАВИШИ ══ */
/* Проверяем e.code, а не e.key — иначе не работает на русской раскладке.
 * Действуют только при открытом шаблоне и фокусе вне input/textarea/select. */
var _lblClipboardField=null;
function _lblHotkeyBlocked(e){
  if(!lblTpl)return true;
  var tag=(document.activeElement&&document.activeElement.tagName||'').toLowerCase();
  return tag==='input'||tag==='textarea'||tag==='select';
}
document.addEventListener('keydown',function(e){
  if(_lblHotkeyBlocked(e))return;
  var ctrl=e.ctrlKey||e.metaKey;
  if(ctrl&&e.code==='KeyZ'&&e.shiftKey){
    lblRedo();e.preventDefault();
  }else if(ctrl&&e.code==='KeyZ'){
    lblUndo();e.preventDefault();
  }else if(ctrl&&e.code==='KeyY'){
    lblRedo();e.preventDefault();
  }else if(ctrl&&e.code==='KeyC'){
    var f=lblTpl.fields.find(function(x){return x.id===lblSelField});
    if(f){_lblClipboardField=JSON.parse(JSON.stringify(f));e.preventDefault();}
  }else if(ctrl&&e.code==='KeyX'){
    var f=lblTpl.fields.find(function(x){return x.id===lblSelField});
    if(f){_lblClipboardField=JSON.parse(JSON.stringify(f));lblDelField(f.id);e.preventDefault();}
  }else if(ctrl&&e.code==='KeyV'){
    if(_lblClipboardField){
      _lblPushHistory();
      var copy=JSON.parse(JSON.stringify(_lblClipboardField));
      copy.id=_newFieldId();
      /* Смещение, чтобы копия не легла точно поверх оригинала. */
      copy.xMm=Math.min(lblTpl.widthMm,(copy.xMm||0)+2);
      copy.yMm=Math.min(lblTpl.heightMm,(copy.yMm||0)+2);
      lblTpl.fields.push(copy);
      lblSelField=copy.id;
      if(copy.type==='datamatrix')_lblFetchDmPreview(copy);
      lblRenderCanvas();lblRenderFieldProps();
      e.preventDefault();
    }
  }else if(e.code==='Delete'||e.code==='Backspace'){
    if(lblSelField){lblDelField(lblSelField);e.preventDefault();}
  }else if(e.code==='ArrowUp'||e.code==='ArrowDown'||e.code==='ArrowLeft'||e.code==='ArrowRight'){
    /* Стрелки: шаг 0.5 мм (как у полей X/Y), Shift — 2 мм. Каждое нажатие —
       отдельный шаг истории. */
    var mf=lblTpl.fields.find(function(x){return x.id===lblSelField});
    if(mf){
      _lblPushHistory();
      var step=e.shiftKey?2:0.5;
      if(e.code==='ArrowUp')mf.yMm=Math.round((mf.yMm-step)*100)/100;
      else if(e.code==='ArrowDown')mf.yMm=Math.round((mf.yMm+step)*100)/100;
      else if(e.code==='ArrowLeft')mf.xMm=Math.round((mf.xMm-step)*100)/100;
      else if(e.code==='ArrowRight')mf.xMm=Math.round((mf.xMm+step)*100)/100;
      lblRenderCanvas();lblRenderFieldProps();
      e.preventDefault();
    }
  }
});

/* ══ ПРЕВЬЮ ПОЛЕЙ ══ */
/* Кэш <img> превью: клон уже декодированной картинки дешевле повторного
   декодирования base64 PNG на каждой перерисовке. */
var _lblPreviewImgCache={};
function _lblPreviewImg(key,b64,dataUrl){
  var cached=_lblPreviewImgCache[key];
  if(!cached){
    cached=document.createElement('img');
    /* b64 — base64 превью с бэкенда, dataUrl — рисунок из шаблона. */
    cached.src=dataUrl||('data:image/png;base64,'+b64);
    cached.style.width='100%';cached.style.height='100%';
    cached.style.objectFit='contain';cached.style.imageRendering='pixelated';
    _lblPreviewImgCache[key]=cached;
  }
  return cached.cloneNode(false);
}
function _lblRenderPreviewInto(box,f){
  if(f.type==='datamatrix'){
    var cached=_lblGetDmPreview(f);
    if(cached){
      box.innerHTML='';box.appendChild(_lblPreviewImg(_lblDmCacheKey(f),cached.imagePng));
    }
    /* Нет в кеше — запрос уже в очереди, пока остаётся текстовая заглушка. */
    return;
  }
  if(f.type==='image'){
    if(!f.imageData)return;
    box.innerHTML='';box.appendChild(_lblPreviewImg('img:'+f.id+'|'+(f.imageData||'').length,null,f.imageData));
    return;
  }
  if(f.type!=='barcode'&&f.type!=='text'&&f.type!=='qr')return;
  /* Картинка с /api/labels/field-preview — та же, что уйдёт на печать.
     Запрос ставит _lblFieldSizeMm; до ответа — текстовая заглушка. */
  var fcached=_lblGetFieldPreview(f);
  if(!fcached)return;
  box.innerHTML='';box.appendChild(_lblPreviewImg(_lblFieldCacheKey(f),fcached.imagePng));
}

/* Норматив «Честного знака»: модуль DataMatrix не менее 0,255 мм, иначе код
 * читается ненадёжно. Не запрет — только предупреждение. */
var LBL_MIN_MODULE_MM=0.255;
/* Жёсткая нижняя граница модуля — одна точка принтера при dpi шаблона
   (рендер всё равно округлит до max(1, module_dots)). */
function _lblMinStepMm(){return Math.round(25.4/((lblTpl&&lblTpl.dpi)||203)*1000)/1000}
/* Номинал GS1 для EAN-13 — 0.33 мм на модуль; общий дефолт 0.25 мм кассовые
 * сканеры читают неуверенно. */
var LBL_EAN13_MODULE_MM=0.33;

/* HTML оценки размера DataMatrix; перегенерируется точечно из lblFieldPropLive. */
function _lblSizeEstimateHtml(f){
  var moduleWarn=(f.moduleMm||0)<LBL_MIN_MODULE_MM
    ?'<div class="field" style="color:var(--red)"><label style="text-transform:none;font-size:11px"><i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>Размер модуля ниже норматива</label>'
      +'<div style="font-size:11px">Требование маркировки — от '+LBL_MIN_MODULE_MM+' мм. При меньшем модуле код рискует не читаться сканерами.</div></div>'
    :'';
  /* Модуль печатается целым числом точек — показываем фактический размер
     и соседние шаги, иначе кажется, что ввод ни на что не влияет. */
  var dpi=(lblTpl&&lblTpl.dpi)||203, step=25.4/dpi;
  var dots=Math.max(1,Math.round((f.moduleMm||0.3)/step));
  var factMm=Math.round(dots*step*1000)/1000;
  var stepHint='<div style="font-size:11.5px;color:var(--text-dim);margin:-6px 0 12px;line-height:1.5">'
    +'Фактический модуль: <b>'+factMm+' мм</b> ('+dots+' '+(dots===1?'точка':dots<5?'точки':'точек')+' принтера при '+dpi+' dpi).<br>'
    +'Размер идёт только целыми точками — ближайшие соседние: '
    +(dots>1?(Math.round((dots-1)*step*1000)/1000+' и '):'')+(Math.round((dots+1)*step*1000)/1000)+' мм.</div>';
  var cached=_lblGetDmPreview(f);
  if(!cached){_lblScheduleDmFetch(f);return moduleWarn+stepHint+'<div class="field"><div style="font-size:11px;color:var(--text-dim)"><i class="ic ic-clock" style="vertical-align:-3px;margin-right:4px"></i>Считаю точный размер...</div></div>'}
  var needW=cached.widthMm,needH=cached.heightMm;
  var freeRight=(lblTpl.widthMm||0)-f.xMm;
  var freeDown=(lblTpl.heightMm||0)-f.yMm;
  var fits=needW<=freeRight&&needH<=freeDown;
  return moduleWarn+stepHint+'<div class="field" style="'+(fits?'':'color:var(--red)')+'">'
    +'<label style="text-transform:none;font-size:11px">Реальный размер символа (расчёт сервером)</label>'
    +'<div style="font-family:var(--mono);font-size:12px">'+needW.toFixed(1)+'×'+needH.toFixed(1)+' мм'
    +(fits?' <i class="ic ic-check" style="vertical-align:-3px;margin:0 2px;color:var(--green)"></i>помещается':' <i class="ic ic-warn" style="vertical-align:-3px;margin:0 2px"></i>НЕ помещается — доступно всего '+Math.min(freeRight,freeDown).toFixed(1)+' мм до края этикетки')
    +'</div>'
    +(fits?'':'<div style="font-size:11.5px;color:var(--text-dim);margin-top:2px">Уменьшите «Размер модуля» или сдвиньте поле ближе к левому/верхнему краю — иначе принтер, скорее всего, не напечатает символ вообще.</div>')
    +'</div>';
}

/* ══ ПАНЕЛЬ СВОЙСТВ ══ */
/* Как и холст, перерисовывается не чаще раза за кадр. */
var _lblPropsScheduled=false;
/* Стандартные шрифты Windows (бэкенд печати: dm_bitmap.py _load_text_font).
   Пустая строка — Arial по умолчанию. */
var LBL_FONT_FAMILIES=[
  {value:'',label:'Arial (по умолчанию)'},
  {value:'times new roman',label:'Times New Roman'},
  {value:'courier new',label:'Courier New (моноширинный)'},
  {value:'verdana',label:'Verdana'},
  {value:'tahoma',label:'Tahoma'},
  {value:'calibri',label:'Calibri'}
];
/* CSS font-family для превью текста на холсте. */
function _lblCssFontFamily(fam){
  var f=(fam||'').trim();
  if(!f)return 'Arial, sans-serif';
  return '"'+f.replace(/"/g,'')+'", sans-serif';
}
/* Кнопки выравнивания — инлайн-SVG: Unicode-символы выравнивания
   отображаются в разных ОС по-разному. */
function _lblAlignButtons(f){
  var cur=f.align||'left';
  var opts=[
    {v:'left',t:'По левому краю',x:['2','2','2']},
    {v:'center',t:'По центру',x:['3','5.5','4']},
    {v:'right',t:'По правому краю',x:['4','9','6']}
  ];
  var h='<div class="field"><label>Выравнивание текста</label><div style="display:flex;gap:4px">';
  opts.forEach(function(o){
    var svg='<svg width="20" height="16" viewBox="0 0 20 16" fill="none" xmlns="http://www.w3.org/2000/svg">'
      +'<rect x="'+o.x[0]+'" y="2" width="14" height="2.4" rx="1" fill="currentColor"/>'
      +'<rect x="'+o.x[1]+'" y="6.8" width="9" height="2.4" rx="1" fill="currentColor"/>'
      +'<rect x="'+o.x[2]+'" y="11.6" width="12" height="2.4" rx="1" fill="currentColor"/>'
      +'</svg>';
    h+='<button type="button" class="btn '+(cur===o.v?'btn-p':'btn-g')+' btn-sm" style="flex:1;padding:6px;display:flex;align-items:center;justify-content:center" title="'+o.t+'" onclick="lblFieldProp(\''+f.id+'\',\'align\',\''+o.v+'\')">'+svg+'</button>';
  });
  h+='</div></div>';
  return h;
}
/* Независимые переключатели Ж/К/Ч. На печати bold/italic выбирают файл
   шрифта, underline рисуется линией (dm_bitmap.py render_text_bitmap). */
function _lblStyleButtons(f){
  var opts=[
    {k:'bold',l:'Ж',t:'Жирный',css:'font-weight:700'},
    {k:'italic',l:'К',t:'Курсив',css:'font-style:italic'},
    {k:'underline',l:'Ч',t:'Подчёркнутый',css:'text-decoration:underline'}
  ];
  var h='<div class="field"><label>Начертание</label><div style="display:flex;gap:4px">';
  opts.forEach(function(o){
    var on=!!f[o.k];
    h+='<button type="button" class="btn '+(on?'btn-p':'btn-g')+' btn-sm" style="flex:1;'+o.css+'" title="'+o.t+'" onclick="lblFieldProp(\''+f.id+'\',\''+o.k+'\','+(!on)+')">'+o.l+'</button>';
  });
  h+='</div></div>';
  return h;
}
function lblRenderFieldProps(){
  if(_lblPropsScheduled)return;
  _lblPropsScheduled=true;
  requestAnimationFrame(function(){
    _lblPropsScheduled=false;
    _lblRenderFieldPropsNow();
  });
}
function _lblRenderFieldPropsNow(){
  var p=$('lblFieldProps');if(!p)return;
  var f=lblTpl&&lblTpl.fields.find(function(x){return x.id===lblSelField});
  if(!f){p.innerHTML='<div class="led-empty"><span class="led-empty-ic"><i class="ic ic-pencil"></i></span><b>Поле не выбрано</b><span>Нажмите на поле на этикетке, чтобы настроить его, или добавьте новое слева.</span></div>';return}
  var h='';
  var _ft={text:['text','Текст','Надпись или данные товара'],datamatrix:['dm','DataMatrix','Код маркировки'],barcode:['barcode','Штрихкод','EAN-13, Code 128 и др.'],
    qr:['qr','QR-код','Ссылка или текст'],image:['image','Рисунок','Логотип, значок'],line:['line','Линия','Разделитель']}[f.type]||['tag',f.type,''];
  h+='<div class="led-ftype led-ftype-'+f.type+'"><span class="led-ftype-ic"><i class="ic ic-'+_ft[0]+'"></i></span><div><b>'+_ft[1]+'</b><span>'+_ft[2]+'</span></div></div>';
  h+='<div class="field-pair"><div class="field"><label>X, мм</label><input class="inp" type="number" step="0.5" value="'+f.xMm+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'xMm\',_lblNum(this.value))"></div>'
    +'<div class="field"><label>Y, мм</label><input class="inp" type="number" step="0.5" value="'+f.yMm+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'yMm\',_lblNum(this.value))"></div></div>';
  h+='<button type="button" class="btn btn-g btn-sm btn-block" style="margin-bottom:12px" onclick="lblRotateField(\''+f.id+'\')"><i class="ic ic-rotate"></i> Повернуть на 90° · сейчас '+(f.rotation||0)+'°</button>';
  /* Размер поля и фактической печати: у штрихкода в поле входят тихие зоны,
     у текста — поля вокруг букв. */
  var inkInfo=(f.type==='barcode'||f.type==='text')?_lblGetFieldPreview(f):null;
  if(inkInfo&&inkInfo.inkWidthMm){
    h+='<div style="font-size:11.5px;color:var(--text-dim);margin:-6px 0 12px;line-height:1.5">'
      +'Занимает: '+inkInfo.widthMm+'×'+inkInfo.heightMm+' мм<br>'
      +'Фактическая печать: '+inkInfo.inkWidthMm+'×'+inkInfo.inkHeightMm+' мм'
      +(inkInfo.inkXMm?' (отступ слева '+inkInfo.inkXMm+' мм — тихая зона)':'')
      +'</div>';
  }

  if(f.type==='text'){
    h+='<div class="field"><label>Размер шрифта, пт</label><input class="inp" type="number" step="0.5" min="1" value="'+_lblMmToPt(f.fontMm||4)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'fontMm\',_lblPtToMm(_lblNum(this.value)))"></div>';
    h+='<div class="field"><label>Шрифт</label><select class="inp" onchange="lblFieldProp(\''+f.id+'\',\'fontFamily\',this.value)">'
      +LBL_FONT_FAMILIES.map(function(ff){return '<option value="'+ff.value+'"'+((f.fontFamily||'')===ff.value?' selected':'')+'>'+ff.label+'</option>'}).join('')
      +'</select></div>';
    h+='<div class="field-pair"><div class="field"><label>Ширина, мм</label><input class="inp" type="number" step="0.5" min="3" value="'+(f.widthMm||'')+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'widthMm\',this.value.trim()===\'\'?undefined:_lblNum(this.value))"></div>'
      +'<div class="field"><label>Высота, мм</label><input class="inp" type="number" step="0.5" min="2" value="'+(f.heightMm||'')+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'heightMm\',this.value.trim()===\'\'?undefined:_lblNum(this.value))"></div></div>';
    h+='<div class="field"><label title="0 — обычный, минус — плотнее (до −0,5). Строки не слипнутся: при печати между ними остаётся хотя бы точка">Межстрочный интервал, ×высоты шрифта (минус — плотнее)</label><input class="inp" type="number" step="0.05" min="-0.5" max="3" value="'+(f.lineSpacing!=null?f.lineSpacing:0.1)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'lineSpacing\',_lblNum(this.value))"></div>';
    h+=_lblStyleButtons(f);
    h+=_lblAlignButtons(f);

    var textOver=_lblTextContentOverflowMm(f);
    if(textOver>0){
      h+='<div class="field" style="color:var(--red)"><label style="text-transform:none;font-size:11px"><i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>Текст не помещается в заданную высоту</label>'
        +'<div style="font-size:11px">Не хватает '+textOver.toFixed(1)+' мм — лишние строки будут обрезаны при печати, принтер об этом не сообщит. Увеличьте высоту области, уменьшите размер шрифта или расширьте поле.</div></div>';
    }
    h+=_lblBindingSelect(f,LBL_TEXT_BINDINGS);
    if(f.binding==='static'){
      h+='<div class="field"><label>Текст</label><input class="inp" value="'+esc(f.text||'')+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'text\',this.value)"></div>';
    }else{
      /* Подпись перед значением («Состав: …») — из LBL_BINDING_LABELS. */
      h+='<div class="field"><label style="display:flex;align-items:center;gap:6px;text-transform:none;font-size:12px"><input type="checkbox" '+(f.showLabel?'checked':'')+' onchange="lblFieldProp(\''+f.id+'\',\'showLabel\',this.checked)"> Печатать с подписью «'+esc(LBL_BINDING_LABELS[f.binding]||f.binding)+': »</label></div>';
    }
  }else if(f.type==='datamatrix'){
    /* Модуль вводится свободно: норматив ЧЗ — предупреждение (moduleWarn),
       нижняя граница — только точка принтера (_lblMinStepMm). */
    h+='<div class="field"><label>Размер модуля, мм</label><input class="inp" id="lblDmModuleInput" type="number" step="0.005" min="'+_lblMinStepMm()+'" value="'+(f.moduleMm||0.3)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'moduleMm\',_lblNum(this.value))" onchange="this.value=Math.max('+_lblMinStepMm()+',_lblNum(this.value)||'+_lblMinStepMm()+');lblFieldPropLive(\''+f.id+'\',\'moduleMm\',_lblNum(this.value))"></div>';
    h+=_lblBindingSelect(f,['code','kitu']);
    /* DataMatrix кодирует только код маркировки ЧЗ (GS1 с FNC1/GS); в
       текст/штрихкод/QR этот код не подставляется — управляющие символы. */
    /* Оценка размера: не поместившийся символ принтер молча пропускает.
       Отдельный div — обновляется из lblFieldPropLive без потери фокуса. */
    h+='<div id="lblDmSizeEstimate">'+_lblSizeEstimateHtml(f)+'</div>';
  }else if(f.type==='barcode'){
    /* Мелкий шаг — для подбора маленьких штрихкодов на тесной этикетке. */
    h+='<div class="field-pair"><div class="field"><label>Высота, мм</label><input class="inp" type="number" step="0.1" min="0.5" value="'+(f.heightMm||8)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'heightMm\',_lblNum(this.value))"></div>'
      +'<div class="field"><label>Модуль, мм</label><input class="inp" type="number" step="0.005" min="'+_lblMinStepMm()+'" value="'+(f.moduleMm||(f.symbology==='ean13'?LBL_EAN13_MODULE_MM:0.25))+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'moduleMm\',_lblNum(this.value))"></div></div>';
    h+='<div class="field"><label>Символика</label><select class="inp" onchange="_lblBarcodeSymbologyChanged(\''+f.id+'\',this.value)">'
      +'<option value="code128"'+(f.symbology==='code128'?' selected':'')+'>Code128</option>'
      +'<option value="ean13"'+(f.symbology==='ean13'?' selected':'')+'>EAN-13</option>'
      +'<option value="ean128"'+(f.symbology==='ean128'?' selected':'')+'>EAN-128 (GS1-128)</option></select></div>';
    /* Подпись ограничивает минимальный размер штрихкода (свой мин. кегль):
       её можно выключить или задать явный размер (min_font_px в _barcode_caption). */
    var capOn=f.showCaption===undefined?true:!!f.showCaption;
    h+='<div class="field"><label style="display:flex;align-items:center;gap:6px;text-transform:none;font-size:12px"><input type="checkbox" '+(capOn?'checked':'')+' onchange="lblFieldProp(\''+f.id+'\',\'showCaption\',this.checked)"> Печатать подпись цифрами под штрихами</label></div>';
    if(capOn){
      h+='<div class="field"><label>Размер подписи, пт</label><input class="inp" type="number" step="0.5" min="1" value="'+(f.captionMm?_lblMmToPt(f.captionMm):'')+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'captionMm\',this.value.trim()===\'\'?undefined:_lblPtToMm(_lblNum(this.value)))"></div>';
      h+='<div style="font-size:11.5px;color:var(--text-dim);margin:-6px 0 12px">Пусто — размер подписи считается от высоты штрихов. Заданный размер снимает ограничение снизу: подпись станет ровно такой, какую укажете.</div>';
    }
    h+=_lblBindingSelect(f,['gtin','internalEan13','productionDateShort','gtinDate','kitu','static']);
    if(f.binding==='static'){
      h+='<div class="field"><label>Тестовое значение</label><input class="inp" value="'+esc(f.text||'')+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'text\',this.value)"></div>';
    }
  }else if(f.type==='line'){
    h+='<div class="field"><label>Ширина, мм</label><input class="inp" type="number" step="0.5" value="'+(f.widthMm||10)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'widthMm\',_lblNum(this.value))"></div>';
    h+='<div class="field"><label>Толщина, мм</label><input class="inp" type="number" step="0.1" value="'+(f.heightMm||0.3)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'heightMm\',_lblNum(this.value))"></div>';
  }else if(f.type==='qr'){
    /* Свободный ввод модуля, как у DataMatrix. */
    h+='<div class="field"><label>Размер модуля, мм</label><input class="inp" type="number" step="0.005" min="'+_lblMinStepMm()+'" value="'+(f.moduleMm||0.25)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'moduleMm\',_lblNum(this.value))"></div>';
    h+=_lblBindingSelect(f,['static','gtin','gtinDate','productionDateShort','kitu']);
    if(f.binding==='static'){
      h+='<div class="field"><label>Значение (ссылка или текст)</label><input class="inp" value="'+esc(f.text||'')+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'text\',this.value)"></div>';
    }
  }else if(f.type==='image'){
    h+='<div class="field-pair"><div class="field"><label>Ширина, мм</label><input class="inp" type="number" step="0.5" value="'+(f.widthMm||20)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'widthMm\',_lblNum(this.value))"></div>'
      +'<div class="field"><label>Высота, мм</label><input class="inp" type="number" step="0.5" value="'+(f.heightMm||20)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'heightMm\',_lblNum(this.value))"></div></div>';
    if(f.aspectRatio){
      h+='<button type="button" class="btn btn-g btn-sm btn-block" title="Вернуть высоту в соответствие пропорциям исходной картинки, не меняя заданную ширину" style="margin:-4px 0 10px" onclick="_lblRestoreImageAspect(\''+f.id+'\')"><i class="ic ic-fit"></i> Вернуть пропорции</button>';
    }
    h+='<div class="field"><label title="Термопринтер печатает точку либо целиком, либо никак — полутонов у него нет. Порог решает, что считать чёрным: меньше — светлее и тоньше, больше — темнее и жирнее.">Порог чёрного: <b>'+(f.threshold||128)+'</b></label>'
      +'<input class="inp" type="range" min="32" max="224" step="8" value="'+(f.threshold||128)+'" onfocus="_lblPushHistory()" oninput="lblFieldPropLive(\''+f.id+'\',\'threshold\',_lblNum(this.value));lblRenderFieldProps()"></div>';
    h+='<div style="font-size:11.5px;color:var(--text-dim);margin:-6px 0 12px">Картинка печатается чёрно-белой без полутонов. Лучше всего выходят простые контрастные изображения — логотипы, знаки, схемы.</div>';
  }
  h+='<button type="button" class="btn btn-d btn-sm btn-block" style="margin-top:6px" onclick="lblDelField(\''+f.id+'\')"><i class="ic ic-trash"></i> Удалить поле</button>';
  p.innerHTML=h;
}
function _lblBindingSelect(f,options){
  var labels=LBL_BINDING_LABELS;
  var h='<div class="field"><label>Источник данных</label><select class="inp" onchange="lblFieldProp(\''+f.id+'\',\'binding\',this.value)">';
  options.forEach(function(o){h+='<option value="'+o+'"'+(f.binding===o?' selected':'')+'>'+(labels[o]||o)+'</option>'});
  /* Список закрыт: произвольное имя привязки молча даёт пустое поле на печати. */
  h+='</select></div>';
  return h;
}
/* «Вернуть пропорции»: высота пересчитывается по f.aspectRatio, ширина не меняется. */
function _lblRestoreImageAspect(id){
  var f=lblTpl.fields.find(function(x){return x.id===id});if(!f||!f.aspectRatio)return;
  _lblPushHistory();
  f.heightMm=Math.max(1,Math.round(f.widthMm*f.aspectRatio*10)/10);
  lblRenderCanvas();lblRenderFieldProps();
}
/* Источники, которые EAN-13 не закодирует (нужно 12/13 цифр, а тут 6 или 19) —
   иначе на этикетке молча будет пусто. */
var LBL_NON_EAN13_BINDINGS={productionDateShort:1,gtinDate:1,kitu:1};
function lblFieldProp(id,key,val){
  var f=lblTpl.fields.find(function(x){return x.id===id});if(!f)return;
  _lblPushHistory();
  f[key]=val;
  if(f.type==='barcode'&&key==='binding'&&(f.symbology==='ean13'||f.symbology==='ean128')&&LBL_NON_EAN13_BINDINGS[val]&&!(val==='kitu'&&f.symbology==='ean128')){
    var _was=f.symbology==='ean13'?'EAN-13':'EAN-128';
    f.symbology='code128';
    if(f.moduleMm===LBL_EAN13_MODULE_MM)f.moduleMm=0.25;
    toast('Символика переключена на Code128 — '+_was+' такое значение не кодирует','i');
  }
  if(f.type==='barcode'&&f.binding==='kitu'&&f.symbology==='ean128'&&key==='binding')
    toast('EAN-128 кодирует только КИТУ формата SSCC (00 + 18 цифр). КИТУ своего формата напечатается как Code128 — для него лучше DataMatrix','i',7000);
  lblRenderCanvas();lblRenderFieldProps();
}
/* Смена символики: на EAN-13 модуль поднимается до LBL_EAN13_MODULE_MM,
 * только если стоит общий дефолт 0.25 мм (ручное значение не трогаем). */
function _lblBarcodeSymbologyChanged(fid,val){
  var f=lblTpl.fields.find(function(x){return x.id===fid});if(!f)return;
  _lblPushHistory();
  f.symbology=val;
  if(val==='ean13'&&(!f.moduleMm||f.moduleMm===0.25)){
    f.moduleMm=LBL_EAN13_MODULE_MM;
  }
  if(val==='ean128'&&f.binding==='kitu')
    toast('EAN-128 кодирует только КИТУ формата SSCC (00 + 18 цифр). КИТУ своего формата напечатается как Code128 — для него лучше DataMatrix','i',7000);
  lblRenderCanvas();lblRenderFieldProps();
  _lblFetchFieldPreview(f);
}
/* Для oninput: обновляет поле и холст, но не панель — иначе input
 * пересоздаётся на каждый символ и теряет фокус. */
function lblFieldPropLive(id,key,val){
  var f=lblTpl.fields.find(function(x){return x.id===id});if(!f)return;
  /* Незаконченный ввод числа ("0,", "-") пропускаем — NaN дал бы тихий откат
     на значение по умолчанию. */
  if(typeof val==='number'&&!isFinite(val))return;
  f[key]=val;
  lblRenderCanvas();
  /* Точечно обновляем оценку размера, не пересобирая панель. */
  if(f.type==='datamatrix'){
    var estBox=document.getElementById('lblDmSizeEstimate');
    if(estBox)estBox.innerHTML=_lblSizeEstimateHtml(f);
  }
}
/* «Сохранить как копию»: новый шаблон, редактор переключается на него. */
async function lblTplSaveAsCopy(){
  if(!lblTpl)return;
  lblTpl.name=($('lblEName').value||'').trim()||lblTpl.name||'Без названия';
  lblTpl.widthMm=+$('lblEW').value||lblTpl.widthMm||58;
  lblTpl.heightMm=+$('lblEH').value||lblTpl.heightMm||40;
  lblTpl.dpi=+$('lblEDpi').value||lblTpl.dpi||203;
  var btn=$('lblTplSaveAsBtn');if(btn)btn.disabled=true;
  try{
    var body={name:_lblUniqueName(lblTpl.name+' (копия)'),widthMm:lblTpl.widthMm,
      heightMm:lblTpl.heightMm,dpi:lblTpl.dpi,fields:lblTpl.fields,rotate180:!!lblTpl.rotate180};
    var created=await _lblCreateTemplate(body);
    lblTpl.id=created.id;lblTpl.name=created.name;
    $('lblEName').value=created.name;
    await lLblTemplates();
    toast('Сохранено как «'+created.name+'»','s');
  }catch(e){toast('Не удалось сохранить копию: '+e.message,'e')}
  finally{if(btn)btn.disabled=false}
}
async function lblTplSave(){
  /* Значения — прямо из полей формы, не полагаясь на oninput/onchange. */
  lblTpl.name=($('lblEName').value||'').trim()||lblTpl.name||'Без названия';
  lblTpl.widthMm=+$('lblEW').value||lblTpl.widthMm||58;
  lblTpl.heightMm=+$('lblEH').value||lblTpl.heightMm||40;
  lblTpl.dpi=+$('lblEDpi').value||lblTpl.dpi||203;
  if(!lblTpl.name){toast('Укажите название шаблона','e');return}
  /* Поля за краем — предупреждение, не запрет (черновик можно сохранить). */
  var bad=_lblOverflowingFields();
  if(bad.length&&!confirm('Часть полей выходит за край этикетки и не напечатается целиком ('+bad.length+' шт.).\n\nВсё равно сохранить?'))return;
  var actor=(_currentUser?_currentUser.login:'');
  if($('lblERot'))lblTpl.rotate180=$('lblERot').checked;
  var body={name:lblTpl.name,widthMm:lblTpl.widthMm,heightMm:lblTpl.heightMm,dpi:lblTpl.dpi,fields:lblTpl.fields,rotate180:!!lblTpl.rotate180};
  var btn=$('lblTplSaveBtn');if(btn)btn.disabled=true;
  try{
    var url=lblTpl.id?'/api/labels/'+lblTpl.id:'/api/labels';
    var resp=await fetch(url+'?actor='+encodeURIComponent(actor),{method:lblTpl.id?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(resp.status===404&&lblTpl.id){
      /* Шаблон удалён в другом месте — создаём заново, чтобы не потерять правки. */
      lblTpl.id=null;
      resp=await fetch('/api/labels?actor='+encodeURIComponent(actor),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    }
    if(!resp.ok){
      var errText='';
      try{var errBody=await resp.json();errText=errBody.detail?JSON.stringify(errBody.detail):(errBody.error||'');}catch(e){}
      toast('Не удалось сохранить шаблон (HTTP '+resp.status+')'+(errText?': '+errText:''),'e');
      return;
    }
    var r=await resp.json();
    lblTpl.id=r.id||lblTpl.id;
    toast('Шаблон сохранён','s');
    await lLblTemplates();
  }catch(e){
    toast('Ошибка сохранения: '+e.message,'e');
  }finally{
    if(btn)btn.disabled=false;
  }
}
function lblTplBack(){lblTab('templates')}

