/* static/js/labels-editor.js — часть 3/6: визуальный редактор (холст, поля, drag&drop).
 * Модуль «этикетки» — шесть классических <script> без системы модулей, общая глобальная
 * область: порядок подключения в index.html не менять, имена function/var уникальны
 * по всем шести файлам (дубль молча перезапишет объявление). */
/* ══ ВИЗУАЛЬНЫЙ РЕДАКТОР ══ */
var _lblFieldSeq=1;
function _newFieldId(){return 'f'+(_lblFieldSeq++)+'_'+Date.now().toString(36)}

function lblOpenEditorUI(){
  lblTab('editor');
  document.querySelectorAll('.lbl-tab').forEach(function(b){b.classList.remove('active')});
  $('lblEName').value=lblTpl.name;
  $('lblEW').value=lblTpl.widthMm;
  $('lblEH').value=lblTpl.heightMm;
  $('lblEDpi').value=lblTpl.dpi;
  if($('lblERot'))$('lblERot').checked=!!lblTpl.rotate180;
  _lblRenderSizeSelect();
  _lblLoadKituFmt();
  /* Реальные размеры DataMatrix — до первой отрисовки, иначе холст «прыгает»
     с грубой оценки на ответ сервера. */
  _lblPrefetchDmSizes();
  _lblResetHistory();
  _lblSyncGridBtn();
  lblRenderCanvas();
  lblRenderFieldProps();
  _lblSizeBadge();
  /* после того как раскладка встала — масштаб «по окну» */
  requestAnimationFrame(function(){requestAnimationFrame(lblZoomFit)});
}
/* Без дебаунса запрашивает размеры DataMatrix-полей, которых нет в кеше. */
function _lblPrefetchDmSizes(){
  if(!lblTpl)return;
  lblTpl.fields.forEach(function(f){
    if(f.type==='datamatrix'&&!_lblGetDmPreview(f))_lblFetchDmPreview(f);
  });
  _lblRenderOverflowNotice();
}
/* Список размеров этикетки — из размеров, сохранённых у принтеров, без дублей.
   Нет нужного — вводится вручную («Свой размер»). */
function _lblSizePresets(){
  var seen={},out=[];
  (lblPrinters||[]).forEach(function(p){
    (p.media||[]).forEach(function(m){
      if(!m.widthMm||!m.heightMm)return;
      var key=m.widthMm+'x'+m.heightMm;
      if(seen[key])return;
      seen[key]=true;
      out.push({key:key,name:m.name||'',widthMm:m.widthMm,heightMm:m.heightMm});
    });
  });
  return out;
}
function _lblRenderSizeSelect(){
  var sel=$('lblESize');if(!sel||!lblTpl)return;
  var presets=_lblSizePresets();
  var cur=(lblTpl.widthMm||0)+'x'+(lblTpl.heightMm||0);
  var match=presets.some(function(p){return p.key===cur});
  sel.innerHTML=presets.map(function(p){
    return '<option value="'+p.key+'"'+(p.key===cur?' selected':'')+'>'
      +(p.name?esc(p.name)+' — ':'')+p.widthMm+'×'+p.heightMm+' мм</option>';
  }).join('')
    +'<option value="__custom__"'+(match?'':' selected')+'>Свой размер…</option>';
  if(!presets.length){
    sel.innerHTML='<option value="__custom__" selected>Свой размер (в настройках принтера ничего не сохранено)</option>';
  }
}
function lblEditorSizePicked(val){
  if(!lblTpl||val==='__custom__')return; /* размер вводится вручную ниже */
  var parts=String(val).split('x');
  var w=_lblNum(parts[0]),h=_lblNum(parts[1]);
  if(!isFinite(w)||!isFinite(h))return;
  _lblPushHistory();
  lblTpl.widthMm=w;lblTpl.heightMm=h;
  $('lblEW').value=w;$('lblEH').value=h;
  lblRenderCanvas();
}
function lblEditorMetaChanged(){
  lblTpl.name=$('lblEName').value.trim()||'Без названия';
  lblTpl.widthMm=+$('lblEW').value||58;
  lblTpl.heightMm=+$('lblEH').value||40;
  lblTpl.dpi=+$('lblEDpi').value||203;
  if($('lblERot'))lblTpl.rotate180=$('lblERot').checked;
  lblRenderCanvas();
  _lblSizeBadge();
}
/* Формат КИТУ из настроек агрегации — образец в превью как на печати
   (SSCC → EAN-128; свой формат из 34 цифр EAN-128 не кодирует → Code128). */
var _lblKituFmt='own';
function _lblLoadKituFmt(){
  fetch('/api/agg/settings').then(function(r){return r.json()}).then(function(r){
    var f=(r&&r.settings&&r.settings.kituFormat)||'own';
    if(f!==_lblKituFmt){_lblKituFmt=f;_lblFieldPreviewCache={};if(lblTpl)lblRenderCanvas()}
  }).catch(function(){});
}
function lblAddField(type){
  if(!lblTpl)return;
  _lblPushHistory();
  var f={id:_newFieldId(),type:type,xMm:2,yMm:2,rotation:0};
  if(type==='text'){f.fontMm=4;f.binding='static';f.text='Текст'}
  else if(type==='datamatrix'){f.moduleMm=0.26;f.binding='code'}
  else if(type==='barcode'){f.heightMm=8;f.symbology='code128';f.binding='gtin';f.moduleMm=0.25}
  else if(type==='qr'){f.moduleMm=0.25;f.binding='static';f.text='https://'}
  else if(type==='line'){f.widthMm=Math.min(20,lblTpl.widthMm);f.heightMm=0.3}
  lblTpl.fields.push(f);
  _lblFindFreeSpot(f); /* чтобы новое поле не легло поверх уже стоящих */
  lblSelField=f.id;
  if(type==='datamatrix')_lblFetchDmPreview(f); /* сразу, без дебаунса */
  lblRenderCanvas();lblRenderFieldProps();
}
/* Рисунок: сначала выбор файла, потом поле. Картинка хранится в шаблоне
   как data:URL — без отдельного файлового хранилища. */
function lblAddImageField(){
  if(!lblTpl)return;
  var inp=$('lblImageInput');if(!inp)return;
  inp.value='';inp.click();
}
function lblImagePicked(inp){
  var file=inp.files&&inp.files[0];if(!file||!lblTpl)return;
  if(file.size>2*1024*1024){toast('Файл больше 2 МБ — возьмите картинку поменьше','e');return}
  var reader=new FileReader();
  reader.onload=function(){
    var img=new Image();
    img.onload=function(){
      _lblPushHistory();
      /* 20 мм по ширине с сохранением пропорций, но не выше этикетки. */
      var wMm=Math.min(20,lblTpl.widthMm-4);
      var hMm=Math.min(lblTpl.heightMm-4,Math.max(2,wMm*(img.height/img.width)));
      var f={id:_newFieldId(),type:'image',xMm:2,yMm:2,rotation:0,
        widthMm:Math.round(wMm*10)/10,heightMm:Math.round(hMm*10)/10,
        /* Пропорции исходника — для кнопки «Вернуть пропорции» после ручного
           ввода ширины/высоты. */
        aspectRatio:img.height/img.width,
        threshold:128,imageData:reader.result};
      lblTpl.fields.push(f);
      _lblFindFreeSpot(f); /* чтобы рисунок не лёг поверх уже стоящих полей */
      lblSelField=f.id;
      lblRenderCanvas();lblRenderFieldProps();
    };
    img.src=reader.result;
  };
  reader.readAsDataURL(file);
}
function lblDelField(id){
  _lblPushHistory();
  lblTpl.fields=lblTpl.fields.filter(function(f){return f.id!==id});
  if(lblSelField===id)lblSelField=null;
  lblRenderCanvas();lblRenderFieldProps();
}
function lblSelectField(id){lblSelField=id;lblRenderCanvas();lblRenderFieldProps()}
/* Поворот шагом 90°: TSPL (TEXT/BARCODE) понимает только 0/90/180/270. */
function lblRotateField(id){
  var f=lblTpl.fields.find(function(x){return x.id===id});if(!f)return;
  _lblPushHistory();
  f.rotation=((f.rotation||0)+90)%360;
  lblRenderCanvas();lblRenderFieldProps();
}

var _dragState=null;
var _resizeState=null;
/* Масштаб отображения (1 = PX_PER_MM px на мм) — только для экрана,
 * координаты полей хранятся в миллиметрах. */
var lblZoom=1,LBL_ZOOM_MAX=12;
function _pxmm(){return PX_PER_MM*lblZoom}
/* «Вписать» — режим: пока включён, этикетка подстраивается под окно
   (открытие, смена размера, resize). Ручной масштаб его выключает. */
var _lblFitAuto=true,_lblFitKey='',_lblFitRO=null;
function _lblFitBtnSync(){var b=$('lblFitBtn');if(b)b.classList.toggle('on',_lblFitAuto)}
function lblSetZoom(z,fromFit){
  if(!fromFit)_lblFitAuto=false;
  lblZoom=Math.max(0.5,Math.min(LBL_ZOOM_MAX,Math.round(z*10)/10));
  var el=$('lblZoomLabel');if(el)el.textContent=Math.round(lblZoom*100)+'%';
  _lblFitBtnSync();
  lblRenderCanvas();
}
function lblZoomBy(d){lblSetZoom(lblZoom+d)}
function lblFitToggle(){
  if(_lblFitAuto){_lblFitAuto=false;_lblFitBtnSync();toast('Вписывание выключено — масштаб меняйте кнопками − / +','i');return}
  lblZoomFit();
}
function lblZoomFit(){
  _lblFitAuto=true;_lblFitBtnSync();
  var w=$('lblCanvasWrap'),c=$('lblCanvas'),inn=w&&w.querySelector('.led-canvas-in');
  if(!w||!lblTpl||!c||!inn)return;
  if(!_lblFitRO&&window.ResizeObserver){
    _lblFitRO=new ResizeObserver(function(){if(_lblFitAuto&&w.offsetParent)requestAnimationFrame(_lblFitNow)});
    _lblFitRO.observe(w);
  }
  _lblFitKey=lblTpl.widthMm+'x'+lblTpl.heightMm;
  _lblFitNow();
}
function _lblFitNow(){
  var w=$('lblCanvasWrap'),c=$('lblCanvas'),inn=w&&w.querySelector('.led-canvas-in');
  if(!w||!lblTpl||!c||!inn||!_lblFitAuto)return;
  /* Запас — всё вокруг этикетки (поля, линейки). */
  var ox=inn.offsetWidth-c.offsetWidth+16,oy=inn.offsetHeight-c.offsetHeight+16;
  var aw=w.clientWidth-ox,ah=w.clientHeight-oy;
  if(aw<40||ah<40)return;
  var z=Math.min(aw/(lblTpl.widthMm*PX_PER_MM),ah/(lblTpl.heightMm*PX_PER_MM));
  z=Math.max(0.5,Math.min(LBL_ZOOM_MAX,Math.floor(z*10)/10));
  if(Math.abs(z-lblZoom)>0.001)lblSetZoom(z,true);
  w.scrollTop=0;w.scrollLeft=0;
}
function _lblSizeBadge(){var b=$('lblSizeBadge');if(b&&lblTpl)b.textContent=lblTpl.widthMm+' × '+lblTpl.heightMm+' мм · '+lblTpl.dpi+' dpi'}
/* Линейки по краям холста; шаг делений зависит от масштаба. Пересобираются
   только при смене размера этикетки или масштаба. */
var _lblRulersKey='';
function _lblRenderRulers(){
  var pxmm=_pxmm();
  var rh=$('lblRulerH'),rv=$('lblRulerV');
  if(!rh||!rv||!lblTpl)return;
  var key=lblTpl.widthMm+'|'+lblTpl.heightMm+'|'+pxmm;
  if(key===_lblRulersKey&&rh.childNodes.length)return;
  _lblRulersKey=key;
  var stepMinor=(pxmm>=8)?1:(pxmm>=4?5:10);
  var stepMajor=(pxmm>=8)?5:(pxmm>=4?10:20);
  var hw=Math.round(lblTpl.widthMm*pxmm),vh=Math.round(lblTpl.heightMm*pxmm);
  rh.style.width=hw+'px';rv.style.height=vh+'px';
  var hHtml='';
  for(var x=0;x<=lblTpl.widthMm;x+=stepMinor){
    var isMajor=Math.abs(x%stepMajor)<0.001;
    hHtml+='<div class="lbl-tick'+(isMajor?' major':'')+'" style="left:'+(x*pxmm)+'px">'+(isMajor?'<span>'+x+'</span>':'')+'</div>';
  }
  rh.innerHTML=hHtml;
  var vHtml='';
  for(var y=0;y<=lblTpl.heightMm;y+=stepMinor){
    var isMajorV=Math.abs(y%stepMajor)<0.001;
    vHtml+='<div class="lbl-tick-v'+(isMajorV?' major':'')+'" style="top:'+(y*pxmm)+'px">'+(isMajorV?'<span>'+y+'</span>':'')+'</div>';
  }
  rv.innerHTML=vHtml;
}
/* Перерисовка холста схлопывается до одной на кадр (за одно действие
   lblRenderCanvas зовётся многократно). _lblRenderCanvasNow — синхронно,
   когда сразу нужен готовый DOM. */
var _lblRenderScheduled=false;
function lblRenderCanvas(){
  if(_lblRenderScheduled)return;
  _lblRenderScheduled=true;
  requestAnimationFrame(function(){
    _lblRenderScheduled=false;
    if(_lblFitAuto&&lblTpl&&_lblFitKey!==lblTpl.widthMm+'x'+lblTpl.heightMm)setTimeout(lblZoomFit,0);
    _lblRenderCanvasNow();
  });
}
/* Сетка холста — настройка редактора (localStorage), не свойство шаблона. */
var _lblGridOn=(function(){try{return localStorage.getItem('lblGrid')!=='0'}catch(e){return true}})();
function lblToggleGrid(){
  _lblGridOn=!_lblGridOn;
  try{localStorage.setItem('lblGrid',_lblGridOn?'1':'0')}catch(e){}
  _lblSyncGridBtn();
  lblRenderCanvas();
}
function _lblSyncGridBtn(){
  var b=$('lblGridBtn');if(!b)return;
  b.classList.toggle('on',!!_lblGridOn);
  b.title=_lblGridOn?'Скрыть сетку':'Показать сетку';
}
/* Выходит ли поле за край этикетки. Допуск 0.2 мм — на округление размеров
   с бэкенда (десятые мм). */
function _lblFieldOverflows(f,outerWMm,outerHMm){
  if(!lblTpl)return false;
  var eps=0.2;
  return (f.xMm||0)<-eps || (f.yMm||0)<-eps
    || (f.xMm||0)+outerWMm>(lblTpl.widthMm||0)+eps
    || (f.yMm||0)+outerHMm>(lblTpl.heightMm||0)+eps;
}
/* Поля за краем — для сводки под холстом и проверки перед печатью. */
function _lblOverflowingFields(){
  if(!lblTpl)return [];
  return lblTpl.fields.filter(function(f){
    var s=_lblFieldSizeMm(f),rot=f.rotation||0;
    var w=(rot===90||rot===270)?s.hMm:s.wMm, h=(rot===90||rot===270)?s.wMm:s.hMm;
    return _lblFieldOverflows(f,w,h);
  });
}
function _lblRenderOverflowNotice(){
  var box=$('lblOverflowNotice');if(!box)return;
  var bad=_lblOverflowingFields();
  if(!bad.length){box.style.display='none';box.innerHTML='';return}
  var names={text:'Текст',datamatrix:'DataMatrix',barcode:'Штрихкод',qr:'QR-код',image:'Рисунок',line:'Линия'};
  box.style.display='';
  box.innerHTML='<i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>Не поместится на этикетку: '
    +bad.map(function(f){return esc(names[f.type]||f.type)}).join(', ')
    +'. Эта часть не напечатается — подвиньте поля или уменьшите их.';
}
function _lblRenderCanvasNow(){
  var c=$('lblCanvas');if(!c||!lblTpl)return;
  var pxmm=_pxmm();
  var w=Math.round(lblTpl.widthMm*pxmm),h=Math.round(lblTpl.heightMm*pxmm);
  c.style.width=w+'px';c.style.height=h+'px';
  /* Сетка — CSS-градиентами фона (без DOM-узлов): 1 мм, сгущение каждые 5 мм. */
  if(_lblGridOn){
    var step=pxmm,step5=pxmm*5;
    c.style.backgroundImage=
      'linear-gradient(to right, rgba(0,0,0,.16) 1px, transparent 1px),'+
      'linear-gradient(to bottom, rgba(0,0,0,.16) 1px, transparent 1px),'+
      'linear-gradient(to right, rgba(0,0,0,.06) 1px, transparent 1px),'+
      'linear-gradient(to bottom, rgba(0,0,0,.06) 1px, transparent 1px)';
    c.style.backgroundSize=step5+'px '+step5+'px,'+step5+'px '+step5+'px,'+step+'px '+step+'px,'+step+'px '+step+'px';
    c.style.backgroundPosition='0 0';
  }else{
    c.style.backgroundImage='';
  }
  c.innerHTML='';
  _lblRenderRulers();
  lblTpl.fields.forEach(function(f){
    var isSel=f.id===lblSelField;
    var isDm=f.type==='datamatrix';
    var sizeMm=_lblFieldSizeMm(f); /* исходный (без поворота) физический размер */
    var rot=f.rotation||0;
    /* При 90°/270° габарит коробки — с обменом w/h (как в tspl.py при печати);
     * содержимое — внутренняя обёртка исходного размера с CSS rotate. */
    var outerW=(rot===90||rot===270)?sizeMm.hMm:sizeMm.wMm;
    var outerH=(rot===90||rot===270)?sizeMm.wMm:sizeMm.hMm;

    var box=document.createElement('div');
    box.className='lbl-field'+(isSel?' sel':'');
    box.dataset.id=f.id;
    box.style.left=(f.xMm*pxmm)+'px';
    box.style.top=(f.yMm*pxmm)+'px';
    box.style.width=Math.max(6,outerW*pxmm)+'px';
    box.style.height=Math.max(6,outerH*pxmm)+'px';
    /* Принтер молча не печатает то, что за краем — помечаем поле красным. */
    if(_lblFieldOverflows(f,outerW,outerH)){
      box.style.outline='2px solid var(--red)';
      box.style.outlineOffset='1px';
      box.title='Поле выходит за край этикетки — эта часть не напечатается';
    }
    if(isDm){
      /* У DataMatrix рамка/подложка мешают видеть превью символа; инлайн —
         чтобы перебить любые CSS-правила. */
      box.style.border='none';box.style.background='transparent';box.style.boxShadow='none';
    }

    var inner=document.createElement('div');
    inner.className='lbl-field-inner';
    inner.style.width=Math.max(6,sizeMm.wMm*pxmm)+'px';
    inner.style.height=Math.max(6,sizeMm.hMm*pxmm)+'px';
    inner.style.transform='translate(-50%,-50%)'+(rot?' rotate('+rot+'deg)':'');
    /* Пунктир по реальной области печати (_ink_box_mm с бэкенда): у штрихкода
       коробка включает тихие зоны. Внутри inner — поворачивается с полем. */
    var ink=_lblGetFieldPreview(f);
    if(ink&&ink.inkWidthMm&&isSel&&sizeMm.wMm&&sizeMm.hMm){
      var im=document.createElement('div');
      im.style.position='absolute';
      im.style.left=(ink.inkXMm/sizeMm.wMm*100)+'%';
      im.style.top=(ink.inkYMm/sizeMm.hMm*100)+'%';
      im.style.width=(ink.inkWidthMm/sizeMm.wMm*100)+'%';
      im.style.height=(ink.inkHeightMm/sizeMm.hMm*100)+'%';
      im.style.border='1px dashed var(--acc)';
      im.style.pointerEvents='none';
      im.style.boxSizing='border-box';
      im.title='Фактическая область печати (без незапечатываемых полей)';
      inner.appendChild(im);
    }
    var label=f.type==='text'?esc(_lblFieldSampleText(f))
      :f.type==='datamatrix'?'DataMatrix':f.type==='barcode'?esc(f.symbology||'Штрихкод'):f.type==='qr'?'QR-код':f.type==='image'?'<i class="ic ic-image" style="vertical-align:-3px;margin-right:4px"></i>Рисунок':'';
    if(f.type==='line'){inner.style.background='var(--text)';}
    else if(f.type==='text'){
      /* Текст на холсте — буквами браузера (растр печати при масштабировании
         нечитаем). На печать уходит растр (_render_text_bytes). */
      var fAlign=f.align||'left';
      var alignCss=fAlign==='center'?'center':fAlign==='right'?'right':'left';
      var fontPx=Math.max(5,(f.fontMm||4)*pxmm);
      var wrap=!!f.widthMm;
      inner.style.alignItems='flex-start';
      inner.style.justifyContent=alignCss==='center'?'center':alignCss==='right'?'flex-end':'flex-start';
      inner.innerHTML='<span style="font-size:'+fontPx.toFixed(1)+'px;line-height:'+Math.max(0.58,1.15+(f.lineSpacing!=null?+f.lineSpacing:0.1)).toFixed(2)
        +';color:#111;padding:0;width:100%;text-align:'+alignCss
        +';white-space:'+(wrap?'normal':'nowrap')+';word-break:'+(wrap?'break-word':'normal')
        +';font-family:'+_lblCssFontFamily(f.fontFamily)
        +';font-weight:'+(f.bold?'700':'400')+';font-style:'+(f.italic?'italic':'normal')+';text-decoration:'+(f.underline?'underline':'none')
        +'">'+label+'</span>';
      /* Без f.widthMm center/right сдвигают весь повёрнутый блок к краю
         этикетки (как extra_x/extra_y в tspl.py _render_text_bytes), в
         экранных координатах после поворота. При 180°/270° left и right
         меняются местами (block_align там же) — держать в синхроне с печатью. */
      var blockAlign=(rot===180||rot===270)
        ?(fAlign==='left'?'right':fAlign==='right'?'left':fAlign):fAlign;
      if(!f.widthMm&&lblTpl&&(blockAlign==='center'||blockAlign==='right')){
        var availMm=(rot===90||rot===270)?(lblTpl.heightMm-f.yMm):(lblTpl.widthMm-f.xMm);
        var extraMm=Math.max(0,availMm-sizeMm.wMm);
        var shiftMm=blockAlign==='center'?extraMm/2:extraMm;
        if(shiftMm>0){
          var shiftPx=shiftMm*pxmm;
          var baseT='translate(-50%,-50%)'+(rot?' rotate('+rot+'deg)':'');
          inner.style.transform=(rot===90||rot===270)
            ?('translateY('+shiftPx.toFixed(1)+'px) '+baseT)
            :('translateX('+shiftPx.toFixed(1)+'px) '+baseT);
        }
      }
    }
    else{inner.innerHTML='<span>'+label+'</span>';}
    if(f.type!=='text')_lblRenderPreviewInto(inner,f);
    box.appendChild(inner);

    box.title=f.type+(f.binding&&f.binding!=='static'?' → '+f.binding:'')+(rot?' · поворот '+rot+'°':'');
    if(rot){
      var rb=document.createElement('div');
      rb.className='lbl-rotate-badge';
      rb.textContent=rot+'°';
      box.appendChild(rb);
    }
    box.addEventListener('mousedown',function(e){
      e.stopPropagation();lblSelectField(f.id);
      _lblPushHistory();
      _dragState={id:f.id,startX:e.clientX,startY:e.clientY,origXMm:f.xMm,origYMm:f.yMm};
    });
    /* Ручка изменения размера выбранного поля (см. _lblResizeFieldBy). */
    if(isSel){
      var handle=document.createElement('div');
      handle.className='lbl-resize-handle';
      handle.addEventListener('mousedown',function(e){
        e.stopPropagation();
        _lblPushHistory();
        /* startW/startH — экранный размер коробки (box не повёрнут, rotate
           только на inner). Поворот учитывается один раз — при переводе
           итогового размера в локальные w/h поля. */
        var rot0=f.rotation||0;
        _resizeState={id:f.id,startX:e.clientX,startY:e.clientY,startW:box.offsetWidth,startH:box.offsetHeight,rotation:rot0,orig:_lblResizeSnapshot(f)};
      });
      box.appendChild(handle);
    }
    c.appendChild(box);
  });
}
/* Физический размер коробки (мм) — из кеша бэкенд-превью (тот же код, что
 * печать); грубые оценки — пока ответ не пришёл. */
function _lblFieldSizeMm(f){
  if(f.type==='line')return {wMm:f.widthMm||10,hMm:f.heightMm||0.3};
  if(f.type==='image')return {wMm:f.widthMm||20,hMm:f.heightMm||20}; /* задаётся пользователем напрямую */
  if(f.type==='datamatrix')return _lblDatamatrixSizeMm(f);
  if(f.type==='text'&&f.widthMm){
    /* Ширина задана; высота — заданная или посчитанная сервером под перенос. */
    var cachedT=_lblGetFieldPreview(f);
    var contentH=cachedT?cachedT.heightMm:(f.fontMm||4)*1.3;
    if(!cachedT)_lblScheduleFieldFetch(f);
    return {wMm:f.widthMm,hMm:f.heightMm||contentH};
  }
  var cached=_lblGetFieldPreview(f);
  if(cached)return {wMm:cached.widthMm,hMm:cached.heightMm};
  _lblScheduleFieldFetch(f);
  if(f.type==='barcode'){
    var h=f.heightMm||8;
    return {wMm:h*3.75,hMm:h}; /* запасная оценка, пока точная не пришла с сервера */
  }
  if(f.type==='qr'){
    var m=f.moduleMm||0.25;
    return {wMm:m*33,hMm:m*33}; /* запасная оценка ~25 модулей + тихая зона */
  }
  var fh=(f.fontMm||4)*1.3;
  return {wMm:fh*5,hMm:fh};
}
/* На сколько мм текст не влезает в заданную высоту (принтер обрежет молча). */
function _lblTextContentOverflowMm(f){
  if(f.type!=='text'||!f.widthMm||!f.heightMm)return 0;
  var cached=_lblGetFieldPreview(f);
  if(!cached)return 0;
  return Math.max(0,Math.round((cached.heightMm-f.heightMm)*10)/10);
}
/* Снимок размерных параметров перед растягиванием — масштабируем от него,
 * чтобы не копить ошибку округления на mousemove. */
function _lblResizeSnapshot(f){
  if(f.type==='datamatrix')return {moduleMm:f.moduleMm||0.3};
  if(f.type==='qr')return {moduleMm:f.moduleMm||0.25};
  if(f.type==='text'){
    /* Текст тянется по двум осям независимо (ширина переноса и высота
       области), шрифт не меняется. Старт — текущий размер на холсте. */
    var cur=_lblFieldSizeMm(f);
    return {widthMm:f.widthMm||cur.wMm,heightMm:f.heightMm||cur.hMm};
  }
  if(f.type==='barcode'){
    /* Все три величины, меняемые растягиванием (снимок нужен и для отката).
       captionMm — как есть, undefined = «авто». */
    return {heightMm:f.heightMm||8,moduleMm:f.moduleMm||0.25,captionMm:f.captionMm};
  }
  if(f.type==='image')return {widthMm:f.widthMm||20,heightMm:f.heightMm||20};
  if(f.type==='line')return {widthMm:f.widthMm||10,heightMm:f.heightMm||0.3};
  return {};
}
/* Авто-высота подписи штрихкода — как на бэкенде (render_barcode_bitmap:
 * 0.32 от штрихов в пределах 8..28 точек, _barcode_caption: не меньше 14). */
function _lblAutoCaptionMm(barsHeightMm){
  var dpi=(lblTpl&&lblTpl.dpi)||203;
  var barsDots=Math.max(1,Math.round((barsHeightMm||8)/25.4*dpi));
  var autoDots=Math.max(8,Math.min(28,Math.round(barsDots*0.32)));
  return Math.round(Math.max(14,autoDots)/dpi*25.4*100)/100;
}
function _lblResizeFieldBy(f,orig,scale){
  if(f.type==='datamatrix'){
    /* До тысячных: шаг 0,01 при модуле ~0,25 мм — уже 4%. Нижняя граница —
       точка принтера; норматив ЧЗ — только предупреждение. */
    f.moduleMm=Math.max(_lblMinStepMm(),Math.round(orig.moduleMm*scale*1000)/1000);
  }else if(f.type==='qr'){
    /* У QR размер задаётся только модулем (символ квадратный). */
    f.moduleMm=Math.max(_lblMinStepMm(),Math.round(orig.moduleMm*scale*1000)/1000);
  }else if(f.type==='barcode'){
    /* Масштабируем модуль (ширина), высоту штрихов и подпись. Подпись
       получает явный размер от текущего фактического — иначе авто-кегль
       не опускается ниже минимума. */
    f.heightMm=Math.max(0.3,Math.round(orig.heightMm*scale*100)/100);
    var bcMin=_lblMinStepMm();
    f.moduleMm=Math.max(bcMin,Math.round((orig.moduleMm||0.25)*scale*1000)/1000);
    if(f.showCaption!==false){
      var capMm=orig.captionMm||_lblAutoCaptionMm(orig.heightMm);
      f.captionMm=Math.max(0.3,Math.round(capMm*scale*100)/100);
    }
  }else if(f.type==='image'){
    /* Рисунок — пропорционально. */
    f.widthMm=Math.max(1,Math.round(orig.widthMm*scale*10)/10);
    f.heightMm=Math.max(1,Math.round(orig.heightMm*scale*10)/10);
  }else if(f.type==='line'){
    f.widthMm=Math.max(0.5,Math.round(orig.widthMm*scale*10)/10);
    f.heightMm=Math.max(0.1,Math.round(orig.heightMm*scale*100)/100);
  }
  /* text — отдельно, из пиксельного размера (см. mouseup). */
}

