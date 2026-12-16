var updReports = [];
var updReportPages = {page: 1};
var updCodePages = {page: 1, perPage: 50};
var updReportDetail = null;
var updReportId = null;
var updCodeSelected = new Set();
var updCodeDeleting = false;
var updScanHitCode = '';
var updListRequest = 0;
var updDetailRequest = 0;
var updSelected = new Set();
var updDeleting = false;

function updUrl(path) {
  return '/api/upd-reports' + path + '?actor=' + encodeURIComponent(_currentUser.login);
}

async function updFetch(path) {
  const response = await fetch(updUrl(path), {cache: 'no-store'});
  if (!response.ok) throw new Error('Ошибка загрузки (HTTP ' + response.status + ')');
  return response.json();
}

function updProductName(product) {
  return product.name || 'GTIN ' + product.gtin;
}

function updSubtitle(report, includeAuthor = false) {
  return [_shopFmtDt(report.received), includeAuthor && report.operator, report.device].filter(Boolean).join(' · ');
}

function updMetrics(report) {
  const km = report.count.toLocaleString('ru-RU');
  const positions = report.products.length.toLocaleString('ru-RU');
  return '<div class="vr-mets">'
    + '<div class="vr-m ok" style="--n:' + km.length + '"><b>' + km + '</b><span>КМ</span></div>'
    + '<div class="vr-m positions" style="--n:' + positions.length + '"><b>' + positions + '</b><span>Позиции</span></div></div>';
}

async function updLoad() {
  if (!_currentUser || _currentUser.role !== 'admin') return;
  const request = ++updListRequest;
  if (!updReports.length) {
    $('updList').innerHTML = esHtml('none', 'clipboard', 'Загрузка сборок…', '');
  } else {
    updRender();
  }
  updSelectionUi();
  try {
    const reports = await updFetch('');
    if (request !== updListRequest) return;
    updReports = reports;
    const ids = new Set(reports.map(report => report.id));
    updSelected.forEach(id => { if (!ids.has(id)) updSelected.delete(id); });
    updPage(updReportPages.page);
  } catch (error) {
    if (request !== updListRequest) return;
    updReports = [];
    $('updCount').textContent = '';
    $('updPagination').innerHTML = '';
    $('updList').innerHTML = esHtml('none', 'clipboard', 'Не удалось загрузить сборки', error.message);
    updSelectionUi();
  }
}

function updPage(page) {
  updReportPages.page = page;
  const query = $('updSearch').value.trim().toLowerCase();
  const matches = updReports.filter(report => {
    const fields = [updSubtitle(report, true), ...report.products.flatMap(product => [product.name, product.gtin])];
    return fields.join(' ').toLowerCase().includes(query);
  });
  $('updCount').textContent = updReports.length ? 'Записей: ' + matches.length : '';
  const pagination = _paginate(matches, updReportPages);
  $('updList').innerHTML = pagination.slice.map(report => {
    const [first, ...others] = report.products;
    const name = (first ? updProductName(first) : 'Сборка для УПД') + (others.length ? ' и ещё ' + others.length : '');
    const path = '/' + encodeURIComponent(report.id);
    const id = esc(report.id);
    return '<article class="vr-card vr2 is-done upd-card" data-upd-card="' + id + '">'
      + '<label class="vr-chk" title="Отметить"><input type="checkbox" data-upd-select value="' + id
      + '" aria-label="Отметить: ' + esc(name) + '"' + (updSelected.has(report.id) ? ' checked' : '') + '></label>'
      + '<div class="vr-main"><button type="button" class="vr-name upd-card-name" data-upd-open="' + id + '">'
      + esc(name) + '</button><div class="vr-sub"><span><i class="ic ic-clock"></i>' + esc(updSubtitle(report)) + '</span></div></div>'
      + updMetrics(report)
      + '<div class="upd-actions hc-acts hc-acts3">'
      + '<span class="hc-acts3-b"><button type="button" class="btn btn-g btn-sm" data-upd-open="' + id + '">'
      + '<i class="ic ic-clipboard"></i> Состав</button>'
      + '<a class="btn btn-s btn-sm" href="' + esc(updUrl(path + '/csv')) + '" download><i class="ic ic-download"></i> CSV</a>'
      + '<button type="button" class="hc-ib is-del" data-upd-delete="' + id + '" title="Удалить сборку" aria-label="Удалить сборку"><i class="ic ic-trash"></i></button></span>'
      + hcSender('Создал', report.operator || '—') + '</div></article>';
  }).join('') || esHtml(query ? 'flt' : 'none', query ? 'search' : 'clipboard',
                        query ? 'Ничего не найдено' : 'Сборок пока нет',
                        query ? '' : 'Здесь появятся завершённые отчёты с ТСД');
  _renderPagination('updPagination', updReportPages, pagination.totalPages, 'updPage');
  updSelectionUi();
}

function updSelectionUi() {
  const boxes = $('updList').querySelectorAll('[data-upd-select]');
  const checked = $('updList').querySelectorAll('[data-upd-select]:checked').length;
  const all = $('updSelectAll');
  all.checked = boxes.length > 0 && checked === boxes.length;
  all.indeterminate = checked > 0 && checked < boxes.length;
  all.disabled = !boxes.length;
  $('updSelectionBar').style.display = boxes.length || updSelected.size ? '' : 'none';
  const button = $('updDeleteSelected');
  button.style.display = updSelected.size ? '' : 'none';
  button.disabled = updDeleting;
  $('updSelectedLabel').textContent = 'Удалить (' + updSelected.size + ')';
}

function updSelect(box, checked) {
  box.checked = checked;
  if (checked) updSelected.add(box.value);
  else updSelected.delete(box.value);
}

$('updSelectAll').addEventListener('change', event => {
  $('updList').querySelectorAll('[data-upd-select]').forEach(box => updSelect(box, event.target.checked));
  updSelectionUi();
});

$('updList').addEventListener('change', event => {
  const box = event.target;
  if (!box.matches('[data-upd-select]')) return;
  updSelect(box, box.checked);
  updSelectionUi();
});

$('updDeleteSelected').addEventListener('click', () => updDelete([...updSelected]));

$('updList').addEventListener('click', event => {
  const remove = event.target.closest('[data-upd-delete]');
  if (remove) {
    updDelete([remove.dataset.updDelete]);
    return;
  }
  const button = event.target.closest('[data-upd-open]');
  if (button) { updOpen(button.dataset.updOpen); return; }
  if (event.target.closest('input,label,a,button')) return;
  const card = event.target.closest('[data-upd-card]');
  if (card) updOpen(card.dataset.updCard);
});

async function updDelete(ids) {
  if (updDeleting || !ids.length || _currentUser?.role !== 'admin') return;
  updDeleting = true;
  updSelectionUi();
  try {
    const title = ids.length === 1 ? 'Удалить сборку для УПД?'
      : 'Удалить ' + ids.length + ' ' + _shopPlural(ids.length, 'сборку', 'сборки', 'сборок') + ' для УПД?';
    if (!await confirmDialog('Это действие необратимо.', {title, okText: 'Удалить'})) return;
    const response = await fetch(updUrl(''), {
      method: 'DELETE',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ids})
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const {deleted} = await response.json();
    ids.forEach(id => updSelected.delete(id));
    await updLoad();
    toast('Удалено сборок: ' + deleted, 's');
  } catch (error) {
    toast('Не удалось удалить сборки: ' + error.message, 'e');
  } finally {
    updDeleting = false;
    updSelectionUi();
  }
}

function updNormCis(raw) {
  let s = String(raw || '').trim();
  if (typeof Scanner !== 'undefined' && Scanner.unescapeEntities) s = Scanner.unescapeEntities(s);
  s = s.replace(/^\]d2/i, '').replace(/[\r\n]+/g, '')
       .replace(/<GS>|\{GS\}|\[GS\]|\^\]|␝|\\x1d|\\u001d/gi, '\x1d');
  let head = s.indexOf('\x1d') >= 0 ? s.split('\x1d')[0] : '';
  if (!head) {
    const clean = s.replace(/\x1d/g, '').trim();
    let mTail = clean.match(/^(01\d{14}(?:3103\d{6})?21.+?)(?:93.{4}|91.{4}92.{44})(?:3103\d{6})?$/);
    head = mTail ? mTail[1] : clean;
  }
  const m = /^01([0-9]{14})(?:3103[0-9]{6})?21([!-~]{1,20})$/.exec(head);
  return m ? ('01' + m[1] + '21' + m[2]) : '';
}

function updScanNoteUi(type, txt) {
  const el = $('updScanNote');
  if (!el) return;
  if (!txt) {
    el.style.display = 'none';
    el.className = 'upd-scan-note';
    el.textContent = '';
    return;
  }
  el.style.display = 'flex';
  el.className = 'upd-scan-note is-' + (type === 'ok' ? 'ok' : 'bad');
  el.innerHTML = '<i class="ic ' + (type === 'ok' ? 'ic-check' : 'ic-close') + '"></i><span>' + esc(txt) + '</span>';
}

function updCodeSelectionUi() {
  const btn = $('updCodeDelSel');
  if (!btn) return;
  const n = updCodeSelected.size;
  btn.style.display = n ? '' : 'none';
  btn.disabled = updCodeDeleting;
  const lbl = $('updCodeDelSelLbl');
  if (lbl) lbl.textContent = 'Удалить (' + n + ')';
}

(function _initUpdModalEvents() {
  const inp = $('updCodeSearch');
  if (inp && !inp._updBound) {
    inp._updBound = true;
    if (typeof Scanner !== 'undefined' && Scanner.attachInput) Scanner.attachInput(inp);
    inp.addEventListener('input', () => {
      if (!inp.value.trim()) {
        updScanHitCode = '';
        updScanNoteUi('', '');
      } else {
        updScanHitCode = '';
      }
    });
    inp.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const raw = inp.value.trim();
      if (!raw) {
        updScanHitCode = '';
        updScanNoteUi('', '');
        updCodePage(1);
        return;
      }
      const cis = updNormCis(raw);
      if (cis) {
        inp.value = cis;
        updScanHitCode = cis;
        const found = (updReportDetail || []).find(row => row.code === cis);
        if (found) {
          updScanNoteUi('ok', 'Код найден: №' + (found.index + 1) + ' — ' + updProductName(found.product));
        } else {
          updScanNoteUi('bad', 'Код не найден в этой сборке');
        }
      } else {
        updScanHitCode = '';
        updScanNoteUi('', '');
      }
      updCodePage(1);
      inp.select();
    });
  }
  const body = $('updBody');
  if (body && !body._updBound) {
    body._updBound = true;
    body.addEventListener('change', event => {
      const box = event.target;
      if (!box.matches('[data-upd-code-chk]')) return;
      if (box.checked) updCodeSelected.add(box.value);
      else updCodeSelected.delete(box.value);
      updCodeSelectionUi();
    });
    body.addEventListener('click', event => {
      const del = event.target.closest('[data-upd-del-code]');
      if (del) {
        event.stopPropagation();
        updDeleteCodes([del.dataset.updDelCode]);
      }
    });
  }
})();

async function updDeleteSelectedCodes() {
  if (!updCodeSelected.size) return;
  await updDeleteCodes([...updCodeSelected]);
}

async function updDeleteCodes(codes) {
  if (updCodeDeleting || !updReportId || !codes.length || _currentUser?.role !== 'admin') return;
  updCodeDeleting = true;
  updCodeSelectionUi();
  try {
    const title = codes.length === 1
      ? 'Удалить код из сборки?'
      : 'Удалить ' + codes.length + ' ' + _shopPlural(codes.length, 'код', 'кода', 'кодов') + ' из сборки?';
    if (!await confirmDialog('Удалённые коды пропадут из выгрузки CSV для УПД.', {title, okText: 'Удалить'})) return;
    const response = await fetch(updUrl('/' + encodeURIComponent(updReportId) + '/codes'), {
      method: 'DELETE',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({codes})
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    if (data.deletedReport) {
      $('updModal').classList.remove('open');
      updReports = updReports.filter(r => r.id !== updReportId);
      updSelected.delete(updReportId);
      updReportId = null;
      updReportDetail = null;
      updCodeSelected.clear();
      updPage(updReportPages.page);
      toast('Удалены все коды — сборка удалена', 's');
      return;
    }
    const products = new Map((data.products || []).map(p => [p.gtin, p]));
    updReportDetail = (data.codes || []).map((code, index) => {
      const gtin = code.slice(2, 16);
      return {code, index, product: products.get(gtin) || {gtin}};
    });
    codes.forEach(c => updCodeSelected.delete(c));
    if (updScanHitCode && codes.includes(updScanHitCode)) {
      updScanHitCode = '';
      updScanNoteUi('', '');
    }
    const rep = updReports.find(r => r.id === updReportId);
    if (rep) {
      rep.count = data.count;
      rep.products = data.products || [];
      $('updInfo').innerHTML = updMetrics(rep);
    }
    updCodePage(updCodePages.page);
    updPage(updReportPages.page);
    toast('Удалено кодов: ' + (data.removed || codes.length), 's');
  } catch (error) {
    toast('Не удалось удалить коды: ' + error.message, 'e');
  } finally {
    updCodeDeleting = false;
    updCodeSelectionUi();
  }
}

async function updOpen(id) {
  const report = updReports.find(item => item.id === id);
  if (!report) return;
  const request = ++updDetailRequest;
  const path = '/' + encodeURIComponent(id);
  updReportId = id;
  updReportDetail = null;
  updCodeSelected.clear();
  updScanHitCode = '';
  updScanNoteUi('', '');
  updCodeSelectionUi();
  $('updSub').textContent = updSubtitle(report, true);
  $('updInfo').innerHTML = updMetrics(report);
  $('updCsv').href = updUrl(path + '/csv');
  $('updCodeSearch').value = '';
  $('updCodePagination').innerHTML = '';
  $('updBody').innerHTML = '<div class="hcm-empty">Загрузка кодов…</div>';
  $('updModal').classList.add('open');
  setTimeout(() => { const el = $('updCodeSearch'); if (el) el.focus(); }, 60);
  try {
    const detail = await updFetch(path);
    if (request !== updDetailRequest) return;
    const products = new Map(detail.products.map(product => [product.gtin, product]));
    updReportDetail = detail.codes.map((code, index) => {
      const gtin = code.slice(2, 16);
      return {code, index, product: products.get(gtin) || {gtin}};
    });
    updCodePage(1);
  } catch (error) {
    if (request === updDetailRequest) $('updBody').innerHTML = '<div class="hcm-empty">' + esc(error.message) + '</div>';
  }
}

function updCodePage(page) {
  if (!updReportDetail) return;
  updCodePages.page = page;
  const rawQuery = $('updCodeSearch').value.trim();
  const cisQuery = updNormCis(rawQuery).toLowerCase();
  const query = cisQuery || rawQuery.toLowerCase();
  const matches = updReportDetail.filter(row => {
    if (!query) return true;
    return (row.code + ' ' + updProductName(row.product)).toLowerCase().includes(query);
  });
  const pagination = _paginate(matches, updCodePages);
  const groups = new Map();
  for (const row of pagination.slice) {
    const gtin = row.product.gtin;
    if (!groups.has(gtin)) groups.set(gtin, []);
    groups.get(gtin).push(row);
  }
  $('updBody').innerHTML = Array.from(groups.values(), rows => {
    const product = rows[0].product;
    return '<section class="hcm-grp"><div class="hcm-gh"><b>' + esc(updProductName(product)) + '</b>'
      + (product.name ? '<span class="hcm-chip">GTIN ' + esc(product.gtin) + '</span>' : '')
      + '<span class="hcm-chip is-km">' + (product.count || rows.length) + ' КМ</span></div>'
      + '<div class="hcm-list">' + rows.map(row => '<div class="hcm-row' + (updScanHitCode && row.code === updScanHitCode ? ' is-hit' : '') + '">'
        + '<label class="upd-row-chk" onclick="event.stopPropagation()" title="Отметить"><input type="checkbox" data-upd-code-chk value="' + esc(row.code) + '"' + (updCodeSelected.has(row.code) ? ' checked' : '') + '></label>'
        + '<span class="hcm-n">' + (row.index + 1) + '</span>'
        + '<span class="hcm-c">' + esc(row.code) + '</span>'
        + '<button type="button" class="hc-ib is-del upd-row-del" data-upd-del-code="' + esc(row.code) + '" title="Удалить код из сборки" aria-label="Удалить код"><i class="ic ic-trash"></i></button>'
        + '</div>').join('') + '</div></section>';
  }).join('') || '<div class="hcm-empty">Ничего не найдено</div>';
  $('updBody').scrollTop = 0;
  _renderPagination('updCodePagination', updCodePages, pagination.totalPages, 'updCodePage');
}
