/* Кольцо со счётчиком подстраивается под свободное место в карточке, а
   цифры — под кольцо (чем больше знаков, тем мельче шрифт). Текст
   результата уменьшается, пока не уместится в две строки своей рамки. */
function _vfsFitText(el,maxPx,minPx,lines){
  if(!el)return;
  var fs=maxPx;el.style.setProperty('font-size',fs+'px','important');
  el.style.webkitLineClamp='unset';el.style.setProperty('display','block','important');
  while(fs>minPx){
    var lh=parseFloat(getComputedStyle(el).lineHeight)||fs*1.35;
    if(el.scrollHeight<=lh*lines+parseFloat(getComputedStyle(el).paddingTop)+parseFloat(getComputedStyle(el).paddingBottom)+2)break;
    fs-=1;el.style.setProperty('font-size',fs+'px','important');
  }
  var ok=el.scrollHeight<=(parseFloat(getComputedStyle(el).lineHeight)||fs*1.35)*lines+parseFloat(getComputedStyle(el).paddingTop)+parseFloat(getComputedStyle(el).paddingBottom)+2;
  el.style.removeProperty('display');el.style.webkitLineClamp=String(lines);
  return ok;
}
function _vfsFit(){
  var fs=$('valFs');if(!fs||fs.style.display==='none')return;
  var main=fs.querySelector('.val-fs-main'),ring=$('vfsRingBox');if(!main||!ring)return;
  var narrow=window.innerWidth<=900;
  if(!_vfsFitText($('valFsLast'),narrow?17:21,14,2))_vfsFitText($('valFsLast'),15,12,3);
  /* Название товара — крупно, от размера экрана. Высота строки под название
     фиксирована (2 строки), поэтому длинное или короткое название ничего не
     сдвигает: длинное лишь уменьшается, чтобы влезть в эти 2 строки. */
  var nmEl=$('valFsName');
  if(nmEl){
    var T=narrow?Math.max(24,Math.min(36,window.innerWidth*0.06))
                :Math.max(32,Math.min(66,window.innerHeight*0.068,window.innerWidth*0.042));
    T=Math.round(T);
    var tt=nmEl.parentNode,lb=tt&&tt.querySelector('.val-fs-label'),sp=tt&&tt.querySelector('.vfs-btn-sp');
    var bt=fs.querySelector('.vfs-btns');
    /* место под кнопками свободно — название обтекает их и продолжается ниже */
    if(sp&&bt&&tt){
      sp.style.width=sp.style.height='0px';
      var tr=tt.getBoundingClientRect(),br=bt.getBoundingClientRect();
      sp.style.width=Math.max(0,Math.ceil(tr.right-br.left+14))+'px';
      sp.style.height=Math.max(0,Math.ceil(br.bottom-tr.top+6))+'px';
    }
    var lbH=lb?lb.offsetHeight+2:0;
    var H=Math.ceil(T*1.15*2);
    var btH=bt?bt.offsetHeight:0;
    if(tt)tt.style.height=Math.max(H+lbH,btH)+'px';
    nmEl.style.maxHeight='none';
    var f=T;nmEl.style.setProperty('font-size',f+'px','important');
    while(f>20&&nmEl.scrollHeight>H+2){f-=1;nmEl.style.setProperty('font-size',f+'px','important')}
  }
  var size;
  if(narrow){size=Math.min(300,window.innerWidth*0.72)}
  else{
    /* Круг не должен прыгать: под нижние элементы (статус в 3 строки, масса)
       резервируем НАИБОЛЬШУЮ высоту, размер круга от текущего текста не зависит. */
    var cs=getComputedStyle(main),gap=parseFloat(cs.rowGap||cs.gap)||18;
    var pad=parseFloat(cs.paddingTop)+parseFloat(cs.paddingBottom),below=0,n=0;
    [].forEach.call(main.children,function(ch){
      if(ch===ring)return;var st=getComputedStyle(ch);
      if((st.display==='none'&&ch.id!=='valFsWgt')||st.position==='absolute')return;
      var hh=ch.offsetHeight;
      if(ch.id==='valFsLast'){
        var vp=parseFloat(st.paddingTop)+parseFloat(st.paddingBottom)+parseFloat(st.borderTopWidth)+parseFloat(st.borderBottomWidth);
        hh=Math.ceil(Math.max((narrow?17:21)*1.35*2,15*1.35*3)+vp);
      }else if(ch.id==='valFsWgt'){
        if(!ch.textContent){hh=ch._vfsH||Math.round(Math.min(window.innerHeight*0.06,54)*1.15+10)}
        else ch._vfsH=hh;
      }
      if(!hh)return;
      below+=hh;n++;
    });
    below+=gap*n;
    /* Высота — по карточке; окно учитываем, только если карточка выше окна:
       в Яндексе на старом Chromium положение карточки при открытии ещё не устоялось. */
    var mr=main.getBoundingClientRect(),h=main.clientHeight;
    var wh=window.innerHeight-Math.max(0,mr.top)-24;
    if(h>window.innerHeight&&wh>300)h=wh;
    size=Math.max(130,Math.min(440,h-pad-below-4,main.clientWidth-48));
    var mt=Math.max(0,(h-pad-below-size)/2);
    ring.style.setProperty('margin-top',Math.round(mt)+'px','important');
  }
  if(narrow)ring.style.removeProperty('margin-top');
  ring.style.width=ring.style.height=Math.round(size)+'px';
  var c=$('valFsOk');
  if(c){c.style.removeProperty('font-size');var len=String(c.textContent||'').length||1;
    /* ширина цифры ≈ 0,6 от кегля; цифры занимают до 70% диаметра */
    var f=Math.min(size*0.40,size*0.58/(len*0.62));c.style.setProperty('font-size',Math.round(f)+'px','important');
    /* «шт»/«из N шт» — от размера круга, своей строкой в нижней части круга;
       цифры — по центру чуть выше середины, чтобы не наезжали на подпись */
    var of=$('valFsOf');
    if(of){
      var rin=of.parentNode;
      if(rin&&getComputedStyle(rin).position==='static')rin.style.position='relative';
      of.style.setProperty('position','absolute','important');
      of.style.setProperty('grid-area','auto','important');of.style.setProperty('margin','0','important');
      of.style.left=of.style.right='0';
      of.style.setProperty('font-size',Math.max(12,Math.round(size*0.085))+'px','important');
      of.style.top=Math.round(size*0.69)+'px';
      of.style.textAlign='center';of.style.lineHeight='1';
    }
    _vfsCenterDigits(c,of&&of.textContent?-size*0.07:0)}
}
/* Цифры — по центру круга: у цифр нет нижних выносных, поэтому меряем
   базовую линию (маркер) и высоту цифр (canvas measureText) и сдвигаем. */
var _vfsCtx=null;
function _vfsCenterDigits(c,shift){
  try{
    c.style.transform='';
    var txt=String(c.textContent||'');if(!txt)return;
    var cs=getComputedStyle(c);
    if(!_vfsCtx)_vfsCtx=document.createElement('canvas').getContext('2d');
    _vfsCtx.font=cs.fontStyle+' '+cs.fontWeight+' '+cs.fontSize+' '+cs.fontFamily;
    var m=_vfsCtx.measureText(txt);
    if(m.actualBoundingBoxAscent==null)return;   /* очень старый браузер — оставляем как есть */
    var mk=document.createElement('i');
    mk.style.cssText='display:inline-block;width:0;height:0;vertical-align:baseline;padding:0;margin:0;border:0';
    c.appendChild(mk);
    var r=c.getBoundingClientRect(),base=mk.getBoundingClientRect().top-r.top;
    c.removeChild(mk);
    var inkMid=base-(m.actualBoundingBoxAscent-(m.actualBoundingBoxDescent||0))/2;
    var dy=r.height/2-inkMid;
    if(Math.abs(dy)<r.height*0.3)c.style.transform='translateY('+(dy+(shift||0)).toFixed(1)+'px)';
  }catch(e){}
}
window.addEventListener('resize',function(){_vfsFit()});
/* Круг пересчитывается при любом изменении размера карточки (вход в
   полный экран, смена масштаба, панель задач), а не только по resize окна. */
(function(){
  function hook(){
    var m=document.querySelector('#valFs .val-fs-main');
    if(!m||!window.ResizeObserver)return;
    var t=null;new ResizeObserver(function(){if(t)return;t=requestAnimationFrame(function(){t=null;_vfsFit()})}).observe(m);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',hook);else hook();
  document.addEventListener('fullscreenchange',function(){setTimeout(_vfsFit,60)});
})();
/* Веб-шрифт может догрузиться позже — тогда метрики другие, меряем заново. */
try{if(document.fonts&&document.fonts.ready)document.fonts.ready.then(function(){_vfsFit()})}catch(e){}

/* ══ ПОДТВЕРЖДЕНИЕ ТОВАРА ПО ПЕРВОМУ СКАНУ ══
   На первом принятом коде новой валидации — крупное окно «Вы начали
   валидацию этого товара?». Пока нет ответа, сканы не принимаются, а Enter
   сканера окно не закрывает (только кнопки). «Нет» отменяет первый скан. */
var _valFirstOk=false,_valFirstIdx=null,_valFirstPending=null;
function _valMaybeConfirmFirst(idx){
  if(_valFirstOk||Object.keys(_valOk).length!==1)return;
  _valFirstOk=true;
  var r=_valReport[idx]||{};
  var card=(typeof cat!=='undefined'?cat:[]).find(function(c){return c.gtin===r.gtin})||{};
  var name=r.name||card.name||('GTIN '+(r.gtin||'—'));
  var m=$('valFirstModal');
  if(!m){m=document.createElement('div');m.id='valFirstModal';m.className='vfc';document.body.appendChild(m)}
  m.innerHTML='<div class="vfc-box" role="dialog" aria-modal="true">'
    +'<div class="vfc-q">Вы начали валидацию этого товара?</div>'
    +'<div class="vfc-name">'+esc(name)+'</div>'
    +'<div class="vfc-sub">GTIN '+esc(r.gtin||'—')+' · '+(_valUnitMode?'штучный':'весовой')+(_valDlId?' · из выгрузки с весов':'')+'</div>'
    +'<div class="vfc-btns">'
      +'<button type="button" class="vfc-b vfc-no" onclick="_valFirstAnswer(false)"><i class="ic ic-close" style="margin-right:6px"></i>Нет, другой товар</button>'
      +'<button type="button" class="vfc-b vfc-yes" onclick="_valFirstAnswer(true)"><i class="ic ic-check" style="margin-right:6px"></i>Да, верно</button>'
    +'</div>'
    +'<div class="vfc-hint">Пока вы не ответите, сканы не принимаются</div></div>';
  _valFirstIdx=idx;
  if(window._scanT){clearTimeout(window._scanT);window._scanT=null}
  var inp=$('valInput');if(inp){inp.value='';inp.blur()}
  m.classList.add('open');
  _vfcFit();
}
/* Название — максимально крупно, но чтобы окно целиком помещалось в экран:
   длинное наименование уменьшается ровно настолько, насколько нужно. */
function _vfcFit(){
  var m=$('valFirstModal');if(!m||!m.classList.contains('open'))return;
  var box=m.querySelector('.vfc-box'),nm=m.querySelector('.vfc-name');if(!box||!nm)return;
  nm.style.fontSize='';
  var fs=parseFloat(getComputedStyle(nm).fontSize)||48;
  while(fs>22&&box.scrollHeight>box.clientHeight+1){fs-=2;nm.style.fontSize=fs+'px'}
}
window.addEventListener('resize',function(){_vfcFit()});
function _valFirstAnswer(yes){
  var m=$('valFirstModal');if(m)m.classList.remove('open');
  var inp=$('valInput');
  if(!yes){
    var i=_valFirstIdx;
    if(i!==null&&_valOk[i]){
      if(_valMode==='dl'){delete _valOk[i]}
      else{_valReport.splice(i,1);_valReindexOkAfterRemove(i);_valUnitMode=false}
    }
    _valFirstOk=false;
    var res=$('valResult');
    if(res)res.innerHTML='<div style="padding:8px 12px;border-radius:var(--r);background:rgba(232,166,48,.10);border:1px solid rgba(232,166,48,.3);color:var(--yellow)">↺ Первый скан отменён — сканируйте нужный товар</div>';
    var last=$('valFsLast');if(last)last.textContent='Первый скан отменён — сканируйте нужный товар';
    valUI();
  }
  _valFirstIdx=null;
  if(inp){inp.value='';try{inp.focus()}catch(e){}}
}
/* Пока окно открыто — глушим клавиатуру (и сканер): ни скана, ни Enter. */
document.addEventListener('keydown',function(e){
  var m=$('valFirstModal');
  if(m&&m.classList.contains('open')){e.preventDefault();e.stopPropagation()}
},true);
