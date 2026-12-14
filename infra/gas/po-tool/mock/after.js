// モック：本物の .gs を読み込んだあとに動く。
//  ・renderOrder_（DocumentApp で組む）を、同じ組み方の HTML のプレビューに差し替える
//  ・初期設定・取引先・進行表（サンプル）を入れる
//  ・モック専用のタブ（進行表を直す・台帳・法務への知らせ）を足す

function mockEsc_(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }).replace(/\n/g, '<br>'); }

renderOrder_ = function (po) {
  var s = getSettings_(), v = po.vendor, vname = vendorDisplayName_(v), d = po.title.defaults, t = po.totals, e = mockEsc_;
  var h = '<div class="page"><h1>発注書' + (po.rev > 1 ? '（訂正版・第' + po.rev + '版）' : '') + '</h1>';
  h += '<p class="r">発注番号：' + e(po.number) + (po.rev > 1 ? '（第' + po.rev + '版）' : '') + '　　発注日：' + jdate_(po.issueDate) + '</p>';
  h += '<table><tr><th>発注先（受注者）</th><th>発注者</th></tr><tr><td>' + e([vname + (v.kind === '法人' ? '　御中' : '　様'), v.address, (v.contact ? '担当：' + v.contact + '　' : '') + (v.email || ''), v.invoiceNo ? '登録番号 ' + v.invoiceNo : ''].filter(String).join('\n')) +
    '</td><td>' + e([s.companyName, s.companyAddress, s.companyRep, '担当：' + (s.companyDept ? s.companyDept + '　' : '') + (po.staffEmail || '')].filter(String).join('\n')) + '</td></tr></table>';
  if (v.kind === '法人' && po.artists.length) h += '<p>制作を担当する作家：' + e(po.artists.join('、')) + '</p>';
  h += '<p class="b big">件名：' + e(po.subject) + '</p>';
  if (po.rev > 1) h += '<p class="small">本書は、' + jdate_(po.prevIssueDate) + '付け発注書（発注番号 ' + e(po.number) + ' 第' + (po.rev - 1) + '版）を訂正し、これに代わるものです。訂正の理由：' + e(po.reason) + '</p>';
  h += '<p class="b">発注の内容（仕様は次ページの仕様書のとおり）</p><table><tr><th>No.</th><th>番号</th><th>品目</th><th>報酬（税抜）</th><th>ラフの期日</th><th>納期</th><th>支払期日</th></tr>';
  po.lines.forEach(function (l, i) {
    h += '<tr><td>' + (i + 1) + '</td><td>' + e(l.itemNo || '—') + '</td><td>' + e(l.itemName + (v.kind === '法人' && po.artists.length > 1 ? '（' + l.artist + '）' : '')) + '</td><td class="n">' + yen_(l.amount) + '</td><td>' + (l.rough ? jdate_(l.rough) : '—') + '</td><td>' + jdate_(l.due) + '</td><td>' + jdate_(l.payDue) + '</td></tr>';
  });
  h += '</table><table class="money"><tr><th>報酬（税抜）</th><td class="n">' + yen_(t.subtotal) + '</td></tr><tr><th>消費税（' + Math.round(Number(s.taxRate) * 100) + '%）</th><td class="n">' + yen_(t.tax) + '</td></tr><tr><th>合計</th><td class="n">' + yen_(t.total) + '</td></tr>' +
    (t.withholding ? '<tr><th>源泉徴収税額</th><td class="n">−' + yen_(t.withholding) + '</td></tr><tr><th>差引のお支払額</th><td class="n">' + yen_(t.net) + '</td></tr>' : '') + '</table>';
  var terms = [['業務の内容', d.workType], ['納品の場所・方法', d.delivery], ['受領', '各品目の成果物を納品した日に受領します（納期に発注者の管理下にあるものは、その日に受領）'], ['検査', d.inspection],
    ['支払', '各品目の支払期日（明細のとおり。受領の日から 60 日以内）までに、受注者の指定口座へ振込（振込手数料は発注者負担）' + (v.bank ? '\n振込先：' + v.bank : '')], ['権利の帰属', d.rights],
    ['適用される法令', v.kind === '個人' ? '特定受託事業者に係る取引の適正化等に関する法律（フリーランス法）' : '製造委託等に係る中小受託事業者に対する代金の支払の遅延等の防止に関する法律（取適法）の対象となる場合は同法']];
  h += '<p class="b">取引の条件</p><table>' + terms.map(function (x) { return '<tr><th class="k">' + e(x[0]) + '</th><td>' + e(x[1]) + '</td></tr>'; }).join('') + '</table>';
  h += '<table class="sign"><tr><th>受注者</th><th>署名日</th><th>署名</th></tr><tr><td>' + e(vname) + '</td><td></td><td></td></tr></table><p class="small">' + e(s.contractText) + '</p></div>';
  h += '<div class="page"><h2>仕様書（発注番号 ' + e(po.number) + (po.rev > 1 ? ' 第' + po.rev + '版' : '') + '）</h2>';
  po.lines.forEach(function (l, i) {
    h += '<p class="b">' + (i + 1) + '．' + e((l.itemNo ? l.itemNo + '　' : '') + l.itemName + (po.artists.length > 1 || v.kind === '法人' ? '（作家：' + l.artist + '）' : '')) + '</p><table>' +
      (l.spec.length ? l.spec : [{ label: '仕様', value: '—' }]).map(function (x) { return '<tr><th class="k">' + e(x.label) + '</th><td>' + e(x.value) + '</td></tr>'; }).join('') + '</table>';
  });
  var special = [d.specialTerms, po.specialTerms].filter(String).join('\n');
  if (special) h += '<p class="b">特約</p><p>' + e(special) + '</p>';
  h += '</div><div class="page"><p class="faint">（ここに約款「業務委託基本契約約款（スポット契約用）第2版」が入ります。本番では設定の約款ドキュメントを写します）</p></div>';
  var name = po.number + '_発注書_' + vname + (po.rev > 1 ? '_第' + po.rev + '版' : '');
  MOCK.docs.push({ name: name, html: h });
  var n = MOCK.docs.length - 1;
  return { docUrl: '#doc-' + n, docId: 'doc' + n, pdfUrl: '#doc-' + n, pdfId: 'pdf' + n };
};

(function setupMock() {
  MOCK.me = 'owner@arclight.co.jp';
  apiSetup('');
  saveSettings_({
    users: 'staff@arclight.co.jp', legalEmail: 'legal@arclight.co.jp', companyName: '株式会社アークライト', companyAddress: '東京都千代田区（モック）',
    companyRep: '代表取締役 （モック）', companyDept: '事業部（モック）'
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
    document.getElementById('docvBody').innerHTML = d.html;
    dv.style.display = 'block';
  }, true);
});
