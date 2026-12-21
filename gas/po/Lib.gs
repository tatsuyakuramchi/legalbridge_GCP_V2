/**
 * 発注書作成ツール：GAS の外でも動く部品（Node のテストから読み込む。test/lib.test.mjs）。
 * SpreadsheetApp・DriveApp などの GAS の部品はここで使わない。
 *
 * 設計：docs/gas-outsourcing-po-tool.md §0.2
 *   ・列は位置で読まず、見出しの名前で当てる（タイトル設定の「列の対応」）
 *   ・見出しの名前は全角半角・空白・「込／込み」をそろえてから比べる
 *   ・見出しのない列の値は「注記」として拾う（発注先の会社・料金の区分が入っている）
 */

var Lib = (function () {
  'use strict';

  // ───────────── 文字・数・日付 ─────────────

  /** 比べるための形：NFKC（全角英数→半角・半角カナ→全角）、空白を除く、「込み」→「込」。 */
  function norm(v) {
    if (v === null || v === undefined) return '';
    return String(v).normalize('NFKC').replace(/[\s　]+/g, '').replace(/込み/g, '込').toLowerCase();
  }

  function text(v) {
    if (v === null || v === undefined) return '';
    if (v instanceof Date) return ymd(v);
    return String(v).replace(/\r\n?/g, '\n').trim();
  }

  /** ¥130,000・130000・"130,000円" → 130000。読めなければ null。 */
  function amount(v) {
    if (typeof v === 'number') return isFinite(v) ? Math.round(v) : null;
    var s = text(v).normalize('NFKC').replace(/[¥￥,円\s]/g, '');
    if (!s) return null;
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    return Math.round(Number(s));
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function toDate(s) { var p = s.split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }
  function daysBetween(a, b) { return Math.round((toDate(b) - toDate(a)) / 86400000); }
  function validYmd(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    var t = new Date(y, m - 1, d);
    return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d;
  }

  /** 月日だけの日付に年を補う：基準の年月（進行表の「2026年10月分」）に最も近い年。 */
  function nearestYear(m, d, base) {
    var best = null;
    [base.y - 1, base.y, base.y + 1].forEach(function (y) {
      if (!validYmd(y, m, d)) return;
      var dist = Math.abs((y * 12 + m) - (base.y * 12 + base.m));
      if (best === null || dist < best.dist) best = { y: y, dist: dist };
    });
    return best ? best.y : null;
  }

  /**
   * 日付を読む。Date・"2026/11/27"・"2026-11-27"・"2026年11月27日"・"8/24/2026"・"9月16日"・"9/16"。
   * 返り値：{ ymd, inferred（年を補った）, far（明記の年が基準から 6 か月より離れる） } か null（空）か { error }。
   */
  function parseDate(v, base) {
    if (v === null || v === undefined || v === '') return null;
    var y, m, d, inferred = false;
    if (v instanceof Date) {
      if (isNaN(v.getTime())) return { error: '日付が読めません' };
      y = v.getFullYear(); m = v.getMonth() + 1; d = v.getDate();
    } else {
      var s = text(v).normalize('NFKC').replace(/\s/g, '');
      if (!s) return null;
      var r;
      if ((r = /^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})日?$/.exec(s))) { y = +r[1]; m = +r[2]; d = +r[3]; }
      else if ((r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) { m = +r[1]; d = +r[2]; y = +r[3]; }
      else if ((r = /^(\d{1,2})[\/月](\d{1,2})日?$/.exec(s))) {
        m = +r[1]; d = +r[2];
        y = base ? nearestYear(m, d, base) : null;
        if (!y) return { error: '日付の年が決められません（' + s + '）' };
        inferred = true;
      } else return { error: '日付が読めません（' + s + '）' };
    }
    if (!validYmd(y, m, d)) return { error: '日付が正しくありません（' + text(v) + '）' };
    var far = !!(base && !inferred && Math.abs((y * 12 + m) - (base.y * 12 + base.m)) > 6);
    return { ymd: y + '-' + pad(m) + '-' + pad(d), inferred: inferred, far: far };
  }

  /** ファイル名・表題から「2026年10月分」を読む。無ければ null。 */
  function inferPeriod() {
    for (var i = 0; i < arguments.length; i++) {
      var r = /(\d{4})\s*年\s*(\d{1,2})\s*月/.exec(text(arguments[i]).normalize('NFKC'));
      if (r) return { y: +r[1], m: +r[2] };
    }
    return null;
  }

  /** 年のない「10月」だけが書かれているとき（シート名「NARUTO_10月進行用」など）。年は今日に近い年（前後 6 か月）にする。 */
  function inferMonth(now) {
    for (var i = 1; i < arguments.length; i++) {
      var r = /(?:^|[^\d])(\d{1,2})\s*月(?!\s*\d{1,2}\s*日)/.exec(text(arguments[i]).normalize('NFKC'));
      if (!r || +r[1] < 1 || +r[1] > 12) continue;
      var m = +r[1], y = now.getFullYear(), diff = m - (now.getMonth() + 1);
      if (diff > 6) y--; else if (diff < -6) y++;
      return { y: y, m: m };
    }
    return null;
  }

  // ───────────── 列の当て方 ─────────────

  /** 役割（固定）。紙に出す・計算に使う列。 */
  var ROLES = [
    { key: 'itemNo', label: '品目の番号', required: false },
    { key: 'itemName', label: '品目の名前', required: true },
    { key: 'artist', label: '作家名', required: true },
    { key: 'amount', label: '報酬', required: true },
    { key: 'due', label: '納期', required: true },
    { key: 'rough', label: 'ラフの期日', required: false },
    { key: 'closing', label: '締め日', required: false },
    { key: 'purpose', label: '使用用途', required: false },
    { key: 'note', label: '備考（社内）', required: false }
  ];

  /** cfg.columns.roles[key] = [見出しの別名…]、cfg.columns.spec = [{ label, aliases }]、cfg.columns.hidden = [別名…] */
  function aliasesOf(list) { return (list || []).map(norm).filter(Boolean); }

  /** 見出しの行を探す：上から 15 行のうち、作家名と報酬の見出しがそろう最初の行。 */
  function findHeaderRow(values, cfg) {
    var a = aliasesOf(cfg.columns.roles.artist), b = aliasesOf(cfg.columns.roles.amount);
    for (var r = 0; r < Math.min(values.length, 15); r++) {
      var cells = values[r].map(norm);
      if (cells.some(function (c) { return a.indexOf(c) >= 0; }) && cells.some(function (c) { return b.indexOf(c) >= 0; })) return r;
    }
    return -1;
  }

  /**
   * 見出しの行から列を当てる。
   * 返り値：{ roles: {key: index}, spec: [{label, index, header}], notes: [index…（見出しのない列）],
   *           missing: [役割の名前…（必須で見つからない）], missingSpec: [表示名…], unknown: [{index, header}] }
   */
  function mapColumns(header, cfg) {
    var cells = header.map(norm), used = {}, out = { roles: {}, spec: [], notes: [], missing: [], missingSpec: [], unknown: [] };
    function find(aliases) {
      var al = aliasesOf(aliases);
      for (var i = 0; i < cells.length; i++) if (!used[i] && cells[i] && al.indexOf(cells[i]) >= 0) return i;
      return -1;
    }
    ROLES.forEach(function (role) {
      var i = find(cfg.columns.roles[role.key]);
      if (i >= 0) { out.roles[role.key] = i; used[i] = true; }
      else if (role.required) out.missing.push(role.label + '（' + (cfg.columns.roles[role.key] || []).join('／') + '）');
    });
    (cfg.columns.spec || []).forEach(function (s) {
      var i = find(s.aliases && s.aliases.length ? s.aliases : [s.label]);
      if (i >= 0) { out.spec.push({ label: s.label, index: i, header: text(header[i]) }); used[i] = true; }
      else out.missingSpec.push(s.label);
    });
    var hidden = aliasesOf(cfg.columns.hidden);
    for (var i = 0; i < cells.length; i++) {
      if (used[i]) continue;
      if (!cells[i]) out.notes.push(i);
      else if (hidden.indexOf(cells[i]) < 0) out.unknown.push({ index: i, header: text(header[i]) });
    }
    return out;
  }

  // ───────────── 行を読む ─────────────

  /**
   * 進行表の値（2 次元の配列。1 枚のシート）から発注の行を読む。
   * ctx：{ period: {y,m}（年を補う基準）, payRule }
   * 返り値：{ headerRow, map, rows: [行…], footer: [合計の行の文字…], problems: [シート全体の止める理由…], notices: [知らせ…] }
   */
  function readSheet(values, cfg, ctx) {
    var res = { headerRow: -1, map: null, rows: [], footer: [], problems: [], notices: [] };
    var hr = findHeaderRow(values, cfg);
    if (hr < 0) { res.problems.push('見出しの行が見つかりません（「' + cfg.columns.roles.artist[0] + '」と「' + cfg.columns.roles.amount[0] + '」の列がある行）。シートを確かめてください'); return res; }
    res.headerRow = hr;
    var map = res.map = mapColumns(values[hr], cfg);
    if (map.missing.length) res.problems.push('必要な列が見つかりません：' + map.missing.join('、') + '。タイトル設定の「列の対応」を確かめてください');
    if (map.missingSpec.length) res.notices.push('仕様の列が見つかりません（紙に出ません）：' + map.missingSpec.join('、'));
    map.unknown.forEach(function (u) {
      var has = values.slice(hr + 1).some(function (row) { return text(row[u.index]); });
      if (has) res.notices.push('新しい列「' + u.header + '」があります。仕様欄に出すならタイトル設定に足してください（いまは紙に出しません）');
    });
    if (res.problems.length) return res;

    var R = map.roles, base = ctx.period;
    function cell(row, key) { return R[key] === undefined ? '' : row[R[key]]; }
    for (var r = hr + 1; r < values.length; r++) {
      var row = values[r];
      if (!row.some(function (c) { return text(c); })) continue;
      var artist = text(cell(row, 'artist')), itemNo = text(cell(row, 'itemNo')), itemName = text(cell(row, 'itemName'));
      if (!artist && !itemNo && !itemName) {   // 合計の行（「11/20振込」など）
        var t = row.map(text).filter(Boolean).join('　');
        if (t) res.footer.push(t);
        continue;
      }
      var line = {
        rowNumber: r + 1, itemNo: itemNo, itemName: itemName, artist: artist,
        amount: amount(cell(row, 'amount')), purpose: text(cell(row, 'purpose')), note: text(cell(row, 'note')),
        notes: map.notes.map(function (i) { return text(row[i]); }).filter(Boolean),
        spec: [], due: null, rough: null, closing: null, payDue: null,
        errors: [], warnings: [], excluded: null
      };
      map.spec.forEach(function (s) { var v = text(row[s.index]); if (v && v !== '-' && v !== '－') line.spec.push({ label: s.label, value: v }); });
      if (line.purpose) line.spec.push({ label: '使用用途', value: line.purpose });

      if (!artist) line.errors.push('作家名が空です');
      if (line.amount === null) line.errors.push('報酬（' + text(cell(row, 'amount')) + '）が読めません');
      else if (line.amount === 0) line.excluded = '報酬が 0 円（' + (line.note || line.notes.join('・') || '支払済みなど') + '）';

      [['due', '納期'], ['rough', 'ラフの期日'], ['closing', '締め日']].forEach(function (p) {
        var d = parseDate(cell(row, p[0]), base);
        if (!d) return;
        if (d.error) { line.errors.push(p[1] + '：' + d.error); return; }
        line[p[0]] = d.ymd;
        if (d.far) line.warnings.push(p[1] + '（' + d.ymd + '）が ' + base.y + '年' + base.m + '月から離れています。年の誤りではありませんか');
      });
      if (!line.excluded) {
        if (!line.due) line.errors.push('納期（' + (cfg.columns.roles.due || [])[0] + '）が空です');
        if (line.rough && line.due && line.rough > line.due) line.warnings.push('ラフの期日（' + line.rough + '）が納期（' + line.due + '）より後です');
        if (line.due) {
          line.payDue = payDue(line, ctx.payRule);
          if (line.closing && line.due > line.closing) line.warnings.push('納期（' + line.due + '）が締め日（' + line.closing + '）より後です');
          if (line.payDue && daysBetween(line.due, line.payDue) > 60) line.errors.push('支払期日（' + line.payDue + '）が納期（受領の日）から 60 日を超えます（取適法・フリーランス法）');
        }
      }
      res.rows.push(line);
    }
    // 同じ品目（番号・名前・作家が同じ）が 2 行あれば知らせる（訂正のときに当て方が並び順になる）
    var seen = {};
    res.rows.forEach(function (l) { var k = lineKeyBase(l); if (seen[k]) l.warnings.push('同じ品目（' + (l.itemNo || '番号なし') + '・' + l.itemName + '）が ' + seen[k] + ' 行目にもあります'); else seen[k] = l.rowNumber; });
    return res;
  }

  /** 支払期日：締め日（無ければ納期の月末）の payRule.monthOffset か月後の payDay 日（'end' は月末）。 */
  function payDue(line, rule) {
    rule = rule || { monthOffset: 1, payDay: 20 };
    var base = line.closing || line.due;
    if (!base) return null;
    var d = toDate(base);
    var y = d.getFullYear(), m = d.getMonth() + (rule.monthOffset || 0);
    var day = rule.payDay === 'end' ? new Date(y, m + 1, 0).getDate() : Number(rule.payDay);
    var last = new Date(y, m + 1, 0).getDate();
    return ymd(new Date(y, m, Math.min(day, last)));
  }

  // ───────────── 発注先に当てる・束ねる ─────────────

  /**
   * vendors：取引先シートの行 [{ key, name, kind: '個人'|'法人', aliases: [..], viaCompany: bool }]
   * 注記・備考に会社の別名があれば、その会社を発注先にする（作家は作家として紙に書く）。
   */
  function resolveVendor(line, vendors) {
    var noteText = norm([line.note].concat(line.notes).join(' '));
    var companies = vendors.filter(function (v) { return v.kind === '法人'; });
    for (var i = 0; i < companies.length; i++) {
      var names = [companies[i].name].concat(companies[i].aliases || []).map(norm).filter(function (s) { return s.length >= 2; });
      if (names.some(function (n) { return noteText.indexOf(n) >= 0; })) return { vendor: companies[i], via: true };
    }
    var a = norm(line.artist);
    var hit = vendors.filter(function (v) { return [v.name].concat(v.aliases || []).map(norm).indexOf(a) >= 0; });
    if (hit.length === 1) return { vendor: hit[0], via: false };
    if (hit.length > 1) return { error: '作家名「' + line.artist + '」に当たる取引先が ' + hit.length + ' 件あります' };
    return { error: '作家名「' + line.artist + '」が取引先にありません。取引先シートに登録してください（似た名前でも自動ではまとめません）' };
  }

  /** 発注先ごとに束ねる。返り値：[{ vendorKey, vendor, lines: [..], artists: [..] }]、errors: 当てられない行 */
  function groupByVendor(rows, vendors) {
    var groups = {}, order = [], unresolved = [];
    rows.forEach(function (l) {
      if (l.excluded) return;
      var r = resolveVendor(l, vendors);
      if (r.error) { unresolved.push({ line: l, error: r.error }); return; }
      l.viaCompany = r.via;
      // 作家本人への発注なら、作家名は取引先の名前にそろえる（「藤原 ひさし」と「藤原ひさし」を 1 人にする）
      if (!r.via) l.artist = r.vendor.name;
      var k = r.vendor.key;
      if (!groups[k]) { groups[k] = { vendorKey: k, vendor: r.vendor, lines: [], artists: [] }; order.push(k); }
      groups[k].lines.push(l);
      var known = groups[k].artists.map(norm);
      if (known.indexOf(norm(l.artist)) < 0) groups[k].artists.push(l.artist);
    });
    return { groups: order.map(function (k) { assignKeys(groups[k].lines); return groups[k]; }), unresolved: unresolved };
  }

  function lineKeyBase(l) { return [norm(l.itemNo), norm(l.itemName), norm(l.artist)].join('|'); }
  /** 行の当て方の鍵：番号＋名前＋作家。同じものが複数あれば並び順で #2, #3。 */
  function assignKeys(lines) {
    var count = {};
    lines.forEach(function (l) { var b = lineKeyBase(l); count[b] = (count[b] || 0) + 1; l.key = count[b] > 1 ? b + '#' + count[b] : b; });
    return lines;
  }

  // ───────────── 金額 ─────────────

  /** 小計（税抜）・消費税・合計・源泉（個人で源泉する取引先のとき）・差引の支払額。 */
  function totals(lines, opts) {
    opts = opts || {};
    var sub = 0;
    lines.forEach(function (l) { sub += l.amount || 0; });
    var rate = opts.taxRate === undefined ? 0.1 : opts.taxRate;
    var tax = Math.floor(sub * rate);
    var wh = 0;
    if (opts.withholding) wh = sub <= 1000000 ? Math.floor(sub * 0.1021) : Math.floor(102100 + (sub - 1000000) * 0.2042);
    return { subtotal: sub, tax: tax, total: sub + tax, withholding: wh, net: sub + tax - wh };
  }

  // ───────────── 訂正：前の版との差 ─────────────

  function yenText(n) { return '¥' + String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

  var FIELDS = [['itemName', '品目の名前'], ['amount', '報酬'], ['rough', 'ラフの期日'], ['due', '納期'], ['payDue', '支払期日']];

  /**
   * 前の版の明細と、いまの明細を比べる（鍵で当てる）。
   * 返り値：{ added: [line], removed: [line], changed: [{ key, title, field, label, before, after }], same, consent: [同意が要る理由…] }
   */
  function diffLines(oldLines, newLines) {
    var oldBy = {}, res = { added: [], removed: [], changed: [], same: true, consent: [] };
    oldLines.forEach(function (l) { oldBy[l.key] = l; });
    var seen = {};
    newLines.forEach(function (n) {
      var o = oldBy[n.key];
      if (!o) { res.added.push(n); return; }
      seen[n.key] = true;
      var title = (n.itemNo ? n.itemNo + ' ' : '') + n.itemName;
      FIELDS.forEach(function (f) {
        var b = o[f[0]] === undefined ? null : o[f[0]], a = n[f[0]] === undefined ? null : n[f[0]];
        if (String(b) !== String(a)) res.changed.push({ key: n.key, title: title, field: f[0], label: f[1], before: b, after: a });
      });
      var ob = {}, nb = {};
      (o.spec || []).forEach(function (s) { ob[s.label] = s.value; });
      (n.spec || []).forEach(function (s) { nb[s.label] = s.value; });
      Object.keys(ob).concat(Object.keys(nb)).filter(function (k, i, all) { return all.indexOf(k) === i; }).forEach(function (k) {
        if ((ob[k] || '') !== (nb[k] || '')) res.changed.push({ key: n.key, title: title, field: 'spec', label: '仕様・' + k, before: ob[k] || '', after: nb[k] || '' });
      });
    });
    oldLines.forEach(function (o) { if (!seen[o.key]) res.removed.push(o); });
    res.same = !res.added.length && !res.removed.length && !res.changed.length;

    // 取適法：減額・不当な給付内容の変更にあたりうる訂正は、受注者の同意を確かめる
    res.changed.forEach(function (c) {
      if (c.field === 'amount' && Number(c.after) < Number(c.before)) res.consent.push(c.title + '：報酬を下げる（' + yenText(c.before) + ' → ' + yenText(c.after) + '）');
      if (c.field === 'due' && c.after && c.before && c.after < c.before) res.consent.push(c.title + '：納期を早める（' + c.before + ' → ' + c.after + '）');
      if (c.field === 'payDue' && c.after && c.before && c.after > c.before) res.consent.push(c.title + '：支払期日を遅らせる（' + c.before + ' → ' + c.after + '）');
    });
    var amountChanged = {};
    res.changed.forEach(function (c) { if (c.field === 'amount') amountChanged[c.key] = true; });
    var specOnly = {};
    res.changed.forEach(function (c) { if (c.field === 'spec' && !amountChanged[c.key]) specOnly[c.title] = true; });
    Object.keys(specOnly).forEach(function (t) { res.consent.push(t + '：報酬を変えずに仕様を変える（作業が増えるなら報酬の見直しが要ります）'); });
    res.removed.forEach(function (o) { res.consent.push(((o.itemNo ? o.itemNo + ' ' : '') + o.itemName) + '：発注を取りやめる（着手済みの作業の費用は発注者の負担です）'); });
    return res;
  }

  /**
   * 進行表の鍵：タイトル＋月（「2026年10月分」）＋シート名。訂正のときに、前に出した発注をこれで探す。
   * ファイルでは探さない（アップロードするたびにファイルが変わる・直した進行表が別のファイルのことがある）。
   */
  function progressKey(code, period, sheetName) {
    return [code, period ? period.y + '-' + pad(period.m) : '', norm(sheetName)].join('|');
  }

  return {
    progressKey: progressKey,
    norm: norm, text: text, amount: amount, parseDate: parseDate, inferPeriod: inferPeriod, inferMonth: inferMonth, daysBetween: daysBetween,
    ROLES: ROLES, findHeaderRow: findHeaderRow, mapColumns: mapColumns, readSheet: readSheet, payDue: payDue,
    resolveVendor: resolveVendor, groupByVendor: groupByVendor, assignKeys: assignKeys, totals: totals, diffLines: diffLines
  };
})();

if (typeof module !== 'undefined') module.exports = Lib;
