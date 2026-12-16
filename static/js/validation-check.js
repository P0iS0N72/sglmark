/* Общая проверка скана; весовой/штучный — по карточке GTIN. */
function _valCheckScanCommon(raw, requireWeight){
  if(!raw||raw.length<10)return;
  /* Код хранится и уходит в отчёт РОВНО как отсканирован, сплошной строкой:
     0104650337951382215DC9TL93jSSQ3103000180 (GS/`;`, если есть, вычищаются) */
  raw=_valNormalizeScan(raw);
  _valScanned.push(raw);
  var res=$('valResult');
  function _fail(msg,kind){
    _valFails.push(raw);
    _valSignal(kind||'err');
    res.innerHTML=(kind==='miss'
      ?'<div style="padding:8px 12px;border-radius:var(--r);background:rgba(155,123,234,.10);border:1px solid rgba(155,123,234,.30);color:var(--violet)">'
      :'<div style="padding:8px 12px;border-radius:var(--r);background:var(--red-bg);border:1px solid rgba(239,82,82,.15);color:var(--red)">')+msg+'</div>';
    valUI();
  }
  /* Русские буквы в коде = сканер эмулирует клавиатуру, а раскладка в ОС
     русская — код повреждён безвозвратно. Не пропускаем. */
  if(/[А-Яа-яЁё]/.test(raw)){
    _fail('Сканер работает в русской раскладке — код повреждён.<br>Переключите раскладку на EN, а лучше настройте сам сканер: в его инструкции найдите служебный штрихкод настройки клавиатурной эмуляции и выберите раскладку <b>US English</b> (либо режим <b>ALT-кодов</b> — тогда раскладка ОС вообще перестанет влиять). Иначе часть символов («/» вместо «.», «?» вместо «,») подменяется незаметно.<br>Код: '+esc(raw.substring(0,24)));
    return;
  }
  var gm=raw.match(/^01(\d{14})/);  if(!gm){
    _fail('Код должен начинаться с 01 + GTIN (14 цифр): '+esc(raw.substring(0,24)));
    return;
  }
  if(!_valHasCrypto(raw)){_fail(_VAL_NO_CRYPTO+esc(raw.substring(0,31)));return}
  var gtin=gm[1];
  var wm=raw.match(/3103(\d{6})/);
  /* Тип товара — из карточки; ошибка = расхождение кода со справочником. */
  var scanCard=cat.find(function(c){return c.gtin===gtin});
  /* Товара нет в «Каталоге товаров» — валидировать нельзя (как и на ТСД) */
  if(!scanCard){_fail('Товара с GTIN '+esc(gtin)+' нет в «Каталоге товаров» — добавьте карточку и отсканируйте код снова');return}
  requireWeight=_valGoodsIsWeight(scanCard, !!wm);
  var gname=scanCard&&scanCard.name?scanCard.name:gtin;
  if(requireWeight&&!wm){
    _fail('В карточке «'+esc(gname)+'» товар весовой (переменный вес), но в коде нет весового префикса AI 3103: '+esc(raw.substring(0,24)));
    return;
  }
  if(!requireWeight&&wm){
    _fail('В карточке «'+esc(gname)+'» товар штучный, а код содержит весовой префикс AI 3103: '+esc(raw.substring(0,24)));
    return;
  }
  /* В одной сессии/отчёте — только один GTIN. Код с другим GTIN не пропускаем:
     отчёт о нанесении формируется на одну товарную позицию. */
  var sessGtin='';
  for(var g=0;g<_valReport.length;g++){if(_valReport[g].gtin){sessGtin=_valReport[g].gtin;break;}}
  if(sessGtin&&gtin!==sessGtin){
    _fail('Другой товар (GTIN '+esc(gtin)+')'+' — в этом отчёте уже сканируется GTIN '+esc(sessGtin)+'. Завершите текущий отчёт и начните новый.','miss');
    return;
  }
  /* Базовый код для дедупликации — как code_short в downloads.py: без GS
     и без весового хвоста 3103{вес} (для штучных — просто без GS). */
  var codeBase=raw.replace(/[\x1d\x1D]?3103\d{6}$/,'').trim();
  /* Повтор — по 24 символам (01+GTIN+21+серия): хвост кода у одного КМ
     от сканера к сканеру может отличаться. */
  var existingIdx=_valFindKey(_valKey24(codeBase));
  if(existingIdx>=0){
    _valDups++;
    _valSignal('dup');
    res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:rgba(232,166,48,.08);border:1px solid rgba(232,166,48,.15);color:var(--yellow)"><i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>Повторное сканирование — строка '+(existingIdx+1)+'</div>';
    _valFocusRow(existingIdx);
  }else{
    var weightG=wm?parseInt(wm[1],10):0;
    var card=cat.find(function(c){return c.gtin===gtin});
    /* Вес из AI 3103 сверяем с weightMin/weightMax карточки, если задана
       хотя бы одна граница. */
    if(requireWeight&&card&&(card.variableWeight==='true'||card.variableWeight===true)){
      var wMin=+(card.weightMin||0),wMax=+(card.weightMax||0);
      if((wMin||wMax)&&(weightG<wMin||(wMax&&weightG>wMax))){
        _fail('Вес '+_kg(weightG)+' кг вне диапазона карточки ('+_kg(wMin)+'–'+(wMax?_kg(wMax):'?')+' кг): '+esc(card.name||gtin));
        return;
      }
    }
    var newIdx=_valReport.length;
    /* goodsType фиксируем в записи: карточка позже может измениться, а по
       weight весовой с нулевой массой от штучного не отличить. */
    _valReport.push({code:codeBase,name:card?card.name:'',weight:weightG,gtin:gtin,
                     goodsType:requireWeight?'weight':'unit'});
    _valIdxAdd(newIdx);
    _valOk[newIdx]=raw;
    /* Единицы — по первому принятому коду (GTIN в отчёте один). */
    _valUnitMode=!requireWeight;
    var okMsg=requireWeight?(_kg(weightG)+' кг'):'1 шт';
    _valSignal('ok');
    res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:var(--green-bg);border:1px solid rgba(32,212,146,.15);color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Строка '+(newIdx+1)+': '+esc(card?card.name:gtin)+' — '+okMsg+'</div>';
    valUI();
    _valMaybeConfirmFirst(newIdx);
    return;
  }
  valUI();
}

/* Синонимы: режим _valCheckScanCommon определяет сам по карточке товара. */
function valCheckStandalone(raw){_valCheckScanCommon(raw);}

async function valLoad(){
  var did=$('valDl').value;if(!did)return;
  _valDlId=did;_valOk={};_valFails=[];_valDups=0;_valScanned=[];_valDlName=$('valDl').options[$('valDl').selectedIndex]?.text||'';_valTaskId=_activeTaskId||'';_valSavedSessId=null;_valFirstOk=false;
  _vdNewSession();
  _valFreshStart('validation:dl:'+did);
  if($('valResult'))$('valResult').innerHTML='';_valGismtInvalid={};
  try{
    var d=await(await fetch('/api/downloads/'+did)).json();
    _valReport=d.records||[];
    /* Дата производства — сохранённая для самой выгрузки, не спрашиваем заново. */
    _valSetProdDate(d.productionDate||'');
  }catch(e){toast('Ошибка загрузки','e');return}
  $('valCard').style.display='';
  $('valTable').style.display='';
  valUI();
  _valFsResetStatus();
  valFsToggle(true);   /* сканирование — сразу на весь экран (выход — Esc) */
  _valBindInput(valCheck);
}

function valBufCnt(){
  var v=($('valInput').value||'').trim();
  $('valBuf').textContent=v.length>10?'1 код':'0 кодов';
}

function valCheckAll(){
  var v=($('valInput').value||'').replace(/[\r\n;]+$/,'').trim();
  if(v.length<10){toast('Нет кода для проверки','e');return}  var fn=(_valMode==='standalone'||_valMode==='unit')?valCheckStandalone:valCheck;
  fn(v);$('valInput').value='';valBufCnt();$('valInput').focus();
}

function valCheck(raw){
  if(!raw||raw.length<10)return;
  /* Единая форма кода — как отсканирован, без GS/`;`: то, что сохранится
     в _valOk, потом уходит в отчёт о нанесении как sntin в этом же виде. */
  raw=_valNormalizeScan(raw);
  var res=$('valResult');
  /* Русские буквы в коде — код повреждён безвозвратно, не пропускаем. */
  if(/[А-Яа-яЁё]/.test(raw)){
    _valFails.push(raw);
    _valSignal('err');
    res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:var(--red-bg);border:1px solid rgba(239,82,82,.15);color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Сканер работает в русской раскладке — код повреждён.<br>Переключите раскладку на EN, а лучше настройте сам сканер: в его инструкции найдите служебный штрихкод настройки клавиатурной эмуляции и выберите раскладку <b>US English</b> (либо режим <b>ALT-кодов</b> — тогда раскладка ОС вообще перестанет влиять). Иначе часть символов («/» вместо «.», «?» вместо «,») подменяется незаметно.<br>Код: '+esc(raw.substring(0,24))+'</div>';
    valUI();
    return;
  }
  _valScanned.push(raw);
  if(!_valHasCrypto(raw)){
    _valFails.push(raw);_valSignal('err');
    res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:var(--red-bg);border:1px solid rgba(239,82,82,.15);color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>'+_VAL_NO_CRYPTO+esc(raw.substring(0,31))+'</div>';
    valUI();return;
  }
  var s24=raw.replace(/[\x1d\x1D]/g,'').replace(/;$/,'').substring(0,24);
  var fi=_valFindKey(s24);
  if(fi>=0){
    if(_valOk[fi]){
      _valDups++;
      _valSignal('dup');
      res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:rgba(232,166,48,.08);border:1px solid rgba(232,166,48,.15);color:var(--yellow)"><i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>Дубль — строка '+(fi+1)+'</div>';
      _valFocusRow(fi);
    }else{
      var r=_valReport[fi];
      /* Проверка диапазона веса — по весу из записи выгрузки (r.weight). */
      var card=cat.find(function(c){return c.gtin===r.gtin});
      if(card&&(card.variableWeight==='true'||card.variableWeight===true)){
        var wMin=+(card.weightMin||0),wMax=+(card.weightMax||0);
        var wG=+(r.weight||0);
        if((wMin||wMax)&&(wG<wMin||(wMax&&wG>wMax))){
          _valFails.push(raw);
          _valSignal('err');
          res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:var(--red-bg);border:1px solid rgba(239,82,82,.15);color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Вес '+_kg(wG)+' кг вне диапазона карточки ('+_kg(wMin)+'–'+(wMax?_kg(wMax):'?')+' кг): '+esc(r.name||'')+'</div>';
          valUI();
          return;
        }
      }
      _valOk[fi]=raw;
      _valFirstPending=fi;
      _valChangedRow=fi;   // перерисовать только эту строку, см. valUI
      _valSignal('ok');
      res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:var(--green-bg);border:1px solid rgba(32,212,146,.15);color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Строка '+(fi+1)+': '+esc(r.name||'')+' — '+_kg(r.weight)+' кг</div>'

    }
  }else{
    _valFails.push(raw);
    _valSignal('miss');
    res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:rgba(155,123,234,.10);border:1px solid rgba(155,123,234,.30);color:var(--violet)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Не из этой партии — не найден в выгрузке: '+esc(raw.substring(0,24))+'</div>'
  }
  valUI(_valChangedRow);
  _valChangedRow=null;
  if(_valFirstPending!==null){var _fp=_valFirstPending;_valFirstPending=null;_valMaybeConfirmFirst(_fp)}
}

/* Проверка кодов в ГИС МТ (True API /cises/check): подлинность полного кода
 * с крипто-хвостом, до 1000 кодов за запрос. Только по кнопке 🛰 — метод не
 * рассчитан на вызов при каждом скане. */
async function valCheckGismt(){
  var codes=Object.values(_valOk).filter(Boolean);
  if(!codes.length){toast('Нет проверенных кодов для сверки','e');return}
  if(codes.length>20000){toast('Слишком много кодов для сверки за раз (максимум 20000, отсканировано '+codes.length+')','e');return}
  var btn=$('valGismtBtn');var orig=btn.textContent;
  btn.disabled=true;
  /* ГИС МТ принимает по 1000 кодов не чаще раза в 2 с — сервер шлёт частями */
  var parts=Math.ceil(codes.length/1000);
  btn.textContent=parts>1?('Сверка '+codes.length+' КМ (~'+Math.ceil(parts*2.5)+' с)...'):'Сверка...';
  /* Истёк токен — _autoReauth и один повтор (как в rSend/ccSend/oCreate). */
  try{
    for(var attempt=0;attempt<2;attempt++){
    var r=await(await fetch('/api/suz/cises/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({codes:codes})})).json();
    if(!r.ok){
      var err=r.error||'';
      if(_isTokenExpiredError(err)&&attempt===0){
        toast('Обновляю токен...','s');
        var reok=await _autoReauth();
        if(reok)continue;
      }
      toast(''+(err||'Не удалось проверить коды'),'e');
      if(r.attempts&&r.attempts.length){
        setTimeout(function(){alert('Сверка с ГИС МТ — ни один путь не сработал:\n\n'+r.attempts.map((a,i)=>(i+1)+'. '+a).join('\n'));},50);
      }
      return;
    }
    break;
    }
    _valGismtInvalid={};
    if(r.result===true){
      toast('Все '+(r.quantity||codes.length)+' код(ов) подтверждены в ГИС МТ','s');
    }else if(r.result===false&&r.invalidCodes&&r.invalidCodes.length){
      r.invalidCodes.forEach(function(c){_valGismtInvalid[c]=true});
      toast(''+r.invalidCodes.length+' из '+codes.length+' код(ов) НЕ найдены в ГИС МТ — отмечены в таблице','e');
    }else if(r.result===false){
      codes.forEach(function(c){_valGismtInvalid[c]=true});
      toast('Ни один код не подтверждён в ГИС МТ','e');
    }
    valUI();
  }catch(e){toast(''+e.message,'e')}
  finally{btn.disabled=false;btn.textContent=orig}
}
function _valReindexOkAfterRemove(idx){
  /* После splice ключи _valOk (индексы _valReport) за idx сдвигаем на 1. */
  var newOk={};
  Object.keys(_valOk).forEach(function(k){
    var ki=+k;
    if(ki<idx)newOk[ki]=_valOk[k];
    else if(ki>idx)newOk[ki-1]=_valOk[k];
  });
  _valOk=newOk;
}

/* Удаление строки: из выгрузки — только снимаем отметку (запись — то, что
 * взвешено); без выгрузки — удаляем строку целиком. */
async function valDelRow(i){
  if(!await confirmDialog('Удалить эту строку из валидации?'))return;
  if(_valMode==='dl'){
    delete _valOk[i];
  }else{
    _valReport.splice(i,1);
    _valReindexOkAfterRemove(i);
  }
  valUI();
}

/* Масса — кг с тремя знаками; хранится в граммах (как в AI 3103). */
function _kg(g){return ((+g||0)/1000).toFixed(3)}
/* Масса принятых, г. Весовой — из кода/весов; штучный (веса в коде нет) —
   вес штуки из карточки. В строки отчёта не пишется: r.weight — это AI 3103. */
function _valMassG(){
  var g=0,uc={};
  for(var i in _valOk){
    var r=_valReport[i];if(!r)continue;
    var w=+(r.weight||0);
    if(!w&&r.goodsType!=='weight'){var gt=r.gtin||'';if(!(gt in uc))uc[gt]=_cardUnitG(gt);w=uc[gt]}
    g+=w;
  }
  return g;
}
function valUI(changed){
  var total=_valReport.length,ok=Object.keys(_valOk).length;
  /* Сумма веса (для штучного режима — количество, см. _valUnitMode). */
  var wgtG=_valMassG();
  var wgtKg=(wgtG/1000).toFixed(3);
  /* Стат-карточки */
  $('valStatTotal').textContent=total;
  $('valStatOk').textContent=ok;
  /* valStatFail/valStatDup может не быть в вёрстке — проверяем на null. */
  if($('valStatFail'))$('valStatFail').textContent=_valFails.length;
  if($('valStatDup'))$('valStatDup').textContent=_valDups;
  $('valStatWgt').textContent=_valUnitMode?ok:wgtKg;
  if($('valStatWgtLabel'))$('valStatWgtLabel').innerHTML=(_valUnitMode?'шт ':'кг ')+'<i class="ic ic-xs ic-check"></i>';
  $('valStats').textContent=ok+' / '+total;
  _valFsUpdate();
  $('valBar').style.width=(total?Math.round(ok/total*100):0)+'%';
  if($('valMassColHeader'))$('valMassColHeader').textContent=_valUnitMode?'Шт':'Масса, кг';
  if($('valTotalKgLabel'))$('valTotalKgLabel').innerHTML=_valUnitMode?('шт'+(wgtG>0?' <span class="val-total-kg2">· '+wgtKg+' кг</span>':'')):'кг';
  /* Итого под таблицей */
  var tr=$('valTotalRow');
  if(tr){
    if(ok>0||_valFails.length>0){
      tr.style.display='flex';
      $('valTotalOk').textContent=ok;
      $('valTotalAll').textContent=total;
      $('valTotalKg').textContent=_valUnitMode?ok:wgtKg;
      if($('valTotalBar'))$('valTotalBar').style.width=(total?Math.round(ok/total*100):0)+'%';
    }else{tr.style.display='none'}
  }
  /* Таблица: известна изменённая строка — правим только её, добавилась в
     конец — дописываем; иначе (удаление, загрузка, ГИС МТ) перерисовываем всё. */
  var tb=$('valTB');
  if(tb){
    /* Постранично (по 25): страницу перерисовываем целиком, строку скана —
       точечно; скан с другой страницы — переходим на неё. */
    var n=_valReport.length,per=_valPg.perPage||PAGE_SIZE;
    var target=null;
    if(typeof changed==='number')target=changed;
    else if(n===_valPrevLen+1&&_valPrevLen>0)target=n-1;
    if(target!=null&&per!==Infinity){
      var tp=Math.floor(target/per)+1;
      if(tp!==_valPg.page){_valPg.page=tp;changed=null}
    }
    _valPrevLen=n;
    var idx=[];for(var k=0;k<n;k++)idx.push(k);
    var pg=_paginate(idx,_valPg),from=pg.slice.length?pg.slice[0]:0;
    var rows=tb.children;
    if(typeof changed==='number'&&rows.length===pg.slice.length&&changed>=from&&changed<from+rows.length){
      rows[changed-from].outerHTML=_valRowHtml(changed);
    }else{
      var h='';
      for(var i=0;i<pg.slice.length;i++)h+=_valRowHtml(pg.slice[i]);
      tb.innerHTML=h;
    }
    _renderPagination('valPgBox',_valPg,pg.totalPages,'valGoPage');
  }
  _vdTouch();
}
var _valPg={page:1},_valPrevLen=0;
/* Повторный скан: открываем страницу с уже принятым кодом, прокручиваем
   к его строке и подсвечиваем её. Через setTimeout — после скана ещё
   вызывается valUI(), и подсветка не должна попасть под перерисовку. */
var _valHlT=null;
function _valFocusRow(idx){
  setTimeout(function(){
    var per=_valPg.perPage||PAGE_SIZE;
    var tp=per===Infinity?1:Math.floor(idx/per)+1;
    if(tp!==_valPg.page){_valPg.page=tp;_valPrevLen=_valReport.length;valUI()}
    var tb=$('valTB');if(!tb)return;
    var from=per===Infinity?0:(tp-1)*per,row=tb.children[idx-from];if(!row)return;
    [].forEach.call(tb.querySelectorAll('.vtr-hl'),function(r){r.classList.remove('vtr-hl')});
    void row.offsetWidth;   /* перезапуск анимации при повторе той же строки */
    row.classList.add('vtr-hl');
    clearTimeout(_valHlT);_valHlT=setTimeout(function(){row.classList.remove('vtr-hl')},4000);
    var fs=$('valFs');
    if(!fs||fs.style.display==='none'){try{row.scrollIntoView({block:'center',behavior:'smooth'})}catch(e){row.scrollIntoView()}}
  },0);
}
function valGoPage(p){_valPg.page=p;_valPrevLen=_valReport.length;valUI();}

/* Одна строка таблицы валидации. Вынесено из valUI, чтобы ту же разметку
   можно было подставить точечно, не трогая остальные строки. */
function _valRowHtml(i){
  var r=_valReport[i],m=_valOk[i],sc=m||'';
  var gismtBad=m&&_valGismtInvalid[m];
  var scExtra=sc&&sc.length>24
    ? '<div class="vtr-full">полный: '+_codeHtml(sc)+'</div>'
    : '';
  var wVal=_valUnitMode?(m?1:0):_kg(r.weight);
  var wCell=m?'<b class="vtr-w ok">'+wVal+'</b>':'<span class="vtr-w">'+wVal+'</span>';
  var st=gismtBad
      ? '<span class="vtr-st bad" title="ГИС МТ не подтвердил этот код — проверьте подлинность"><i class="ic ic-xs ic-x-circle"></i>Не подтверждён</span>'
      : (m?'<span class="vtr-st ok"><i class="ic ic-xs ic-check"></i>Принят</span>'
          :'<span class="vtr-st wait"><i class="ic ic-xs ic-clock"></i>Ожидает</span>');
  return '<tr class="vtr'+(gismtBad?' is-bad':(m?' is-ok':''))+'">'
    +'<td class="tc tm vtr-n">'+(i+1)+'</td>'
    +'<td class="tc">'+st+'</td>'
    +'<td class="tm vtr-code"><div class="vtr-c24">'+_codeHtml((r.code||'').substring(0,24))+'</div>'+scExtra+'</td>'
    +'<td class="trunc vtr-name">'+esc(r.name||'—')+'</td>'
    +'<td class="tc tm">'+wCell+'</td>'
    +'<td class="tc" onclick="event.stopPropagation()"><button type="button" class="btn btn-d btn-sm vtr-del" onclick="valDelRow('+i+')" title="Удалить строку"><i class="ic ic-trash"></i></button></td>'
    +'</tr>';
}

function valCsv(){
  if(!(_currentUser&&_currentUser.role==='admin')){toast('Скачивать отчёты валидации может только администратор','e');return}
  /* Полный код и вес в граммах; первая строка — сразу заголовок.
     Код без esc(): это текстовый файл, не HTML. Колонка веса — только
     если в отчёте есть весовой товар. */
  var rows=[], hasWeight=false;
  for(var i=0;i<_valReport.length;i++){
    if(_valOk[i]&&(_valReport[i].weight||0)>0){hasWeight=true;break}
  }
  rows.push('\ufeff\u041a\u043e\u0434'+(hasWeight?';\u041c\u0430\u0441\u0441\u0430_\u0433':''));
  for(var j=0;j<_valReport.length;j++){
    if(_valOk[j]){
      var r=_valReport[j],sc=_valOk[j]||'';
      rows.push(sc+(hasWeight?';'+(r.weight||0):''));
    }
  }
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([rows.join('\n')],{type:'text/csv;charset=utf-8'}));a.download='validation_'+new Date().toISOString().substring(0,10)+'.csv';a.click()
}

async function valToReport(){
  /* Сначала сохраняем текущую сессию на сервер */
  if(_valReport.length&&Object.keys(_valOk).length){
    await valSave({keepOpen:true});
  }
  nav('report');
  await _secReady;
  $('rSrc').value='validation';rToggle();
  /* Выбираем ИМЕННО этот отчёт (только что сохранённый или открытый), а
     не первый в списке — см. _valPickSessInSelect в valsessions.js. */
  if(!_valSavedSessId){toast('Сначала сохраните отчёт валидации','e');return}
  if(!_valPickSessInSelect('rValSel',_valSavedSessId,rValSelChanged))return;
  /* Префилл товарной группы из каталога */
  var first=_valReport.find(function(r,i){return _valOk[i]});
  if(first&&first.gtin){
    var card=cat.find(function(c){return c.gtin===first.gtin});
    if(card&&card.productGroup)$('rPG').value=card.productGroup;
  }
  toast(''+Object.keys(_valOk).length+' кодов → Нанесение','s');
}

async function valToCirc(){
  if(_valReport.length&&Object.keys(_valOk).length){await valSave({keepOpen:true});}
  nav('circ');
  await _secReady;
  $('ccSrc').value='validation';ccToggle();
  if(!_valSavedSessId){toast('Сначала сохраните отчёт валидации','e');return}
  if(!_valPickSessInSelect('ccValSel',_valSavedSessId,ccValSelChanged))return;
  toast(''+Object.keys(_valOk).length+' кодов → Ввод в оборот','s');
}

/* Скан приходит в само поле ввода, без глобального перехвата нажатий
   (иначе скан обрабатывается дважды). Раскладку исправляет
   Scanner.attachInput по физической клавише. */
document.addEventListener('DOMContentLoaded', function(){
  if(typeof Scanner==='undefined')return;
  Scanner.attachInput(document.getElementById('valInput'));
});
