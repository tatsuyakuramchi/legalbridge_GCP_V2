/**
 * 発注書作成ツール：発行と訂正・再発行。
 * 第 1 版：番号を振り、台帳に 1 行・明細に品目の数だけ行を足す。
 * 訂正（第 2 版〜）：同じ発注番号で版を上げる。台帳の行は最新の版に書き換え、明細は版ごとに残し、修正履歴に理由と差を残す。前の版のファイルは消さない。
 * 発行のたびに法務（設定の宛先）へ PDF のリンクを知らせる。
 */

function todayYmd_() { return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'); }
function nowText_() { return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'); }

function subjectOf_(cfg, period, vendor) {
  return String(cfg.subject || '{タイトル名} イラスト制作').replace(/\{タイトル名\}/g, cfg.name)
    .replace(/\{期\}/g, period ? period.y + '年' + period.m + '月' : '').replace(/\{発注先\}/g, vendorDisplayName_(vendor)).replace(/（分）/g, '');
}

function diffText_(diff) {
  if (!diff) return '';
  var out = [];
  diff.added.forEach(function (l) { out.push('追加：' + (l.itemNo ? l.itemNo + ' ' : '') + l.itemName + '（' + yen_(l.amount) + '）'); });
  diff.removed.forEach(function (l) { out.push('取りやめ：' + (l.itemNo ? l.itemNo + ' ' : '') + l.itemName); });
  diff.changed.forEach(function (c) {
    var f = function (v) { return c.field === 'amount' ? yen_(v) : (v === null || v === '' ? '（空）' : String(v)); };
    out.push(c.title + '・' + c.label + '：' + f(c.before) + ' → ' + f(c.after));
  });
  return out.join('\n');
}

/** 訂正の前の確かめ：変わりがない・理由がない・同意の確認がない、なら止める。 */
function checkRevision_(diff, reason, consent) {
  if (diff.same) throw new Error('前の版と変わりがありません（発行しません）');
  if (!String(reason || '').trim()) throw new Error('訂正の理由を書いてください');
  if (diff.consent.length && !consent) throw new Error('次の訂正は受注者の同意が要ります。同意を得たら「受注者の同意を得た」にチェックしてください：\n・' + diff.consent.join('\n・'));
}

/**
 * 1 通を発行する（第 1 版か訂正）。ロックの中で呼ぶ。
 * p：{ cfg, vendor, artists, lines, subject, specialTerms, source: {id, fileName, sheetName}|null, existing: 台帳の行|null, reason, consent, diff, by }
 */
/** 発注書に渡す中身（renderOrder_ の po）。⑤ の下書きでも使う。 */
function buildPo_(p, number, rev, issueDate) {
  var s = getSettings_();
  var totals = Lib.totals(p.lines, { taxRate: Number(s.taxRate), withholding: p.vendor.withholding });
  var prevIssue = p.existing ? p.existing['最終修正日時'] || p.existing['発注日'] : null;
  if (prevIssue instanceof Date) prevIssue = Utilities.formatDate(prevIssue, 'Asia/Tokyo', 'yyyy-MM-dd');
  else if (prevIssue) prevIssue = String(prevIssue).slice(0, 10).replace(/\//g, '-');
  return {
    number: number, rev: rev, issueDate: issueDate, title: p.cfg, vendor: p.vendor, artists: p.artists, lines: p.lines, totals: totals,
    subject: p.subject, specialTerms: p.specialTerms || '', reason: p.reason, prevIssueDate: prevIssue, staffEmail: p.by
  };
}

function issueOne_(p) {
  var s = getSettings_();
  var issueDate = todayYmd_();
  var number = p.existing ? String(p.existing['発注番号']) : nextNumber_(issueDate.slice(0, 4));
  var rev = p.existing ? Number(p.existing['版']) + 1 : 1;
  var po = buildPo_(p, number, rev, issueDate), totals = po.totals;
  var files = renderOrder_(po);

  var latest = function (key) { return p.lines.map(function (l) { return l[key] || ''; }).sort().pop() || ''; };
  var row = {
    '発注番号': number, '版': rev, '状態': CONFIG.STATUS.issued, 'タイトル': p.cfg.code, '発注先コード': p.vendor.key,
    '発注先': vendorDisplayName_(p.vendor), '発注先の区分': p.vendor.kind, '作家': p.artists.join('、'), '件名': p.subject, '品目数': p.lines.length,
    '報酬（税抜）': totals.subtotal, '消費税': totals.tax, '合計': totals.total, '源泉徴収': totals.withholding,
    '最も遅い納期': latest('due'), '最も遅い支払期日': latest('payDue'), 'GoogleドキュメントURL': files.docUrl, 'PDF URL': files.pdfUrl,
    '最終修正日時': nowText_(), '最終修正者': p.by, '特約': p.specialTerms || ''
  };
  if (p.source) { row['元の進行表'] = p.source.id; row['元のシート'] = p.source.sheetName; row['進行表の鍵'] = p.source.key; row['読み込み日時'] = nowText_(); }
  var ledger = sheet_(CONFIG.SHEETS.ledger, CONFIG.LEDGER_HEADER);
  if (p.existing) writeObject_(ledger, row, p.existing._row);
  else { row['発注日'] = issueDate; row['作成日時'] = nowText_(); row['作成者'] = p.by; writeObject_(ledger, row, null); }

  appendObjects_(sheet_(CONFIG.SHEETS.lines, CONFIG.LINES_HEADER), p.lines.map(function (l, i) {
    return {
      '発注番号': number, '版': rev, '行': i + 1, '鍵': l.key, '品目の番号': l.itemNo, '品目の名前': l.itemName, '作家': l.artist,
      '報酬（税抜）': l.amount, 'ラフの期日': l.rough || '', '納期': l.due, '締め日': l.closing || '', '支払期日': l.payDue,
      '仕様（JSON）': JSON.stringify(l.spec || []), '進行表の行': l.rowNumber || ''
    };
  }));

  if (p.existing) {
    writeObject_(sheet_(CONFIG.SHEETS.history, CONFIG.HISTORY_HEADER), {
      '発注番号': number, '版': rev, '日時': nowText_(), '作成者': p.by, '理由': p.reason, '変わった項目': diffText_(p.diff),
      '受注者の同意': p.diff && p.diff.consent.length ? (p.consent ? '得た：' + p.diff.consent.join('／') : '') : '不要',
      '前の版のPDF': p.existing['PDF URL'], '新しい版のPDF': files.pdfUrl
    }, null);
  }

  notifyLegal_(s, { number: number, rev: rev, vendor: vendorDisplayName_(p.vendor), subject: p.subject, total: totals.total, pdfUrl: files.pdfUrl, docUrl: files.docUrl, by: p.by, reason: p.reason, diffText: diffText_(p.diff) });
  return { number: number, rev: rev, vendorName: vendorDisplayName_(p.vendor), pdfUrl: files.pdfUrl, docUrl: files.docUrl, total: totals.total };
}

function notifyLegal_(s, x) {
  var to = s.legalEmail;
  if (!to) return;
  var subj = '【発注書' + (x.rev > 1 ? '（訂正・第' + x.rev + '版）' : '') + '発行】' + x.subject + '_' + x.vendor + '様_' + x.number;
  var body = [
    '発注書を発行しました（法務への知らせ。返信は不要です）。', '',
    '発注番号：' + x.number + '（第' + x.rev + '版）', '発注先　：' + x.vendor, '件名　　：' + x.subject, '合計　　：' + yen_(x.total), '発行者　：' + x.by,
    x.rev > 1 ? '訂正の理由：' + x.reason : '', x.diffText ? '■ 変わった項目\n' + x.diffText : '', '',
    'PDF：' + x.pdfUrl
  ].filter(function (l) { return l !== ''; }).join('\n');
  MailApp.sendEmail({ to: to, cc: x.by, subject: subj, body: body });
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('ほかの発行が終わるのを待っています。少ししてからもう一度押してください');
  try { return fn(); } finally { lock.releaseLock(); }
}

// ───────────── 進行表から ─────────────

/**
 * selections：[{ vendorKey, reason, consent, specialTerms }]（画面で選んだ発注先）
 * 進行表は読み直す（画面に出した内容を信じない）。止める理由がある発注先は飛ばして理由を返す。
 */
function issueFromProgress_(url, titleCode, sheetName, selections, by) {
  var pv = buildPreview_(url, titleCode, sheetName);
  if (pv.needChoice) throw new Error('シートを選んでください');
  if (pv.problems.length) throw new Error(pv.problems.join('\n'));
  var cfg = getTitle_(titleCode), vendors = listVendors_(), done = [], skipped = [];
  return withLock_(function () {
    selections.forEach(function (sel) {
      var o = pv.orders.filter(function (x) { return x.vendorKey === sel.vendorKey; })[0];
      if (!o) { skipped.push({ vendorKey: sel.vendorKey, reason: '進行表に、この発注先の行がありません' }); return; }
      try {
        if (o.errors.length) throw new Error('直す行があります：\n' + o.errors.join('\n'));
        var existing = null;
        if (o.existing) {
          checkRevision_(o.diff, sel.reason, sel.consent);
          existing = findOrder_(o.existing.number);
        }
        var vendor = vendors.filter(function (v) { return v.key === o.vendorKey; })[0];
        done.push(issueOne_({
          cfg: cfg, vendor: vendor, artists: o.artists, lines: o.lines, subject: subjectOf_(cfg, pv.period, vendor), specialTerms: sel.specialTerms,
          source: { id: pv.sourceId, fileName: pv.fileName, sheetName: pv.sheetName, key: pv.progressKey }, existing: existing, reason: sel.reason, consent: sel.consent, diff: o.diff, by: by
        }));
      } catch (e) { skipped.push({ vendorKey: sel.vendorKey, vendorName: o.vendorName, reason: e.message }); }
    });
    return { done: done, skipped: skipped };
  });
}

// ───────────── 入力フォームから ─────────────

/**
 * payload：{ titleCode, vendorKey, subject, specialTerms, revisionOf, reason, consent,
 *            lines: [{ itemNo, itemName, artist, amount, rough, due, closing, spec: { 表示名: 値 } }] }
 */
function issueFromForm_(payload, by) {
  var cfg = getTitle_(payload.titleCode);
  var vendor = listVendors_().filter(function (v) { return v.key === payload.vendorKey; })[0];
  if (!vendor) throw new Error('発注先を取引先から選んでください');
  var now = new Date(), period = { y: now.getFullYear(), m: now.getMonth() + 1 }, errors = [];
  var lines = (payload.lines || []).filter(function (l) { return String(l.itemName || '').trim(); }).map(function (raw, i) {
    var l = {
      rowNumber: '', itemNo: Lib.text(raw.itemNo), itemName: Lib.text(raw.itemName), artist: Lib.text(raw.artist) || vendor.name,
      amount: Lib.amount(raw.amount), spec: [], rough: null, due: null, closing: null, payDue: null
    };
    var n = (i + 1) + '行目（' + l.itemName + '）：';
    if (l.amount === null || l.amount <= 0) errors.push(n + '報酬を入れてください');
    [['due', '納期'], ['rough', 'ラフの期日'], ['closing', '締め日']].forEach(function (f) {
      var d = Lib.parseDate(raw[f[0]], period);
      if (d && d.error) errors.push(n + f[1] + '：' + d.error); else if (d) l[f[0]] = d.ymd;
    });
    if (!l.due) errors.push(n + '納期を入れてください');
    else {
      l.payDue = Lib.payDue(l, cfg.payRule);
      if (Lib.daysBetween(l.due, l.payDue) > 60) errors.push(n + '支払期日（' + l.payDue + '）が納期から 60 日を超えます');
    }
    (cfg.columns.spec || []).forEach(function (s) { var v = Lib.text((raw.spec || {})[s.label]); if (v) l.spec.push({ label: s.label, value: v }); });
    return l;
  });
  if (!lines.length) errors.push('明細を 1 行以上入れてください');
  if (errors.length) throw new Error(errors.join('\n'));
  Lib.assignKeys(lines);
  var artists = lines.map(function (l) { return l.artist; }).filter(function (a, i, all) { return all.indexOf(a) === i; });

  return withLock_(function () {
    var existing = null, diff = null;
    if (payload.revisionOf) {
      existing = findOrder_(payload.revisionOf);
      if (existing['状態'] === CONFIG.STATUS.canceled) throw new Error('取消の発注は訂正できません');
      if (String(existing['発注先コード']) !== vendor.key) throw new Error('訂正で発注先は変えられません（新しく発行してください）');
      diff = Lib.diffLines(linesOf_(existing['発注番号'], existing['版']), lines);
      checkRevision_(diff, payload.reason, payload.consent);
    }
    return issueOne_({
      cfg: cfg, vendor: vendor, artists: artists, lines: lines, subject: Lib.text(payload.subject) || subjectOf_(cfg, period, vendor),
      specialTerms: payload.specialTerms, source: null, existing: existing, reason: payload.reason, consent: payload.consent, diff: diff, by: by
    });
  });
}

/** 訂正のために読み込む：台帳の行と最新の版の明細（フォームに入れる形）。 */
function loadOrder_(number) {
  var o = findOrder_(number);
  var lines = linesOf_(o['発注番号'], o['版']);
  return {
    number: String(o['発注番号']), rev: Number(o['版']), status: String(o['状態']), titleCode: String(o['タイトル']),
    vendorKey: String(o['発注先コード']), vendorName: String(o['発注先']), subject: String(o['件名']), pdfUrl: String(o['PDF URL']),
    fromProgress: !!o['元の進行表'], sourceId: String(o['元の進行表'] || ''), sheetName: String(o['元のシート'] || ''),
    lines: lines.map(function (l) {
      var spec = {}; l.spec.forEach(function (s) { spec[s.label] = s.value; });
      return { itemNo: l.itemNo, itemName: l.itemName, artist: l.artist, amount: l.amount, rough: l.rough || '', due: l.due || '', closing: l.closing || '', spec: spec };
    })
  };
}
