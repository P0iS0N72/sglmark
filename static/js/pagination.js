/* ══ ПАГИНАЦИЯ (общая для всех списков) ══
 * pageState — объект {page:N[, perPage:N]} конкретной таблицы, живёт между
 * рендерами. Размер страницы меняется выпадающим списком в блоке пагинации.
 * Обычный скрипт, подключается ДО app.js; $() из app.js нужна только к
 * моменту вызова _renderPagination(). */
var PAGE_SIZE=25;
var _pageStateRegistry={};
function _paginate(items,pageState){
  var perPage=pageState.perPage||PAGE_SIZE;
  var totalPages=perPage===Infinity?1:Math.max(1,Math.ceil(items.length/perPage));
  if(pageState.page>totalPages)pageState.page=totalPages;
  if(pageState.page<1)pageState.page=1;
  pageState.total=items.length;
  var start=(pageState.page-1)*perPage;
  var slice=perPage===Infinity?items.slice():items.slice(start,start+perPage);
  return {slice:slice,totalPages:totalPages,total:items.length};
}
/* onChangeFn — имя глобальной JS-функции (строкой), которая примет номер
 * страницы и перерисует таблицу; например "catGoPage". */
function _renderPagination(containerId,pageState,totalPages,onChangeFn){
  var el=$(containerId);if(!el)return;
  _pageStateRegistry[containerId]={pageState:pageState,onChangeFn:onChangeFn};
  if(!pageState.total){el.innerHTML='';return}
  var cur=pageState.page;
  var perPage=pageState.perPage||PAGE_SIZE;
  var perPageOptions=[10,15,20,25,30,50,100,200,500];
  var html='<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;padding:12px;flex-wrap:wrap">';
  html+='<div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap">';
  if(totalPages>1){
    var maxBtns=7;
    var startP=Math.max(1,cur-Math.floor(maxBtns/2));
    var endP=Math.min(totalPages,startP+maxBtns-1);
    startP=Math.max(1,endP-maxBtns+1);
    html+='<button type="button" class="btn btn-g btn-sm"'+(cur<=1?' disabled':'')+' onclick="'+onChangeFn+'('+(cur-1)+')">‹</button>';
    if(startP>1)html+='<span style="color:var(--text-dim);padding:0 2px">…</span>';
    for(var p=startP;p<=endP;p++){
      html+='<button type="button" class="btn '+(p===cur?'btn-p':'btn-g')+' btn-sm" onclick="'+onChangeFn+'('+p+')">'+p+'</button>';
    }
    if(endP<totalPages)html+='<span style="color:var(--text-dim);padding:0 2px">…</span>';
    html+='<button type="button" class="btn btn-g btn-sm"'+(cur>=totalPages?' disabled':'')+' onclick="'+onChangeFn+'('+(cur+1)+')">›</button>';
  }
  html+='<span style="font-size:11px;color:var(--text-dim);margin-left:6px">стр. '+cur+' из '+totalPages+' · всего '+pageState.total+'</span>';
  html+='</div>';
  html+='<select class="inp inp-sm pg-size" aria-label="Строк на странице" style="width:auto" title="Строк на странице" onchange="_changePerPage(\''+containerId+'\',this.value)">';
  perPageOptions.forEach(function(n){html+='<option value="'+n+'"'+(perPage===n?' selected':'')+'>'+n+'</option>'});
  html+='<option value="all"'+(perPage===Infinity?' selected':'')+'>Все</option>';
  html+='</select>';
  html+='</div>';
  el.innerHTML=html;
}
function _changePerPage(containerId,value){
  var reg=_pageStateRegistry[containerId];if(!reg)return;
  reg.pageState.perPage=value==='all'?Infinity:parseInt(value,10);
  reg.pageState.page=1;
  /* eval, а не window[...]: onChangeFn бывает выражением с .bind()
     («Последние выгрузки»). */
  (0,eval)(reg.onChangeFn)(1);
}
