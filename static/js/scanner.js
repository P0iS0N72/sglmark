/* ══ СКАНЕР ШТРИХКОДОВ: ПОДДЕРЖКА РАСКЛАДКИ ══
 * Обычный скрипт (не ES-module) — Scanner остаётся глобальным.
 *
 * Подменяет символ по физической клавише прямо в поле ввода и разворачивает
 * HTML-мнемоники. Сам скан обрабатывает поле ввода (см. validation.js).
 * Глобальный перехват нажатий НЕ добавлять: он даёт вторую обработку того
 * же скана — дубли или склейку двух сканов.
 */
/* ══ РАСКЛАДКА ══
 * e.key учитывает раскладку: при русской «/» придёт как «.», и код
 * маркировки испортится незаметно. Сканер (keyboard wedge) эмулирует
 * US-клавиатуру, поэтому символ берём по физической клавише (e.code).
 */
var _US = {
  KeyA:['a','A'],KeyB:['b','B'],KeyC:['c','C'],KeyD:['d','D'],KeyE:['e','E'],
  KeyF:['f','F'],KeyG:['g','G'],KeyH:['h','H'],KeyI:['i','I'],KeyJ:['j','J'],
  KeyK:['k','K'],KeyL:['l','L'],KeyM:['m','M'],KeyN:['n','N'],KeyO:['o','O'],
  KeyP:['p','P'],KeyQ:['q','Q'],KeyR:['r','R'],KeyS:['s','S'],KeyT:['t','T'],
  KeyU:['u','U'],KeyV:['v','V'],KeyW:['w','W'],KeyX:['x','X'],KeyY:['y','Y'],
  KeyZ:['z','Z'],
  Digit0:['0',')'],Digit1:['1','!'],Digit2:['2','@'],Digit3:['3','#'],
  Digit4:['4','$'],Digit5:['5','%'],Digit6:['6','^'],Digit7:['7','&'],
  Digit8:['8','*'],Digit9:['9','('],
  Minus:['-','_'],Equal:['=','+'],BracketLeft:['[','{'],BracketRight:[']','}'],
  Backslash:['\\','|'],Semicolon:[';',':'],Quote:["'",'"'],Backquote:['`','~'],
  Comma:[',','<'],Period:['.','>'],Slash:['/','?'],Space:[' ',' '],
  Numpad0:['0','0'],Numpad1:['1','1'],Numpad2:['2','2'],Numpad3:['3','3'],
  Numpad4:['4','4'],Numpad5:['5','5'],Numpad6:['6','6'],Numpad7:['7','7'],
  Numpad8:['8','8'],Numpad9:['9','9'],
  NumpadDecimal:['.','.'],NumpadDivide:['/','/'],NumpadSubtract:['-','-'],
  NumpadAdd:['+','+'],NumpadMultiply:['*','*']
};
/* Знаки, которые РУССКАЯ раскладка выдаёт латинскими символами (по
   физической клавише): их надо переводить, хотя они и латинские. */
var _RU_ASCII = {Slash:['.', ','], Digit2:['"'], Digit4:[';'], Digit6:[':'], Digit7:['?'], Backslash:['\\','/']};
/* Нужно ли заменять символ e.key на символ по физической клавише ch.
   • не латинский символ (русская раскладка) — да;
   • латинский знак, который так выдаёт русская раскладка («.» на «/») — да;
   • та же буква другого регистра — только при включённом CapsLock;
   • иначе нет: сканер прислал верный символ, не сообщив о Shift
     («%» вместо «5», «A» без Shift) — так делают многие сканеры. */
function _needFix(e, ch){
  var k = e.key;
  if (!k || k.length !== 1) return false;
  if (k.charCodeAt(0) >= 128) return true;
  var ru = _RU_ASCII[e.code];
  if (ru && ru.indexOf(k) >= 0 && ru.indexOf(ch) < 0) return true;
  if (k.toLowerCase() === ch.toLowerCase() && k !== ch)
    return !!(e.getModifierState && e.getModifierState('CapsLock'));
  return false;
}

var Scanner = (function () {

  return {
    /* Некоторые сканеры отдают «&lt;» вместо «<». Раскодируем, только если
       результат похож на код маркировки (01 + 14 цифр). */
    unescapeEntities: function (code) {
      var s = String(code || '');
      if (s.indexOf('&') < 0) return s;
      var d = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
               .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
               .replace(/&amp;/g, '&');
      return /^01\d{14}/.test(d) ? d : s;
    },

    /* Символ, который должен попасть в поле для этого нажатия, с учётом
       подмены по физической клавише. null — не символ. */
    charFor: function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return null;
      var m = _US[e.code];
      if (m) { var c2 = e.shiftKey ? m[1] : m[0]; if (c2 === e.key || !_needFix(e, c2)) return e.key; return c2; }
      if (e.key && e.key.length === 1 && e.key.charCodeAt(0) < 128) return e.key;
      return (e.key && e.key.length === 1) ? e.key : null;
    },
    /* Жёсткая латиница для конкретного поля ввода. */
    attachInput: function (el) {
      if (!el) return;
      el.addEventListener('keydown', function (e) {
        if (e.defaultPrevented) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;   /* Ctrl+V и прочее не трогаем */
        var m = _US[e.code];
        if (!m) return;
        var ch = e.shiftKey ? m[1] : m[0];
        if (ch === e.key) return;            /* раскладка и так латинская */
        if (!_needFix(e, ch)) return;
        e.preventDefault();
        /* insertText, а не пересборка value: без пересчёта раскладки на
           каждый символ (заметная задержка скана), сам шлёт input и не
           ломает Ctrl+Z. */
        var inserted = false;
        try { inserted = document.execCommand('insertText', false, ch); } catch (err) { inserted = false; }
        if (!inserted) {
          /* Запасной путь, если insertText не поддержан. */
          var st = el.selectionStart, en = el.selectionEnd, v = el.value || '';
          el.value = v.slice(0, st) + ch + v.slice(en);
          el.selectionStart = el.selectionEnd = st + 1;
          el.dispatchEvent(new Event('input', {bubbles: true}));
        }
      });
    },
  };
})();
