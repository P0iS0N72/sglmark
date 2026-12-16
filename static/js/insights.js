/* АНАЛИТИКА И ОФОРМЛЕНИЕ
   • Главная администратора — плитки, график движения кодов, «требует
     внимания», выгружено кг (API: /api/insights/dashboard)
   • Проверка кода маркировки как в приложении «Честный ЗНАК» (/api/suz/cz/check)
   • Мини-графики расхода в «Остатке КМ» (/api/insights/consumption)
   • Значки товарных групп, подсветка новых строк, цвет оформления */

/* ── Товарные группы: значки (SVG 24×24, линия 1.8) и постоянный цвет ── */
var PG_ICONS={
  bottle:'<path d="M9 2h6"/><path d="M10 2v3L8 8.5V20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V8.5L14 5V2"/><path d="M8 12.5h8"/>',
  steak:'<path d="M4 13c0-5 4-9 9-9 4 0 7 2.5 7 6 0 5-5 10-11 10-3 0-5-2-5-7z"/><circle cx="14" cy="10" r="2.2"/>',
  paw:'<circle cx="5.5" cy="10" r="1.8"/><circle cx="9" cy="5.5" r="1.8"/><circle cx="15" cy="5.5" r="1.8"/><circle cx="18.5" cy="10" r="1.8"/><path d="M12 12c-2.8 0-5 2.6-5 5.2C7 19 8.2 20 9.6 20c1 0 1.6-.6 2.4-.6s1.4.6 2.4.6c1.4 0 2.6-1 2.6-2.8 0-2.6-2.2-5.2-5-5.2z"/>',
  drop:'<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/><path d="M9.5 14.5A2.5 2.5 0 0 0 12 17"/>',
  mug:'<path d="M5 8h10v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/><path d="M15 10h2a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-2"/><path d="M5 8a2.5 2.5 0 0 1 2-4 3 3 0 0 1 5 0 2.5 2.5 0 0 1 3 4"/><path d="M8.5 12v5M11.5 12v5"/>',
  juice:'<path d="M7 7h10l-1 14H8z"/><path d="M12 7V2l3-1"/><path d="M7.4 12h9.2"/>',
  shirt:'<path d="M8 3 3 6l2 4 2-1v12h10V9l2 1 2-4-5-3c0 1.7-1.8 3-4 3S8 4.7 8 3z"/>',
  shoe:'<path d="M3 17V7h5l2 4h3l6 3a2 2 0 0 1 2 2v1z"/><path d="M3 17v2h18v-2"/><path d="M10.5 11l1-2M13.5 11l1-2"/>',
  coat:'<path d="M9 3 4 6v15h6V9M15 3l5 3v15h-6V9"/><path d="M9 3l3 4 3-4"/>',
  cig:'<rect x="2" y="13" width="17" height="4" rx="1"/><path d="M14.5 13v4"/><path d="M19 10c0-2 2-2 2-4M21.5 13v4"/>',
  vape:'<rect x="9" y="2" width="6" height="20" rx="3"/><path d="M9 8h6M12 13.5v3"/>',
  perfume:'<rect x="5" y="9" width="14" height="12" rx="3"/><path d="M9 9V6h6v3M10 6V3h4v3"/><circle cx="12" cy="15" r="2.2"/>',
  spray:'<path d="M8 9h8v11a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2z"/><path d="M10 9V5h4v4M14 5h3M17 3.5l2-1.5M17 6.5l2 1.5"/>',
  soap:'<rect x="4" y="10" width="16" height="11" rx="3"/><path d="M10 10V6h4v4M12 6V3h4"/><path d="M8 15.5h8"/>',
  tire:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3v5.5M12 15.5V21M3 12h5.5M15.5 12H21"/>',
  wrench:'<path d="M15 4a5 5 0 0 0-4.6 6.9L3.7 17.6a2 2 0 1 0 2.8 2.8l6.7-6.7A5 5 0 0 0 20 9l-3 3-3-1-1-3 3-3"/>',
  canister:'<path d="M4 9h10l3 3h3v8H4z"/><path d="M7 9V6h4v3M20 12l1-3"/>',
  camera:'<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>',
  radio:'<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M7 8l10-5"/><circle cx="15.5" cy="14" r="2.5"/><path d="M6 12h4M6 15.5h4"/>',
  plug:'<path d="M9 2v5M15 2v5"/><path d="M6 7h12v4a6 6 0 0 1-12 0z"/><path d="M12 17v5"/>',
  fiber:'<path d="M3 10c4 0 4-5 9-5s5 5 9 5"/><path d="M3 17c4 0 4-5 9-5s5 5 9 5"/>',
  pill:'<rect x="2.5" y="8.5" width="19" height="7" rx="3.5" transform="rotate(-45 12 12)"/><path d="m8.5 8.5 7 7"/>',
  syringe:'<path d="m18 2 4 4M16.5 3.5l4 4M19 6l-9.5 9.5H6v-3.5L15.5 2.5"/><path d="M6 15.5 2 21.5M9.5 9l2 2M12.5 6l2 2"/>',
  cross:'<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  leaf:'<path d="M5 19c0-9 6-15 15-15 0 9-6 15-15 15z"/><path d="M5 19l8-8"/>',
  bike:'<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-7h6l2 7M10 9l3 7H6M14 6h3"/>',
  teddy:'<circle cx="12" cy="13" r="6"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="6.5" r="2.5"/><circle cx="12" cy="15.2" r="2"/><path d="M10 11h.01M14 11h.01"/>',
  book:'<path d="M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z"/><path d="M20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z"/>',
  fish:'<path d="M6 12s3-6 9-6c3.5 0 6 3 6.5 6-.5 3-3 6-6.5 6-6 0-9-6-9-6z"/><path d="M6 12 2 8v8z"/><circle cx="16.5" cy="11" r="1"/>',
  can:'<ellipse cx="12" cy="6" rx="7" ry="2.5"/><path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6"/><path d="M5 10.5h14M5 14.5h14"/>',
  oil:'<path d="M10 2h4v4l2 3v11a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V9l2-3z"/><path d="M12 12c1.6 1.7 1.6 4.2 0 4.2s-1.6-2.5 0-4.2z"/>',
  wheat:'<path d="M12 22V8"/><path d="M12 12c-3 0-4-2-4-4 2 0 4 1 4 4zM12 12c3 0 4-2 4-4-2 0-4 1-4 4zM12 17c-3 0-4-2-4-4 2 0 4 1 4 4zM12 17c3 0 4-2 4-4-2 0-4 1-4 4zM12 8c-1.5-1-1.5-3 0-5 1.5 2 1.5 4 0 5z"/>',
  candy:'<circle cx="12" cy="12" r="4.5"/><path d="M7.5 12 3 9v6zM16.5 12 21 9v6z"/>',
  brick:'<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M3 9.7h18M3 14.3h18M9 5v4.7M15 5v4.7M12 9.7v4.6M6 14.3V19M18 14.3V19"/>',
  extinguisher:'<path d="M9 8h6v12a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2z"/><path d="M12 8V4h4l3 3M12 4H8"/>',
  flame:'<path d="M12 22c4 0 7-2.7 7-7 0-3.5-2.5-5.5-4-8-1 2-2 3-3 3 0-3-1-5-3-8-1 4-4 6.5-4 13 0 4.3 3 7 7 7z"/>',
  pipe:'<path d="M2 7h10a4 4 0 0 1 4 4v11"/><path d="M2 13h6a2 2 0 0 1 2 2v7"/>',
  shield:'<path d="M12 2 4 6v6c0 5 3.5 8.5 8 10 4.5-1.5 8-5 8-10V6z"/><path d="M8.5 12h7"/>',
  box:'<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>'
};
var PG_META={
  milk:['bottle','59,130,246'],meat:['steak','225,29,72'],petfood:['paw','217,119,6'],pet:['paw','217,119,6'],
  water:['drop','14,165,233'],beer:['mug','202,138,4'],nabeer:['mug','101,163,13'],softdrinks:['juice','234,88,12'],
  lp:['shirt','124,58,237'],shoes:['shoe','99,102,241'],furslp:['coat','161,98,7'],tobacco:['cig','120,113,108'],
  otp:['cig','120,113,108'],ncp:['vape','100,116,139'],perfumery:['perfume','219,39,119'],chemistry:['spray','236,72,153'],
  antiseptic:['soap','6,182,212'],tires:['tire','71,85,105'],carparts:['wrench','100,116,139'],autofluids:['canister','87,83,78'],
  electronics:['camera','79,70,229'],radio:['radio','67,56,202'],cableraw:['plug','202,138,4'],opticfiber:['fiber','14,116,144'],
  pharma:['pill','16,185,129'],vetpharma:['syringe','5,150,105'],wheelchairs:['cross','8,145,178'],bio:['leaf','22,163,74'],
  bicycle:['bike','2,132,199'],toys:['teddy','244,63,94'],books:['book','146,64,14'],seafood:['fish','249,115,22'],
  conserve:['can','220,38,38'],vegetableoil:['oil','202,138,4'],grocery:['wheat','180,83,9'],sweets:['candy','236,72,153'],
  construction:['brick','194,65,12'],fire:['extinguisher','220,38,38'],heater:['flame','234,88,12'],polymer:['pipe','37,99,235'],
  titan:['shield','100,116,139']
};
/* Значок группы: цветная плашка с контурной иконкой. size — px. */
function pgIcon(alias,size){
  var m=PG_META[alias];var ic=PG_ICONS[m?m[0]:'box'];var rgb=m?m[1]:'100,116,139';
  return '<span class="pg-ic" style="--pgc:'+rgb+(size?';--pgs:'+size+'px':'')+'" aria-hidden="true"><svg viewBox="0 0 24 24">'+ic+'</svg></span>';
}
/* Группа по алиасу или названию; устаревший алиас — через MK_RULES.groupRenames */
function _pgFind(alias){
  var a=MK_RULES.groupRenames[alias]||alias;
  return MK_RULES.productGroups.find(function(x){return x.alias===a||x.name===a});
}
function pgName(alias){
  var g=_pgFind(alias);
  return (g&&g.name)||alias||'';
}
function pgBadge(alias,name){
  var g=_pgFind(alias);
  var al=g?g.alias:(alias||'');
  var nm=(name&&name!==al)?name:pgName(al);if(!nm)return '';
  var st=_stPgStyle(al||nm);
  return '<span class="st-pg pg-b" style="'+st+'" title="'+esc(nm)+'">'+pgIcon(al)+'<span class="pg-t">'+esc(nm)+'</span></span>';
}

/* ── Мелочи ── */
function _fmtN(n){return (+n||0).toLocaleString('ru-RU')}
function _fmtKg(n){n=+n||0;var d=n>=10000?0:1;return n.toLocaleString('ru-RU',{minimumFractionDigits:d,maximumFractionDigits:d})}
function _dShort(iso){var p=String(iso||'').substring(0,10).split('-');return p.length===3?(p[2]+'.'+p[1]):''}
function _dWd(iso){try{return new Date(iso+'T12:00:00').toLocaleDateString('ru-RU',{weekday:'short'})}catch(e){return ''}}
function _dtFull(iso){if(!iso)return '';var d=new Date(iso);if(isNaN(d))return String(iso);return d.toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit'})+' '+d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}

/* ══ ГЛАВНАЯ АДМИНИСТРАТОРА ══ */
var _dbData=null,_dbHidden={};
var _DB_PERIODS=[7,14,30,90];   /* статистика хранится год (km_events.STATS_KEEP_DAYS) */
var _dbDays=(function(){var d=14;try{d=+localStorage.getItem('sgDbDays')||14}catch(e){}return _DB_PERIODS.indexOf(d)>=0?d:14})();
var _DB_SER=[
  {k:'ordered',n:'Заказано',c:'var(--ch-1)'},
  {k:'issued',n:'Выдано',c:'var(--ch-2)'},
  {k:'checked',n:'Проверено',c:'var(--ch-3)'},
  {k:'applied',n:'Нанесено',c:'var(--ch-4)'},
  {k:'circ',n:'В обороте',c:'var(--ch-5)'}
];
var _dbRange=(function(){try{var r=JSON.parse(localStorage.getItem('sgDbRange')||'null');return r&&r.from&&r.to&&r.from>=new Date(Date.now()-29*864e5).toISOString().substring(0,10)?r:null}catch(e){return null}})();
function _dbMinDay(){return _isoDay(new Date(Date.now()-364*864e5))}
function _isoDay(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function _dbPeriodRender(){
  var custom=!!_dbRange;
  var t=new Date(),f=new Date(t.getTime()-(_dbDays-1)*864e5);
  var vf=custom?_dbRange.from:_isoDay(f),vt=custom?_dbRange.to:_isoDay(t);
  $('dbPeriod').innerHTML=_DB_PERIODS.map(function(d){return '<button type="button" class="'+(!custom&&d===_dbDays?'on':'')+'" onclick="dbSetDays('+d+')">'+d+' '+_plural(d,'день','дня','дней')+'</button>'}).join('')
    +'<span class="db-period-sep"></span>'
    +'<div class="db-range'+(custom?' on':'')+'"><i class="ic ic-calendar"></i><input type="date" id="dbFrom" value="'+vf+'" min="'+_dbMinDay()+'" max="'+_isoDay(t)+'" aria-label="С"><span>—</span><input type="date" id="dbTo" value="'+vt+'" min="'+_dbMinDay()+'" max="'+_isoDay(t)+'" aria-label="По">'
    +'<button type="button" class="db-range-go" onclick="dbSetRange()">Показать</button></div>';
  var lbl=$('dbPeriodLbl');if(lbl)lbl.textContent=_dShort(vf)+'.'+vf.substring(2,4)+' — '+_dShort(vt)+'.'+vt.substring(2,4);
}
function dbSetDays(d){_dbDays=d;_dbRange=null;try{localStorage.setItem('sgDbDays',String(d));localStorage.removeItem('sgDbRange')}catch(e){}_dbPeriodRender();dashRender()}
function dbSetRange(){
  var f=$('dbFrom').value,t=$('dbTo').value;
  if(!f||!t){toast('Укажите обе даты периода','e');return}
  if(f>t){var x=f;f=t;t=x}
  if(f<_dbMinDay()){toast('Статистика хранится год — начало периода не раньше '+_dShort(_dbMinDay()),'e');return}
  _dbRange={from:f,to:t};try{localStorage.setItem('sgDbRange',JSON.stringify(_dbRange))}catch(e){}
  _dbPeriodRender();dashRender();
}
async function dashRender(){
  var h=new Date().getHours();
  $('dbHello').textContent='Здравствуйте'+(_currentUser?', '+(_currentUser.login||_currentUser.name):'');
  $('dbDate').textContent=new Date().toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  _dbPeriodRender();
  if(!_dbData){$('dbTiles').innerHTML=new Array(6).fill('<div class="db-tile sk-tile"><span class="sk sk-a"></span><span class="sk sk-b"></span></div>').join('');$('dbChart').innerHTML=skelLines(5)}
  try{
    var r=await fetch('/api/insights/dashboard?'+(_dbRange?('from='+_dbRange.from+'&to='+_dbRange.to):('days='+_dbDays))+'&actor='+encodeURIComponent(_currentUser?_currentUser.login:''));
    if(!r.ok)throw new Error(await apiErrText(r));
    _dbData=await r.json();
  }catch(e){$('dbChart').innerHTML='<div class="es es-err"><div class="es-ic"><i class="ic ic-close"></i></div><div class="es-t">'+esc(e.message||String(e))+'</div><div class="es-a"><button type="button" class="btn btn-g btn-sm" onclick="dashRender()"><i class="ic ic-refresh"></i> Повторить</button></div></div>';return}
  var t=_dbData.tiles;
  $('dbToday').innerHTML='Сегодня: <b>'+_fmtN(t.issuedToday)+'</b> КМ выдано · <b>'+_fmtN(t.checkedToday)+'</b> проверено · <b>'+_fmtKg(t.valKgToday)+'</b> кг';
  _dbTiles();_dbLegend();_dbBars();_dbAttention();_dbMix();_dbKg();
}
function _spark(arr,cls,meta){
  arr=arr||[];if(arr.length<2)return '';
  var W=120,H=34,max=Math.max.apply(null,arr)||1;
  var pts=arr.map(function(v,i){return [(i*(W-4)/(arr.length-1)+2).toFixed(1),(H-3-(H-8)*v/max).toFixed(1)]});
  var line='M'+pts.map(function(p){return p.join(',')}).join(' L');
  var cid=meta?_chReg({W:W,H:H,pts:pts.map(function(p){return [+p[0],+p[1]]}),days:meta.days,rows:function(i){return '<div class="db-tip-r">'+meta.label+'<b>'+meta.fmt(arr[i])+'</b></div>'}}):'';
  return '<svg class="db-spark '+(cls||'')+'"'+(cid?' data-ch="'+cid+'"':'')+' viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none" aria-hidden="true"><path d="'+line+' L'+pts[pts.length-1][0]+','+H+' L'+pts[0][0]+','+H+' Z" class="db-spark-a"/><path d="'+line+'" class="db-spark-l"/></svg>';
}
function _dbTiles(){
  var t=_dbData.tiles,s=_dbData.series,n=_dbData.days.length;
  var half=Math.max(1,Math.floor(n/2));
  var tr=function(arr){var a=arr.slice(-half).reduce(function(x,y){return x+y},0),b=arr.slice(-2*half,-half).reduce(function(x,y){return x+y},0);if(!b)return '';var p=Math.round((a-b)/b*100);return '<span class="db-tr '+(p>=0?'up':'dn')+'" title="'+half+' дн. к предыдущим '+half+' дн.">'+(p>=0?'▲':'▼')+' '+Math.abs(p)+'%</span>'};
  var sum=function(a){return a.reduce(function(x,y){return x+y},0)};
  var tiles=[
    {ic:'stack',c:'c-amber',t:'Коды в остатке',v:_fmtN(t.stock),s:'позиций: '+t.positions,go:'stock'},
    {ic:'upload',c:'c-blue',t:'Выдано сегодня',spl:'Выдано',v:_fmtN(t.issuedToday),s:'за период: '+_fmtN(sum(s.issued)),x:tr(s.issued),sp:s.issued,go:'stock'},
    {ic:'check',c:'c-green',t:'Проверено сегодня',spl:'Проверено',v:_fmtN(t.checkedToday),s:'отчётов: '+t.valToday,x:tr(s.checked),sp:s.checked,go:'hist-valrep'},
    {ic:'scale',c:'c-violet',t:'Масса сегодня',spl:'Масса',spf:function(n){return _fmtKg(n)+' кг'},v:_fmtKg(t.valKgToday)+'<small>кг</small>',s:'за период: '+_fmtKg(sum(s.valKg))+' кг',x:tr(s.valKg),sp:s.valKg,go:'hist-valrep'},
    {ic:'bell',c:(t.below?'c-rose':'c-teal'),t:'Ниже порога',v:_fmtN(t.below),s:t.expiring?('сгорает: '+_fmtN(t.expiring)+' шт'):'сгорающих нет',go:'stock'},
    {ic:'clock',c:'c-slate',t:'Документы в работе',v:_fmtN(t.pendingDocs),s:'ждут ответа ГИС МТ',go:'hist-util'}
  ];
  $('dbTiles').innerHTML=tiles.map(function(x,i){
    return '<button type="button" class="db-tile '+x.c+'" style="animation-delay:'+(i*45)+'ms" onclick="nav(\''+x.go+'\')">'
      +'<span class="db-tile-top"><span class="db-ti"><i class="ic ic-'+x.ic+'"></i></span><span class="db-tt">'+x.t+'</span>'+(x.x||'')+'</span>'
      +'<span class="db-tv">'+x.v+'</span><span class="db-ts">'+x.s+'</span>'+(x.sp?_spark(x.sp,'',{days:_dbData.days,label:x.spl||x.t,fmt:x.spf||_fmtN}):'<span class="db-spark-ph"></span>')+'</button>';
  }).join('');
}
function _dbLegend(){
  $('dbLegend').innerHTML=_DB_SER.map(function(x){
    var sum=_dbData.series[x.k].reduce(function(a,b){return a+b},0);
    return '<button type="button" class="db-lg'+(_dbHidden[x.k]?' off':'')+'" onclick="_dbToggle(\''+x.k+'\')"><span class="db-lg-d" style="background:'+x.c+'"></span>'+x.n+'<b>'+_fmtN(sum)+'</b></button>';
  }).join('');
}
function _dbToggle(k){_dbHidden[k]=!_dbHidden[k];if(_DB_SER.every(function(x){return _dbHidden[x.k]}))_dbHidden[k]=false;_dbLegend();_dbBars()}
/* Верх шкалы: 4 деления с шагом 1/2/2,5/5 × 10^n — ровные подписи оси */
function _niceMax(v){if(v<=0)return 4;var st=v/4,p=Math.pow(10,Math.floor(Math.log10(st))),f=st/p;return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p*4}
function _axN(v){return v>=10000?(v/1000).toLocaleString('ru-RU',{maximumFractionDigits:2})+' тыс':(+v.toFixed(2)).toLocaleString('ru-RU')}
function _dbBars(){
  var el=$('dbChart');var d=_dbData.days,ser=_DB_SER.filter(function(x){return !_dbHidden[x.k]});
  var W=Math.max(320,el.clientWidth||800),H=270,pl=50,pr=10,pt=14,pb=34;
  var max=_niceMax(Math.max.apply(null,ser.map(function(x){return Math.max.apply(null,_dbData.series[x.k])}).concat([1])));
  var cw=(W-pl-pr)/d.length,gw=cw*(d.length>30?0.86:0.72),gap=d.length>30?0:2,bw=Math.max(1.5,gw/ser.length-gap);
  var y=function(v){return pt+(H-pt-pb)*(1-v/max)};
  var g='';
  for(var i=0;i<=4;i++){var v=max*i/4,yy=y(v);g+='<line x1="'+pl+'" x2="'+(W-pr)+'" y1="'+yy+'" y2="'+yy+'" class="db-gl"/><text x="'+(pl-8)+'" y="'+(yy+4)+'" class="db-ax" text-anchor="end">'+_axN(v)+'</text>'}
  var step=Math.max(1,Math.ceil(d.length/(W<600?5:9)));
  var bars='',hit='';
  d.forEach(function(day,i){
    var x0=pl+i*cw+(cw-gw)/2;
    ser.forEach(function(s,j){
      var v=_dbData.series[s.k][i],yy=y(v),hh=Math.max(0,H-pb-yy);
      bars+='<rect class="db-bar" x="'+(x0+j*(bw+gap)).toFixed(1)+'" y="'+yy.toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+hh.toFixed(1)+'" rx="'+Math.min(3,bw/2).toFixed(1)+'" style="fill:'+s.c+';animation-delay:'+Math.min(i*20,600)+'ms"/>';
    });
    var last=i===d.length-1,isT=last&&day===_isoDay(new Date());
    if(last||((d.length-1-i)%step===0&&(d.length-1-i)>=step*0.6))bars+='<text x="'+(pl+i*cw+cw/2)+'" y="'+(H-pb+17)+'" class="db-ax'+(isT?' db-ax-today':'')+'" text-anchor="middle">'+(isT?'сегодня':_dShort(day))+'</text>';
    hit+='<rect class="db-hit" x="'+(pl+i*cw)+'" y="'+pt+'" width="'+cw+'" height="'+(H-pt-pb)+'" data-i="'+i+'"/>';
  });
  el.innerHTML='<svg viewBox="0 0 '+W+' '+H+'" width="100%" height="'+H+'" class="db-svg">'+g+bars+hit+'</svg><div class="db-tip" id="dbTip"></div>';
  var tip=$('dbTip');
  el.querySelectorAll('.db-hit').forEach(function(r){
    r.addEventListener('mouseenter',function(){
      var i=+r.dataset.i;el.querySelectorAll('.db-hit').forEach(function(x){x.classList.toggle('on',x===r)});
      tip.innerHTML='<div class="db-tip-h">'+_dShort(d[i])+' · '+_dWd(d[i])+'</div>'+ser.map(function(s){return '<div class="db-tip-r"><span class="db-lg-d" style="background:'+s.c+'"></span>'+s.n+'<b>'+_fmtN(_dbData.series[s.k][i])+'</b></div>'}).join('');
      /* масса — в своём графике «Масса по отчётам валидации», здесь только коды */
      /* Подсказка не выходит за края графика: прежний расчёт брал ширину 190,
         а с массой по видам веса подсказка шире — у правого края она вылезала,
         появлялась нижняя прокрутка, и график «прыгал». */
      var bx=r.getBoundingClientRect(),cb=el.getBoundingClientRect();
      tip.classList.add('show');
      var tw=tip.offsetWidth,half=Math.min(tw/2,cb.width/2);
      var left=bx.left-cb.left+bx.width/2;tip.style.left=Math.max(half,Math.min(cb.width-half,left))+'px';
    });
  });
  el.querySelector('svg').addEventListener('mouseleave',function(){tip.classList.remove('show');el.querySelectorAll('.db-hit').forEach(function(x){x.classList.remove('on')})});
}
/* Масса по отчётам валидации: общий вес = фиксированный + переменный. */
/* Цвета разные: общая масса — оранжевый, фиксированный — зелёный, переменный — синий. */
var _KG_SER=[{k:'valKg',n:'Общая масса',c:'var(--kg-tot)',cls:'tot'},{k:'valKgFix',n:'Товары с фиксированным весом',c:'var(--kg-fix)',cls:'fix'},{k:'valKgVar',n:'Товары с переменным весом',c:'var(--kg-var)',cls:'var'}];
/* Какие линии скрыты (клик по плашке) — запоминается в браузере. */
var _kgHidden=(function(){try{return JSON.parse(localStorage.getItem('sgKgHidden')||'{}')||{}}catch(e){return {}}})();
function dbKgToggle(k){
  _kgHidden[k]=!_kgHidden[k];
  if(_KG_SER.every(function(s){return _kgHidden[s.k]}))_kgHidden[k]=false;   /* хотя бы одна линия видна */
  try{localStorage.setItem('sgKgHidden',JSON.stringify(_kgHidden))}catch(e){}
  _dbKgRefit();
}
function _dbKg(){
  var el=$('dbKg'),d=_dbData.days,S=_dbData.series,z=d.map(function(){return 0});
  var V={};_KG_SER.forEach(function(s){V[s.k]=S[s.k]||z});
  if(!S.valKgFix&&!S.valKgVar)V.valKgVar=V.valKg;
  var sum=function(a){return a.reduce(function(x,y){return x+y},0)};
  var v=V.valKg,tot=sum(v),act=v.filter(function(x){return x>0}),avg=act.length?tot/act.length:0;
  $('dbKgTot').innerHTML='<span class="db-kg-avg">в среднем '+_fmtKg(avg)+' кг в рабочий день</span>';
  var leg=$('dbKgLeg');
  if(leg)leg.innerHTML=_KG_SER.map(function(s){
    var off=!!_kgHidden[s.k];
    return '<button type="button" class="db-kg-lg is-'+s.cls+(off?' off':'')+'" aria-pressed="'+(!off)+'" onclick="dbKgToggle(\''+s.k+'\')" title="'+(off?'Показать':'Скрыть')+' на графике">'
      +'<span class="db-kg-lg-n"><span class="db-lg-d" style="background:'+s.c+'"></span>'+s.n+'</span><b>'+_fmtKg(sum(V[s.k]))+' кг</b></button>'}).join('');
  if(!tot){el.innerHTML='<div class="es es-none"><div class="es-ic"><i class="ic ic-scale"></i></div><div class="es-t">За период нет отчётов валидации с массой</div></div>';return}
  var vis=_KG_SER.filter(function(s){return !_kgHidden[s.k]});
  el.innerHTML='';var cb=el.parentNode,sub=cb.querySelector('.db-kg-sub'),lg=cb.querySelector('.db-kg-legend'),avail=cb.clientHeight-(sub?sub.offsetHeight+8:0)-(lg?lg.offsetHeight+8:0)-36;
  var W=Math.max(300,el.clientWidth||600),H=Math.max(170,Math.min(380,avail||170)),pl=44,pr=10,pt=16,pb=26;
  var max=_niceMax(Math.max.apply(null,[1].concat.apply([1],vis.map(function(s){return V[s.k]}))));
  var x=function(i){return pl+(W-pl-pr)*i/Math.max(1,d.length-1)},y=function(n){return pt+(H-pt-pb)*(1-n/max)};
  var g='';for(var k=0;k<=4;k++){var gv=max*k/4,gy=y(gv);g+='<line x1="'+pl+'" x2="'+(W-pr)+'" y1="'+gy+'" y2="'+gy+'" class="db-gl"/><text x="'+(pl-8)+'" y="'+(gy+4)+'" class="db-ax" text-anchor="end">'+_axN(gv)+'</text>'}
  var P=function(arr){return arr.map(function(n,i){return [x(i),y(n)]})};
  var L=function(pts){return 'M'+pts.map(function(p){return p[0].toFixed(1)+','+p[1].toFixed(1)}).join(' L')};
  var few=d.length<=31,svg='';
  /* Снизу вверх: переменный, фиксированный, общий — общая масса поверх. */
  vis.slice().reverse().forEach(function(s){
    var pts=P(V[s.k]),line=L(pts);
    if(s.cls==='tot')svg+='<path d="'+line+' L'+x(d.length-1).toFixed(1)+','+(H-pb)+' L'+x(0).toFixed(1)+','+(H-pb)+' Z" fill="url(#dbKgG)" class="db-kg-area"/>';
    svg+='<path d="'+line+'" class="db-kg-line db-kg-'+s.cls+'"/>';
    var dots=few?pts:[pts[pts.length-1]];
    svg+=dots.map(function(p,i){var last=!few||i===pts.length-1;return '<circle cx="'+p[0].toFixed(1)+'" cy="'+p[1].toFixed(1)+'" r="'+(last?4.2:2.6)+'" class="db-kg-dot db-kg-d-'+s.cls+(last?' last':'')+'"/>'}).join('');
  });
  var avgY=y(avg),showAvg=avg&&!_kgHidden.valKg;
  var lbl='<text x="'+x(0)+'" y="'+(H-6)+'" class="db-ax">'+_dShort(d[0])+'</text><text x="'+x(d.length-1)+'" y="'+(H-6)+'" class="db-ax db-ax-today" text-anchor="end">'+(d[d.length-1]===_isoDay(new Date())?'сегодня':_dShort(d[d.length-1]))+'</text>';
  var kid=_chReg({W:W,H:H,pts:P(V[vis[0].k]),days:d,band:[pt,H-pb],rows:function(i){return vis.map(function(s){return '<div class="db-tip-r"><span class="db-lg-d" style="background:'+s.c+'"></span>'+s.n+'<b>'+_fmtKg(V[s.k][i])+' кг</b></div>'}).join('')}});
  el.innerHTML='<svg data-ch="'+kid+'" viewBox="0 0 '+W+' '+H+'" width="100%" height="'+H+'" class="db-svg"><defs><linearGradient id="dbKgG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--kg-tot)" stop-opacity=".28"/><stop offset="1" stop-color="var(--kg-tot)" stop-opacity="0"/></linearGradient></defs>'+g
    +(showAvg?'<line x1="'+pl+'" x2="'+(W-pr)+'" y1="'+avgY+'" y2="'+avgY+'" class="db-kg-avgl"/>':'')+svg+lbl+'</svg>';
}
function _dbAttention(){
  var a=_dbData.attention||[];
  $('dbAttN').textContent=a.length?a.length:'';
  if(!a.length){$('dbAtt').innerHTML='<div class="db-ok"><span class="db-ok-ic"><i class="ic ic-check"></i></span><b>Всё в порядке</b><span>Остатки в норме, сгорающих кодов и отклонённых документов нет</span></div>';return}
  $('dbAtt').innerHTML=a.map(function(x,i){
    var ic=(x.stage?'<span class="db-ai-ic db-ai-days"><b>'+(x.days<=0?'!':x.days)+'</b><small>'+(x.days<=0?'сегодня':'дн.')+'</small></span>':'<span class="db-ai-ic"><i class="ic ic-'+x.icon+'"></i></span>');
    if(x.gtin&&typeof quickReorderKm==='function'){
      return '<div class="db-ai-row is-'+x.tone+'" style="animation-delay:'+(i*40)+'ms">'
        +'<button type="button" class="db-ai is-'+x.tone+'" onclick="nav(\''+x.go+'\')">'+ic+'<span class="db-ai-b"><span class="db-ai-t">'+esc(x.title)+'</span><span class="db-ai-s">'+esc(x.sub)+'</span></span></button>'
        +'<button type="button" class="btn btn-p btn-sm db-ai-reord" onclick="quickReorderKm(\''+esc(x.gtin)+'\',\''+esc(x.productGroup||'')+'\','+(+x.count||0)+','+(+x.minStock||500)+')" title="Быстро дозаказать КМ"><i class="ic ic-plus"></i> Дозаказать</button></div>';
    }
    return '<button type="button" class="db-ai is-'+x.tone+'" style="animation-delay:'+(i*40)+'ms" onclick="nav(\''+x.go+'\')">'+ic+'<span class="db-ai-b"><span class="db-ai-t">'+esc(x.title)+'</span><span class="db-ai-s">'+esc(x.sub)+'</span></span><i class="ic ic-right db-ai-go"></i></button>';
  }).join('');
}

/* ── Структура за период: свежая гармоничная палитра графиков ── */
var _dbMixState={by:'goods',what:'issued'};
var _MIX_COLORS=['#2563eb','#0ea5e9','#10b981','#6366f1','#f59e0b','#14b8a6','#8b5cf6','#64748b'];
function dbMixBy(b){_dbMixState.by=b;_segOn('dbMixBy','by',b);_dbMix();_dbKgRefit()}
function dbMixWhat(w){_dbMixState.what=w;_segOn('dbMixWhat','w',w);_dbMix();_dbKgRefit()}
function _dbKgRefit(){var el=$('dbKg');if(el){el.innerHTML='';_dbKg()}}
function _segOn(id,attr,v){document.querySelectorAll('#'+id+' button').forEach(function(b){b.classList.toggle('on',b.dataset[attr]===v)})}
function _dbMix(){
  var box=$('dbMix');if(!box||!_dbData)return;
  var w=_dbMixState.what,by=_dbMixState.by,items=(_dbData.breakdown&&_dbData.breakdown.items)||[];
  var rows=[];
  if(by==='group'){
    var g={};items.forEach(function(it){var k=it.productGroup||'—';if(!g[k])g[k]={key:k,v:0};g[k].v+=+it[w]||0});
    rows=Object.keys(g).map(function(k){return {label:pgName(k),grp:k,v:g[k].v,c:null}});
  }else rows=items.map(function(it){return {label:it.name,sub:it.gtin,pg:it.productGroup,v:+it[w]||0}});
  rows=rows.filter(function(r){return r.v>0}).sort(function(a,b){return b.v-a.v});
  var tot=rows.reduce(function(a,r){return a+r.v},0);
  var unit=w==='kg'?'кг':'КМ',fmt=w==='kg'?_fmtKg:_fmtN;
  if(!tot){box.innerHTML='<div class="es es-none"><div class="es-ic"><i class="ic ic-grid"></i></div><div class="es-t">За период нет данных</div><div class="es-s">'+(w==='kg'?'Нет отчётов валидации с массой':w==='checked'?'Нет отчётов валидации':'Коды не выдавались')+'</div></div>';return}
  /* Единая строгая палитра оттенков без радуги */
  rows.forEach(function(r,i){r.c=_MIX_COLORS[i%_MIX_COLORS.length]});
  var R=62,C=2*Math.PI*R,acc=0,arcs='';
  rows.forEach(function(r,i){var len=C*r.v/tot,gap=rows.length>1?2:0;
    arcs+='<circle r="'+R+'" cx="80" cy="80" fill="none" stroke="'+r.c+'" stroke-width="22" stroke-dasharray="'+Math.max(0,len-gap).toFixed(2)+' '+(C-Math.max(0,len-gap)).toFixed(2)+'" stroke-dashoffset="'+(-acc).toFixed(2)+'" class="db-mix-arc" style="animation-delay:'+(i*70)+'ms"><title>'+esc(r.label)+': '+fmt(r.v)+' '+unit+'</title></circle>';acc+=len});
  box.innerHTML='<div class="db-mix-chart"><svg viewBox="0 0 160 160" width="168" height="168"><g transform="rotate(-90 80 80)"><circle r="'+R+'" cx="80" cy="80" fill="none" stroke="var(--bg3)" stroke-width="22"/>'+arcs+'</g></svg>'
    +'<div class="db-mix-c"><b>'+fmt(tot)+'</b><span>'+unit+'</span></div></div>'
    +'<ul class="db-mix-l">'+rows.map(function(r){var p=Math.round(r.v/tot*100);
      return '<li><span class="db-mix-d" style="background:'+r.c+'"></span><span class="db-mix-n">'+((r.pg||r.grp)?'<span class="db-mix-e" title="'+esc(pgName(r.pg||r.grp))+'">'+pgIcon(r.pg||r.grp,20)+'</span>':'')+'<span class="db-mix-t">'+esc(r.label)+'</span></span><span class="db-mix-v"><b>'+fmt(r.v)+'</b><small>'+p+'%</small></span><span class="db-mix-bar"><i style="width:'+p+'%;background:'+r.c+'"></i></span></li>'}).join('')+'</ul>';
}
window.addEventListener('resize',function(){clearTimeout(window._dbRz);window._dbRz=setTimeout(function(){if(_dbData&&$('s-dash')&&$('s-dash').classList.contains('active')){_dbBars();_dbKg()}},150)});

/* ══ ПРОВЕРКА КОДА МАРКИРОВКИ (на главной и у магазина) ══
   Как в приложении «Честный ЗНАК»: запрос /api/suz/cz/check уходит на
   открытый сервис mobile.api.crpt.ru, токен не нужен, сведения приходят по
   любому коду. Данные программы (каталог, заказы) не используются. */
var _CK_TONE_IC={ok:'check',wait:'clock',out:'undo',bad:'x-circle',info:'search'};
var _CK_CAT={drugs:'Лекарства',bio:'БАД',antiseptic:'Антисептики',cosmetics:'Косметика и бытовая химия',perfumery:'Духи',
  milk:'Молочная продукция',water:'Упакованная вода',beer:'Пиво',nabeer:'Безалкогольное пиво',softdrinks:'Напитки',juice:'Соки',
  petfood:'Корма для животных',vetpharma:'Ветпрепараты',tobacco:'Табак',ncp:'Никотиносодержащая продукция',otp:'Табак',
  shoes:'Обувь',lp:'Одежда',tires:'Шины',photo:'Фототовары',bicycle:'Велосипеды',wheelchairs:'Медизделия',meat:'Мясо',
  conserve:'Консервы',grocery:'Бакалея',sweets:'Кондитерские изделия',chemistry:'Бытовая химия',vegetableoil:'Растительные масла',
  seafood:'Морепродукты',toys:'Игрушки',titan:'Пищевые добавки'};
/* Принимается только DataMatrix кода маркировки: 01 + GTIN (14 цифр)
   [+ 3103 и вес] + 21 + серийный номер (крипто-хвост после GS — любой). */
var _CK_DM=/^01\d{14}(?:3103\d{6})?21[\x21-\x7e]{4,}$/;
function ckDmError(full){
  var flat=String(full||'').split('\x1d')[0].trim();
  if(/[А-Яа-яЁё]/.test(flat))return 'В коде русские буквы — переключите раскладку на EN или настройте сканер';
  if(_CK_DM.test(flat))return '';
  var d=flat.replace(/\s/g,'');
  if(/^\d{8}$|^\d{12,14}$/.test(d))return 'Это штрихкод товара (EAN), а нужен код маркировки — квадратный DataMatrix на упаковке';
  if(/^https?:\/\//i.test(d))return 'Это QR-код со ссылкой, а нужен код маркировки DataMatrix';
  return 'Это не код маркировки DataMatrix: он начинается с 01 и GTIN товара';
}
function ckGo(code){
  code=_ruLayoutFix(String(code||'').trim());if(!code){toast('Введите или отсканируйте код маркировки','e');$('dbCheckQ').focus();return}
  var full=(typeof _valNormalizeScan==='function')?_valNormalizeScan(code):code,bad=ckDmError(full);
  if(bad){toast(bad,'e',5000);$('dbCheckQ').value='';$('dbCheckQ').focus();return}
  if(!$('s-dash').classList.contains('active'))nav('dash');
  $('dbCheckQ').value='';   /* поле сразу очищается — можно сканировать следующий код */
  ckLoad(code);
}
function ckClose(outId){outId=outId||'ckOut';var o=$(outId);if(!o)return;o.style.display='none';o.innerHTML='';if(outId==='ckOut'){var q=$('dbCheckQ');if(q)q.value=''}}
function _ckDt(iso,time){
  var d=new Date(iso);if(!iso||isNaN(d))return '';
  return d.toLocaleDateString('ru-RU')+(time?', '+d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}):'');
}
function ckCopy(btn,t){
  var ok=function(){btn.classList.add('is-ok');btn.innerHTML='<i class="ic ic-check"></i>';setTimeout(function(){btn.classList.remove('is-ok');btn.innerHTML='<i class="ic ic-copy"></i>'},1400)};
  if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(t).then(ok,function(){});
  else{var a=document.createElement('textarea');a.value=t;a.style.position='fixed';a.style.opacity='0';document.body.appendChild(a);a.select();try{document.execCommand('copy');ok()}catch(e){}a.remove()}
}
function _ckCatBadge(c){
  if(!c)return '';
  if(typeof _pgFind==='function'&&_pgFind(c))return pgBadge(c);
  return '<span class="ck-chip">'+esc(_CK_CAT[c]||c)+'</span>';
}
/* Проверка — три шага: ckFetch() спрашивает сервер, ckSummary() — строка для
   списка (статус, товар), ckHtml() — карточка результата. ckLoad() показывает
   карточку на главной; у магазина список хранит ответы и раскрывает их сам. */
async function ckFetch(full){
  try{var x=await(await fetch('/api/suz/cz/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:full})})).json();x._at=Date.now();return x}
  catch(e){return {ok:false,kind:'net',error:e.message||String(e)}}
}
function _ckErrTitle(x){
  var k=(x&&x.kind)||'';
  return k==='format'?'Не DataMatrix':k==='net'?'Нет связи с сервером':k==='offline'?'Нет связи с «Честным ЗНАКом»':k==='refused'?'«Честный ЗНАК» отклонил запрос':'«Честный ЗНАК» не ответил';
}
/* Этап кода: из ГИС МТ (True API, src:'gis'), а без токена — по статусу
   «Честного ЗНАКа» (src:'cz', поле lifeStatus с сервера). Без дат этапов. */
var _CK_LIFE={EMITTED:['Эмитирован','wait'],APPLIED:['Нанесён','wait'],INTRODUCED:['В обороте','ok'],RETIRED:['Выбыл','out'],WRITTEN_OFF:['Списан','bad']};
function _ckLife(x){
  var g=x.gis||{};
  if(g.ok&&g.found&&!g.closed)return {src:'gis',status:g.status,ru:g.statusRu||'—',tone:g.tone||'info',emissionDate:g.emissionDate,applicationDate:g.applicationDate,
    introducedDate:g.introducedDate,finSub:g.withdrawReasonRu||x.statusRu||'',statusExRu:g.statusExRu,blocked:!!g.markWithdraw};
  var m=_CK_LIFE[x.lifeStatus];
  if(m)return {src:'cz',status:x.lifeStatus,ru:m[0],tone:m[1],applicationDate:x.applicationDate,finSub:x.statusRu||'',blocked:false};
  return null;
}
/* {ok, name, label, tone, gtin} — для списка проверок */
function ckSummary(x,flat){
  var gtin=(x&&x.gtin)||(String(flat).match(/^01(\d{14})/)||[])[1]||'';
  if(!x||!x.ok)return {ok:false,name:'',label:_ckErrTitle(x),tone:'bad',gtin:gtin};
  if(!x.found)return {ok:false,name:'',label:'Не найден',tone:'bad',gtin:gtin};
  var life=_ckLife(x);
  return {ok:true,name:x.productName||('GTIN '+gtin),gtin:gtin,
    label:life?life.ru:(x.statusRu||'—'),tone:life?life.tone:(x.tone||'info'),src:life?life.src:''};
}
function ckHtml(x,flat,close){
  close=close||'';
  function fail(title,text,tone){
    return '<div class="ck-panel is-err">'+close
      +'<div class="ck-err"><span class="ck-err-ic"><i class="ic ic-'+(tone==='nf'?'search':'x-circle')+'"></i></span><div><div class="ck-err-t">'+esc(title)+'</div>'
      +'<div class="ck-err-s">'+esc(text||'')+'</div><div class="ck-code">'+esc(flat)+'</div></div></div></div>';
  }
  if(!x||!x.ok)return fail(_ckErrTitle(x),(x&&x.error)||'Ошибка запроса');
  if(!x.found)return fail('Код не найден в ГИС МТ','Такой код не выпускался или считан не полностью. Отсканируйте код ещё раз — весь DataMatrix, а не штрихкод.','nf');
  var gtin=x.gtin||(flat.match(/^01(\d{14})/)||[])[1]||'';
  var name=x.productName||('GTIN '+gtin);
  /* Статус в ГИС МТ (True API): эмитирован / нанесён / в обороте / выбыл / списан */
  var gis=x.gis||{},life=_ckLife(x),gok=!!life&&life.src==='gis';
  var tone=life?life.tone:(x.tone||'info');
  var stMain=life?life.ru:(x.statusRu||'—');
  var stSub=x.statusRu&&x.statusRu!==stMain?x.statusRu:'';
  var noTok=gis.kind==='token';
  var stNote=gis.ok?'':(life?(noTok?'Нет токена True API: этап определён по данным «Честного ЗНАКа», без дат этапов и владельца'
      :'ГИС МТ не ответил ('+(gis.error||'ошибка')+'): этап определён по данным «Честного ЗНАКа»')
    :(noTok?'Статус ГИС МТ: нет токена True API':gis.error?'Статус ГИС МТ: '+gis.error:''));
  var stepsHtml='';
  if(life&&life.status){
    var st=life.status,fin=st==='WRITTEN_OFF'?['x-circle','Списан','bad']:['undo','Выбыл','out'];
    var steps=[['qr','Эмитирован',life.emissionDate],['tag','Нанесён',life.applicationDate],['cycle','В обороте',life.introducedDate],[fin[0],fin[1],'']];
    var cur={EMITTED:0,APPLIED:1,APPLIED_NOT_PAID:1,INTRODUCED:2,RETIRED:3,WITHDRAWN:3,WRITTEN_OFF:3,DISAGGREGATION:3,DISAGGREGATED:3}[st];
    if(cur===undefined)cur=-1;
    stepsHtml='<div class="ck-steps" style="--p:'+(cur<=0?0:cur/3*100)+'%"><span class="ck-track"><i></i></span>'+steps.map(function(s,i){
      var dn=i<=cur,last=i===3;
      var sub=last?(dn?life.finSub:''):_ckDt(s[2]);
      return '<div class="ck-step'+(dn?' done':'')+(i===cur?' cur':'')+(last&&dn?' is-'+fin[2]:'')+'"><span class="ck-step-ic"><i class="ic ic-'+s[0]+'"></i></span>'
        +'<span class="ck-step-t">'+s[1]+'</span><span class="ck-step-d">'+esc(sub||(dn?'':'—'))+'</span></div>';
    }).join('')+'</div>';
  }
  /* Срок годности: сколько осталось */
  var exp='',ex=x.expiration||{};
  if(x.expireDate){
    var left=Math.ceil((new Date(x.expireDate)-new Date())/86400000);
    exp=left<0?'<span class="ck-badge is-bad">истёк '+(-left)+' '+_plural(-left,'день','дня','дней')+' назад</span>'
       :'<span class="ck-badge'+(left<=3?' is-wait':' is-ok')+'">'+(left===0?'истекает сегодня':'осталось '+left+' '+_plural(left,'день','дня','дней'))+'</span>';
  }
  function cc(ic,k,v,sub,extra,cls){if(!v)return '';return '<div class="ck-card'+(cls?' '+cls:'')+'"><div class="ck-card-k"><span class="ck-card-i"><i class="ic ic-'+ic+'"></i></span>'+k+'</div>'
    +'<div class="ck-card-v" title="'+esc(v)+'">'+esc(v)+'</div>'+(sub?'<div class="ck-card-s">'+esc(sub)+'</div>':'')+(extra||'')+'</div>'}
  var ph=x.pharmacy||{};
  var cards=cc('box','Производитель',x.producer,x.producerInn?'ИНН '+x.producerInn:x.country)
    +cc('users','Владелец сейчас',gis.ownerName,gis.ownerInn?'ИНН '+gis.ownerInn:'')
    +cc('users','Импортёр',x.importer,'')
    +cc('calendar','Годен до',_ckDt(x.expireDate)||ex.until,ex.text||'',exp)
    +(stepsHtml?'':cc('tag','Нанесён',_ckDt(x.applicationDate),''))   /* при пути кода дата нанесения уже на шкале */
    +cc('undo','Выбыл',_ckDt(x.receiptDate,true),'','','is-out')
    +cc('batch','Серия',x.batch,'')
    +cc('stack','Форма выпуска',[ph.form,ph.dosage,ph.quantity].filter(Boolean).join(', '),ph.activeSubstance||'');
  var attrs=(x.attributes||[]).map(function(a){return '<div class="ck-attr"><span>'+esc(a.k)+'</span><b>'+esc(a.v)+'</b></div>'}).join('');
  var img=(x.images||[])[0];
  var pic=img?'<span class="ck-photo"><img src="'+esc(img)+'" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add(\'is-none\')">'+pgIcon(x.category,56)+'</span>':pgIcon(x.category,56);
  var at=x._at?new Date(x._at):new Date();
  return '<div class="ck-panel tone-'+tone+'">'+(close||'')
    +'<div class="ck-top">'
      +'<div class="ck-ic">'+pic+'</div>'
      +'<div class="ck-hl">'
        +'<div class="ck-kicker"><i class="ic ic-satellite"></i>'+(gok?'ГИС МТ · «Честный ЗНАК»':'«Честный ЗНАК»')+' · данные на '+at.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})+'</div>'
        +'<div class="ck-name">'+esc(name)+'</div>'
        +'<div class="ck-meta">'+_ckCatBadge(x.category)+(gtin?'<span class="ck-chip">GTIN <b>'+esc(gtin)+'</b></span>':'')
          +(x.country?'<span class="ck-chip">'+esc(x.country)+'</span>':'')
          +(x.labels||[]).filter(function(t){return !/гмо/i.test(String(t))}).map(function(t){return '<span class="ck-chip ck-lbl">'+esc(t)+'</span>'}).join('')+'</div>'
        +'<div class="ck-code" title="Код без крипто-хвоста"><span>'+esc(x.cis||flat)+'</span><button type="button" class="ck-copy" onclick="ckCopy(this,\''+esc(x.cis||flat).replace(/'/g,"\\'")+'\')" title="Скопировать код" aria-label="Скопировать код"><i class="ic ic-copy"></i></button></div>'
      +'</div>'
      +'<div class="ck-status is-'+tone+'"><span class="ck-status-ic"><i class="ic ic-'+(_CK_TONE_IC[tone]||'search')+'"></i></span>'
        +'<span class="ck-status-k">'+(gok?'Статус в ГИС МТ':life?'Статус по «Честному ЗНАКу»':'«Честный ЗНАК»')+'</span>'
        +'<b>'+esc(stMain)+'</b>'
        +(stSub?'<span>'+esc(stSub)+'</span>':'')
        +(life&&life.statusExRu?'<span>'+esc(life.statusExRu)+'</span>':'')
        +((x.blocked||(life&&life.blocked))&&!/блок/i.test(stMain)?'<span class="is-bad">Заблокирован</span>':'')+'</div>'
    +'</div>'
    +(stNote||x.czError?'<div class="ck-note"><i class="ic ic-satellite"></i>'+esc(x.czError||stNote)+'</div>':'')
    +stepsHtml
    +(cards?'<div class="ck-cards">'+cards+'</div>':'')
    +(attrs?'<div class="ck-attrs"><div class="ck-card-k"><span class="ck-card-i"><i class="ic ic-doc"></i></span>Сведения о товаре</div><div class="ck-attrs-g">'+attrs+'</div></div>':'')
  +'</div>';
}
var _ckSeq={};
async function ckLoad(code,o){
  o=o||{};var outId=o.out||'ckOut',out=$(outId),seq=_ckSeq[outId]=(_ckSeq[outId]||0)+1;
  var close='<button type="button" class="close ck-close" onclick="ckClose(\''+outId+'\')" aria-label="Закрыть"><i class="ic ic-close"></i></button>';
  var full=(typeof _valNormalizeScan==='function')?_valNormalizeScan(code):code;
  var flat=String(full).split('\x1d')[0];
  out.style.display='';
  out.innerHTML='<div class="ck-panel is-load">'+close+'<div class="ck-kicker"><i class="ic ic-satellite"></i>Запрос в ГИС МТ…</div>'
    +'<div class="ck-code">'+esc(flat)+'</div>'+skelLines(3)+'</div>';
  out.scrollIntoView({behavior:'smooth',block:'nearest'});
  var x=await ckFetch(full);
  if(seq!==_ckSeq[outId])return;
  out.innerHTML=ckHtml(x,flat,close);
}
function _plural(n,a,b,c){n=Math.abs(n)%100;var n1=n%10;if(n>10&&n<20)return c;if(n1>1&&n1<5)return b;if(n1===1)return a;return c}

/* ══ МИНИ-ГРАФИКИ РАСХОДА В ОСТАТКЕ ══ */
var _spkData=null,_spkAt=0;
async function stSparkFill(){
  var els=document.querySelectorAll('.st-spk[data-gtin]');if(!els.length)return;
  if(!_spkData||Date.now()-_spkAt>60000){
    try{_spkData=await(await fetch('/api/insights/consumption?days=7')).json();_spkAt=Date.now()}catch(e){return}
  }
  els.forEach(function(el){
    var a=(_spkData.items||{})[el.dataset.gtin]||[0,0,0,0,0,0,0];
    var sum=a.reduce(function(x,y){return x+y},0),avg=sum/a.length;
    if(!sum){el.innerHTML='<span class="spk-none">нет расхода</span>';el.title='За 7 дней коды не выдавались';return}
    var W=112,H=26,max=Math.max.apply(null,a)||1;
    var pts=a.map(function(v,i){return [(i*(W-4)/(a.length-1)+2).toFixed(1),(H-3-(H-6)*v/max).toFixed(1)]});
    var line='M'+pts.map(function(p){return p.join(',')}).join(' L');
    var p=el.closest('tr,.sk-item,.stk');var cnt=0;if(p){var b=p.querySelector('.st-num b');cnt=b?+(b.textContent.replace(/\s/g,'')):0}
    var days=avg?Math.floor(cnt/avg):0;
    var sid=_chReg({W:W,H:H,pts:pts.map(function(p){return [+p[0],+p[1]]}),days:_spkData.days||[],rows:(function(arr){return function(i){return '<div class="db-tip-r">Выдано<b>'+_fmtN(arr[i])+' шт.</b></div>'}})(a)});
    el.innerHTML='<svg data-ch="'+sid+'" width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'"><path d="'+line+' L'+pts[pts.length-1][0]+','+H+' L'+pts[0][0]+','+H+' Z" class="spk-a"/><path d="'+line+'" class="spk-l"/><circle cx="'+pts[pts.length-1][0]+'" cy="'+pts[pts.length-1][1]+'" r="2.4" class="spk-d"/></svg>'
      +'<span class="spk-t"><b>~'+_fmtN(Math.round(avg))+'</b> шт/день</span>'+(cnt?('<span class="spk-t2">хватит на '+(days>99?'99+':days)+' '+_plural(days,'день','дня','дней')+'</span>'):'');
    el.classList.toggle('spk-warn',!!cnt&&days<7);
    el.removeAttribute('title');
  });
}

/* ══ ЕДИНОЕ ОФОРМЛЕНИЕ (фиксированная сочетаемая палитра) ══ */
function accentApply(){
  document.documentElement.removeAttribute('data-accent');
  try{localStorage.removeItem('sgAccent')}catch(e){}
}
function accentSet(){accentApply()}
function _accentDots(){}
(function(){accentApply()})();

/* ══ ПОДСКАЗКИ НА ТОЧКАХ ГРАФИКОВ ══
   Ближайшая к курсору точка с датой и значением; данные — в реестре по data-ch. */
var _CH={},_chSeq=0;
function _chReg(o){var id='ch'+(++_chSeq);_CH[id]=o;
  if(_chSeq%200===0)Object.keys(_CH).forEach(function(k){if(k!==id&&!document.querySelector('svg[data-ch="'+k+'"]'))delete _CH[k]});
  return id}
function _chEls(){
  var t=$('chTip');
  if(!t){t=document.createElement('div');t.id='chTip';t.className='db-tip ch-tip';document.body.appendChild(t);
    var d=document.createElement('div');d.id='chDot';d.className='ch-dot';document.body.appendChild(d);
    var l=document.createElement('div');l.id='chLine';l.className='ch-line';document.body.appendChild(l)}
  return [t,$('chDot'),$('chLine')];
}
function _chHide(){var t=$('chTip');if(t){t.classList.remove('show');$('chDot').classList.remove('show');$('chLine').classList.remove('show')}}
function _chMove(svg,cx){
  var o=_CH[svg.getAttribute('data-ch')];if(!o||!o.pts||!o.pts.length)return _chHide();
  var r=svg.getBoundingClientRect();if(!r.width)return;
  var vx=(cx-r.left)/r.width*o.W,best=0,bd=1e9;
  o.pts.forEach(function(p,i){var dd=Math.abs(p[0]-vx);if(dd<bd){bd=dd;best=i}});
  var p=o.pts[best],px=r.left+p[0]/o.W*r.width,py=r.top+p[1]/o.H*r.height;
  var els=_chEls(),tip=els[0],dot=els[1],ln=els[2];
  var day=o.days&&o.days[best];
  tip.innerHTML='<div class="db-tip-h">'+(day?(_dShort(day)+' · '+_dWd(day)+(day===_isoDay(new Date())?' · сегодня':'')):'')+'</div>'+o.rows(best);
  dot.style.left=px+'px';dot.style.top=py+'px';dot.classList.add('show');
  if(o.band){ln.style.left=px+'px';ln.style.top=(r.top+o.band[0]/o.H*r.height)+'px';ln.style.height=((o.band[1]-o.band[0])/o.H*r.height)+'px';ln.classList.add('show')}else ln.classList.remove('show');
  tip.classList.add('show');
  var tw=tip.offsetWidth,th=tip.offsetHeight;
  var left=Math.max(8,Math.min(window.innerWidth-tw-8,px-tw/2)),top=py-th-14;
  if(top<8)top=py+16;
  tip.style.left=left+'px';tip.style.top=top+'px';
}
(function(){
  var raf=0,last=null;
  function on(e){
    var pt=e.touches?e.touches[0]:e;var svg=e.target&&e.target.closest?e.target.closest('svg[data-ch]'):null;
    if(!svg){if(last){last=null;_chHide()}return}
    last=svg;var x=pt.clientX;cancelAnimationFrame(raf);raf=requestAnimationFrame(function(){_chMove(svg,x)});
  }
  document.addEventListener('mousemove',on,{passive:true});
  document.addEventListener('touchstart',on,{passive:true});
  document.addEventListener('scroll',_chHide,true);
})();

/* ══ КОД, НАБРАННЫЙ В РУССКОЙ РАСКЛАДКЕ ══
   Сканер-клавиатура при русской раскладке вводит «ф» вместо «a». Если код пришёл
   кириллицей (вставка из буфера и т.п.), переводим обратно — в КМ кириллицы не бывает. */
var _RU_LAT=(function(){
  var ru='йцукенгшщзхъфывапролджэячсмитьбюё',en="qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
  var RU='ЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮЁ',EN='QWERTYUIOP{}ASDFGHJKL:"ZXCVBNM<>~';
  var m={};for(var i=0;i<ru.length;i++){m[ru[i]]=en[i];m[RU[i]]=EN[i]}
  /* знаки, которые в русской раскладке стоят на других клавишах */
  m['.']='/';m[',']='?';m['"']='@';m['№']='#';m[';']='$';m[':']='^';m['?']='&';
  return m;
})();
function _ruLayoutFix(s){
  if(!/[а-яё]/i.test(s))return s;
  return s.replace(/./g,function(c){return _RU_LAT.hasOwnProperty(c)?_RU_LAT[c]:c});
}
document.addEventListener('DOMContentLoaded',function(){
  var q=$('dbCheckQ');if(!q)return;
  if(typeof Scanner!=='undefined'&&Scanner.attachInput)Scanner.attachInput(q);
  /* Сканер без Enter в конце (или с Tab) — ищем сами, когда ввод затих:
     в поле уже есть начало кода «01 + 14 цифр + 21 + серийный номер». */
  var t=null;
  q.addEventListener('input',function(){
    clearTimeout(t);
    var v=_ruLayoutFix(q.value||'');
    if(/01\d{14}21\S{4,}/.test(v))t=setTimeout(function(){if(q.value)ckGo(q.value)},350);
  });
  q.addEventListener('keydown',function(e){if(e.key==='Tab'&&q.value){e.preventDefault();clearTimeout(t);ckGo(q.value)}});
});

/* Новый заход на главную — результат проверки кода закрыт. */
document.addEventListener('DOMContentLoaded',function(){
  var _n=window.nav;if(typeof _n!=='function')return;
  window.nav=function(n){
    var dash=$('s-dash');
    if(n==='dash'&&dash&&!dash.classList.contains('active'))ckClose();
    return _n.apply(this,arguments);
  };
});
