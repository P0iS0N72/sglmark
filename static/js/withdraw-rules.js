/* ══ ПРАВИЛА ДОКУМЕНТА «ВЫВОД ИЗ ОБОРОТА» (LK_RECEIPT) ══
   По «Описанию True API ГИС МТ» v746.0: параметры документа LK_RECEIPT,
   справочник «Причины выбытия» и «Проверка места осуществления деятельности».
   Общие для формы администратора (withdrawal.js) и магазина (shop.js).
   Данные — из app/core/withdraw_rules.py (WD_RULES), здесь только логика.
   Не ES-module: глобальные константы и функции. */

/* Данные правил — WD_RULES, её собирает tools/build_static.py из
   app/core/withdraw_rules.py (те же данные проверяет сервер). */
var WD_ACTIONS=WD_RULES.actions;
var WD_AVAIL=WD_RULES.avail;
/* Причины по группам — для выпадающих списков (<optgroup>) */
function wdActionOptionsHtml(){
  return WD_RULES.actionGroups.map(function(g){
    return '<optgroup label="'+esc(g[0])+'">'+g[1].map(function(a){return '<option value="'+a+'">'+esc(WD_ACTIONS[a])+'</option>'}).join('')+'</optgroup>';
  }).join('');
}
/* Чем заменить недоступную для группы причину: «… — выберите «Уничтожение» или «Утилизация»» */
function wdAltText(action,pg){
  var alt=(WD_RULES.alternatives[action]||[]).filter(function(a){return wdAllowed(a,pg)}).map(function(a){return '«'+WD_ACTIONS[a]+'»'});
  return alt.length?' Для этой группы выберите '+alt.join(' или ')+'.':' Выберите другую причину.';
}
/* Причина доступна для товарной группы? Группа неизвестна — не ограничиваем. */
function wdAllowed(action,pg){
  var r=WD_AVAIL[action];
  if(!r||!pg)return true;
  if(r.only)return r.only.indexOf(pg)>=0;
  if(r.except)return r.except.indexOf(pg)<0;
  return true;
}

/* Первичный документ (document_type / number / date / custom_name):
   req — обязателен; opt — по желанию; none — строго не заполняется. */
function wdDocMode(action){
  if(WD_RULES.docNone.indexOf(action)>=0)return 'none';
  if(WD_RULES.docOptional.indexOf(action)>=0)return 'opt';
  return 'req';
}
/* Допустимые типы первичного документа по причине */
var WD_DOC_TYPE_NAMES=WD_RULES.docTypeNames;
function wdDocTypes(action){return wdDocMode(action)==='none'?[]:(WD_RULES.docTypes[action]||['OTHER'])}

/* Цена (product_cost, в копейках): обязательна для продаж и фасовки; для
   DONATION / OWN_USE / PRODUCTION_USE — только если указан ИНН покупателя;
   для остальных причин строго не заполняется. */
function wdPriceRequired(action,buyerInn){
  if(WD_RULES.priceActions.indexOf(action)>=0)return true;
  return !!buyerInn&&WD_RULES.buyerPriceActions.indexOf(action)>=0;
}
/* ИНН покупателя: обязателен для DONATION, по желанию для OWN_USE/PRODUCTION_USE */
function wdBuyerMode(action){
  if(action==='DONATION')return 'req';
  if(action==='OWN_USE'||action==='PRODUCTION_USE')return 'opt';
  return 'none';
}

/* Место осуществления деятельности (kpp / fias_id) — справочник
   «Проверка МОД при выводе из оборота»: 'req' — обязательно, 'opt' —
   по условию (ветпрепараты при подконтрольности ВЕТИС), false — не требуется. */
function wdModRequired(action,pg){
  var R=WD_RULES;
  if(R.modAllExceptStateGroups.indexOf(pg)>=0)return (action==='STATE_CONTRACT'||action==='STATE_SECRET')?false:'req';
  if(pg==='vetpharma')return R.modVetActions.indexOf(action)>=0?'opt':false;
  if(R.modOptionalGroups.indexOf(pg)>=0)return 'opt';
  if(!pg)return R.modSalesActions.indexOf(action)>=0?'req':false;   /* группа ещё неизвестна */
  return (R.modSalesGroups.indexOf(pg)>=0&&R.modSalesActions.indexOf(action)>=0)?'req':false;
}

/* Трансграничная продажа в ЕАЭС: страна назначения (обязательно) */
var WD_EAS_COUNTRIES=WD_RULES.easCountries;
/* Формат ИНН импортёра по стране */
var WD_IMPORTER_RE={};
Object.keys(WD_RULES.importerRe).forEach(function(k){WD_IMPORTER_RE[k]=new RegExp(WD_RULES.importerRe[k])});
/* Ограничения стран по группам (Беларусь — кроме обуви и шин; Казахстан — кроме обуви) */
function wdCountryAllowed(code,pg){
  if(code==='112'&&(pg==='shoes'||pg==='tires'))return false;
  if(code==='398'&&pg==='shoes')return false;
  return true;
}
/* Идентификатор госконтракта: STATE_SECRET — 25 цифр, 13-я 1/2/3;
   STATE_CONTRACT — 1–255 символов. */
function wdStateIdError(action,id){
  id=String(id||'').trim();
  if(action==='STATE_SECRET'){
    if(!/^\d{1,25}$/.test(id))return 'Идентификатор госконтракта — до 25 цифр';
    if(id.length<13||'123'.indexOf(id.charAt(12))<0)return 'Идентификатор госконтракта: 13-я цифра должна быть 1, 2 или 3';
    return '';
  }
  if(action==='STATE_CONTRACT'){
    if(!id||id.length>255)return 'Укажите идентификатор госконтракта (1–255 символов)';
    if(!/^[0-9A-Za-zА-Яа-яЁё%&'"()*+,\-_.\/:;<=>?! ]+$/.test(id))return 'Идентификатор госконтракта: недопустимые символы';
  }
  return '';
}
/* STATE_SECRET: недостающие разряды (14–25) дополняются нулями до 25 цифр */
function wdStateIdNorm(action,id){
  id=String(id||'').trim();
  return action==='STATE_SECRET'?(id+'0000000000000000000000000').slice(0,25):id;
}

/* ══ Цена кода из карточки товара, в копейках ══
   • товар с переменным весом: цена за кг × вес кода. Вес — из AI 3103 в
     коде; КМ на упаковке может быть и без весового префикса (вес передан при
     нанесении) — тогда вес ищет сервер (/api/downloads/find-code: выгрузки
     с весов, отчёты о нанесении, отчёты валидации) или его вводят вручную;
   • штучный товар: цена за единицу из карточки.
   Числа в карточке бывают с запятой и пробелами («1 250,50»). */
function wdNum(v){return parseFloat(String(v==null?'':v).replace(/[\s ]/g,'').replace(',','.'))||0}
/* Товар с переменным весом: признак в карточке, вес 3103 в коде или в
   карточке задана только цена за кг (без цены за штуку). */
function wdCardIsVar(card,code){
  if(code&&/3103\d{6}/.test(String(code).replace(/[\x1d\x1D]/g,'')))return true;
  if(!card)return false;
  if(String(card.variableWeight)==='true')return true;
  return !!wdNum(card.retailPricePerKg)&&!wdNum(card.retailPricePerUnit);
}
function wdCardPrice(card,weightG,code){
  if(!card)return 0;
  if(wdCardIsVar(card,code)){
    var perKg=wdNum(card.retailPricePerKg);
    return perKg&&weightG>0?Math.round(perKg*weightG/1000*100):0;
  }
  var perUnit=wdNum(card.retailPricePerUnit);
  return perUnit?Math.round(perUnit*100):0;
}
