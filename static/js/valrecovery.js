/* ══ ВОССТАНОВЛЕНИЕ ОТЧЁТОВ ВАЛИДАЦИИ ══
   Корзина — удалённые, перезаписанные и объединённые отчёты.
   «Найдены в журнале кодов» — отчёты, которых нет ни в списке, ни в
   корзине, но коды и масса остались в журнале — их можно собрать заново. */
async function valRecOpen(){
  var m=$('valRecModal');if(m.parentNode!==document.body)document.body.appendChild(m);
  m.classList.add('open');$('valRecBody').innerHTML=skelLines(4);
  var cb0=$('valRecClrBtn');if(cb0)cb0.disabled=true;
  var actor=encodeURIComponent((_currentUser&&_currentUser.login)||'');
  try{var d=await(await fetch('/api/val-sessions/recovery/list?lost=0&actor='+actor)).json()}
  catch(e){$('valRecBody').innerHTML='<div class="es es-err"><div class="es-t">'+esc(e.message)+'</div></div>';return}
  if(d.detail){$('valRecBody').innerHTML='<div class="es es-err"><div class="es-t">'+esc(String(d.detail))+'</div></div>';return}
  var dt=function(x){return _dtFull(x)};
  var kg=function(w){return w?(' · '+(+w).toLocaleString('ru-RU',{maximumFractionDigits:3})+' кг'):''};
  var tr=(d.trash||[]).map(function(t){
    var tt=t.trash||{};
    var nm=(t.names||[]).filter(Boolean);if(!nm.length&&t.name)nm=[t.name];
    return '<div class="vrec-row"><span class="vrec-ic vrec-trash"><i class="ic ic-trash"></i></span><div class="vrec-tx"><b>'+esc(nm.length?nm.join(', '):(t.dlName||String(t.id)))+'</b>'
      +(nm.length&&t.dlName?'<span class="vrec-why">'+esc(t.dlName)+'</span>':'')
      +'<span>'+dt(t.date)+' · '+esc(t.user_login||'')+' · <b>'+(t.okCount||0)+'</b> КМ'+kg(parseFloat(t.totalWgtKg))+'</span>'
      +'<span class="vrec-why">'+esc(tt.reason||'')+(tt.by?' — '+esc(tt.by):'')+(tt.at?' · '+dt(tt.at):'')+'</span></div>'
      +'<div class="vrec-acts"><button type="button" class="btn btn-p btn-sm" onclick="valRecDo(\'trash\',\''+esc(String(t.id))+'\')"><i class="ic ic-undo"></i> Вернуть</button>'
      +'<button type="button" class="btn btn-d btn-sm btn-sq" title="Удалить из корзины навсегда" aria-label="Удалить" onclick="valRecDel(\''+esc(String(t.id))+'\')"><i class="ic ic-trash"></i></button></div></div>';
  }).join('');
  var cb=$('valRecClrBtn');if(cb){cb.disabled=!(d.trash||[]).length;cb.title=cb.disabled?'Корзина пуста':'Удалить все отчёты из корзины навсегда'}
  $('valRecBody').innerHTML=
    '<div class="vrec-h"><i class="ic ic-trash"></i> Корзина · хранится '+(d.trashDays||10)+' дней <span class="vrec-n">'+(d.trash||[]).length+'</span>'
+'</div>'
    +'<div class="vrec-note">Сюда попадают удалённые и перезаписанные отчёты. Объединённые — нет: их коды целиком в новом отчёте.</div>'
    +(tr||'<div class="vrec-empty">Корзина пуста</div>');
}
async function valRecDo(kind,id){
  var actor=encodeURIComponent((_currentUser&&_currentUser.login)||'');
  try{
    var r=await(await fetch('/api/val-sessions/recovery/'+kind+'/'+encodeURIComponent(id)+'?actor='+actor,{method:'POST'})).json();
    if(!r.ok){toast(''+(r.error||r.detail||'Не удалось восстановить'),'e');return}
    toast('Отчёт восстановлен','s');
    await lValSessions();valRecOpen();valRecSummary();
  }catch(e){toast(''+e.message,'e')}
}

async function valRecClear(){
  if(!await confirmDialog('Очистить корзину отчётов валидации?','Отчёты из корзины будут удалены навсегда, вернуть их будет нельзя.'))return;
  try{
    var r=await(await fetch('/api/val-sessions/recovery/trash?actor='+encodeURIComponent((_currentUser&&_currentUser.login)||''),{method:'DELETE'})).json();
    if(!r.ok){toast(''+(r.error||r.detail||'Не удалось очистить'),'e');return}
    toast('Корзина очищена: '+r.deleted,'s');valRecOpen();valRecSummary();
  }catch(e){toast(''+e.message,'e')}
}
async function valRecDel(id){
  if(!await confirmDialog('Удалить отчёт из корзины навсегда?'))return;
  try{
    var r=await(await fetch('/api/val-sessions/recovery/trash/'+encodeURIComponent(id)+'?actor='+encodeURIComponent((_currentUser&&_currentUser.login)||''),{method:'DELETE'})).json();
    if(!r.ok){toast(''+(r.error||r.detail||'Не удалось удалить'),'e');return}
    valRecOpen();valRecSummary();
  }catch(e){toast(''+e.message,'e')}
}
async function valRecSummary(){
  if(!$('vrecTrashN'))return;
  try{var d=await(await fetch('/api/val-sessions/recovery/list?lost=0&actor='+encodeURIComponent((_currentUser&&_currentUser.login)||''))).json();
    $('vrecTrashN').textContent=(d.trash||[]).length}catch(e){}
}
