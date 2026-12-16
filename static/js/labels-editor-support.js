/* static/js/labels-editor-support.js — часть 4/6: превью полей с бэкенда, защита от наложения, undo/redo.
 * Модуль «этикетки» — шесть классических <script> без системы модулей, общая глобальная
 * область: порядок подключения в index.html не менять, имена function/var уникальны
 * по всем шести файлам (дубль молча перезапишет объявление). */
/* ══ ПРЕВЬЮ DataMatrix С БЭКЕНДА ══
 * POST /api/labels/datamatrix-preview — тот же код, что и печать (GS1 с FNC1
 * строится на сервере, dm_bitmap.py). Кеш по параметрам, запросы с дебаунсом;
 * при растягивании — только CSS-масштаб, пересчёт по mouseup. */
var _lblDmPreviewCache={};
var _lblDmPreviewPending={};
var _lblDmFetchTimers={};
function _lblDmSampleText(f){
  if(f.binding==='kitu')return '0077000000002611200000000000000001';
  return f.binding==='static'?(f.text||'0100000000000011TEST93XXXX'):'0104601234567890\x1d21ABCDEFGH\x1d93XXXX';
}
function _lblDmCacheKey(f){
  /* Место до края входит в ключ: от него зависит, уменьшит ли сервер модуль. */
  return (f.moduleMm||0.3)+'|'+_lblDmSampleText(f)+'|'+((lblTpl&&lblTpl.dpi)||203)
    +'|'+_lblDmAvail(f).w+'x'+_lblDmAvail(f).h;
}
function _lblDmAvail(f){
  if(!lblTpl)return {w:0,h:0};
  return {w:Math.max(0,Math.round(((lblTpl.widthMm||0)-(f.xMm||0))*10)/10),
          h:Math.max(0,Math.round(((lblTpl.heightMm||0)-(f.yMm||0))*10)/10)};
}
function _lblGetDmPreview(f){
  return _lblDmPreviewCache[_lblDmCacheKey(f)]||null;
}
function _lblScheduleDmFetch(f){
  /* Таймер на каждое поле — см. _lblScheduleFieldFetch. */
  var id=f.id;
  clearTimeout(_lblDmFetchTimers[id]);
  _lblDmFetchTimers[id]=setTimeout(function(){_lblFetchDmPreview(f)},300);
}
function _lblFetchDmPreview(f){
  var key=_lblDmCacheKey(f);
  if(_lblDmPreviewCache[key]||_lblDmPreviewPending[key])return;
  _lblDmPreviewPending[key]=true;
  fetch('/api/labels/datamatrix-preview',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({text:_lblDmSampleText(f),moduleMm:f.moduleMm||0.3,dpi:(lblTpl&&lblTpl.dpi)||203,
      maxWidthMm:_lblDmAvail(f).w,maxHeightMm:_lblDmAvail(f).h})})
    .then(function(r){return r.json()})
    .then(function(r){
      delete _lblDmPreviewPending[key];
      if(r.ok){
        _lblDmPreviewCache[key]=r;
        lblRenderCanvas();
        if(f.id===lblSelField){
          var selF=lblTpl.fields.find(function(x){return x.id===lblSelField});
          if(selF&&selF.type==='datamatrix'){
            var estBox=document.getElementById('lblDmSizeEstimate');
            if(estBox)estBox.innerHTML=_lblSizeEstimateHtml(selF);
          }
        }
      }
    })
    .catch(function(){delete _lblDmPreviewPending[key]});
}
/* ══ ПРЕВЬЮ ШТРИХКОДА / QR / ТЕКСТА ══
 * Тот же приём: кеш + /api/labels/field-preview (тот же код, что печать). */
var _lblFieldPreviewCache={};
var _lblFieldPreviewPending={};
var _lblFieldFetchTimers={};
/* Подписи источников данных — для превью и _lblBindingSelect. */
var LBL_BINDING_LABELS={static:'Фиксированный текст',name:'Наименование товара',gtin:'GTIN',internalEan13:'Внутренний GTIN (EAN-13)',price:'Цена',weight:'Вес',date:'Дата',code:'Код маркировки (DataMatrix)',
  composition:'Состав',gostTu:'ГОСТ, ТУ',storageConditions:'Эксплуатация и условия хранения',energyValue:'Энергетическая ценность',
  calories:'Калорийность',additionalInfo:'Дополнительная информация',
  /* Текст срока годности для этикетки (cShelfLifeLabel в карточке); shelfLife —
     число суток, только для расчёта expiryDate. */
  shelfLifeLabel:'Срок годности (для этикетки)',
  productionDate:'Дата производства',productionTime:'Время производства',expiryDate:'Годен до',
  /* Производные машиночитаемые источники (_lblParseBatch): дата ДДММГГ без
     точек, GTIN без ведущего нуля — для штрихкода/QR. */
  productionDateShort:'Дата производства (ДДММГГ)',
  gtinDate:'GTIN + дата производства (ДДММГГ)',
  /* Номер партии — из зарезервированных в ГИС МТ для товара и даты
     производства (lblPartyRefresh в labels-print.js). */
  partyNumber:'Номер партии',
  /* Этикетка коробки (агрегация, agg.js): код КИТУ, количество и вес вложений. */
  kitu:'Код коробки (КИТУ)',boxCount:'Количество в коробке, шт',boxWeight:'Вес коробки, кг'};
/* Источники данных текстового поля. */
var LBL_TEXT_BINDINGS=['static','name','gtin','internalEan13','price','weight','date','composition','gostTu','storageConditions','energyValue','calories','additionalInfo','shelfLifeLabel','productionDate','productionTime','expiryDate','productionDateShort','gtinDate','partyNumber','kitu','boxCount','boxWeight'];
var LBL_INTERNAL_EAN13_SAMPLE='0123456789012';
function _lblFieldSampleText(f){
  if(f.binding==='static')return f.text||'';
  var b=f.binding||'static';
  if(b==='internalEan13')return f.type==='text'&&f.showLabel?LBL_BINDING_LABELS[b]+': '+LBL_INTERNAL_EAN13_SAMPLE:LBL_INTERNAL_EAN13_SAMPLE;
  /* Кодам нужен валидный образец, иначе не узнать размер символа. Длина
     образца — как у реального значения (от неё зависит ширина). */
  if(f.type==='barcode')return b==='kitu'?(f.symbology==='ean128'&&typeof _lblKituFmt!=='undefined'&&_lblKituFmt==='sscc'?'00146503370000000025':'0077000000002611200000000000000001'):b==='productionDateShort'?'270826':b==='gtinDate'?'4650337950453270826':'4607021016117';
  if(f.type==='qr')return b==='kitu'?'0077000000002611200000000000000001':b==='gtin'?'4607021016117':b==='productionDateShort'?'270826':b==='gtinDate'?'4650337950453270826':'https://example.com';
  if(f.type==='datamatrix')return b==='kitu'?'0077000000002611200000000000000001':'0104601234567890\x1d21ABCDEFGH\x1d93XXXX';
  /* В тексте — плейсхолдер {Источник} (с подписью при showLabel, как
     _field_text в tspl.py). У производных длина фиксирована — образец. */
  if(b==='productionDateShort')return f.showLabel?(LBL_BINDING_LABELS[b]+': 270826'):'270826';
  if(b==='gtinDate')return f.showLabel?(LBL_BINDING_LABELS[b]+': 4650337950453270826'):'4650337950453270826';
  var placeholder='{'+(LBL_BINDING_LABELS[b]||b)+'}';
  return f.showLabel?(LBL_BINDING_LABELS[b]||b)+': '+placeholder:placeholder;
}
function _lblFieldCacheKey(f){
  return f.type+'|'+_lblFieldSampleText(f)+'|'+(f.heightMm||8)+'|'+(f.fontMm||4)+'|'+(f.moduleMm||0.25)
    +'|'+(f.symbology||'')+'|'+((lblTpl&&lblTpl.dpi)||203)+'|'+(f.fontFamily||'')+'|'+(f.widthMm||'')+'|'+(f.lineSpacing!=null?f.lineSpacing:'')+'|'+(f.align||'')
    +'|'+(f.bold?1:0)+'|'+(f.italic?1:0)+'|'+(f.underline?1:0)
    +'|'+(f.showCaption===false?0:1)+'|'+(f.captionMm||'');
}
function _lblGetFieldPreview(f){
  return _lblFieldPreviewCache[_lblFieldCacheKey(f)]||null;
}
function _lblFetchFieldPreview(f){
  var key=_lblFieldCacheKey(f);
  if(_lblFieldPreviewCache[key]||_lblFieldPreviewPending[key])return;
  var text=_lblFieldSampleText(f);
  if(!text)return;
  _lblFieldPreviewPending[key]=true;
  var body={type:f.type,text:text,heightMm:f.heightMm||8,fontMm:f.fontMm||4,
    moduleMm:f.moduleMm||0.25,symbology:f.symbology||'code128',
    dpi:(lblTpl&&lblTpl.dpi)||203};
  if(f.type==='text'){
    body.fontFamily=f.fontFamily||'';
    /* widthMm задан — включён перенос; иначе одна строка. */
    if(f.widthMm)body.wrapWidthMm=f.widthMm;
    if(f.lineSpacing!=null)body.lineSpacing=f.lineSpacing;
    if(f.align)body.align=f.align;
    if(f.bold)body.bold=true;
    if(f.italic)body.italic=true;
    if(f.underline)body.underline=true;
  }
  if(f.type==='barcode'){
    /* Подпись влияет на габарит символа. */
    if(f.showCaption===false)body.showCaption=false;
    if(f.captionMm)body.captionMm=f.captionMm;
  }
  fetch('/api/labels/field-preview',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body)})
    .then(function(r){return r.json()})
    .then(function(r){
      delete _lblFieldPreviewPending[key];
      if(r.ok){_lblFieldPreviewCache[key]=r;lblRenderCanvas();}
    })
    .catch(function(){delete _lblFieldPreviewPending[key]});
}
/* Таймер на каждое поле: общий сбрасывался соседями, и превью получало
   только последнее поле (бесконечный цикл перерисовок). */
function _lblScheduleFieldFetch(f){
  var id=f.id;
  clearTimeout(_lblFieldFetchTimers[id]);
  _lblFieldFetchTimers[id]=setTimeout(function(){_lblFetchFieldPreview(f)},300);
}
/* Размер DataMatrix (мм) из кеша; иначе грубая оценка + запрос точного. */
function _lblDatamatrixSizeMm(f){
  var cached=_lblGetDmPreview(f);
  if(cached)return {wMm:cached.widthMm,hMm:cached.heightMm};
  _lblScheduleDmFetch(f);
  var moduleMm=f.moduleMm||0.3;
  return {wMm:moduleMm*24,hMm:moduleMm*24}; /* запасная оценка ~24 модуля */
}
/* ══ ЗАЩИТА ОТ НАЛОЖЕНИЯ ПОЛЕЙ ══
 * Наложенные поля печатаются поверх друг друга, коды перестают сканироваться.
 * Перетаскивание останавливается у соседа, растягивание откатывается.
 * Габарит — с учётом поворота. */
function _lblFieldRectMm(f,xMm,yMm){
  var sizeMm=_lblFieldSizeMm(f);
  var rot=f.rotation||0;
  var w=(rot===90||rot===270)?sizeMm.hMm:sizeMm.wMm;
  var h=(rot===90||rot===270)?sizeMm.wMm:sizeMm.hMm;
  return {x:(xMm==null?f.xMm:xMm),y:(yMm==null?f.yMm:yMm),w:w,h:h};
}
function _lblRectsOverlap(a,b){
  /* Допуск 0.05 мм — чтобы поля встык не считались пересекающимися. */
  var eps=0.05;
  return a.x < b.x+b.w-eps && a.x+a.w-eps > b.x && a.y < b.y+b.h-eps && a.y+a.h-eps > b.y;
}
function _lblOverlapsAny(f,xMm,yMm){
  if(!lblTpl)return false;
  var r=_lblFieldRectMm(f,xMm,yMm);
  return lblTpl.fields.some(function(o){
    /* Линии (разделители) из проверки исключены. */
    if(o.id===f.id||o.type==='line'||f.type==='line')return false;
    return _lblRectsOverlap(r,_lblFieldRectMm(o));
  });
}
/* Свободное место для нового поля: перебор с шагом 2 мм; не нашлось —
 * оставляем как есть. */
function _lblFindFreeSpot(f){
  if(!lblTpl)return;
  if(!_lblOverlapsAny(f,f.xMm,f.yMm))return;
  var r=_lblFieldRectMm(f);
  for(var y=1;y+r.h<=lblTpl.heightMm;y=Math.round((y+2)*10)/10){
    for(var x=1;x+r.w<=lblTpl.widthMm;x=Math.round((x+2)*10)/10){
      if(!_lblOverlapsAny(f,x,y)){f.xMm=x;f.yMm=y;return}
    }
  }
}
document.addEventListener('mousemove',function(e){
  if(_resizeState){
    var f=lblTpl&&lblTpl.fields.find(function(x){return x.id===_resizeState.id});
    if(f){
      var dx=e.clientX-_resizeState.startX,dy=e.clientY-_resizeState.startY;
      var rot=_resizeState.rotation||0;
      var isTxt=f.type==='text';
      /* Экранный размер — прямо из дельты мыши (коробка не повёрнута). */
      var screenW=Math.max(6,_resizeState.startW+dx);
      var screenH=Math.max(6,_resizeState.startH+dy);
      var scale;
      if(!isTxt){
        /* Не-текст — пропорционально, одним коэффициентом. */
        var scaleX=Math.max(0.2,1+dx/_resizeState.startW);
        var scaleY=Math.max(0.2,1+dy/_resizeState.startH);
        scale=Math.max(0.2,(scaleX+scaleY)/2);
        screenW=_resizeState.startW*scale;
        screenH=_resizeState.startH*scale;
      }
      /* Во время движения — только CSS-размер коробки, без пересборки холста
         и запросов; параметры поля пересчитываются в mouseup. */
      var box=document.querySelector('.lbl-field[data-id="'+f.id+'"]');
      if(box){
        box.style.width=screenW+'px';
        box.style.height=screenH+'px';
        var inner=box.querySelector('.lbl-field-inner');
        if(inner&&!isTxt)inner.style.transform='translate(-50%,-50%) scale('+scale+')'+(rot?' rotate('+rot+'deg)':'');
      }
      _resizeState.lastScale=scale;
      /* Экран → локальные оси поля: при 90°/270° w и h меняются местами. */
      _resizeState.lastLocalWPx=(rot===90||rot===270)?screenH:screenW;
      _resizeState.lastLocalHPx=(rot===90||rot===270)?screenW:screenH;
    }
    return;
  }
  if(!_dragState||!lblTpl)return;
  var f=lblTpl.fields.find(function(x){return x.id===_dragState.id});if(!f)return;
  var dxMm=(e.clientX-_dragState.startX)/_pxmm();
  var dyMm=(e.clientY-_dragState.startY)/_pxmm();
  /* Привязка к сетке 1 мм при включённой сетке; Alt — отключает. */
  var snap=(_lblGridOn&&!e.altKey)?1:0.1;
  var nx=Math.max(0,Math.round((_dragState.origXMm+dxMm)/snap)*snap);
  var ny=Math.max(0,Math.round((_dragState.origYMm+dyMm)/snap)*snap);
  nx=Math.round(nx*10)/10;
  ny=Math.round(ny*10)/10;
  /* Сначала обе оси, потом по одной — чтобы поле скользило вдоль соседа. */
  if(!_lblOverlapsAny(f,nx,ny)){f.xMm=nx;f.yMm=ny;}
  else if(!_lblOverlapsAny(f,nx,f.yMm)){f.xMm=nx;}
  else if(!_lblOverlapsAny(f,f.xMm,ny)){f.yMm=ny;}
  else return;
  /* Двигаем только коробку; полная перерисовка — в mouseup. */
  var dbox=document.querySelector('.lbl-field[data-id="'+f.id+'"]');
  if(dbox){
    var pxmm=_pxmm();
    dbox.style.left=(f.xMm*pxmm)+'px';
    dbox.style.top=(f.yMm*pxmm)+'px';
  }else{
    lblRenderCanvas();
  }
});
document.addEventListener('mouseup',function(){
  if(_resizeState){
    var f=lblTpl&&lblTpl.fields.find(function(x){return x.id===_resizeState.id});
    if(f&&(_resizeState.lastScale||_resizeState.lastLocalWPx)){
      /* Не JSON-клон: он теряет ключи со значением undefined (captionMm = «авто»). */
      var before=Object.assign({},_resizeState.orig);
      if(f.type==='text'){
        /* Текст — из локального пиксельного размера, без коэффициента. */
        var pxmm=_pxmm();
        f.widthMm=Math.max(3,Math.round(_resizeState.lastLocalWPx/pxmm*10)/10);
        f.heightMm=Math.max(2,Math.round(_resizeState.lastLocalHPx/pxmm*10)/10);
      }else{
        _lblResizeFieldBy(f,_resizeState.orig,_resizeState.lastScale);
      }
      /* Налезли на соседа — откат к исходному размеру. */
      if(_lblOverlapsAny(f,f.xMm,f.yMm)){
        Object.keys(before).forEach(function(k){
          if(before[k]===undefined)delete f[k]; else f[k]=before[k];
        });
        toast('Здесь уже занято другим полем — размер оставлен прежним','e');
      }else{
        if(f.type==='datamatrix')_lblFetchDmPreview(f);
        else if(f.type==='qr'||f.type==='barcode'||f.type==='text')_lblFetchFieldPreview(f);
      }
    }
    _resizeState=null;lblRenderCanvas();lblRenderFieldProps();
  }
  if(_dragState){_dragState=null;lblRenderCanvas();lblRenderFieldProps();}
});

/* Число из поля ввода с запятой как десятичным разделителем; NaN — если
   числа нет (вызывающий решает сам, без тихого отката на дефолт). */
function _lblNum(v){
  if(typeof v==='number')return v;
  var s=String(v==null?'':v).trim().replace(',','.');
  if(!s)return NaN;
  var n=Number(s);
  return isFinite(n)?n:NaN;
}

/* ══ ИСТОРИЯ ИЗМЕНЕНИЙ (Undo/Redo) ══ */
/* Стек JSON-снимков lblTpl; _lblPushHistory() вызывается ПЕРЕД мутацией. */
var _lblHistory=[],_lblHistoryIdx=-1;
var _LBL_HISTORY_MAX=50;
function _lblPushHistory(){
  if(!lblTpl)return;
  var snap=JSON.stringify(lblTpl);
  if(_lblHistoryIdx>=0&&_lblHistory[_lblHistoryIdx]===snap)return; /* без изменений — не дублируем */
  _lblHistory=_lblHistory.slice(0,_lblHistoryIdx+1);
  _lblHistory.push(snap);
  if(_lblHistory.length>_LBL_HISTORY_MAX)_lblHistory.shift();
  _lblHistoryIdx=_lblHistory.length-1;
}
function _lblResetHistory(){
  _lblHistory=lblTpl?[JSON.stringify(lblTpl)]:[];
  _lblHistoryIdx=0;
}
function lblUndo(){
  if(_lblHistoryIdx<=0)return;
  /* Сохраняем текущее состояние, чтобы к нему можно было вернуться Redo. */
  var cur=JSON.stringify(lblTpl);
  if(_lblHistory[_lblHistoryIdx]!==cur){_lblHistory=_lblHistory.slice(0,_lblHistoryIdx+1);_lblHistory.push(cur);}
  _lblHistoryIdx--;
  lblTpl=JSON.parse(_lblHistory[_lblHistoryIdx]);
  lblSelField=null;lblRenderCanvas();lblRenderFieldProps();
}
function lblRedo(){
  if(_lblHistoryIdx>=_lblHistory.length-1)return;
  _lblHistoryIdx++;
  lblTpl=JSON.parse(_lblHistory[_lblHistoryIdx]);
  lblSelField=null;lblRenderCanvas();lblRenderFieldProps();
}

