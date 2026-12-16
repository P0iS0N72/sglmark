/* ══ КАЛЕНДАРЬ ВМЕСТО <input type="date"> ══
   Стандартное поле даты выглядит по-разному в разных браузерах и даже
   показывает «mm/dd/yyyy». Каждое <input type="date"> (в том числе
   добавленное на страницу позже) заменяется полем «дд.мм.гггг» со своим
   календарём, как у магазина. Сам <input> остаётся (становится скрытым) и
   хранит дату в ISO (ГГГГ-ММ-ДД): код программы по-прежнему читает и пишет
   его .value, а обработчики onchange / oninput срабатывают как раньше.
   Дату можно выбрать в календаре или набрать цифрами. Не трогать поле —
   атрибут data-native. Окно календаря — _shPopOpen/_shPopClose (shop.js). */

var _DP_MONTHS=['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
var _dpValDesc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
var _dpDisDesc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'disabled');

function _dpIso(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')}
function _dpToRu(iso){iso=String(iso||'');return /^\d{4}-\d{2}-\d{2}$/.test(iso)?iso.slice(8,10)+'.'+iso.slice(5,7)+'.'+iso.slice(0,4):''}
/* «21.10.2026», «21.10.26», «21102026» → ISO; '' — пусто; null — не дата */
function _dpParse(s){
  s=String(s||'').trim();if(!s)return '';
  var m=s.match(/^(\d{1,2})[.\/,\- ](\d{1,2})[.\/,\- ](\d{2}|\d{4})$/)||s.match(/^(\d{2})(\d{2})(\d{4}|\d{2})$/);
  if(!m)return null;
  var d=+m[1],mo=+m[2],y=+m[3];if(m[3].length===2)y+=2000;
  var dt=new Date(y,mo-1,d);
  return (dt.getFullYear()===y&&dt.getMonth()===mo-1&&dt.getDate()===d)?_dpIso(dt):null;
}

/* Календарь у anchor. o: {value, min, max, clear, onPick(iso|'')} */
function dpCalendar(anchor,o,keep){
  if(!keep&&_shPopAnchor===anchor){_shPopClose();return}
  var today=_dpIso(new Date()),v=o.value||'';
  if(!keep||!anchor._dpM){var base=(v||(o.max&&o.max<today?o.max:today)).split('-');anchor._dpM=[+base[0],+base[1]-1]}
  var y=anchor._dpM[0],m=anchor._dpM[1],ym=y+'-'+String(m+1).padStart(2,'0');
  var first=new Date(y,m,1),start=(first.getDay()+6)%7,days=new Date(y,m+1,0).getDate();
  var cells='';for(var i=0;i<start;i++)cells+='<span></span>';
  for(var d=1;d<=days;d++){
    var iso=ym+'-'+String(d).padStart(2,'0');
    var dis=(o.max&&iso>o.max)||(o.min&&iso<o.min);
    cells+='<button type="button" class="sh-cal-d'+(iso===v?' on':'')+(iso===today?' today':'')+'" data-d="'+iso+'"'+(dis?' disabled':'')+'>'+d+'</button>';
  }
  var prevDis=o.min&&ym<=o.min.slice(0,7),nextDis=o.max&&ym>=o.max.slice(0,7);
  var prevYDis=o.min&&(y-1)+'-12'<o.min.slice(0,7),nextYDis=o.max&&(y+1)+'-01'>o.max.slice(0,7);
  var todayOk=!((o.max&&today>o.max)||(o.min&&today<o.min));
  var html='<div class="sh-cal-h">'
      +'<span class="dp-navs"><button type="button" class="sh-cal-nav" data-ny="-1" aria-label="Предыдущий год"'+(prevYDis?' disabled':'')+'><i class="ic ic-left"></i><i class="ic ic-left"></i></button>'
      +'<button type="button" class="sh-cal-nav" data-nav="-1" aria-label="Предыдущий месяц"'+(prevDis?' disabled':'')+'><i class="ic ic-left"></i></button></span>'
      +'<b>'+_DP_MONTHS[m]+' '+y+'</b>'
      +'<span class="dp-navs"><button type="button" class="sh-cal-nav" data-nav="1" aria-label="Следующий месяц"'+(nextDis?' disabled':'')+'><i class="ic ic-right"></i></button>'
      +'<button type="button" class="sh-cal-nav" data-ny="1" aria-label="Следующий год"'+(nextYDis?' disabled':'')+'><i class="ic ic-right"></i><i class="ic ic-right"></i></button></span></div>'
    +'<div class="sh-cal-w"><span>Пн</span><span>Вт</span><span>Ср</span><span>Чт</span><span>Пт</span><span>Сб</span><span>Вс</span></div>'
    +'<div class="sh-cal-g">'+cells+'</div>'
    +'<div class="sh-cal-f">'+(o.clear&&v?'<button type="button" class="btn btn-g btn-sm" data-clear="1">Очистить</button>':'')
      +(todayOk?'<button type="button" class="btn btn-g btn-sm" data-d="'+today+'">Сегодня</button>':'')+'</div>';
  var el=_shPopOpen(anchor,html,'sh-pop-cal');
  el.addEventListener('mousedown',function(e){e.preventDefault()});   /* фокус остаётся в поле */
  el.addEventListener('click',function(e){
    var n=e.target.closest('[data-nav],[data-ny]');
    if(n){if(n.disabled)return;
      var k=+(n.getAttribute('data-nav')||0),ky=+(n.getAttribute('data-ny')||0);
      var mm=anchor._dpM[1]+k;anchor._dpM=[anchor._dpM[0]+ky+Math.floor(mm/12),(mm%12+12)%12];
      dpCalendar(anchor,o,true);return}
    if(e.target.closest('[data-clear]')){_shPopClose();o.onPick('');return}
    var b=e.target.closest('[data-d]');if(!b||b.disabled)return;
    _shPopClose();o.onPick(b.getAttribute('data-d'));
  });
}

function dpEnhance(inp){
  if(!inp||inp._dp||String(inp.getAttribute('type')).toLowerCase()!=='date'||inp.hasAttribute('data-native'))return;
  inp._dp=true;
  var vis=document.createElement('input');
  vis.type='text';vis.className=((inp.className||'')+' dp-inp').trim();
  if(inp.getAttribute('style'))vis.setAttribute('style',inp.getAttribute('style'));
  vis.placeholder='дд.мм.гггг';
  /* На телефоне дата — из календаря-шторки: экранная клавиатура его закрывала */
  vis.inputMode=matchMedia('(pointer:coarse)').matches?'none':'numeric';vis.autocomplete='off';vis.maxLength=10;vis.size=10;vis.spellcheck=false;
  if(inp.title)vis.title=inp.title;
  if(inp.id){
    vis.id=inp.id+'_dp';
    var lb=document.querySelector('label[for="'+inp.id+'"]');if(lb)lb.htmlFor=vis.id;
  }
  vis.setAttribute('aria-label',inp.getAttribute('aria-label')||(inp.id&&lb?lb.textContent.trim():'Дата'));
  inp.parentNode.insertBefore(vis,inp.nextSibling);
  inp.setAttribute('type','hidden');
  /* Значение ставит код (inp.value=…) — показываем его в поле */
  Object.defineProperty(inp,'value',{configurable:true,
    get:function(){return _dpValDesc.get.call(this)},
    set:function(x){_dpValDesc.set.call(this,x);vis.value=_dpToRu(_dpValDesc.get.call(this))}});
  Object.defineProperty(inp,'disabled',{configurable:true,
    get:function(){return _dpDisDesc.get.call(this)},
    set:function(x){_dpDisDesc.set.call(this,x);vis.disabled=!!x}});
  vis.value=_dpToRu(inp.value);vis.disabled=inp.disabled;

  function lim(){return {min:inp.getAttribute('min')||'',max:inp.getAttribute('max')||''}}
  function setIso(iso){
    if(iso===inp.value){vis.value=_dpToRu(iso);return}
    inp.value=iso;
    inp.dispatchEvent(new Event('input',{bubbles:true}));
    inp.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function commit(){
    var iso=_dpParse(vis.value),l=lim();
    if(iso===null||(iso&&((l.min&&iso<l.min)||(l.max&&iso>l.max)))){
      vis.classList.add('dp-bad');setTimeout(function(){vis.classList.remove('dp-bad')},900);
      vis.value=_dpToRu(inp.value);return}
    setIso(iso);
  }
  function open(){
    if(vis.disabled||vis.readOnly)return;
    var l=lim();
    dpCalendar(vis,{value:inp.value,min:l.min,max:l.max,clear:!inp.required,onPick:function(iso){setIso(iso);if(!matchMedia('(pointer:coarse)').matches)vis.focus()}});
  }
  vis.addEventListener('click',open);
  /* Набор цифрами: точки ставятся сами — 21102026 → 21.10.2026 */
  vis.addEventListener('input',function(e){
    if(e.inputType&&e.inputType.indexOf('delete')===0)return;
    var dg=vis.value.replace(/\D/g,'').slice(0,8);
    vis.value=dg.length>4?dg.slice(0,2)+'.'+dg.slice(2,4)+'.'+dg.slice(4):dg.length>2?dg.slice(0,2)+'.'+dg.slice(2):dg;
  });
  vis.addEventListener('keydown',function(e){
    if(e.key==='Enter'){e.preventDefault();_shPopClose();commit()}
    else if(e.key==='ArrowDown'&&e.altKey){e.preventDefault();open()}
    else if(e.key==='Escape'&&_shPopAnchor===vis){e.preventDefault();e.stopPropagation();_shPopClose()}
  });
  vis.addEventListener('blur',function(){if(vis.value!==_dpToRu(inp.value))commit()});
}

function dpEnhanceAll(root){
  (root||document).querySelectorAll('input[type="date"]').forEach(dpEnhance);
}
/* Поля, появившиеся позже (разметка разделов, главная, окна) */
(function(){
  function start(){
    dpEnhanceAll(document);
    new MutationObserver(function(list){
      for(var i=0;i<list.length;i++){
        var a=list[i].addedNodes;
        for(var j=0;j<a.length;j++){
          var n=a[j];if(n.nodeType!==1)continue;
          if(n.tagName==='INPUT')dpEnhance(n);else if(n.querySelector&&n.querySelector('input[type="date"]'))dpEnhanceAll(n);
        }
      }
    }).observe(document.body,{childList:true,subtree:true});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
