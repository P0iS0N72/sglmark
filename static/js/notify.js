/* ══ УВЕДОМЛЕНИЯ (колокольчик в верхней панели) ══
 * Обычный скрипт, не ES-module. Только для администратора (роль проверяет
 * и сервер); у магазина колокольчика нет. Сервер собирает уведомления на лету (app/routers/notifications.py),
 * отметки «прочитано»/«убрано» хранит браузер в localStorage по устойчивым id.
 */

var _ntItems = [];      // всё, что прислал сервер
var _ntVisible = [];    // за вычетом убранных кнопкой «Очистить»
var _ntTimer = null;
var _NT_POLL_MS = 30000;
var _ntPrevUnread = 0;      // чтобы счётчик всплывал только при появлении нового

/* ══ ОТМЕТКИ «ПРОЧИТАНО»/«УБРАНО» — СВОИ У КАЖДОГО АДМИНИСТРАТОРА ══
 * Логин входит в ключ хранилища: за одним компьютером может работать
 * несколько администраторов, и отметки одного не должны скрывать
 * уведомления от другого. */
function _ntKey(kind) {
  var who = (typeof _currentUser !== 'undefined' && _currentUser && _currentUser.login) || '-';
  return 'sglmark.notify.' + kind + '.' + who;
}

/* Общие ключи без логина: чьи это отметки — неизвестно, поэтому удаляем. */
(function _ntDropLegacyKeys() {
  try {
    localStorage.removeItem('sglmark.notify.seen');
    localStorage.removeItem('sglmark.notify.hidden');
  } catch (e) { /* приватный режим */ }
})();

function _ntSeen() {
  try { return JSON.parse(localStorage.getItem(_ntKey('seen')) || '[]'); }
  catch (e) { return []; }
}
function _ntMarkSeen(ids) {
  /* Только живые пункты — иначе список прочитанного растёт вечно. */
  var alive = {};
  _ntVisible.forEach(function (i) { alive[i.id] = 1; });
  var keep = _ntSeen().concat(ids || []).filter(function (id) { return alive[id]; });
  try { localStorage.setItem(_ntKey('seen'), JSON.stringify(keep.slice(-300))); } catch (e) { /* приватный режим */ }
}

/* Скрытые кнопкой «Очистить». Id пункта завязан на суть события: если
   ситуация изменится (например, кодов к сгоранию стало больше), id станет
   другим и уведомление придёт снова. */
function _ntHidden() {
  try { return JSON.parse(localStorage.getItem(_ntKey('hidden')) || '[]'); }
  catch (e) { return []; }
}
function ntClearAll() {
  var alive = _ntItems.map(function (i) { return i.id; });
  try { localStorage.setItem(_ntKey('hidden'), JSON.stringify(alive.slice(-300))); } catch (e) { /* приватный режим */ }
  _ntVisible = [];
  _ntPrevUnread = 0;
  _ntRender();
}

function _ntUnread() {
  var seen = _ntSeen();
  return _ntVisible.filter(function (i) { return seen.indexOf(i.id) < 0; });
}

/* Время события: «14:32», для вчерашнего и старше — с датой. */
function _ntWhen(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (isNaN(d)) return '';
  var hhmm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  var today = new Date();
  var sameDay = d.getDate() === today.getDate() && d.getMonth() === today.getMonth()
                && d.getFullYear() === today.getFullYear();
  return sameDay ? hhmm : (('0' + d.getDate()).slice(-2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' + hhmm);
}

function _ntIcon(level) {
  /* success — принятый документ ГИС МТ. */
  if (level === 'success') return 'check';
  return level === 'error' ? 'x-circle' : level === 'warn' ? 'bell' : 'clock';
}
function _ntColor(level) {
  if (level === 'success') return 'var(--green)';
  return level === 'error' ? 'var(--red)' : level === 'warn' ? 'var(--yellow)' : 'var(--text-muted)';
}

function _ntRender() {
  var btn = document.getElementById('ntBtn');
  var box = document.getElementById('ntList');
  if (!btn || !box) return;

  var unread = _ntUnread().length;
  var dot = document.getElementById('ntDot');
  if (dot) {
    dot.textContent = unread > 99 ? '99+' : unread;
    dot.style.display = unread ? '' : 'none';
  }
  /* Класс на обёртке, а не селектор по style в CSS: браузер сериализует
     style="display:none" по-своему, и селектор срабатывал бы через раз. */
  var wrap = btn.closest('.nt-wrap');
  if (wrap) wrap.classList.toggle('nt-has-unread', unread > 0);
  var ico = btn.querySelector('.ic');
  if (ico) {
    ico.classList.toggle('ic-bell-solid', unread > 0);
    ico.classList.toggle('ic-bell', unread === 0);
  }
  /* Анимация счётчика — только когда непрочитанного стало больше. */
  if (dot && unread > _ntPrevUnread) {
    dot.classList.remove('nt-pop');
    void dot.offsetWidth;          // перезапуск анимации на том же элементе
    dot.classList.add('nt-pop');
  }
  _ntPrevUnread = unread;
  btn.title = unread ? ('Уведомлений: ' + unread) : 'Уведомлений нет';

  if (!_ntVisible.length) {
    box.innerHTML = '<div style="padding:26px 16px;text-align:center;color:var(--text-dim);font-size:12px">'
      + 'Всё в порядке — сообщать не о чем.</div>';
    return;
  }
  var seen = _ntSeen();
  box.innerHTML = _ntVisible.map(function (i) {
    var isNew = seen.indexOf(i.id) < 0;
    return '<button type="button" class="nt-item' + (isNew ? ' nt-new' : '') + '"'
      + (i.section ? ' onclick="ntGo(\'' + esc(i.section) + '\')"' : '')
      + '><i class="ic ic-' + _ntIcon(i.level) + '" style="color:' + _ntColor(i.level) + '"></i>'
      + '<span class="nt-body"><b>' + esc(i.title) + '</b><br><span class="nt-text">' + esc(i.text) + '</span></span>'
      + (i.at ? '<time class="nt-when">' + esc(_ntWhen(i.at)) + '</time>' : '')
      + '</button>';
  }).join('');
}

async function ntLoad() {
  if (!_ntAllowed()) return;
  try {
    var r = await (await fetch('/api/notifications?actor=' + encodeURIComponent(_currentUser.login))).json();
    _ntItems = (r && r.items) || [];
    var hidden = _ntHidden();
    _ntVisible = _ntItems.filter(function (i) { return hidden.indexOf(i.id) < 0; });
    /* Сначала новые (порядок с сервера не гарантирован); без времени — вниз. */
    _ntVisible.sort(function (a, b) {
      return String(b.at || '').localeCompare(String(a.at || ''));
    });
  } catch (e) {
    /* Ошибка сети — прошлый список не трогаем: пустой выглядел бы как «всё в порядке». */
    return;
  }
  _ntRender();
}

function ntToggle() {
  var p = document.getElementById('ntPanel');
  if (!p) return;
  var ico = document.querySelector('#ntBtn .ic');
  if (ico) { ico.classList.remove('nt-ring'); void ico.offsetWidth; ico.classList.add('nt-ring'); }
  var open = p.classList.toggle('open');
  if (open) {
    ntLoad();
    /* Открыл — значит увидел: гасим счётчик, пункты остаются, пока
       ситуация не разрешится. */
    _ntMarkSeen(_ntVisible.map(function (i) { return i.id; }));
    setTimeout(_ntRender, 0);
  }
}

function ntGo(section) {
  var p = document.getElementById('ntPanel');
  if (p) p.classList.remove('open');
  /* «раздел:вкладка» — например settings:db открывает вкладку «БД». */
  var parts = String(section).split(':');
  /* Запрос с ТСД «отправить в ГИС МТ»: tsdreq:val — окно отправки отчётов
     валидации, tsdreq:shop:<id> — отчёт магазина в «Выводе из оборота». */
  if (parts[0] === 'tsdreq') { if (typeof tsdReqOpen === 'function') tsdReqOpen(parts[1], parts[2]); return; }
  if (typeof nav === 'function') nav(parts[0]);
  if (parts[1] && typeof settingsTab === 'function') setTimeout(function () { settingsTab(parts[1]); }, 0);
}

/* Закрытие по клику мимо панели и по Escape. */
document.addEventListener('click', function (e) {
  var p = document.getElementById('ntPanel');
  if (!p || !p.classList.contains('open')) return;
  if (p.contains(e.target)) return;
  var btn = document.getElementById('ntBtn');
  if (btn && btn.contains(e.target)) return;
  p.classList.remove('open');
});
document.addEventListener('keydown', function (e) {
  if (e.key !== 'Escape') return;
  var p = document.getElementById('ntPanel');
  if (p) p.classList.remove('open');
});

function _ntAllowed() {
  return !!_currentUser && _currentUser.role === 'admin';
}
function ntStart() {
  if (!_ntAllowed()) return;
  ntLoad();
  if (_ntTimer) clearInterval(_ntTimer);
  _ntTimer = setInterval(ntLoad, _NT_POLL_MS);
}

/* Возврат к вкладке — сразу перечитываем: в фоновых вкладках браузер
   тормозит таймеры, и опрос мог стоять. */
document.addEventListener('visibilitychange', function () {
  if (!document.hidden) ntLoad();
});
window.addEventListener('focus', function () { ntLoad(); });
function ntStop() {
  if (_ntTimer) { clearInterval(_ntTimer); _ntTimer = null; }
  _ntItems = [];
  _ntVisible = [];
  _ntRender();
}
