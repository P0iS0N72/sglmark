/* ══ LOGIN / AUTH ══
 * Обычный скрипт (не ES-module) — функции остаются глобальными.
 * Объявляет _currentUser — через неё остальные модули проверяют роль/логин.
 * Подключается сразу после app.js. */
var _currentUser = null;

async function doLogin(){
  var u=$('lU').value.trim(), p=$('lP').value;
  if(!u||!p){$('lE').textContent='Введите логин и пароль';return;}
  /* Полный экран просим ДО запроса: браузер разрешает его только пока
     «свежо» нажатие «Войти». Роль берём запомненную для логина; если
     сервер ответит «admin» — свернём обратно. */
  var _fsAsked=false;
  try{
    var _cachedRole=localStorage.getItem('sgm_role_'+u.toLowerCase());
    if(_cachedRole!=='admin'&&_cachedRole!=='shop'){
      var de=document.documentElement;
      if(!(document.fullscreenElement||document.webkitFullscreenElement)){
        if(de.requestFullscreen){var pr=de.requestFullscreen();if(pr&&pr.catch)pr.catch(function(){})}
        else if(de.webkitRequestFullscreen)de.webkitRequestFullscreen();
        _fsAsked=true;
      }
    }
  }catch(e){}
  try{
    var r=await(await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:u,password:p})})).json();
    if(r.ok){
      try{localStorage.setItem('sgm_role_'+u.toLowerCase(),r.role||'')}catch(e){}
      _applyLogin(r);
      if(r.role!=='operator'&&_fsAsked){
        try{if(document.fullscreenElement&&document.exitFullscreen)document.exitFullscreen().catch(function(){});
            else if(document.webkitFullscreenElement&&document.webkitExitFullscreen)document.webkitExitFullscreen();}catch(e){}
      }
      /* Нажатие «Войти»/Enter — действие пользователя: оператору сразу
         разворачиваем браузер на весь экран (см. op-home.js). */
      if(r.role==='operator'){
        document.documentElement.classList.add('op-kiosk');
        opEnsureFullscreen();
      }
    } else {
      if(_fsAsked){try{if(document.fullscreenElement)document.exitFullscreen().catch(function(){});else if(document.webkitFullscreenElement)document.webkitExitFullscreen();}catch(e){}}
      $('lE').textContent=r.error||'Неверный логин или пароль';
      $('lP').value='';setTimeout(()=>$('lE').textContent='',3000);
    }
  }catch(e){$('lE').textContent='Ошибка соединения';$('lP').value='';}
}

/* ══ ГДЕ ЖИВЁТ СЕАНС ══
   localStorage: вход переживает закрытие браузера. Общий компьютер решает
   ярлык с ключом — он входит под своим пользователем поверх чужого сеанса.
   sessionStorage и massak_user — запасные старые места хранения. */
function _sessGet(){
  try{
    return localStorage.getItem('sglmark_user')
        || sessionStorage.getItem('sglmark_user')
        || localStorage.getItem('massak_user');
  }catch(e){ return null }
}
function _sessSet(u){
  try{
    localStorage.setItem('sglmark_user',JSON.stringify(u));
    /* Дублируем во вкладочное хранилище: если пользователь войдёт под
       другим логином в соседней вкладке, эта продолжит работать под своим
       до перезагрузки. */
    sessionStorage.setItem('sglmark_user',JSON.stringify(u));
  }catch(e){}
}
function _sessClear(){
  try{sessionStorage.removeItem('sglmark_user');
      localStorage.removeItem('sglmark_user');localStorage.removeItem('massak_user')}catch(e){}
}

/* Общий «вход выполнен» для обоих способов: обычной формы и ссылки с
   ключом (ярлык на рабочем месте) — без перезагрузки страницы. */
function _applyLogin(r){
  _currentUser={id:r.id,login:r.login,name:r.name,role:r.role,devices:r.devices||[],printers:r.printers||[],terminals:r.terminals||[],
    kpp:r.kpp||'',fiasId:r.fiasId||'',shopName:r.shopName||'',uiStyle:r.uiStyle||'strict',uiTheme:r.uiTheme||'light'};
  _sessSet(_currentUser);
  if(typeof syncUserUiPrefs==='function') syncUserUiPrefs(_currentUser);
  /* data-role на <html> управляет CSS-видимостью ролевых элементов. */
  document.documentElement.setAttribute('data-role',_currentUser.role);
  _applyRole();
  $('loginScreen').style.display='none';$('mainApp').style.display='flex';
  /* Принтеры, устройства, каталог и товарные группы грузим сразу при входе
     для всех ролей: у оператора эти разделы скрыты, но данные нужны
     (кнопка «На принтер», поиск товара по GTIN, выбор группы). */
  lLblPrinters();
  lDevs();
  lCat();
  lPG();
  if(_currentUser.role==='admin'){_loadCades().then(()=>suzLoadCerts());}
}

function doLogout(){
  _sessClear();
  try{localStorage.removeItem('ui.style');localStorage.removeItem('ui.theme')}catch(e){}
  document.documentElement.removeAttribute('data-role');
  /* Перезагрузка, а не показ формы входа: сбрасывает списки прошлого
     пользователя, иначе они на миг видны следующему. */
  location.reload();
}

var _roleApplied=null;
/* Подпись роли для шапки и меню пользователя. */
function _roleLabel(role){return role==='admin'?'Администратор':role==='shop'?'Магазин':'Оператор'}
function _applyRole(){
  if(!_currentUser) return;
  var isAdmin = _currentUser.role === 'admin';
  var isOperator = _currentUser.role === 'operator';
  document.documentElement.setAttribute('data-role',_currentUser.role);
  var name = _currentUser.login;

  var tn = $('topUserName');
  if(tn) tn.textContent = name;
  /* Карточка пользователя в выпадающем меню шапки. */
  var ca=$('umCardAva');if(ca)ca.classList.toggle('is-admin',isAdmin);
  /* Цвет и значок роли — как в «Пользователях»: админ янтарный (пользователь со щитом),
     оператор зелёный (люди), магазин фиолетовый (коробка). */
  var _rc='role-'+(_currentUser.role==='admin'?'admin':_currentUser.role==='shop'?'shop':'operator');
  var _ric=_currentUser.role==='admin'?'ic-user-shield':_currentUser.role==='shop'?'ic-shop':'ic-user';
  var _um=$('umMenu');if(_um){_um.classList.remove('role-admin','role-operator','role-shop');_um.classList.add(_rc)}
  var _ub=$('umBtn');if(_ub){_ub.classList.remove('role-admin','role-operator','role-shop');_ub.classList.add(_rc);
    var _ui=_ub.querySelector('.um-ava');if(_ui)_ui.className='ic '+_ric+' um-ava'}
  if(ca)ca.innerHTML='<i class="ic '+_ric+'"></i>';
  var cn=$('umCardName');if(cn)cn.textContent=name;
  var cr=$('umCardRole');if(cr)cr.textContent=_roleLabel(_currentUser.role);
  accentApply();
  var br=$('umBtnRole');if(br)br.textContent=_roleLabel(_currentUser.role);
  var ini=$('umIni');if(ini){var nm=(($('topUserName')||{}).textContent||'').trim();ini.textContent=(nm.charAt(0)||'?').toUpperCase()}
  /* Через классы: CSS .admin-only{display:none} держит элемент скрытым
     до явного снятия класса. */
  var adminOnly = [
    'n-catalog','n-orders','n-report','n-hist-util','n-circ','n-hist-circ','n-circ-out','n-agg','n-hist-withdraw','topBalanceBtn'
  ];
  adminOnly.forEach(function(id){
    var el=$(id); if(!el) return;
    if(isAdmin){ el.classList.remove('admin-only'); el.style.display=''; }
    else { el.classList.add('admin-only'); el.style.display='none'; }
  });

  document.querySelectorAll('.admin-only').forEach(function(el){
    if(isAdmin){ el.classList.remove('admin-only'); el.style.display=''; }
    else { el.style.display='none'; }
  });

  /* op-hidden — только для администратора */
  document.querySelectorAll('.op-hidden').forEach(function(el){
    if(isAdmin){ el.classList.remove('op-hidden'); el.style.display=''; }
    else { el.style.display='none'; }
  });
  /* op-only — только для оператора */
  document.querySelectorAll('.op-only').forEach(function(el){
    if(isOperator){ el.classList.remove('op-only'); el.style.display=''; }
    else { el.style.display='none'; }
  });

  /* _applyRole вызывается дважды (по сохранённому сеансу и после ответа
     сервера). Уведомления и переход на главную — только при смене
     пользователя/роли, иначе открытый раздел выкинет на главную. */
  var _rk=_currentUser.id+'|'+_currentUser.role;
  if(_rk===_roleApplied)return;
  _roleApplied=_rk;
  if(isAdmin)ntStart();else ntStop();
  /* Оператор — полноэкранная главная с плитками (op-home.js),
     администратор — «Остаток КМ». */
  /* Магазин — тоже плитки без бокового меню, но без полного экрана (shop.js). */
  document.documentElement.classList.toggle('op-kiosk',isOperator||_currentUser.role==='shop');
  if(_currentUser.role==='shop'){nav('shop-home');return}
  /* после перезагрузки из-за обновления программы — вернуться в «Валидацию» */
  if(!_vfResume())nav(isAdmin?'dash':'home');
  if(isAdmin){_startHistoryStatusPoller();}
  /* выгрузки без даты производства (окно пропустили) — спросить сейчас */
  setTimeout(pdCheckMissing,2500);
}

window.addEventListener('load',()=>{
  /* Ссылку с ключом (ярлык рабочего места, ?key=…) разбираем ДО
     восстановления сеанса: ярлык входит под своим пользователем даже
     поверх чужого сеанса. */
  var _key=null;
  try{_key=new URLSearchParams(location.search).get('key')}catch(e){}
  if(_key){
    /* Ключ из адреса убираем сразу, до запроса: иначе он остаётся в
       истории браузера и в заголовке вкладки. */
    try{history.replaceState({},'',location.pathname)}catch(e){}
    fetch('/api/login-key',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({key:_key})}).then(function(r){return r.json()}).then(function(r){
      if(!r.ok){
        _sessClear();
        document.documentElement.removeAttribute('data-role');
        $('loginScreen').style.display='';$('mainApp').style.display='none';
        $('lE').textContent=r.error||'Ключ недействителен';
        $('lU')&&$('lU').focus();
        return;
      }
      _applyLogin(r);
    }).catch(function(){$('lE').textContent='Ошибка соединения'});
    return;
  }

  try{
    /* Старые ключи хранилища разбирает _sessGet(). */
    _currentUser=JSON.parse(_sessGet()||'null');
  }catch{}
  if(_currentUser&&_currentUser.role){
    /* Роль применяем сразу по кэшу — иначе до ответа сервера админ видит
       урезанный интерфейс оператора. */
    _applyRole();
    /* Устройства/принтеры/роль могли измениться — обновляем с сервера. */
    fetch('/api/users').then(function(r){return r.json();}).then(function(users){
      var fresh=users.find(function(u){return u.id===_currentUser.id;});
      if(fresh){_currentUser.devices=fresh.devices||[];_currentUser.printers=fresh.printers||[];_currentUser.terminals=fresh.terminals||[];_currentUser.role=fresh.role;
        _currentUser.kpp=fresh.kpp||'';_currentUser.fiasId=fresh.fiasId||'';_currentUser.shopName=fresh.shopName||'';
        _currentUser.uiStyle=fresh.uiStyle||'strict';_currentUser.uiTheme=fresh.uiTheme||'light';
        _sessSet(_currentUser);
        if(typeof syncUserUiPrefs==='function') syncUserUiPrefs(_currentUser);}
    }).catch(function(){}).finally(function(){
      _applyRole();
      /* Те же списки, что и в _applyLogin(). */
      lLblPrinters();
      lDevs();
      lCat();
      lPG();
      if(_currentUser.role==='admin'){_loadCades().then(()=>suzLoadCerts());}
    });
  } else {
    $('lU')?.focus();
  }
});


/* ══ Магазин и оператор: без инструментов разработчика ══
   Для ролей «Магазин» (ярлык — окно-приложение в своём профиле) и «Оператор»
   (ярлык — полный экран) гасим горячие клавиши DevTools и «Просмотреть код»,
   а также контекстное меню страницы (в полях ввода оно остаётся — «Вставить»).
   Сканер с префиксом F12 больше не открывает панель разработчика. */
(function(){
  function isShop(){return typeof _currentUser!=='undefined'&&_currentUser&&(_currentUser.role==='shop'||_currentUser.role==='operator')}
  /* Окно-приложение (ярлык) и обычная вкладка: гасим всё, чем браузер
     открывает инструменты разработчика, на уровне window (раньше любых
     обработчиков страницы), и на нажатие, и на отпускание. Сканер, если
     курсор стоял в списке/дате, может прислать символ с зажатым Ctrl/Shift
     (разделитель GS = Ctrl+]) — такие сочетания у магазина тоже гасим. */
  function devKey(e){
    var c=e.code||'',k=(e.key||'').toLowerCase();
    var ctrl=e.ctrlKey||e.metaKey;
    if(k==='f12'||c==='F12')return true;
    if(ctrl&&e.shiftKey&&/^Key[A-Z]$/.test(c))return true;     /* Ctrl+Shift+любая буква */
    if(ctrl&&e.altKey&&/^Key[A-Z]$/.test(c))return true;
    if(ctrl&&!e.shiftKey&&!e.altKey&&c==='KeyU')return true;
    return false;
  }
  ['keydown','keyup'].forEach(function(ev){
    window.addEventListener(ev,function(e){
      if(!isShop()||!devKey(e))return;
      e.preventDefault();e.stopPropagation();
    },true);
  });
  document.addEventListener('contextmenu',function(e){
    if(!isShop())return;
    var t=e.target,tag=(t&&t.tagName)||'';
    if(tag==='INPUT'||tag==='TEXTAREA'||(t&&t.isContentEditable))return;
    e.preventDefault();
  },true);
})();
