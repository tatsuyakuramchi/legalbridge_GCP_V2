// モック：本物の .gs を読み込んだあとに動く。
//  ・renderOrder_（HTML を PDF にする）を、同じ HTML のプレビューに差し替える
//  ・初期設定・取引先・進行表（サンプル）を入れる
//  ・モック専用のタブ（進行表を直す・台帳・法務への知らせ）を足す

function mockEsc_(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }).replace(/\n/g, '<br>'); }

renderOrder_ = function (po) {
  // 本物と同じ HTML（PoHtml.gs）。本番はこれを PDF にする。モックでは HTML のまま見せる
  var name = po.number + '_発注書_' + vendorDisplayName_(po.vendor) + (po.rev > 1 ? '_第' + po.rev + '版' : '');
  MOCK.docs.push({ name: name, html: renderOrderHtml_(po) });
  var n = MOCK.docs.length - 1;
  return { docUrl: '', docId: '', pdfUrl: '#doc-' + n, pdfId: 'pdf' + n };
};

(function setupMock() {
  MOCK.me = 'owner@arclight.co.jp';
  apiSetup('');
  saveSettings_({
    users: 'staff@arclight.co.jp', legalEmail: 'legal@arclight.co.jp', companyName: '株式会社アークライト', companyAddress: '東京都千代田区（モック）',
    companyRep: '代表取締役 （モック）', companyDept: '事業部（モック）', staffName: '担当 太郎'
  });
  var vend = sheet_(CONFIG.SHEETS.vendors, CONFIG.VENDORS_HEADER);
  MOCK_VENDORS.forEach(function (v) {
    writeObject_(vend, { '取引先コード': v[0], '名称（紙に書く名前）': v[1], '区分（個人／法人）': v[2], '別名（進行表での書き方。読点区切り）': v[3], '屋号': v[4], '源泉徴収（する／しない）': v[5],
      '住所': '東京都（モックの住所）', 'メール': v[0].toLowerCase() + '@example.com', '振込先': '（モック）銀行 支店 普通 0000000' }, null);
  });
  MOCK_PROGRESS.forEach(function (p) {
    var b = mockBook_(p.name, p.id);
    b._sheets[0]._name = p.sheet;
    b._sheets[0]._v = p.values.map(function (r) { return r.slice(); });
    p.url = 'https://docs.google.com/spreadsheets/d/' + p.id + '/edit#gid=' + b._sheets[0]._id;
  });
})();

// ───────────── モック専用の画面 ─────────────
document.addEventListener('DOMContentLoaded', function () {
  var css = document.createElement('style');
  css.textContent = '#mockbar{background:#fff8c5;border-bottom:1px solid #d4a72c;padding:6px 20px;font-size:12px}#mockbar select{width:auto;padding:2px 4px}' +
    '#docv{position:fixed;inset:0;background:rgba(0,0,0,.45);display:none;z-index:9;overflow:auto;padding:20px}#docv .in{background:#e9ecef;max-width:860px;margin:0 auto;padding:16px;border-radius:8px}' +
    '#docv .page{background:#fff;padding:36px 44px;margin:0 0 16px;box-shadow:0 1px 4px rgba(0,0,0,.2);font-size:12px}#docv h1{text-align:center;font-size:20px;margin:0 0 6px}#docv h2{font-size:15px}' +
    '#docv table{margin:4px 0 8px}#docv th,#docv td{border:1px solid #888;padding:3px 6px;font-size:11.5px}#docv th{background:#eee}#docv th.k{width:110px;white-space:nowrap}#docv .r{text-align:right}#docv .b{font-weight:700;margin:8px 0 2px}#docv .big{font-size:14px}#docv .small{font-size:11px}' +
    '#docv table.money{width:260px;margin-left:auto}#docv table.sign td{height:40px}.grid td[contenteditable]{min-width:60px;max-width:220px;font-size:12px;background:#fff}.grid td[contenteditable]:focus{outline:2px solid #0b5cad}.grid{display:block;overflow:auto;max-height:60vh}';
  document.head.appendChild(css);

  var bar = document.createElement('div');
  bar.id = 'mockbar';
  bar.innerHTML = '<b>モック</b>：データはこのページの中だけ（再読み込みで最初に戻ります）。PDF は同じ組み方の HTML で見せます。　見ている人：<select id="mockUser">' +
    '<option value="owner@arclight.co.jp">法務（管理者）</option><option value="staff@arclight.co.jp">事業部の担当者</option><option value="other@arclight.co.jp">登録していない人</option></select>' +
    '　サンプルの進行表（Excel）をダウンロード：' + MOCK_PROGRESS.map(function (p, i) { return '<a href="#" data-xlsx="' + i + '">' + p.title + '</a>'; }).join('・') +
    '（ダウンロードした Excel を「進行表から発行」の枠に落としてください。手元の本物の進行表でも試せます）';
  document.body.insertBefore(bar, document.body.firstChild);
  document.getElementById('mockUser').onchange = function () { MOCK.me = this.value; boot(); };
  bar.querySelectorAll('[data-xlsx]').forEach(function (a) {
    a.onclick = function (ev) {
      ev.preventDefault();
      if (typeof XLSX === 'undefined') { alert('このモックには Excel を作る部品（SheetJS）が入っていません'); return; }
      var p = MOCK_PROGRESS[Number(a.dataset.xlsx)], wb = XLSX.utils.book_new();
      // 関係のないシートも 1 枚入れる（本物の進行表と同じく、どのシートを読むかを見分けるところを試す）
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['カードリスト（関係ないシート）'], ['カードNo.', 'カード名', 'AL作家名']]), 'Sheet1');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(MOCK.books[p.id]._sheets[0]._v), p.sheet.slice(0, 31));
      document.getElementById('pTitle').value = p.title;
      XLSX.writeFile(wb, p.name);
    };
  });

  var nav = document.getElementById('tabs');
  nav.insertAdjacentHTML('beforeend', '<button data-t="mockedit">（モック）進行表を直す</button><button data-t="mockledger">（モック）台帳・知らせ</button>');
  document.querySelector('main').insertAdjacentHTML('beforeend',
    '<section id="mockedit"><p class="faint">（Excel を直してアップロードし直すかわりに）サンプルの進行表のセルをここで直接直せます。直したら、上の帯から Excel をダウンロードし直してアップロードするか、「訂正・再発行」で発注番号を読み込んで「読み直して前の版と比べる」を押してください。列の並びを変える・見出しの名前を変えると、読み込みがどうなるかも試せます。</p><select id="mockPick" style="width:auto"></select> <button class="s" id="mockSwap">作家名と原稿料の列を入れ替える</button><div id="mockGrid"></div></section>' +
    '<section id="mockledger"><div id="mockLedgerOut"></div></section>');
  nav.querySelectorAll('button[data-t^="mock"]').forEach(function (b) { b.onclick = function () { showTab(b.dataset.t); if (b.dataset.t === 'mockedit') drawGrid(); else drawLedger(); }; });

  var pick = document.getElementById('mockPick');
  pick.innerHTML = MOCK_PROGRESS.map(function (p, i) { return '<option value="' + i + '">' + mockEsc_(p.name) + '</option>'; }).join('');
  pick.onchange = drawGrid;
  document.getElementById('mockSwap').onclick = function () {
    var v = MOCK.books[MOCK_PROGRESS[Number(pick.value)].id]._sheets[0]._v, a = v[1].map(Lib.norm).indexOf('作家名'), b = v[1].map(Lib.norm).indexOf('原稿料');
    v.forEach(function (r) { var x = r[a]; r[a] = r[b]; r[b] = x; });
    drawGrid();
  };
  function drawGrid() {
    var sh = MOCK.books[MOCK_PROGRESS[Number(pick.value)].id]._sheets[0], w = sh.getLastColumn();
    var h = '<table class="grid">';
    sh._v.forEach(function (r, i) {
      h += '<tr><th>' + (i + 1) + '</th>';
      for (var j = 0; j < w; j++) h += '<td contenteditable data-r="' + i + '" data-c="' + j + '">' + mockEsc_(r[j] === undefined ? '' : r[j]) + '</td>';
      h += '</tr>';
    });
    document.getElementById('mockGrid').innerHTML = h + '</table>';
    document.querySelectorAll('#mockGrid td[contenteditable]').forEach(function (td) {
      td.onblur = function () { sh._v[Number(td.dataset.r)][Number(td.dataset.c)] = td.innerText.trim(); };
    });
  }
  function drawLedger() {
    var h = '';
    [CONFIG.SHEETS.ledger, CONFIG.SHEETS.history, CONFIG.SHEETS.lines].forEach(function (name) {
      var sh = ledgerBook_().getSheetByName(name), v = sh ? sh.getDataRange().getValues() : [];
      h += '<h3>台帳のシート「' + name + '」</h3><table class="grid">' + v.map(function (r, i) { return '<tr>' + r.map(function (c) { var t = String(c); if (/^#doc-/.test(t)) return '<td><a href="' + t + '">開く</a></td>'; return (i ? '<td>' : '<th>') + mockEsc_(t.length > 80 ? t.slice(0, 80) + '…' : t) + (i ? '</td>' : '</th>'); }).join('') + '</tr>'; }).join('') + '</table>';
    });
    h += '<h3>法務への知らせ（送ったメール）</h3>' + (MOCK.mails.length ? MOCK.mails.slice().reverse().map(function (m) { return '<div class="card"><b>' + mockEsc_(m.subject) + '</b><div class="faint">宛先 ' + mockEsc_(m.to) + '　CC ' + mockEsc_(m.cc) + '</div><div style="white-space:pre-wrap;font-size:12px">' + mockEsc_(m.body).replace(/<br>/g, '\n') + '</div></div>'; }).join('') : '<p class="faint">まだありません</p>');
    document.getElementById('mockLedgerOut').innerHTML = h;
  }

  var dv = document.createElement('div');
  dv.id = 'docv';
  dv.innerHTML = '<div class="in"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px"><b id="docvName"></b><button class="s" id="docvClose">閉じる</button></div><div id="docvBody"></div></div>';
  document.body.appendChild(dv);
  document.getElementById('docvClose').onclick = function () { dv.style.display = 'none'; };
  document.addEventListener('click', function (ev) {
    var a = ev.target.closest && ev.target.closest('a[href^="#doc-"]');
    if (!a) return;
    ev.preventDefault();
    var d = MOCK.docs[Number(a.getAttribute('href').slice(5))];
    document.getElementById('docvName').textContent = d.name + '（PDF のかわりのプレビュー）';
    document.getElementById('docvBody').innerHTML = '<iframe style="width:100%;height:80vh;border:0;background:#fff"></iframe>';
    document.querySelector('#docvBody iframe').srcdoc = d.html;
    dv.style.display = 'block';
  }, true);
});
