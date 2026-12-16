/* ══ VALIDATION (валидация сканированием) ══
 * Classic-script: функции глобальные. Вызывает ccPop/ccToggle/ccValSelChanged
 * (circulation.js) и rPop/rToggle/rValSelChanged (report.js) только по клику,
 * когда все скрипты загружены. Использует общие $/esc/toast/confirmDialog/
 * _currentUser/cat/nav/dlHist (downloads.js). */
/* Пауза конца скана — нужна только сканеру без Enter. Меньше ~300 мс опасно:
   заминка браузера посреди кода разрывает его на две части. */
var _VAL_SCAN_IDLE_MS=300;
var _valChangedRow=null;   // строка, изменённая последним сканом (точечная перерисовка)
var _valReport=[],_valOk={},_valFails=[],_valDups=0,_valDlId='',_valDlName='',_valScanned=[],_valSkipLoad=false,_valTaskId='',_valSavedSessId=null,_valProdDate='';
/* Итог сверки с ГИС МТ (/cises/check): полный код с крипто-хвостом → true,
 * если ГИС МТ его не подтвердил. Сбрасывается вместе с остальным состоянием. */
var _valGismtInvalid={};
function valPop(){
  /* Вход в раздел сразу запускает сканирование (valModeSwitch); список
     выгрузок наполняем для второй вкладки. */
  valModeSwitch('standalone');
  /* Незавершённый отчёт — предложить восстановить. */
  setTimeout(vdOfferRestore,300);
  var sel=$('valDl');if(!sel)return;
  /* fileType>0 — настоящие выгрузки с весов; fileType=0 — созданы валидацией */
  var real=dlHist.filter(function(d){return (d.fileType||0)>0;});
  if(!real.length){sel.innerHTML='<option value="">Нет выгрузок с весов</option>';return}
  sel.innerHTML=real.map(function(d){
    return'<option value="'+d.id+'">'+(d.createdAt||'').substring(0,16).replace('T',' ')+' — '+(d.name||d.gtin||'')+' ('+d.count+' шт)</option>'
  }).join('');
  /* valLoad() не вызываем: он обнуляет _valOk/_valReport и затёр бы начатую
     сессию. Выгрузка грузится при переходе на вкладку (valModeSwitch 'dl'). */
}

/* ══ Режим валидации: из выгрузки / весовые КМ без выгрузки / штучные КМ без выгрузки ══ */
var _valMode='standalone';
/* Штучные КМ — без AI 3103: каждый код = 1 шт. Флаг управляет единицами
   (кг/шт) в статистике и таблице; выставляется автоматически по карточке
   товара первого принятого кода (см. _valGoodsIsWeight). */
var _valUnitMode=false;

function valModeSwitch(mode, skipAutoLoad){
  _valMode=mode;
  /* Без выгрузки единицы известны только с первым кодом — до него кг. */
  _valUnitMode=false;
  document.querySelectorAll('[data-valmode]').forEach(function(b){b.classList.toggle('active',b.dataset.valmode===mode)});
  $('valDlModeDiv').style.display=mode==='dl'?'':'none';
  $('valStandaloneModeDiv').style.display=mode==='standalone'?'':'none';
  $('valCard').style.display='none';
  $('valTable').style.display='none';
  valFsToggle(false,true);
  if($('valResult'))$('valResult').innerHTML='';_valGismtInvalid={};
  /* Выгрузка уже выбрана — onchange не сработает повторно, грузим явно.
     skipAutoLoad: при восстановлении сессии (valOpenSess) valLoad() затёр бы
     уже восстановленные _valOk/_valReport. */
  if(mode==='dl'&&!skipAutoLoad){
    var sel=$('valDl');
    if(sel&&sel.value)valLoad();
  }
  /* Сканирование стартует сразу; при восстановлении сессии (skipAutoLoad)
     не перезапускаем — обнулило бы восстановленный отчёт. */
  if(mode==='standalone'&&!skipAutoLoad)valStandaloneStart();
}

/* Приведение скана к формату codeFull бэкенда (code_full в downloads.py):
 *   01+GTIN14 +21+серия  GS  93+крипто (или 91+..92+..)  GS  3103+вес6
 * Имеющиеся GS убираем и ставим заново. ';' НЕ вырезаем — он может быть
 * частью серийного номера; границу находит регулярка по крипто-маркеру. */
/* ══ РУССКАЯ РАСКЛАДКА ПРИ СКАНИРОВАНИИ ══
 * Сканер — клавиатура, при русской раскладке ОС приходит кириллица
 * (21DC9TL → 21ВС9ТЛ). ЙЦУКЕН↔QWERTY однозначно, переводим обратно; это
 * безопасно — GS1 допускает только печатные ASCII. */
function _valNormalizeScan(raw){
  /* Экранированные символы («&lt;» вместо «<») возвращаем обратно —
     см. Scanner.unescapeEntities. */
  if(typeof Scanner!=='undefined')raw=Scanner.unescapeEntities(raw);
  var clean=(raw||'').replace(/[\r\n]+/g,'').replace(/[\x1d\x1D]/g,'')
    /* Сканер может прислать разделитель текстом: «<GS>», «^]», «␝» или просто «GS». */
    .replace(/<GS>|\{GS\}|\[GS\]|\^\]|\u241D|\\x1d|\\u001d/gi,'')
    .replace(/^(01\d{14}(?:3103\d{6})?21.{6})GS(?=93.{4}(?:3103\d{6})?$|91.{4}92)/,'$1').trim();
  var m=clean.match(/^(01\d{14}(?:3103\d{6})?21.+?)(93.{4})((?:3103\d{6})?)$/);
  if(m)return m[1]+'\x1d'+m[2]+(m[3]?'\x1d'+m[3]:'');
  m=clean.match(/^(01\d{14}(?:3103\d{6})?21.+?)(91.{4}92.{44})((?:3103\d{6})?)$/);
  if(m)return m[1]+'\x1d'+m[2]+(m[3]?'\x1d'+m[3]:'');
  return clean;   /* структура не распознана — оставляем без разделителей */
}

/* Код без крипто-хвоста (AI 93 или 91+92) — обрезанный скан или напечатанный
   «короткий» код. По первым 24 символам он совпал бы с настоящим, поэтому не принимаем. */
function _valHasCrypto(norm){return /\x1d(?:93.{4}|91.{4}\x1d?92.{44})/.test(String(norm||''))}
var _VAL_NO_CRYPTO='Код без крипто-хвоста (нет группы 93) — отсканирован не полностью или это не код маркировки. Пересканируйте этикетку: ';
function _valKey24(code){return String(code||'').replace(/[\x1d\x1D]/g,'').substring(0,24)}
/* Индекс «24 символа → строка отчёта»: поиск повтора за O(1), а не перебором
   всех строк на каждый скан. Перестраивается, если отчёт подменили или
   строки удалили. */
var _valIdx=null,_valIdxRep=null,_valIdxN=0;
function _valIdxBuild(){
  _valIdx=Object.create(null);_valIdxRep=_valReport;_valIdxN=_valReport.length;
  for(var i=0;i<_valReport.length;i++){var k=_valKey24(_valReport[i].code);if(!(k in _valIdx))_valIdx[k]=i}
}
function _valFindKey(key){
  if(!_valIdx||_valIdxRep!==_valReport||_valIdxN!==_valReport.length)_valIdxBuild();
  var i=_valIdx[key];
  if(i!==undefined&&_valKey24((_valReport[i]||{}).code)!==key){_valIdxBuild();i=_valIdx[key]}
  return i===undefined?-1:i;
}
function _valIdxAdd(i){if(_valIdx&&_valIdxRep===_valReport&&_valIdxN===i){var k=_valKey24(_valReport[i].code);if(!(k in _valIdx))_valIdx[k]=i;_valIdxN=_valReport.length}}

/* Код БЕЗ крипто-хвоста: "01"+GTIN14+[вес]+"21"+серия — формат uit_code
 * True API для LP_INTRODUCE_GOODS. Разбор как в _valNormalizeScan: работает
 * и с сырым сканом, и с нормализованным (с GS). */
function _stripCryptoTail(code){
  var clean=(code||'').replace(/[\x1d\x1D]/g,'').trim();
  var m=clean.match(/^(01\d{14}(?:3103\d{6})?21.+?)(?:93.{4}|91.{4}92.{44})(?:3103\d{6})?$/);
  return m?m[1]:clean;
}

/* Общий запуск сканирования без выгрузки — используется и весовым, и
 * штучным режимом; различается только подписью выгрузки и функцией
 * проверки кода, которую нужно вызвать по Enter/паузе ввода. */
/* При быстром сканировании в буфере может быть несколько кодов через ';'.
 * Но ';' бывает и заменой GS внутри кода, поэтому режем, только если КАЖДЫЙ
 * кусок начинается с "01"+GTIN14 — иначе строка целиком. */
function _valSplitBuffer(raw){
  var pieces=(raw||'').split(/[\r\n]+/).map(function(s){return s.trim()}).filter(Boolean);
  var result=[];
  pieces.forEach(function(p){
    if(p.indexOf(';')===-1){result.push(p);return}
    var subs=p.split(/;+/).map(function(s){return s.trim()}).filter(Boolean);
    var allLookLikeCodes=subs.length>1&&subs.every(function(s){return /^01\d{14}/.test(s)});
    if(allLookLikeCodes){result=result.concat(subs)}
    else{result.push(p)}
  });
  /* Два скана могли слипнуться в одном буфере — без разделителя вовсе:
     оператор поднёс второй код, пока первый ещё не ушёл на проверку.
     Признак надёжный: внутри строки начинается ВТОРОЙ «01 + 14 цифр», а
     до него уже набрано не меньше длины кода маркировки. Режем по этой
     границе, иначе обе метки ушли бы в проверку одной строкой и обе
     считались бы неверными. */
  var split=[];
  result.forEach(function(p){
    var from=0;
    /* Граница — «01 + GTIN + 21»: одно «01 + 14 цифр» встречается и внутри
       хвоста с массой. */
    for(var i=31;i<=p.length-18;i++){
      if(/^01\d{14}21/.test(p.slice(i)) && i-from>=31){ split.push(p.slice(from,i)); from=i; }
    }
    split.push(p.slice(from));
  });
  return split.filter(function(s){return s.length>10});
}
/* Дата производства отчёта: _valProdDate и поле #valRepProdDate всегда
   обновляются вместе (см. valRepProdDateChanged() в valsessions.js). */
function _valSetProdDate(val){
  _valProdDate=val||'';
  var el=$('valRepProdDate');if(el)el.value=_valProdDate;
}

/* Код уже закончен — ждать паузу незачем: на этикетках МАССА-К после
   «3103» + 6 цифр ничего не идёт. Требуем и криптохвост «93», иначе это
   может быть случайное совпадение цифр. */
var _VAL_COMPLETE_RE=/^01\d{14}21.+(?:[\x1d;]|)93.{4}[\x1d;]?3103\d{6}$/;
function _valLooksComplete(buf){
  var v=String(buf||'').trim();
  return v.length>=41 && _VAL_COMPLETE_RE.test(v);
}

/* Обработчики поля сканирования: Enter завершает код, пауза подстраховывает,
   код с группой массы проверяется сразу. Вешаются при старте сканирования,
   загрузке выгрузки и открытии сохранённого отчёта. */
function _valBindInput(checkFn){
  var ta=$('valInput');if(!ta)return;
  ta.value='';valBufCnt();ta.focus();
  function run(){
    if(window._scanT){clearTimeout(window._scanT);window._scanT=null;}
    _valSplitBuffer(ta.value).forEach(function(v){checkFn(v)});
    ta.value='';valBufCnt();ta.focus();
  }
  ta.onkeydown=function(e){
    e.stopPropagation();
    if(e.key==='Enter'){e.preventDefault();run()}
  };
  ta.oninput=function(){
    valBufCnt();
    if(window._scanT)clearTimeout(window._scanT);
    if(_valLooksComplete(ta.value)){run();return}
    window._scanT=setTimeout(run,_VAL_SCAN_IDLE_MS);
  };
}

function _valScanStartCommon(dlName, checkFn){
  /* Каталог мог не успеть загрузиться после логина — без него не определится товар. */
  if(!cat.length)lCat();
  _valReport=[];_valOk={};_valFails=[];_valDups=0;_valScanned=[];
  _valDlId='';_valDlName=dlName;_valTaskId='';_valSavedSessId=null;_valFirstOk=false;
  _vdNewSession();
  _valFreshStart('validation');
  /* Дату производства спросим при первом сохранении (valSave()). */
  _valSetProdDate('');
  if($('valResult'))$('valResult').innerHTML='';_valGismtInvalid={};
  $('valCard').style.display='';
  $('valTable').style.display='';
  valUI();
  _valFsResetStatus();
  valFsToggle(true);   /* сканирование — сразу на весь экран (выход — Esc) */
  _valBindInput(checkFn);
}

function valStandaloneStart(){
  _valScanStartCommon('КМ без выгрузки', valCheckStandalone);
}

/* Весовой или штучный — по карточке (variableWeight: есть AI 3103).
 * Нет карточки — судим по самому коду (есть 3103 — весовой), чтобы
 * незаведённый товар не блокировал валидацию. */
function _valGoodsIsWeight(card, hasWeightAI){
  if(card&&(card.variableWeight==='true'||card.variableWeight===true))return true;
  if(card)return false;
  return hasWeightAI;
}
/* ══ СИГНАЛЫ ВАЛИДАЦИИ ══
   Результат виден издалека: заливка экрана, рамка и крупный значок, гаснут плавно.
     ok   — зелёный ✔ «ПРИНЯТ»;
     dup  — жёлтый ↻ «ПОВТОР»;
     miss — фиолетовый ? «НЕ ИЗ ПАРТИИ» (не найден в выгрузке, другой товар);
     err  — красный ✖ «ОШИБКА» (формат, вес, раскладка) — держится дольше. */
var _VAL_SIGNAL_CLS=['val-sig-ok','val-sig-dup','val-sig-miss','val-sig-err'];
var _VAL_SIGNAL_TXT={ok:['OK','ПРИНЯТ'],dup:['↻','ПОВТОР'],miss:['?','НЕ ИЗ ПАРТИИ'],err:['!','ОШИБКА']};
var _valSigTimer=null,_valFsHist=[];
/* Сколько держать подсветку поля ввода до начала затухания (само
   затухание — ещё ~1,2 с, см. transition у #valInput). */
function _valSigHoldMs(kind){return kind==='err'?3000:1800}
function _valSignal(kind){
  var cls='val-sig-'+kind,t=_VAL_SIGNAL_TXT[kind]||['',''];
  /* Рамка, заливка и подсветка поля — только в полноэкранном режиме. */
  var fsOn=$('valFs')&&$('valFs').style.display!=='none';
  if(!fsOn){
    var r0=$('valResult');
    if(r0){_VAL_SIGNAL_CLS.forEach(function(c){r0.classList.remove(c)});r0.classList.add(cls)}
    setTimeout(function(){
      _valFsHist.unshift({kind:kind,text:((r0&&r0.textContent)||'').trim(),time:new Date().toTimeString().substring(0,8)});
      _valFsHist=_valFsHist.slice(0,12);
    },0);
    return;
  }
  var fl=$('valFlash');
  if(!fl){
    fl=document.createElement('div');fl.id='valFlash';fl.className='val-flash';
    fl.innerHTML='<div class="val-flash-badge"><div class="val-flash-ic"></div><div class="val-flash-tx"></div></div>';
    document.body.appendChild(fl);
  }

  var _mc=document.querySelector('#valFs .val-fs-main');
  if(_mc&&window.innerWidth>900){var _r=_mc.getBoundingClientRect();
    fl.style.setProperty('padding-top',Math.round(_r.top+18)+'px','important');fl.style.setProperty('padding-left',Math.round(_r.left)+'px','important');
    fl.style.setProperty('padding-right',Math.round(window.innerWidth-_r.right)+'px','important')}
  else{['padding-top','padding-left','padding-right'].forEach(function(k){fl.style.removeProperty(k)})}
  fl.querySelector('.val-flash-ic').textContent=t[0];
  fl.querySelector('.val-flash-tx').textContent=t[1];
  _VAL_SIGNAL_CLS.forEach(function(c){fl.classList.remove(c)});
  void fl.offsetWidth;            /* перезапуск анимации на серии одинаковых сканов */
  fl.classList.add(cls);
  var inp=$('valInput'),res=$('valResult'),fs=$('valFs');
  [inp,res,fs].forEach(function(el){
    if(!el)return;
    _VAL_SIGNAL_CLS.forEach(function(c){el.classList.remove(c)});
    el.classList.add(cls);
  });
  clearTimeout(_valSigTimer);
  _valSigTimer=setTimeout(function(){
    [inp,fs].forEach(function(el){if(el)_VAL_SIGNAL_CLS.forEach(function(c){el.classList.remove(c)})});
  },_valSigHoldMs(kind));
  /* Текст результата выставляется ПОСЛЕ сигнала — забираем его для
     полноэкранного режима на следующем тике. */
  setTimeout(function(){
    var txt=(res&&res.textContent||'').trim();
    _valFsHist.unshift({kind:kind,text:txt,time:new Date().toTimeString().substring(0,8)});
    _valFsHist=_valFsHist.slice(0,12);
    var last=$('valFsLast');
    if(last){last.innerHTML=_gsHtml(txt||t[1]);last.title=txt||'';_VAL_SIGNAL_CLS.forEach(function(c){last.classList.remove(c)});last.classList.add(cls)}
    _valFsUpdate();
  },0);
}
