/* * static/js/labels-print.js — часть 6/6 модуля «этикетки»: печать партии.
 * Шесть файлов — классические <script> с общими глобалами: порядок
 * подключения в index.html не менять, имена var/function уникальны по всем шести.
 * ══ */
/* ══ ПЕЧАТЬ ПАРТИИ ══
 * Товар и количество приходят из «Остатка КМ» (sqSendToPrinter в orders.js). */
var _lblPendingPrint=null; // {gtin,name,qty} | null

/* Единственное место, решающее состояние кнопки «Печать» и сводки над ней. */
function _lblRenderPendingPrint(){
  var box=$('lblPendingPrintSummary'),btn=$('lblPrintBtn'),hero=$('lpHero');
  if(!box)return;
  if(!_lblPendingPrint||!_lblPendingPrint.gtin||!_lblPendingPrint.qty){
    box.innerHTML='<span class="lp-prod-ic"><i class="ic ic-box"></i></span><div class="lp-prod-t"><div class="lp-prod-empty">Товар не выбран</div><div class="lp-prod-sub">Откройте «Остаток КМ» и нажмите «На принтер» у нужного товара.</div></div>';
    if(hero)hero.classList.add('is-empty');
    if(btn)btn.disabled=true;
    _lblPrintTotal();
    _lblFactsSchedule();
    return;
  }
  box.innerHTML='<div class="lp-prod-q"><b>'+(+_lblPendingPrint.qty)+'</b><span>шт.</span></div>'
    +'<div class="lp-prod-t"><div class="lp-prod-n" title="'+esc(_lblPendingPrint.name||'')+'">'+esc(_lblPendingPrint.name||_lblPendingPrint.gtin)+'</div>'
    +'<div class="lp-prod-tags"><span class="lp-prod-g">GTIN '+esc(_lblPendingPrint.gtin)+'</span><span class="lp-prod-g lp-stock" id="lpStock"></span></div></div>';
  if(hero)hero.classList.remove('is-empty');
  if(btn)btn.disabled=false;
  _lblPrintTotal();
  _lblFactsSchedule();
  _lblStockRefresh();
}
/* Подпись на кнопке: сколько этикеток выйдет всего (коды × копии). */
function _lblPrintTotal(){
  var t=$('lblPrintBtnT');if(!t)return;
  var q=_lblPendingPrint&&_lblPendingPrint.qty?+_lblPendingPrint.qty:0;
  var c=Math.max(1,+($('lblPrintCopies')||{}).value||1);
  var n=q*c;
  t.textContent=n?('Печать · '+n+' '+_lblPlural(n,'этикетка','этикетки','этикеток')):'Печать';
  /* Итог над кнопкой и из чего он складывается. */
  var sn=$('lpSumN'),sw=$('lpSumW'),sd=$('lpSumD');
  if(sn)sn.textContent=n;
  if(sw)sw.textContent=_lblPlural(n,'этикетка','этикетки','этикеток');
  if(sd){
    if(!q){sd.textContent='Выберите товар в «Остатке КМ»';}
    else{
      var pr=$('lblPrintPrinter'),pn=pr&&pr.selectedIndex>=0&&pr.value?pr.options[pr.selectedIndex].text:'';
      sd.textContent=q+' '+_lblPlural(q,'код','кода','кодов')+' × '+c+' '+_lblPlural(c,'копия','копии','копий')+(pn?' · принтер «'+pn+'»':'');
    }
  }
}
function _lblPlural(n,a,b,c){n=Math.abs(n)%100;var n1=n%10;if(n>10&&n<20)return c;if(n1>1&&n1<5)return b;if(n1===1)return a;return c}
function lblCopiesStep(d){
  var el=$('lblPrintCopies');if(!el)return;
  el.value=Math.max(1,Math.min(99,(+el.value||1)+d));
  _lblPrintTotal();
}
/* Вызывается из sqSendToPrinter() в orders.js. */
function lblSetPendingPrint(gtin,name,qty){
  _lblPendingPrint={gtin:gtin,name:name||gtin,qty:qty};
  _lblRenderPendingPrint();
  lblPartyRefresh();
}
async function lblPrintPop(){
  await lLblTemplates();
  await lLblPrinters();
  var selT=$('lblPrintTpl'),selP=$('lblPrintPrinter');
  if(selT)selT.innerHTML=lblTemplates.map(function(t){return '<option value="'+t.id+'">'+esc(t.name)+' ('+t.widthMm+'×'+t.heightMm+' мм)</option>'}).join('')||'<option value="">Нет шаблонов</option>';
  if(selP)selP.innerHTML=lblPrinters.map(function(p){return '<option value="'+p.id+'">'+esc(p.name)+'</option>'}).join('')||'<option value="">Нет принтеров</option>';
  _lblFillTimeSelects();
  _lblMakeValRestore();
  _lblPrnLast='';   /* свежая проверка связи с принтером при каждом входе */
  /* Дата производства всегда сбрасывается на сегодня: прошлое значение легко
     принять за актуальное для новой партии. */
  if($('lblProdDate'))$('lblProdDate').value=new Date().toISOString().substring(0,10);
  _lblToggleProdDt();
  lblPrintMediaRefresh();
  _lblPrnLast='';
  _lblRenderPendingPrint();
}
/* Сохранённые размеры этикеток принтера (PrinterIn.media). Нет ни одного —
 * список прячется, печать идёт с размерами из настроек принтера. */
function lblPrintMediaRefresh(){
  var wrap=$('lblPrintMediaWrap'),sel=$('lblPrintMedia'),pid=$('lblPrintPrinter');
  if(!wrap||!sel||!pid)return;
  var p=lblPrinters.find(function(x){return x.id===pid.value});
  var media=(p&&p.media)||[];
  /* Нет размеров — шаблон на всю строку. */
  var tw=$('lblPrintTplWrap');if(tw)tw.classList.toggle('lp-span2',!media.length);
  if(!media.length){wrap.style.display='none';sel.innerHTML='';return}
  wrap.style.display='';
  /* «По умолчанию» — только если отличается от media[0] (обычно размеры
     принтера берутся из неё, и пункты дублировались бы). */
  var first=media[0]||{};
  var sameAsFirst=(Number(first.widthMm)===Number(p.widthMm)&&Number(first.heightMm)===Number(p.heightMm));
  var opts=media.map(function(m){
    return '<option value="'+esc(m.name)+'">'+esc(m.name)+' — '+m.widthMm+'×'+m.heightMm+' мм'
      +((m.marginLeftMm||m.marginRightMm)?' (поля '+(m.marginLeftMm||0)+'/'+(m.marginRightMm||0)+')':'')+'</option>';
  }).join('');
  sel.innerHTML=(sameAsFirst?'':'<option value="">По умолчанию ('+(p.widthMm||0)+'×'+(p.heightMm||0)+' мм)</option>')+opts;
  _lblMediaForTpl();
}
/* Размер этикетки под шаблон: у принтера есть рулон того же размера, что
   шаблон, — выбираем его; нет — размер принтера по умолчанию (первый пункт). */
function _lblMediaForTpl(){
  var sel=$('lblPrintMedia'),wrap=$('lblPrintMediaWrap'),pid=$('lblPrintPrinter');
  if(!sel||!wrap||wrap.style.display==='none'||!pid)return;
  var p=lblPrinters.find(function(x){return x.id===pid.value});
  var tid=$('lblPrintTpl')&&$('lblPrintTpl').value;
  var tpl=(typeof lblTemplates!=='undefined'?lblTemplates:[]).find(function(t){return t.id===tid});
  var hit=null;
  if(p&&tpl)hit=(p.media||[]).find(function(m){
    return Math.abs((+m.widthMm||0)-(+tpl.widthMm||0))<0.05&&Math.abs((+m.heightMm||0)-(+tpl.heightMm||0))<0.05});
  sel.selectedIndex=0;
  if(hit)for(var i=0;i<sel.options.length;i++){if(sel.options[i].value===hit.name){sel.selectedIndex=i;break}}
  _lblFactsSchedule();
}
/* Строка партии — одна этикетка, поля через ';' (или Tab):
 * code;name;gtin;price;weight;date;composition;gostTu;storageConditions;
 * energyValue;calories;additionalInfo. Затем запись донасыщается из карточки
 * (cat[]) по GTIN колонки или из кода (AI 01); явные значения строки приоритетнее. */
function _lblGtinFromCode(code){
  var m=String(code||'').match(/^01(\d{14})/);
  return m?m[1]:'';
}
/* Заглушки Национального каталога («отсутствует», «-» и т.п.) считаем пустыми —
   поле не печатается. Серверная копия — is_meaningful_value в suz_client.py. */
var LBL_PLACEHOLDER_VALUES=['отсутствует','отсутствуют','не указано','не указан','не указана',
  'нет данных','нет','н/д','нд','не применимо','не требуется','не установлено','не установлен',
  'информация отсутствует','-','—','--','0','null','none','n/a','na'];
function _lblIsMeaningful(v){
  var s=String(v==null?'':v).trim().toLowerCase().replace(/\.+$/,'');
  return !!s&&LBL_PLACEHOLDER_VALUES.indexOf(s)<0;
}
/* Масса нетто → "1,500 кг" (три знака). Пересчитываются только массовые
 * единицы; "шт", "мл", "л" печатаются как есть — плотность неизвестна. */
var LBL_WEIGHT_TO_KG={'мг':0.000001,'г':0.001,'кг':1,'т':1000};
function _lblFormatWeightKg(value,unit){
  var m=String(value==null?'':value).replace(',','.').match(/-?\d+(?:\.\d+)?/);
  if(!m)return '';
  var n=parseFloat(m[0]);
  if(!isFinite(n)||n<=0)return '';
  var u=String(unit||'г').trim().toLowerCase();
  var k=LBL_WEIGHT_TO_KG[u];
  if(k===undefined)return m[0].replace('.',',')+(u?' '+u:''); /* не масса — как есть */
  return (n*k).toFixed(3).replace('.',',')+' кг';
}
function _lblEnrichFromCatalog(rec){
  var gtin=rec.gtin||_lblGtinFromCode(rec.code);
  if(!gtin)return rec;
  var card=(typeof cat!=='undefined'?cat:[]).find(function(c){return c.gtin===gtin});
  if(!card)return rec;
  if(!rec.gtin)rec.gtin=gtin;
  var fromCard={
    name:card.name,
    /* Вес из карточки — только для постоянной массы: у variableWeight он у
       каждой упаковки свой. */
    weight:(String(card.variableWeight)==='true'?'':_lblFormatWeightKg(card.weight,card.unit)),
    price:card.retailPricePerUnit||card.retailPricePerKg,
    composition:card.composition,
    gostTu:card.gostTu,
    storageConditions:card.storageConditions,
    energyValue:card.energyValue,
    calories:card.calories,
    additionalInfo:card.additionalInfo,
    shelfLifeLabel:card.shelfLifeLabel
  };
  Object.keys(fromCard).forEach(function(k){
    if((rec[k]===undefined||rec[k]==='')&&_lblIsMeaningful(fromCard[k]))rec[k]=String(fromCard[k]);
  });
  /* Заглушки чистим и в значениях самой строки. */
  Object.keys(rec).forEach(function(k){
    if(k!=='code'&&!_lblIsMeaningful(rec[k]))rec[k]='';
  });
  return rec;
}
/* Время производства — <select> часов/минут вместо input[type=time]
 * (барабан нативного поля неудобен). */
function _lblFillTimeSelects(){
  var hSel=$('lblProdHour'),mSel=$('lblProdMin');
  if(hSel&&!hSel.options.length){
    var ho='';for(var h=0;h<24;h++){var hh=String(h).padStart(2,'0');ho+='<option value="'+hh+'">'+hh+'</option>'}
    hSel.innerHTML=ho;
  }
  if(mSel&&!mSel.options.length){
    var mo='';for(var m=0;m<60;m++){var mm=String(m).padStart(2,'0');mo+='<option value="'+mm+'">'+mm+'</option>'}
    mSel.innerHTML=mo;
  }
  /* Опции строятся один раз, значение сбрасывается на 08:00 при каждом вызове. */
  if(hSel)hSel.value='08';
  if(mSel)mSel.value='00';
}
/* Есть ли в шаблоне поля, зависящие от даты производства (включая штрихкоды
 * productionDateShort/gtinDate). Нет — блок ввода даты прячется. */
function _lblTplUsesProdDt(tpl){
  if(!tpl)return false;
  var deps={productionDate:1,productionTime:1,expiryDate:1,productionDateShort:1,gtinDate:1,partyNumber:1};
  return (tpl.fields||[]).some(function(f){return !!deps[f.binding]});
}
function _lblToggleProdDt(){
  var wrap=$('lblProdDtWrap');if(!wrap)return;
  var tid=$('lblPrintTpl')&&$('lblPrintTpl').value;
  var tpl=lblTemplates.find(function(t){return t.id===tid});
  wrap.style.display=_lblTplUsesProdDt(tpl)?'':'none';
  _lblMediaForTpl();
  lblPartyRefresh();
}

/* ISO-дата + N дней; арифметика в UTC, чтобы перевод часов не сдвигал день. */
function _lblAddDaysIso(iso,days){
  var p=String(iso||'').split('-').map(Number);
  if(p.length!==3||p.some(isNaN))return '';
  var dt=new Date(Date.UTC(p[0],p[1]-1,p[2]));
  dt.setUTCDate(dt.getUTCDate()+days);
  return dt.getUTCFullYear()+'-'+String(dt.getUTCMonth()+1).padStart(2,'0')+'-'+String(dt.getUTCDate()).padStart(2,'0');
}
/* Кегль пт <-> мм (1 пт = 25.4/72 мм). В шаблоне хранится fontMm, пункты —
   только в интерфейсе; 0.1 пт меньше точки принтера на 203 dpi. */
var LBL_PT_MM=25.4/72;
function _lblPtToMm(pt){var v=Number(pt);return isFinite(v)?Math.round(v*LBL_PT_MM*100)/100:undefined}
function _lblMmToPt(mm){var v=Number(mm);return isFinite(v)?Math.round(v/LBL_PT_MM*10)/10:''}
function _lblFormatDateRu(iso){
  var p=String(iso||'').split('-');
  return p.length===3?(p[2]+'.'+p[1]+'.'+p[0]):(iso||'');
}
/* ДДММГГ (2026-08-27 -> "270826") для штрихкода и QR; короткий год экономит
   ширину Code128. */
function _lblFormatDateShort(iso){
  var p=String(iso||'').split('-');
  return p.length===3?(p[2]+p[1]+p[0].slice(-2)):'';
}
/* GTIN-14 с ведущим нулём → 13 цифр, как strip_gtin_zero в tspl.py. */
function _lblGtin13(gtin){
  var g=String(gtin||'');
  return (g.length===14&&g.charAt(0)==='0')?g.slice(1):g;
}
/* ══ РАЗБОР ОДНОЙ СТРОКИ ПАРТИИ НА КОЛОНКИ ══
 * split(';') нельзя: в серийнике и крипто КМ бывает ';'. Порядок: Tab (в КМ
 * его не бывает) → конец кода по GS + "93" + 4 символа крипто → иначе ';'
 * (результат проверяет _lblBatchIssues). */
var LBL_GS='\u001d';
function _lblSplitBatchLine(line){
  if(line.indexOf('\t')>-1)return line.split('\t');
  var gs=line.indexOf(LBL_GS);
  if(gs>-1&&line.substr(gs+1,2)==='93'){
    /* Конец кода — фиксированно: GS(1) + "93"(2) + крипто(4). */
    var end=gs+7;
    var code=line.slice(0,end);
    var rest=line.slice(end);
    /* ';' сразу после кода — граница колонок, а не пустая колонка. */
    if(rest.charAt(0)===';')rest=rest.slice(1);
    return [code].concat(rest===''?[]:rest.split(';'));
  }
  return line.split(';');
}
/* Проверка перед печатью на явные признаки разъехавшихся колонок
 * (принтер о таком не сообщает). Необязательные поля не проверяем. */
function _lblBatchIssues(records){
  var out=[];
  (records||[]).forEach(function(rec,i){
    var n=i+1,gtin=String(rec.gtin||'').trim(),code=String(rec.code||'').trim();
    if(gtin&&!/^\d{13,14}$/.test(gtin)){
      out.push('строка '+n+': в колонке GTIN не число — «'+gtin.slice(0,30)+'»');
    }else if(code&&/^01\d{14}/.test(code)){
      var fromCode=_lblGtinFromCode(code);
      if(gtin&&fromCode&&_lblGtin13(gtin)!==_lblGtin13(fromCode)){
        out.push('строка '+n+': GTIN в колонке ('+gtin+') не совпадает с GTIN внутри кода маркировки ('+fromCode+')');
      }
    }
    if(code&&!/^01\d{14}/.test(code)&&code.length>20){
      out.push('строка '+n+': код маркировки не начинается с «01» и 14 цифр');
    }
  });
  return out;
}
function _lblParseBatch(text){
  var lines=(text||'').split(/\r?\n/).map(function(s){return s.trim()}).filter(Boolean);
  var keys=['code','name','gtin','price','weight','date','composition','gostTu','storageConditions','energyValue','calories','additionalInfo'];
  /* Дата и время производства — одни на всю партию. */
  var prodIso=($('lblProdDate')&&$('lblProdDate').value)||'';
  var ph=($('lblProdHour')&&$('lblProdHour').value)||'08';
  var pm=($('lblProdMin')&&$('lblProdMin').value)||'00';
  var prodTime=ph+':'+pm+':00';
  return lines.map(function(line){
    var parts=_lblSplitBatchLine(line);
    var rec={};
    keys.forEach(function(k,i){if(parts[i]!==undefined)rec[k]=parts[i].trim()});
    rec=_lblEnrichFromCatalog(rec);
    /* Вес из колонки — к тому же виду, что из карточки; без единицы — граммы. */
    if(rec.weight)rec.weight=_lblFormatWeightKg(rec.weight,(String(rec.weight).match(/[а-яa-z]+/i)||['г'])[0]);
    if(prodIso){
      rec.productionDate=_lblFormatDateRu(prodIso);
      rec.productionTime=prodTime;
      /* «Годен до» — по сроку годности карточки (_parseShelfLifeDays из report.js). */
      var gtin=rec.gtin||_lblGtinFromCode(rec.code);
      var card=gtin&&(typeof cat!=='undefined'?cat:[]).find(function(c){return c.gtin===gtin});
      var days=(card&&card.shelfLife)?_parseShelfLifeDays(card.shelfLife):null;
      if(days)rec.expiryDate=_lblFormatDateRu(_lblAddDaysIso(prodIso,days));
      /* Машиночитаемые поля для штрихкодов — обычные ключи записи.
         gtinDate — только при обеих частях, половинку кода не печатаем. */
      rec.productionDateShort=_lblFormatDateShort(prodIso);
      var g13=_lblGtin13(gtin);
      if(g13&&rec.productionDateShort)rec.gtinDate=g13+rec.productionDateShort;
    }
    return rec;
  });
}
/* Подтверждение печати с картинкой первой этикетки. Promise<boolean>. */
function _lblConfirmWithPreview(tid,pid,rec,recCount,copies){
  return new Promise(function(resolve){
    var ov=$('lblPrintConfirmModal');
    if(!ov){resolve(confirm('Будет напечатано '+(recCount*copies)+' этикеток. Продолжить?'));return}
    var total=recCount*copies;
    $('lblPcSummary').textContent=total+' эт. ('+recCount+' зап. × '+copies+' коп.)';
    $('lblPcImg').innerHTML='<div style="color:var(--text-dim);padding:20px 0;text-align:center">Рисую этикетку...</div>';
    ov.classList.add('open');
    var body={record:rec,scale:4};
    if(pid)body.printerId=pid;
    var mediaSel=$('lblPrintMedia');
    if(mediaSel&&mediaSel.value)body.mediaName=mediaSel.value;
    fetch('/api/labels/'+tid+'/preview-image',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      .then(function(r){return r.json()})
      .then(function(r){
        var b=$('lblPcImg');if(!b)return;
        if(!r.ok){b.innerHTML='<div style="color:var(--red);padding:8px 0"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>Не удалось нарисовать этикетку: '+esc(r.error||'')+'<br><span style="color:var(--text-dim)">Печать всё ещё можно запустить — но лучше сначала разобраться, почему не строится.</span></div>';return}
        b.innerHTML='<div style="font-size:11px;color:var(--text-dim);margin-bottom:6px">Первая этикетка партии, '+r.widthMm+'×'+r.heightMm+' мм, '+r.dpi+' dpi</div>'
          +'<img src="data:image/png;base64,'+r.imagePng+'" alt="Предпросмотр этикетки" style="width:100%;max-width:380px;max-height:52vh;object-fit:contain;border:1px solid var(--border);border-radius:var(--r2);background:#fff">'
          +(r.clipped?'<div style="font-size:11px;color:var(--red);margin-top:4px"><i class="ic ic-warn" style="vertical-align:-3px;margin-right:4px"></i>Часть содержимого выходит за границы этикетки и не напечатается.</div>':'');
      })
      .catch(function(e){var b=$('lblPcImg');if(b)b.innerHTML='<div style="color:var(--red);padding:8px 0"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>'+esc(e.message||e)+'</div>'});
    var okBtn=$('lblPcOk'),cancelBtn=$('lblPcCancel');
    function done(v){
      okBtn.removeEventListener('click',onOk);
      cancelBtn.removeEventListener('click',onCancel);
      ov.classList.remove('open');
      resolve(v);
    }
    function onOk(){done(true)}
    function onCancel(){done(false)}
    okBtn.addEventListener('click',onOk);
    cancelBtn.addEventListener('click',onCancel);
  });
}
async function lblPrintRun(){
  var tid=$('lblPrintTpl').value,pid=$('lblPrintPrinter').value;
  if(!tid||!pid){toast('Выберите шаблон и принтер','e');return}
  if(!_lblPendingPrint||!_lblPendingPrint.gtin||!_lblPendingPrint.qty){
    toast('Нет выбранного товара — откройте «Остаток КМ» и нажмите «На принтер»','e');return
  }
  var gtin=_lblPendingPrint.gtin,name=_lblPendingPrint.name,qty=_lblPendingPrint.qty;
  var copies=+$('lblPrintCopies').value||1;
  var actor=(_currentUser?_currentUser.login:'');
  var btn=$('lblPrintBtn');btn.disabled=true;var orig=btn.innerHTML;btn.textContent='Получаю коды...';
  var reservationId=null;
  try{
    /* Шаг 1 — бронь кодов из остатка. */
    var rr=await(await fetch('/api/pool/reserve',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({gtin:gtin,quantity:qty,userId:(_currentUser?_currentUser.id:''),role:(_currentUser?_currentUser.role:'')})})).json();
    if(!rr.ok){toast(''+(rr.error||'Не удалось получить коды из остатка'),'e');return}
    reservationId=rr.reservationId;
    /* Шаг 2 — записи партии (code;name;gtin), остальное — из карточки и даты. */
    var lines=rr.codes.map(function(c){return c+';'+name+';'+gtin});
    var records=_lblParseBatch(lines.join('\n'));
    if(!records.length){
      toast('Не удалось собрать партию из полученных кодов','e');
      fetch('/api/pool/release',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({reservationId:reservationId,actor:actor})}).catch(function(){});
      return;
    }
    /* Крипто-хвост КМ произволен — проверяем колонки и здесь. */
    var issues=_lblBatchIssues(records);
    if(issues.length){
      var shown=issues.slice(0,5).join('\n');
      var more=issues.length>5?('\n… и ещё '+(issues.length-5)):'';
      if(!await confirmDialog('Данные партии выглядят разобранными неверно ('+issues.length+'):\n\n'
        +shown+more+'\n\nЧаще всего это значит, что в коде маркировки попалась «;» и колонки съехали — '
        +'тогда на этикетках будут чужие или пустые поля. Всё равно печатать?')){
        fetch('/api/pool/release',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({reservationId:reservationId,actor:actor})}).catch(function(){});
        return;
      }
    }
    /* Шаг 2б — номер партии из окна печати (lblPartyRefresh). */
    var tplP=lblTemplates.find(function(t){return t.id===tid});
    var _pw=$('lblPartyWrap'),_partyShown=_pw&&_pw.style.display!=='none';
    var pn='';
    if(_partyShown){
      pn=($('lblPartyNum')&&$('lblPartyNum').value)||'';
      var _many=$('lblPartyNum')&&$('lblPartyNum').options.length>2&&!pn;
      if(pn==='__none__')pn='';
      else if(!pn&&!await confirmDialog((_many?'Номер партии не выбран — на эту дату в резерве несколько номеров, выберите нужный в списке.':'Номер партии не выбран — для этого товара и даты производства в резерве нет номеров.')+'\n\nПечатать без номера партии?',
          {title:'Номер партии',okText:'Печатать без номера',okClass:'btn-p'})){
        fetch('/api/pool/release',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({reservationId:reservationId,actor:actor})}).catch(function(){});
        return;
      }
      if(_lblTplUsesParty(tplP))records.forEach(function(rec){rec.partyNumber=pn});
    }
    /* Шаг 3 — подтверждение с картинкой. При отмене бронь отпускаем сразу,
       не дожидаясь 10-минутного TTL. */
    btn.textContent='Печать...';
    if(!await _lblConfirmWithPreview(tid,pid,records[0],records.length,copies)){
      fetch('/api/pool/release',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({reservationId:reservationId,actor:actor})}).catch(function(){});
      return;
    }
    /* Отчёту валидации нужна дата производства: нет в окне печати — спрашиваем до печати. */
    var makeVal=!!($('lblMakeVal')&&$('lblMakeVal').checked),valDate='';
    if(makeVal){
      var _pdw=$('lblProdDtWrap');
      valDate=(_pdw&&_pdw.style.display!=='none'&&$('lblProdDate')&&$('lblProdDate').value)||'';
      if(!valDate)valDate=await askProdDateModal(null,'');
    }
    /* Шаг 4 — печать. */
    var body={printerId:pid,records:records,copies:copies,reservationId:reservationId,
      makeValReport:makeVal,productionDate:valDate,partyNumber:pn,userId:(_currentUser?_currentUser.id:'')};
    var mediaSel=$('lblPrintMedia');
    if(mediaSel&&mediaSel.value)body.mediaName=mediaSel.value;
    var r=await(await fetch('/api/labels/'+tid+'/print?actor='+encodeURIComponent(actor),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body)})).json();
    toast(r.ok?'Отправлено на печать: '+r.count+' шт.':''+(r.error||'Ошибка печати'),r.ok?'s':'e');
    opFlash(r.ok?('Отправлено на печать: '+r.count+' шт.'):'Печать не удалась',r.ok?'':(r.error||''),r.ok?'ok':'err');
    /* Бронь сервер уже закрыл (commit или release в print_labels). */
    reservationId=null;
    /* При ошибке товар остаётся — можно просто нажать «Печать» ещё раз. */
    if(r.ok){_lblPendingPrint=null;_lblMakeValRestore();}
    if(r.ok&&makeVal){
      var vr=r.valReport||{};
      if(vr.ok)toast('Отчёт валидации сформирован: '+vr.count+' КМ'+(valDate?' · дата производства '+_lblFormatDateRu(valDate):''),'s',5000);
      else toast('Отчёт валидации не сформирован: '+(vr.error||'нет ответа сервера'),'e',8000);
    }else if(!r.ok&&makeVal)toast('Отчёт валидации не сформирован — печать не прошла','e',6000);
  }catch(e){
    toast(''+e.message,'e');
    /* Запрос оборвался — освобождаем бронь явно, иначе коды висят до 10 минут. */
    if(reservationId){
      fetch('/api/pool/release',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({reservationId:reservationId,actor:actor})}).catch(function(){});
    }
  }
  finally{
    btn.innerHTML=orig;_lblPrintTotal();
    /* Не disabled=false в лоб: после успешной печати кнопка должна остаться выключенной. */
    _lblRenderPendingPrint();
  }
}

/* ══ ОТЧЁТ ВАЛИДАЦИИ ПО НАПЕЧАТАННЫМ ЭТИКЕТКАМ ══
   Отчёт делает сервер в том же запросе печати (makeValReport, create_from_print).
   Галочка не запоминается — при каждом открытии окна печати снята. */
function lblMakeValChanged(){}
function _lblMakeValRestore(){var c=$('lblMakeVal');if(c)c.checked=false}
/* ══ НОМЕР ПАРТИИ В ОКНЕ ПЕЧАТИ ══
   Если в шаблоне есть поле partyNumber. Резерв из «Партионного учёта» с тем же
   товаром и датой: номер = GTIN-14 + ГГММДД + серия. force — свежий резерв из ГИС МТ. */
function _lblTplUsesParty(tpl){
  return !!(tpl&&(tpl.fields||[]).some(function(f){return f.binding==='partyNumber'}));
}
var _lblPartySeq=0;
/* Номер, подставленный автоматически, — плашкой вместо списка; «изменить» вернёт список. */
function _lblPartyFixed(n){
  var box=$('lblPartyFixed');
  if(!box){var w=document.querySelector('#lblPartyWrap .lp-party');if(!w)return;box=document.createElement('div');box.id='lblPartyFixed';box.className='lp-party-fixed';w.insertBefore(box,w.firstChild)}
  if(!n){box.style.display='none';box.innerHTML='';return}
  box.style.display='';
  box.innerHTML='<span class="pn-num">'+partyNumHtml(n).replace(/^<span class="pn-num">|<\/span>$/g,'')+'</span>'
    +'<button type="button" class="btn btn-g btn-sm" onclick="_lblPartyEdit()">Изменить</button>';
}
function _lblPartyEdit(){var s=$('lblPartyNum');if(s)s.style.display='';_lblPartyFixed('')}
async function lblPartyRefresh(force){
  var wrap=$('lblPartyWrap'),sel=$('lblPartyNum'),note=$('lblPartyNote');
  if(!wrap||!sel)return;
  var tid=$('lblPrintTpl')&&$('lblPrintTpl').value;
  var tpl=lblTemplates.find(function(t){return t.id===tid});
  var gtin=_lblPendingPrint&&_lblPendingPrint.gtin;
  /* Поле «Номер партии» — только если оно есть в шаблоне этикетки. */
  if(!_lblTplUsesParty(tpl)){wrap.style.display='none';sel.innerHTML='';sel.style.display='';_lblPartyFixed('');return}
  wrap.style.display='';
  sel.style.display='';_lblPartyFixed('');
  var prodIso=($('lblProdDate')&&$('lblProdDate').value)||'';
  if(!gtin){sel.innerHTML='<option value="">— сначала выберите товар —</option>';note.textContent='';return}
  if(!prodIso){sel.innerHTML='<option value="">— укажите дату производства —</option>';note.textContent='';return}
  var g14=String(gtin).replace(/\D/g,'');while(g14.length<14)g14='0'+g14;
  var ymd=prodIso.substring(2,4)+prodIso.substring(5,7)+prodIso.substring(8,10);
  var my=++_lblPartySeq;
  sel.innerHTML='<option value="">Загрузка…</option>';note.textContent='';
  try{
    var r=await(await fetch('/api/party-numbers'+(force?'?refresh=true':''))).json();
    if(my!==_lblPartySeq)return;   /* пока грузили, сменили товар/дату */
    if(!r.ok){
      sel.innerHTML='<option value="__none__">Без номера партии</option>';
      note.innerHTML='<span style="color:var(--red)">Не удалось получить резерв: '+esc(r.error||'')+'</span>';return;
    }
    var rows=(r.rows||[]).filter(function(x){
      var n=String(x.partyNumber||'');
      return n.substring(0,14)===g14&&n.substring(14,20)===ymd;
    });
    if(!rows.length){
      sel.innerHTML='<option value="">— номеров нет —</option><option value="__none__">Без номера партии</option>';
      note.innerHTML='<span style="color:var(--yellow)">Для этого товара с датой '+esc(prodIso.split('-').reverse().join('.'))
        +' нет зарезервированных номеров — зарезервируйте в «Партионном учёте».</span>';
      return;
    }
    var opts=rows.map(function(x){var n=String(x.partyNumber);return '<option value="'+esc(n)+'">'+esc(n)+'</option>'}).join('')
      +'<option value="__none__">Без номера партии</option>';
    if(rows.length===1){
      /* единственный номер на эту дату — подставляем сам, список не нужен */
      sel.innerHTML=opts;sel.value=String(rows[0].partyNumber);sel.style.display='none';
      _lblPartyFixed(String(rows[0].partyNumber));
      note.textContent='Подставлен автоматически — единственный номер на эту дату.';
    }else{
      sel.innerHTML='<option value="">— выберите номер партии —</option>'+opts;sel.value='';
      note.innerHTML='<span style="color:var(--yellow)">На эту дату в резерве '+rows.length+' номера — выберите нужный.</span>';
    }
  }catch(e){
    if(my!==_lblPartySeq)return;
    sel.innerHTML='<option value="__none__">Без номера партии</option>';
    note.innerHTML='<span style="color:var(--red)">Ошибка связи</span>';
  }
}



/* ══ СВОДКА НА ЭКРАНЕ ПЕЧАТИ ══
   Четыре плитки над настройками: дата производства, «годен до», размер
   этикетки и связь с принтером; в шапке товара — сколько кодов осталось. */
var _lblFactsT=null,_lblPrnSeq=0,_lblPrnLast='';
function _lblFactsSchedule(){clearTimeout(_lblFactsT);_lblFactsT=setTimeout(_lblFacts,150)}
function _lblFactSet(id,txt,cls){var el=$(id);if(!el)return;el.textContent=txt||'—';el.className='lp-fact-v'+(cls?' '+cls:'')}
function _lblFacts(){
  var tid=$('lblPrintTpl')&&$('lblPrintTpl').value;
  var tpl=(typeof lblTemplates!=='undefined'?lblTemplates:[]).find(function(t){return t.id===tid});
  var useDt=$('lblProdDtWrap')&&$('lblProdDtWrap').style.display!=='none';
  var rec=null,pp=_lblPendingPrint;
  if(pp&&pp.gtin){try{rec=_lblParseBatch('01'+String(pp.gtin)+';'+(pp.name||'')+';'+pp.gtin)[0]||null}catch(e){rec=null}}
  /* Дата производства и «годен до» */
  var pIso=($('lblProdDate')&&$('lblProdDate').value)||'';
  var ph=($('lblProdHour')&&$('lblProdHour').value)||'08',pm=($('lblProdMin')&&$('lblProdMin').value)||'00';
  if(!useDt)_lblFactSet('lpFProd','не печатается','is-dim');
  else _lblFactSet('lpFProd',pIso?(pIso.split('-').reverse().join('.')+' '+ph+':'+pm):'не указана',pIso?'':'is-warn');
  if(!useDt)_lblFactSet('lpFExp','не печатается','is-dim');
  else if(rec&&rec.expiryDate)_lblFactSet('lpFExp',rec.expiryDate);
  else _lblFactSet('lpFExp',pp&&pp.gtin?'нет срока в карточке':'—',pp&&pp.gtin?'is-warn':'is-dim');
  /* Размер этикетки: выбранный рулон принтера или размер шаблона */
  var ms=$('lblPrintMedia'),mw=$('lblPrintMediaWrap'),sz='';
  if(ms&&mw&&mw.style.display!=='none'&&ms.selectedIndex>=0){var mt=ms.options[ms.selectedIndex].text;var mm=/(\d+(?:[.,]\d+)?)\s*[×x]\s*(\d+(?:[.,]\d+)?)/.exec(mt);if(mm)sz=mm[1]+'×'+mm[2]+' мм'}
  if(!sz&&tpl)sz=(+tpl.widthMm)+'×'+(+tpl.heightMm)+' мм';
  _lblFactSet('lpFSize',sz||'нет шаблона',sz?'':'is-warn');
  _lblPrnCheck();
}
async function _lblPrnCheck(){
  var pid=$('lblPrintPrinter')&&$('lblPrintPrinter').value;
  if(!pid){_lblFactSet('lpFPrn','не выбран','is-warn');_lblPrnLast='';return}
  if(pid===_lblPrnLast&&$('lpFPrn')&&/is-(ok|bad)/.test($('lpFPrn').className))return;
  _lblPrnLast=pid;
  var my=++_lblPrnSeq;
  _lblFactSet('lpFPrn','проверяю…','is-dim');
  try{
    var r=await(await fetch('/api/printers/'+encodeURIComponent(pid)+'/connect')).json();
    if(my!==_lblPrnSeq)return;
    _lblFactSet('lpFPrn',r.ok?'в сети':'не в сети',r.ok?'is-ok':'is-bad');
  }catch(e){if(my===_lblPrnSeq)_lblFactSet('lpFPrn','не в сети','is-bad')}
}
async function _lblStockRefresh(){
  var el=$('lpStock'),pp=_lblPendingPrint;if(!el||!pp||!pp.gtin)return;
  /* Оператору остаток кодов не показываем. */
  if(!_currentUser||_currentUser.role!=='admin'){el.style.display='none';return}
  el.style.display='none';
  try{
    var uid=(_currentUser&&_currentUser.id)||'';
    var sm=await(await fetch('/api/pool/summary?userId='+encodeURIComponent(uid)+'&role='+encodeURIComponent((_currentUser&&_currentUser.role)||''))).json();
    var rows=Array.isArray(sm)?sm:(sm.rows||sm.items||[]);
    var row=rows.find(function(r){return r.gtin===pp.gtin});
    if(!row||$('lpStock')!==el)return;
    var n=+(row.available!==undefined?row.available:(row.count||0))||0;
    el.textContent='В остатке: '+n.toLocaleString('ru-RU')+' шт.';
    el.style.display='';
  }catch(e){}
}
document.addEventListener('change',function(e){
  var t=e.target;if(!t||!t.closest||!t.closest('#lbl-print')||t.id==='lblPrintCopies')return;
  if(t.id==='lblPrintPrinter')_lblPrnLast='';
  _lblFactsSchedule();
});
