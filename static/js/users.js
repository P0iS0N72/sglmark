/* ══ USERS MANAGEMENT ══
   Не ES-module: функции глобальные. */
var _usersDb=[], _editUid=null;

var _usersDevs=[], _usersPrn=[], _usersTerms=[], _usersRole='';

/* Карточки пользователей: на карточке имя и роль, настройка доступа — в окне редактирования. */
async function lUsers(){
  var diag=document.getElementById('usersDiag');
  function d(msg,col){if(diag){diag.innerHTML=msg?'<span style="color:'+(col||'var(--text-dim)')+'">'+msg+'</span>':'';diag.style.display=msg?'':'none';}}
  d('');
  try{
    var resp=await fetch('/api/users');
    if(!resp.ok){var txt=await resp.text();d('HTTP '+resp.status+' — '+txt.slice(0,100),'var(--red)');return;}
    _usersDb=await resp.json();
    try{_usersDevs=await(await fetch('/api/devices')).json();}catch(e){_usersDevs=[]}
    try{_usersPrn=await(await fetch('/api/printers')).json();}catch(e){_usersPrn=[]}
    try{_usersTerms=await(await fetch('/api/terminals')).json();}catch(e){_usersTerms=[]}
    usersRender();
  }catch(ex){d('Ошибка: '+ex.message,'var(--red)');}
}

function usersFlt(role){
  _usersRole=role;
  document.querySelectorAll('#usersRoleFlt button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-v')===role)});
  usersRender();
}

function usersRender(){
  var box=document.getElementById('usersTB');if(!box)return;
  var info=document.getElementById('usersInfo');
  var q=(($('usersSearch')||{}).value||'').trim().toLowerCase();
  var list=_usersDb.map(function(u,i){return{u:u,i:i}}).filter(function(x){
    if(_usersRole&&x.u.role!==_usersRole)return false;
    return !q||String(x.u.login||'').toLowerCase().indexOf(q)>=0||String(x.u.name||'').toLowerCase().indexOf(q)>=0;
  });
  /* Группами: администраторы, операторы, магазины; внутри — по алфавиту */
  var _ro={admin:0,operator:1,shop:2};
  list.sort(function(a,b){
    if(a.u.role!==b.u.role)return (_ro[a.u.role]==null?9:_ro[a.u.role])-(_ro[b.u.role]==null?9:_ro[b.u.role]);
    return String(a.u.login).localeCompare(String(b.u.login),'ru');
  });
  if(info)info.textContent=_usersDb.length?String(_usersDb.length):'';
  if(!list.length){
    box.innerHTML='<div class="usr-empty">'+(_usersDb.length?'Никого не найдено':'Нет пользователей')+'</div>';
    return;
  }
  box.innerHTML=list.map(function(x){
    var u=x.u,i=x.i,isA=u.role==='admin',isS=u.role==='shop';
    /* У встроенного admin удаления нет — пустое место, чтобы карточки не съезжали */
    var del=u.login==='admin'?'<span class="usr-del is-none" aria-hidden="true"></span>'
      :'<button type="button" class="usr-del" onclick="event.stopPropagation();userDel('+i+')" title="Удалить" aria-label="Удалить"><i class="ic ic-trash"></i></button>';
    var me=_currentUser&&_currentUser.login===u.login?'<span class="usr-me">вы</span>':'';
    /* Единый вид карточки; цвет — по роли */
    var rc=isA?'role-admin':isS?'role-shop':'role-operator';
    return '<div class="usr-card '+rc+(isA?' is-admin':isS?' is-shop':'')+'" role="button" tabindex="0" onclick="userEdit('+i+')" onkeydown="if(event.key===\'Enter\')userEdit('+i+')">'
      +'<span class="usr-av"><i class="ic '+(isA?'ic-user-shield':isS?'ic-box':'ic-users')+'"></i></span>'
      +'<span class="usr-main"><span class="usr-login" title="'+esc(u.login)+'"><span class="usr-ln">'+esc(u.login)+'</span>'+me+'</span>'
      +'<span class="usr-roleline"><span class="usr-role">'+(isA?'Администратор':isS?'Магазин':'Оператор')+'</span>'
      +'</span></span>'
      +del+'</div>';
  }).join('');
}

function _umItem(cls,id,name,sub,checked){
  return '<label class="um-acc-item" data-s="'+esc((name+' '+sub).toLowerCase())+'">'
    +'<input type="checkbox" class="'+cls+'" value="'+esc(id)+'" '+(checked?'checked':'')+' onchange="umCounts()">'
    +'<span class="um-acc-n">'+esc(name)+'</span>'
    +'<span class="um-acc-s">'+esc(sub)+'</span></label>';
}
function umRenderDevs(allDevs, selectedIds){
  var list=$('umDevsList'); if(!list) return;
  if(!allDevs||!allDevs.length){list.innerHTML='<span class="um-empty">Нет зарегистрированных весов</span>';umCounts();return;}
  list.innerHTML=allDevs.map(function(d){
    return _umItem('um-dev-chk',d.id,d.name,d.ip+':'+d.port,selectedIds&&selectedIds.indexOf(d.id)>=0);
  }).join('');
  umCounts();
}
function umRenderPrinters(allPrinters, selectedIds){
  var list=$('umPrintersList'); if(!list) return;
  if(!allPrinters||!allPrinters.length){list.innerHTML='<span class="um-empty">Нет зарегистрированных принтеров</span>';umCounts();return;}
  list.innerHTML=allPrinters.map(function(p){
    return _umItem('um-prn-chk',p.id,p.name,p.ip+':'+p.port+' · '+p.widthMm+'×'+p.heightMm+'мм',selectedIds&&selectedIds.indexOf(p.id)>=0);
  }).join('');
  umCounts();
}
/* Весовые терминалы «Тензо-М» — экран «Взвешивание и печать». */
function umRenderTerms(all, selectedIds){
  var list=$('umTermsList'); if(!list) return;
  if(!all||!all.length){list.innerHTML='<span class="um-empty">Нет терминалов «Тензо-М»</span>';umCounts();return;}
  list.innerHTML=all.map(function(t){
    return _umItem('um-term-chk',t.id,t.name,t.ip+':'+t.port,selectedIds&&selectedIds.indexOf(t.id)>=0);
  }).join('');
  umCounts();
}
function umTermsAll(sel){
  document.querySelectorAll('#umTermsList .um-acc-item').forEach(function(el){if(el.style.display!=='none'){var c=el.querySelector('.um-term-chk');if(c)c.checked=sel}});umCounts();
}
function umGetTerms(){
  return Array.from(document.querySelectorAll('.um-term-chk:checked')).map(function(c){return c.value;});
}
function _umTermsLoad(sel){
  fetch('/api/terminals').then(function(r){return r.json()}).then(function(all){umRenderTerms(all,sel)})
    .catch(function(){umRenderTerms([],sel)});
}
function umCounts(){
  document.querySelectorAll('.um-acc-item').forEach(function(el){var c=el.querySelector('input');el.classList.toggle('is-on',!!(c&&c.checked))});
  var d=document.querySelectorAll('.um-dev-chk'),dc=document.querySelectorAll('.um-dev-chk:checked');
  var p=document.querySelectorAll('.um-prn-chk'),pc=document.querySelectorAll('.um-prn-chk:checked');
  var a=$('umDevsCnt');if(a)a.textContent=dc.length+'/'+d.length;
  var b=$('umPrintersCnt');if(b)b.textContent=pc.length+'/'+p.length;
  var t=document.querySelectorAll('.um-term-chk'),tc=document.querySelectorAll('.um-term-chk:checked');
  var c=$('umTermsCnt');if(c)c.textContent=tc.length+'/'+t.length;
}
function umFilter(listId,q){
  q=(q||'').trim().toLowerCase();
  document.querySelectorAll('#'+listId+' .um-acc-item').forEach(function(el){
    el.style.display=!q||el.getAttribute('data-s').indexOf(q)>=0?'':'none';
  });
}
function umTab(t){
  document.querySelectorAll('.um-tabs button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-t')===t)});
  $('umDevsBlock').style.display=t==='devs'?'':'none';
  $('umPrintersBlock').style.display=t==='prn'?'':'none';
  $('umTermsBlock').style.display=t==='terms'?'':'none';
}
function umSetRole(v){$('umRole').value=v;umRoleChange();}

/* Ключ автовхода: ссылка /?key=… для ярлыка рабочего места. Не пароль — тот
   остался бы открытым текстом в ярлыке; ключ отзывается отдельно. */
/* Путь к Яндекс Браузеру: AppData или Program Files. Пробел после кавычки
   пути обязателен — иначе Windows сочтёт всю строку именем файла. */
var _UM_BR_PATHS={user:'%LOCALAPPDATA%\\Yandex\\YandexBrowser\\Application\\browser.exe',
  all:'C:\\Program Files\\Yandex\\YandexBrowser\\Application\\browser.exe',
  all86:'C:\\Program Files (x86)\\Yandex\\YandexBrowser\\Application\\browser.exe'};
function _umBrWhere(){var v='user';try{v=localStorage.getItem('sgm_br_where')||'user'}catch(e){}return _UM_BR_PATHS[v]?v:'user'}
function umBrWhere(v){
  try{localStorage.setItem('sgm_br_where',v)}catch(e){}
  _umKeyCmdBuild();
}
function _umKeyCmdBuild(){
  var url=$('umKeyUrl'),cmd=$('umKeyCmd'),sel=$('umBrWhere');
  if(!cmd||!url||!url.value)return;
  var w=_umBrWhere();if(sel)sel.value=w;
  var shop=$('umRole')&&$('umRole').value==='shop';
  if(shop){
    /* Магазин: не на весь экран, а отдельным окном-приложением (--app: без
       адресной строки и меню браузера, значит без пункта «Инструменты
       разработчика») в своём новом профиле; горячие клавиши DevTools и
       «Просмотреть код» для роли магазина блокирует сама программа (auth.js). */
    cmd.value='"'+_UM_BR_PATHS[w]+'"'
      +' --user-data-dir="%LOCALAPPDATA%\\SglMarkShop" --no-first-run'
      +' --start-maximized --app="'+url.value+'"';
  }else{
    /* Оператор: на весь экран в своём профиле; F12 и другие клавиши
       инструментов разработчика (префикс сканера) программа гасит сама (auth.js). */
    cmd.value='"'+_UM_BR_PATHS[w]+'"'
      +' --user-data-dir="%LOCALAPPDATA%\\SglMark" --no-first-run'
      +' --disable-background-mode --start-fullscreen "'+url.value+'"';
  }
  var h=$('umKeyCmdHint');
  if(h)h.textContent=(shop?'Объект ярлыка (отдельное окно, свой профиль, без инструментов разработчика)':'Объект ярлыка (полный экран, без инструментов разработчика — F12 сканера не сработает)')
    +' — нажмите, чтобы скопировать'+(cmd.value.length>259?' · длинновато для ярлыка Windows ('+cmd.value.length+' > 259 символов)':'');
  cmd.style.display='';h.style.display='';
  var wr=$('umBrWhereRow');if(wr)wr.style.display='';
}
async function umKeyGen(){
  if(!_editUid){toast('Сначала сохраните пользователя','e');return}
  if($('umKeyUrl')&&$('umKeyUrl').value&&!await confirmDialog('Выдать новую ссылку?','Старая ссылка и ярлыки с ней перестанут работать — их нужно будет заменить.'))return;
  var actor=(_currentUser?_currentUser.login:'');
  try{
    var r=await(await fetch('/api/users/'+_editUid+'/login-key?actor='+encodeURIComponent(actor),{method:'POST'})).json();
    if(!r.ok){toast('Не удалось выдать ключ','e');return}
    var el=$('umKeyUrl');
    el.value=location.origin+'/?key='+r.key;
    el.style.display='';el.select();
    /* Строка запуска для ярлыка: --start-fullscreen срабатывает только в новом
       процессе, поэтому отдельный профиль (--user-data-dir) без фонового режима.
       Поле «Объект» ярлыка Windows — до 260 символов. */
    _umKeyCmdBuild();_umKeyState(true);
    var _u=_usersDb.find(function(x){return x.id===_editUid});if(_u)_u.hasLoginKey=true;
    toast('Ссылка готова — нажмите на неё, чтобы скопировать','s',6000);
  }catch(e){toast(''+(e.message||e),'e')}
}
async function umKeyDel(){
  if(!_editUid)return;
  var actor=(_currentUser?_currentUser.login:'');
  try{
    await fetch('/api/users/'+_editUid+'/login-key?actor='+encodeURIComponent(actor),{method:'DELETE'});
    $('umKeyUrl').value='';$('umKeyUrl').style.display='none';
    $('umKeyCmd').value='';$('umKeyCmd').style.display='none';$('umKeyCmdHint').style.display='none';if($('umBrWhereRow'))$('umBrWhereRow').style.display='none';
    _umKeyState(false);var _u=_usersDb.find(function(x){return x.id===_editUid});if(_u)_u.hasLoginKey=false;
    toast('Ключ отозван — старая ссылка больше не работает','s');
  }catch(e){toast(''+(e.message||e),'e')}
}
function umRoleChange(){
  var role=$('umRole').value, isOp = role === 'operator';
  document.querySelectorAll('#umRoleSeg button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-v')===role)});
  /* значок в заголовке — как у роли в списке пользователей */
  var hi=$('umHeadIc');if(hi)hi.className='ic '+(role==='admin'?'ic-user-shield':role==='shop'?'ic-box':'ic-users');
  var ac=$('umAccessCol'); if(ac) ac.style.display = isOp ? '' : 'none';
  var an=$('umAdminNote'); if(an) an.style.display = role==='admin' ? '' : 'none';
  var sc=$('umShopCol'); if(sc) sc.style.display = role==='shop' ? '' : 'none';
  /* Ключ привязан к id — только для сохранённого пользователя */
  var kblock = $('umKeyBlock');
  if(kblock) kblock.style.display = _editUid ? '' : 'none';
  _umKeyCmdBuild();   /* у магазина своя строка ярлыка */
  _umTsdUpd();
}

/* «Все»/«Снять» действуют только на видимые после поиска строки. */
function umDevsAll(sel){
  document.querySelectorAll('#umDevsList .um-acc-item').forEach(function(el){if(el.style.display!=='none'){var c=el.querySelector('.um-dev-chk');if(c)c.checked=sel}});umCounts();
}
function umPrintersAll(sel){
  document.querySelectorAll('#umPrintersList .um-acc-item').forEach(function(el){if(el.style.display!=='none'){var c=el.querySelector('.um-prn-chk');if(c)c.checked=sel}});umCounts();
}
function _umResetUi(){
  document.querySelectorAll('.um-tools input').forEach(function(i){i.value=''});
  umTab('devs');
}

function umGetDevs(){
  return Array.from(document.querySelectorAll('.um-dev-chk:checked')).map(function(c){return c.value;});
}
function umGetPrinters(){
  return Array.from(document.querySelectorAll('.um-prn-chk:checked')).map(function(c){return c.value;});
}

function um(show){ if(show){$('userModal').classList.add('open')}else{$('userModal').classList.remove('open');umKeyQr(0)} }

function userAdd(){
  _editUid = null;
  $('userModalT').textContent = 'Новый пользователь';
  $('umLogin').value = ''; var n2=$('umName');if(n2)n2.value='';
  $('umRole').value = 'operator'; $('umPwd').value = '';
  $('umPwdHint').style.display = 'none';
  _umShopFill({});
  _umResetUi();
  umRoleChange();
  fetch('/api/devices').then(r=>r.json()).then(function(allDevs){
    umRenderDevs(allDevs, []);
  }).catch(function(){ umRenderDevs([], []); });
  fetch('/api/printers').then(r=>r.json()).then(function(allPrinters){
    umRenderPrinters(allPrinters, []);
  }).catch(function(){ umRenderPrinters([], []); });
  _umTermsLoad([]);
  var _kn=$('umKeyUrl');
  if(_kn){_kn.value='';_kn.style.display='none'}
  var _kc=$('umKeyCmd');if(_kc){_kc.value='';_kc.style.display='none';$('umKeyCmdHint').style.display='none';if($('umBrWhereRow'))$('umBrWhereRow').style.display='none'}
  um(1); $('umLogin').focus();
}

function userEdit(i){
  var u = _usersDb[i]; if(!u) return;
  _editUid = u.id;
  $('userModalT').textContent = u.login || u.name;
  $('umLogin').value = u.login; var n=$('umName');if(n)n.value=u.name||u.login||'';
  $('umRole').value = u.role; $('umPwd').value = '';
  $('umPwdHint').style.display = '';
  _umShopFill(u);
  _umResetUi();
  umRoleChange();
  fetch('/api/devices').then(r=>r.json()).then(function(allDevs){
    umRenderDevs(allDevs, u.devices||[]);
  }).catch(function(){ umRenderDevs([], u.devices||[]); });
  fetch('/api/printers').then(r=>r.json()).then(function(allPrinters){
    umRenderPrinters(allPrinters, u.printers||[]);
  }).catch(function(){ umRenderPrinters([], u.printers||[]); });
  _umTermsLoad(u.terminals||[]);
  var _ku=$('umKeyUrl');
  if(_ku){_ku.value='';_ku.style.display='none'}
  var _kc=$('umKeyCmd');if(_kc){_kc.value='';_kc.style.display='none';$('umKeyCmdHint').style.display='none';if($('umBrWhereRow'))$('umBrWhereRow').style.display='none'}
  _umKeyState(false);
  if(u.hasLoginKey)_umKeyLoad(u.id);
  um(1);
}
/* Показ уже выданной ссылки без перевыпуска ключа */
async function _umKeyLoad(uid){
  try{
    var r=await(await fetch('/api/users/'+uid+'/login-key?actor='+encodeURIComponent(_currentUser?_currentUser.login:''))).json();
    if(!r.ok||!r.key||_editUid!==uid)return;
    var el=$('umKeyUrl');el.value=location.origin+'/?key='+r.key;el.style.display='';
    _umKeyCmdBuild();_umKeyState(true);
  }catch(e){}
}
function _umKeyState(has){
  var b=$('umKeyGenBtn');if(b)b.innerHTML=has?'<i class="ic ic-refresh"></i> Новая':'<i class="ic ic-key"></i> Выдать ссылку';
  var st=$('umKeySt');if(st){st.textContent=has?'выдан':'не выдан';st.className='um-key-st'+(has?' on':'')}
  var d=$('umKeyDelBtn');if(d)d.style.display=has?'':'none';
  _umTsdUpd(has);
}
/* ТСД (Urovo DT40/DT50): QR установки APK и QR подключения (та же ссылка
   автовхода — приложение берёт из неё адрес сервера и ключ). Оператор, магазин
   и администратор; библиотека QR грузится при первом открытии. */
function _umTsdOk(){var r=$('umRole')&&$('umRole').value;return r==='operator'||r==='admin'||r==='shop'}
function _umTsdUpd(has){
  var b=$('umKeyQrBtn');if(!b)return;
  if(has===undefined)has=!!($('umKeyUrl')&&$('umKeyUrl').value);
  var ok=has&&_umTsdOk();
  b.style.display=ok?'':'none';
  if(!ok)umKeyQr(0);
  else if($('tsdQrModal').classList.contains('open'))_umTsdDraw();
}
var _umQrLib=null;
function _umQrLoad(){
  if(window.qrcode)return Promise.resolve();
  if(_umQrLib)return _umQrLib;
  _umQrLib=new Promise(function(ok,bad){var s=document.createElement('script');s.src='/js/vendor/qrcode.min.js';s.onload=ok;s.onerror=function(){_umQrLib=null;bad(new Error('QR не загрузился'))};document.head.appendChild(s)});
  return _umQrLib;
}
function _umQrSvg(text){
  var q=qrcode(0,'M');q.addData(text);q.make();
  var n=q.getModuleCount(),m=2,d='';
  for(var r=0;r<n;r++)for(var c=0;c<n;c++)if(q.isDark(r,c))d+='M'+(c+m)+' '+(r+m)+'h1v1h-1z';
  return '<svg viewBox="0 0 '+(n+2*m)+' '+(n+2*m)+'" shape-rendering="crispEdges" role="img" aria-label="QR"><rect width="100%" height="100%" fill="#fff"/><path d="'+d+'" fill="#000"/></svg>';
}
async function _umTsdDraw(){
  var url=$('umKeyUrl')&&$('umKeyUrl').value;if(!url)return;
  try{await _umQrLoad()}catch(e){toast(''+e.message,'e');return}
  $('umTsdKeyQr').innerHTML=_umQrSvg(url);
  var apk=location.origin+'/tsd/sglmark-tsd.apk';
  $('umTsdApkQr').innerHTML=_umQrSvg(apk);$('umTsdApk').href=apk;
  if(!$('umTsdVer').textContent)fetch('/tsd/apk-version.txt',{cache:'no-store'}).then(function(r){return r.ok?r.text():''}).then(function(t){t=(t||'').trim();if(/^[\d.]{1,20}$/.test(t))$('umTsdVer').textContent='v'+t}).catch(function(){});
}
/* ── QR картинкой (PNG): установка, подключение или оба на одной карточке ──
   Рисуется на холсте из тех же данных, что и QR в окне: чёткие модули,
   подпись снизу. QR подключения содержит ключ автовхода — храните как пароль. */
function _umQrDraw(ctx,text,x,y,size){
  var q=qrcode(0,'M');q.addData(text);q.make();
  var n=q.getModuleCount(),m=2,cell=Math.floor(size/(n+2*m)),off=Math.floor((size-cell*(n+2*m))/2);
  ctx.fillStyle='#fff';ctx.fillRect(x,y,size,size);ctx.fillStyle='#000';
  for(var r=0;r<n;r++)for(var c=0;c<n;c++)if(q.isDark(r,c))ctx.fillRect(x+off+(c+m)*cell,y+off+(r+m)*cell,cell,cell);
}
function _umQrText(ctx,t,x,y,font,color,maxW){
  ctx.font=font;ctx.fillStyle=color;ctx.textAlign='center';ctx.textBaseline='top';
  while(maxW&&ctx.measureText(t).width>maxW&&t.length>4)t=t.slice(0,-2)+'…';
  ctx.fillText(t,x,y);
}
async function umQrDl(kind){
  try{await _umQrLoad()}catch(e){toast(''+e.message,'e');return}
  var key=$('umKeyUrl')&&$('umKeyUrl').value,apk=location.origin+'/tsd/sglmark-tsd.apk';
  if(kind!=='apk'&&!key){toast('Сначала выдайте ссылку автовхода','e');return}
  var login=($('umLogin').value||'user').trim(),ver=($('umTsdVer').textContent||'').trim();
  var F='-apple-system,"Segoe UI",Roboto,Arial,sans-serif',S=640,P=48;
  var items=kind==='apk'?[[apk,'1. Установить приложение','SglMark '+ver]]:kind==='key'?[[key,'2. Подключить','пользователь: '+login]]
    :[[apk,'1. Установить приложение','SglMark '+ver],[key,'2. Подключить','пользователь: '+login]];
  var head=kind==='card'?110:0,W=items.length*S+(items.length+1)*P,H=head+P+S+140;
  var cv=document.createElement('canvas');cv.width=W;cv.height=H;var ctx=cv.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,W,H);
  if(head){
    _umQrText(ctx,'SglMark — подключение устройства',W/2,P,'800 40px '+F,'#111');
    _umQrText(ctx,location.host+' · '+login,W/2,P+52,'500 26px '+F,'#666');
  }
  items.forEach(function(it,i){
    var x=P+i*(S+P),y=head+P;
    ctx.strokeStyle='#e3e3e3';ctx.lineWidth=2;ctx.strokeRect(x-1,y-1,S+2,S+2);
    _umQrDraw(ctx,it[0],x,y,S);
    _umQrText(ctx,it[1],x+S/2,y+S+30,'800 38px '+F,'#111',S);
    _umQrText(ctx,it[2],x+S/2,y+S+82,'500 28px '+F,'#666',S);
  });
  var name=kind==='apk'?'sglmark-ustanovka':kind==='key'?'sglmark-podklyuchenie-'+login:'sglmark-qr-'+login;
  var a=document.createElement('a');a.download=name.replace(/[^\w.-]+/g,'_')+'.png';a.href=cv.toDataURL('image/png');
  document.body.appendChild(a);a.click();a.remove();
  toast(kind==='apk'?'QR установки скачан':'QR скачан — в нём ключ автовхода, храните как пароль','s');
}
/* Окно «Подключение устройства» поверх окна пользователя: umKeyQr() — открыть, umKeyQr(0) — закрыть. */
function umKeyQr(show){
  var m=$('tsdQrModal');if(!m)return;
  if(show===0){m.classList.remove('open');return}
  if(m.parentNode!==document.body||m!==document.body.lastElementChild)document.body.appendChild(m);
  $('tqSub').textContent=(($('umLogin').value||'').trim()||'—')+' · '+location.host;
  m.classList.add('open');_umTsdDraw();
}
document.addEventListener('keydown',function(e){var m=$('tsdQrModal');if(e.key==='Escape'&&m&&m.classList.contains('open')){e.stopPropagation();e.preventDefault();umKeyQr(0)}},true);
function umKeyCopy(el){
  if(!el||!el.value)return;
  var done=function(){toast('Скопировано в буфер обмена','s',2500);el.classList.add('copied');setTimeout(function(){el.classList.remove('copied')},900)};
  try{if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(el.value).then(done,function(){_umCopyFallback(el)&&done()});return}}catch(e){}
  if(_umCopyFallback(el))done();
}
function _umCopyFallback(el){try{el.focus();el.select();return document.execCommand('copy')}catch(e){return false}}

async function userDel(i){
  var u = _usersDb[i]; if(!u) return;
  if(u.login==='admin'){ toast('Встроенную учётную запись admin удалить нельзя','e'); return; }
  if(!await confirmDialog('Удалить пользователя «'+(u.login||u.name)+'»?')) return;
  const actor=(_currentUser?_currentUser.login:'');
  fetch('/api/users/'+u.id+'?actor='+encodeURIComponent(actor), {method:'DELETE'}).then(r=>r.json()).then(function(r){
    if(r.ok){ lUsers(); toast('Удалено','s'); }
    else toast(''+r.error,'e');
  });
}

function _umShopFill(u){
  if($('umKpp'))$('umKpp').value=u.kpp||'';
  if($('umFias'))$('umFias').value=u.fiasId||'';
  if($('umShopName'))$('umShopName').value=u.shopName||'';
}
async function umSave(){
  var role = $('umRole').value;
  var body = {
    login: $('umLogin').value.trim(),
    /* Поле umName скрытое — у оператора имя всегда равно логину */
    name:  (role==='admin' ? ($('umName').value||$('umLogin').value) : $('umLogin').value).trim(),
    role:  role,
    devices: role==='operator' ? umGetDevs() : [],
    printers: role==='operator' ? umGetPrinters() : [],
    terminals: role==='operator' ? umGetTerms() : [],
    actor: (_currentUser?_currentUser.login:'')
  };
  if(role==='shop'){
    body.kpp=($('umKpp').value||'').trim();
    body.fiasId=($('umFias').value||'').trim().toLowerCase();
    body.shopName=($('umShopName').value||'').trim();
    if(!/^\d{9}$/.test(body.kpp)){toast('Укажите КПП места деятельности — 9 цифр','e');$('umKpp').focus();return}
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(body.fiasId)){toast('Укажите ФИАС ID места деятельности в формате 00000000-0000-0000-0000-000000000000','e');$('umFias').focus();return}
  }
  var pwd = $('umPwd').value;
  if(pwd) body.password = pwd;
  if(!body.login){ toast('Введите логин','e'); return; }
  if(!_editUid && !pwd){ toast('Введите пароль для нового пользователя','e'); return; }
  var url    = _editUid ? '/api/users/'+_editUid : '/api/users';
  var method = _editUid ? 'PUT' : 'POST';
  try{
    var r = await(await fetch(url,{method:method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).json();
    if(r.ok){ um(0); lUsers(); toast('Сохранено','s'); }
    else toast(''+(r.error||r.detail||'Ошибка'),'e');
  }catch(e){ toast(''+e.message,'e'); }
}
