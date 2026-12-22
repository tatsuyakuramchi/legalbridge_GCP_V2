/**
 * 取引先を LegalBridge から取り込む。
 *
 * 取引先の登録は LegalBridge でする。LegalBridge が毎朝書き出す一覧（設定 › 作成ツール（GAS）用の一覧）の「取引先」を、
 * このツールの台帳の「取引先」シートに写す（毎朝のトリガーと、設定の「いま取り込む」）。発注書を作るときはこれまでどおり
 * 「取引先」シートを読むので、発注書の作り方・画面は変わらない。
 *
 * どの列をだれが持つか：
 *   LegalBridge が持つ（取り込みで上書き）… 名称・区分・住所・担当者・メール・インボイス登録番号・源泉徴収・LegalBridge取引先ID
 *   このツールが持つ（取り込みは触らない）… 取引先コード（発注の鍵。一度決めたら変えない）・屋号・振込先・メモ
 *   両方（足すだけ）… 別名（LegalBridge の別名を足す。手で足した別名は消さない）
 * LegalBridge の値が空のときは、シートの値を消さない。一覧から消えた取引先の行も消さない（過去の発注が参照するため）。
 */
var VENDOR_SYNC = { TRIGGER: 'dailyVendorSync', HOUR: 7, LAST: 'vendorSyncLast' };

/**
 * 突き合わせ（シートを触らない）。rows：readObjects_ の形、parties：一覧の「取引先」の行。
 * 返り値：{ updates: [{ row, name, set: {見出し: 値} }], appends: [{見出し: 値}], report }
 * 当て方：LegalBridge取引先ID → （ID の無い行で）取引先コード → インボイス登録番号 → 名称。2 行以上に当たるときは当てない。
 */
function mergeVendors_(rows, parties) {
  var ID = 'LegalBridge取引先ID', CODE = '取引先コード', NAME = '名称（紙に書く名前）', KIND = '区分（個人／法人）',
      ALIAS = '別名（進行表での書き方。読点区切り）', INV = 'インボイス登録番号', WH = '源泉徴収（する／しない）';
  var str = function (v) { return v === null || v === undefined ? '' : String(v).trim(); };
  var norm = function (v) { return str(v).normalize('NFKC').replace(/\s+/g, '').toLowerCase(); };
  var split = function (v) { return str(v).split(/[、,]/).map(function (s) { return s.trim(); }).filter(Boolean); };
  var used = {}, codes = {}, updates = [], appends = [];
  var report = { total: parties.length, added: [], updated: [], unchanged: 0, notInList: [], withholdingChanged: [] };
  rows.forEach(function (r) { if (str(r[CODE])) codes[str(r[CODE])] = true; });

  parties.forEach(function (p) {
    var id = str(p['取引先ID']), code = str(p['取引先コード']), name = str(p['名称']);
    if (!id || !name) return;
    var one = function (f) { var hit = rows.filter(function (r) { return !used[r._row] && f(r); }); return hit.length === 1 ? hit[0] : null; };
    var row = rows.filter(function (r) { return !used[r._row] && str(r[ID]) === id; })[0]
      || (code && one(function (r) { return !str(r[ID]) && str(r[CODE]) === code; }))
      || (norm(p['インボイス登録番号']) && one(function (r) { return !str(r[ID]) && norm(r[INV]) === norm(p['インボイス登録番号']); }))
      || one(function (r) { return !str(r[ID]) && norm(r[NAME]) === norm(name); });
    var kind = /個人/.test(str(p['区分'])) ? '個人' : '法人';
    var want = {}; want[NAME] = name; want[KIND] = kind; want['住所'] = str(p['住所']); want['担当者'] = str(p['担当者']);
    want['メール'] = str(p['メール']); want[INV] = str(p['インボイス登録番号']); want[ID] = id;
    if (str(p['源泉徴収'])) want[WH] = /^する/.test(str(p['源泉徴収'])) ? 'する' : 'しない';   // 一覧に列が無い（古い書き出し）ときは触らない

    if (!row) {
      var key = code && !codes[code] ? code : 'LB' + id;
      codes[key] = true;
      var fresh = {}; fresh[CODE] = key; fresh[ALIAS] = split(p['別名']).join('、');
      Object.keys(want).forEach(function (k) { fresh[k] = want[k]; });
      appends.push(fresh); report.added.push(name);
      return;
    }
    used[row._row] = true;
    var set = {};
    Object.keys(want).forEach(function (k) { if (want[k] !== '' && str(row[k]) !== want[k]) set[k] = want[k]; });
    var have = split(row[ALIAS]), more = split(p['別名']).filter(function (a) { return have.map(norm).indexOf(norm(a)) < 0; });
    if (more.length) set[ALIAS] = have.concat(more).join('、');
    if (set[WH] !== undefined && str(row[WH])) report.withholdingChanged.push(name + '（' + str(row[WH]) + ' → ' + set[WH] + '）');
    if (Object.keys(set).length) { updates.push({ row: row._row, name: name, set: set }); report.updated.push(name); }
    else report.unchanged++;
  });
  rows.forEach(function (r) { if (str(r[ID]) && !used[r._row]) report.notInList.push(str(r[NAME])); });
  return { updates: updates, appends: appends, report: report };
}

/** 取り込む（シートに書く）。返り値：report に at（日時）と note（一覧が古いときの注意）を足したもの。 */
function syncVendors_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    CacheService.getScriptCache().remove('lbdir:' + LB_DIRECTORY.parties);   // 取り込みは、いまの一覧を読む
    CacheService.getScriptCache().remove('lbdir:' + LB_DIRECTORY.info);
    var parties = lbParties_();
    var sh = sheet_(CONFIG.SHEETS.vendors, CONFIG.VENDORS_HEADER);
    var m = mergeVendors_(readObjects_(sh), parties);
    var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    m.updates.forEach(function (u) {
      Object.keys(u.set).forEach(function (k) { var c = head.indexOf(k); if (c >= 0) sh.getRange(u.row, c + 1).setValue(u.set[k]); });
    });
    appendObjects_(sh, m.appends);
    var r = m.report;
    r.at = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm');
    try { r.note = lbDirectoryStaleNote_(36); } catch (e) { r.note = ''; }
    PropertiesService.getScriptProperties().setProperty(VENDOR_SYNC.LAST, JSON.stringify(
      { at: r.at, total: r.total, added: r.added.length, updated: r.updated.length, unchanged: r.unchanged, notInList: r.notInList.length, note: r.note, error: '' }));
    return r;
  } finally { lock.releaseLock(); }
}

/** 毎朝のトリガーが呼ぶ。失敗は「最後の取り込み」に残す（設定の画面に出る）。 */
function dailyVendorSync() {
  try { syncVendors_(); }
  catch (e) {
    PropertiesService.getScriptProperties().setProperty(VENDOR_SYNC.LAST, JSON.stringify(
      { at: Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm'), error: String(e.message || e) }));
    throw e;
  }
}

function vendorSyncStatus_() {
  var last = null;
  try { last = JSON.parse(PropertiesService.getScriptProperties().getProperty(VENDOR_SYNC.LAST) || 'null'); } catch (e) { last = null; }
  var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === VENDOR_SYNC.TRIGGER; });
  return { daily: on, hour: VENDOR_SYNC.HOUR, last: last, directoryId: PropertiesService.getScriptProperties().getProperty('LB_DIRECTORY_ID') || '' };
}

function apiSyncVendors() { return run_(true, function () { var r = syncVendors_(); r.status = vendorSyncStatus_(); return r; }); }

/** 毎朝の取り込みを入れる／止める（トリガーはデプロイした人の権限で動く）。 */
function apiSetVendorDaily(on) {
  return run_(true, function () {
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === VENDOR_SYNC.TRIGGER) ScriptApp.deleteTrigger(t); });
    if (on) {
      if (!PropertiesService.getScriptProperties().getProperty('LB_DIRECTORY_ID')) throw new Error('先に「LegalBridge の一覧のスプレッドシート」を入れて保存してください');
      ScriptApp.newTrigger(VENDOR_SYNC.TRIGGER).timeBased().everyDays(1).atHour(VENDOR_SYNC.HOUR).inTimezone('Asia/Tokyo').create();
    }
    return vendorSyncStatus_();
  });
}
