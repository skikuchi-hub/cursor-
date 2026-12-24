/**
 * クレーンログ（旧クレーン日報）アプリ（GitHub Pages 版）の保存先 API。
 * スプレッドシート「クレーンゲーム日報」にバインドして使う。
 *
 * デプロイ：デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *   次のユーザーとして実行：自分 ／ アクセスできるユーザー：全員
 *   表示されたURLを GitHub Pages 側の config.js の api に入れる。
 *
 * 仕組み：
 *   - 認証はスプレッドシートの「スタッフ」タブの PIN（名前 / PIN / 権限 / 有効）。
 *   - アプリの記録は隠しタブ「_app_db」に JSON で保存（アプリが読み書きする正）。
 *   - 保存と同時に「巡回ログ」「部屋別ログ」「景品マスタ」「経費台帳」の各タブへ行を書き込む（旧「転記」の自動化）。
 *     各タブの最終列「アプリID」で行とアプリの記録を対応づけ、アプリで削除すると行も消える。
 *   - 景品マスタ・過去他社データは毎回タブから読んでアプリに返す（別途の同期は不要）。
   - 巡回報告に添付した写真は Drive「クレーンログ写真」に保存し、「写真」タブに 1 行追加（毎日の自動チェックが H 列以降を埋める）。
 */

var DB_SHEET = "_app_db";
var STAFF_SHEET = "スタッフ";
var ID_HEADER = "アプリID";
var COLS = ["weekly", "prizes", "expenses", "settings", "sourcing", "stock", "collect"];   // sourcing＝仕入れ候補の判断（見送り／保留／発注）、stock＝在庫整理（棚卸で数えた数）、collect＝集金（店舗ごとの売上確定）
var TZ = "Asia/Tokyo";
var MY_STORES = ["博多東平尾1丁目店", "博多竹下2丁目店", "福岡平尾山荘通り店", "福大工学部前店", "福岡下山門通り店", "筑紫野通比恵町店", "博多区南五丁目店", "福岡港店"];   // 2026-12-17：ファミマ 3 店を追加
/* 店名の別名（過去他社データの表記 → 店舗マスタ・アプリの表記）。2026-12-24（依頼㉙）：12/17 追加の 3 店のうち 2 店は 過去他社データ の店名が少し違い、引継ぎ前の実績が拾えていなかった */
var STORE_ALIASES = { "筑紫通比恵町店": "筑紫野通比恵町店", "博多南五丁目店": "博多区南五丁目店" };
function canonStore_(name) { var n = clean(name); return STORE_ALIASES[n] || n; }

/* ===================== 入口 ===================== */
var CODE_BUILD = "2026-12-24d";   // 動いているコードの版。ウェブアプリの URL を開くと JSON で出る
function doGet(e) {
  var p = PropertiesService.getScriptProperties().getProperties();
  var viaLoader = (typeof LOADER_BUILD !== "undefined");   // Loader.gs 経由で動いているか（本物のコードは GitHub から読み込み）
  return out({ ok: true, service: "crane-nippo-api", version: 2, build: CODE_BUILD,
               loader: viaLoader ? LOADER_BUILD : "", codeSource: viaLoader ? (p.codeSource || "") : "pasted", codeFetchedAt: viaLoader ? (p.codeFetchedAt || "") : "",
               codeError: viaLoader ? (p.codeError || "") : "",
               photoTrigger: p.photoTrigger || "", photoChecksAt: p.photoChecksAt ? Utilities.formatDate(new Date(num(p.photoChecksAt)), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX") : "",   // 10 分トリガーが入っているか・最後に動いた時刻（クラウド側から確認する用。2026-11-19）
               deployedAt: viaLoader ? "" : (p.deployedAt || ""), deployedVersion: viaLoader ? "" : (p.deployedVersion || ""), selfUpdateLast: viaLoader ? "" : (p.selfUpdateLast || ""), time: nowIso() });
}

function doPost(e) {
  var t0 = Date.now(), req = {};
  try { req = JSON.parse((e && e.postData && e.postData.contents) || "{}"); }
  catch (err) { return out({ ok: false, error: "bad_request", message: "JSONが読めません" }); }
  try {
    var me = auth(req.pin);
    if (!me) {
      if (me === false) return out({ ok: false, error: "unauthorized", message: "PIN の間違いが続いたため、15 分ほど待ってから入り直してください" });
      return out({ ok: false, error: "unauthorized", message: "PINが違います" });
    }
    switch (String(req.action || "")) {
      case "bootstrap": {
        // 2026-12-17（菊地さん「アプリが重い」）：アプリは 1 分ごとに bootstrap を送る。前回渡した版（ver）と同じなら、記録を読まずに「変更なし」だけ返す（サーバーも端末も軽くなる）
        var ver = bootVersion_();
        if (req.ver && String(req.ver) === ver && !me.viaPin) return out({ ok: true, unchanged: true, ver: ver, time: nowIso(), took: Date.now() - t0 });
        var b = bootstrap(me); b.ver = ver; if (me.viaPin) b.token = issueToken_(me.name);   // PIN で入ったときだけ端末トークンを発行。以後アプリは PIN ではなくトークンを送る（2026-12-06）
        return out(Object.assign({ ok: true }, b, { took: Date.now() - t0 })); }   // took＝サーバー内でかかった時間（ms）。アプリの window.__dbg.NET で見える
      case "signout": revokeToken_(req.pin); return out({ ok: true });
      case "add":    return out(bumped_(withLock(function () { return addDoc(me, req.col, req.rec); })));
      case "patch":  return out(bumped_(withLock(function () { return patchDoc(me, req.col, req.id, req.obj); })));
      case "remove": return out(bumped_(withLock(function () { return removeDoc(me, req.col, req.id); })));
      case "put":    return out(bumped_(withLock(function () { return putDoc(me, req.col, req.id, req.obj); })));
      case "photo":  return out(bumped_(withLock(function () { return addPhoto(me, req.id, req.data, req.mime, req.kind); })));
      case "update": return out(bumped_(withLock(function () { return updateDoc(me, req.col, req.id, req.obj); })));
      case "cleanupPreview": requireAdmin_(me); return out(Object.assign({ ok: true }, cleanupMaster(me, true)));
      case "applyCleanup":   requireAdmin_(me); return out(withLock(function () { return Object.assign({ ok: true }, cleanupMaster(me, false)); }));
      case "sourcing":       requireSourcing(me); return out(Object.assign({ ok: true }, readSourcing(!!req.force)));
      case "sourcingSet":    requireSourcing(me); return out(withLock(function () { return sourcingSet(me, req.key, req.decision, req.cases, req.machine, req.note); }));
      case "sourcingFix":    requireSourcing(me); return out(withLock(function () { return sourcingFix(me, req.key, req.fields); }));
      case "sourcingSubmit": requireSourcing(me); return out(withLock(function () { return sourcingSubmit(me, req.keys); }));
      case "sourcingReorder": requireSourcing(me); return out(withLock(function () { return sourcingReorder(me, req.key, req.cases, req.machine, req.note); }));   // おかわり発注（依頼⑫）
      case "sourcingBoot":   requireSourcing(me); return out(Object.assign({ ok: true }, sourcingBoot(me, !!req.force), { took: Date.now() - t0 }));   // 仕入れ専用アプリ（shiire/）の起動・同期（依頼⑯）
      default: return out({ ok: false, error: "unknown_action", message: "不明な操作: " + req.action });
    }
  } catch (err) {
    return out({ ok: false, error: "server_error", message: String((err && err.message) || err) });
  }
}

/* データ版（2026-12-17）：記録・設定・写真が変わるたびに進める。アプリは bootstrap に前回の版を添えて送り、同じなら「変更なし」の短い応答で済ませる */
var DB_VER_KEY = "dbVersion";
function bumpDbVersion_() { try { PropertiesService.getScriptProperties().setProperty(DB_VER_KEY, nowIso() + "/" + Math.random().toString(36).slice(2, 8)); } catch (e) {} }
function dbVersion_() { try { return PropertiesService.getScriptProperties().getProperty(DB_VER_KEY) || ""; } catch (e) { return ""; } }
function bumped_(result) { bumpDbVersion_(); return result; }
function hash_(str) { var h = 5381; for (var i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0; return h.toString(36); }
/* 起動データの版 ＝ 記録の版 ＋ 景品マスタ・引継ぎ前実績・写真チェック・スタッフ一覧の指紋（キャッシュ中の値から計算するので、各キャッシュの期限内に変わる） */
function bootVersion_() {
  var sm = cachedJson("sheet_master", 120, readPrizeMaster), st = cachedJson("stores", 300, readPastStores), pc = cachedJson("photo_checks", 300, readPhotoChecks);
  var fp = hash_(JSON.stringify([staffNames(), (sm && sm.rows) || [], st || {}, pc || {}]));
  return dbVersion_() + "|" + fp;
}
/* カウンターの差（アプリの ctrDiff と同じ。2026-12-19）：7 桁の機械式カウンターの一周（9,999,9xx → 0）と、新店の最初の登録で仮に入れた 0 を考慮 */
var CTR_WRAP = 10000000;
function ctrDiff_(cur, prev) {
  if (cur === "" || cur === undefined || cur === null || prev === "" || prev === undefined || prev === null) return "";
  cur = num(cur); prev = num(prev);
  if (prev === 0 && cur >= 100000) return "";
  var d = cur - prev;
  if (d < 0 && prev >= CTR_WRAP * 0.9 && cur < CTR_WRAP * 0.1) d += CTR_WRAP;
  return Math.round(d * 100) / 100;
}
function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function withLock(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function ss() { return SpreadsheetApp.getActive(); }
function nowIso() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function num(v) { var x = parseFloat(v); return isFinite(x) ? x : 0; }
function clean(s) { return String(s == null ? "" : s).replace(/[\t\r\n]+/g, " ").trim(); }

/* ===================== スタッフ・PIN ===================== */
function ensureStaffSheet() {
  var sh = ss().getSheetByName(STAFF_SHEET);
  if (sh) return sh;
  sh = ss().insertSheet(STAFF_SHEET);
  sh.getRange(1, 1, 1, 5).setValues([["名前", "PIN", "権限", "有効", "メモ"]]).setFontWeight("bold");
  sh.getRange(2, 1, 2, 5).setValues([
    ["菊地翔平", randomPin(), "管理者", true, "初期PIN。好きな番号に変えてOK"],
    ["石原里基", randomPin(), "スタッフ", true, "初期PIN。好きな番号に変えてOK"]
  ]);
  sh.getRange("B:B").setNumberFormat("@");
  sh.getRange(2, 4, 50, 1).insertCheckboxes();
  sh.getRange(1, 7).setValue("アプリに入るためのPIN。PINは他の人と重複しないように。「有効」を外すとその人は入れなくなる。権限が「管理者」の人だけ担当を切り替えて記録できる。");
  sh.setColumnWidth(5, 260);
  return sh;
}
function randomPin() {
  var s = "";
  for (var i = 0; i < 6; i++) s += Math.floor(Math.random() * 10);
  return s;
}
var STAFF_ROWS_ = null;   // 1 回の実行の中では 1 度だけ読む（auth と bootstrap の staffNames で 2 回読んでいた。2026-11-19）
function staffRows() {
  if (STAFF_ROWS_) return STAFF_ROWS_;
  var sh = ensureStaffSheet();
  var last = sh.getLastRow();
  if (last < 2) return [];
  var ncol = Math.max(5, sh.getLastColumn());
  var hdr = sh.getRange(1, 1, 1, ncol).getValues()[0].map(function (h) { return clean(h); });
  var sc = hdr.indexOf("仕入れ");                                    // 「仕入れ」列（チェック）。管理者は常に可
  var v = sh.getRange(2, 1, last - 1, ncol).getValues();
  var rows = [];
  var yes = function (x) { return x === true || String(x).toUpperCase() === "TRUE" || x === 1; };
  v.forEach(function (r) {
    var name = clean(r[0]); if (!name) return;
    var pin = clean(r[1]);
    var role = clean(r[2]) === "管理者" ? "admin" : "staff";
    rows.push({ name: name, pin: pin, role: role, active: yes(r[3]), sourcing: role === "admin" || (sc >= 0 && yes(r[sc])) });
  });
  STAFF_ROWS_ = rows;
  return rows;
}
/* スタッフタブに「仕入れ」列（F）を足す。管理者と石原さんに初期チェック。再実行しても安全 */
function ensureSourcingColumn() {
  var sh = ensureStaffSheet();
  var ncol = Math.max(5, sh.getLastColumn());
  var hdr = sh.getRange(1, 1, 1, ncol).getValues()[0].map(function (h) { return clean(h); });
  if (hdr.indexOf("仕入れ") >= 0) return "already";
  var c = 6;
  if (clean(sh.getRange(1, c).getValue())) sh.insertColumnBefore(c);
  sh.getRange(1, c).setValue("仕入れ").setFontWeight("bold");
  sh.getRange(2, c, 50, 1).insertCheckboxes();
  var last = sh.getLastRow();
  if (last >= 2) {
    var v = sh.getRange(2, 1, last - 1, 3).getValues();
    v.forEach(function (r, i) { if (clean(r[2]) === "管理者" || clean(r[0]) === "石原里基") sh.getRange(i + 2, c).setValue(true); });
  }
  var note = clean(sh.getRange(1, 8).getValue());
  sh.getRange(1, 8).setValue((note ? note + " " : "") + "「仕入れ」にチェックのある人だけ、アプリの仕入れタブ（EXAmuse の発注）を使える。管理者は常に可。");
  return "added";
}
/* 認証（2026-12-06 セキュリティ見直し）
   - 端末トークン（英数 32 文字）：PIN でログインしたときに発行し、アプリは以後これを送る。有効 90 日。スタッフタブの「有効」を外すとトークンも使えなくなる。
   - PIN：ログイン（bootstrap）のときだけ。間違いが 15 分に 10 回続くと、その後 15 分はどの PIN も受け付けない（総当たり対策。ウェブアプリは匿名で叩けるため）。
     間違えるたびに 1 秒待たせる。戻り値 false＝ロック中（doPost が文言を変える）。 */
var TOKEN_LEN = 32, TOKEN_DAYS = 90, LOCK_MAX = 10, LOCK_SEC = 900;
function auth(cred) {
  cred = clean(cred);
  if (!cred) return null;
  if (cred.length === TOKEN_LEN && /^[A-Za-z0-9]+$/.test(cred)) return tokenUser_(cred);   // トークン（PIN がこの形になることはまず無い）
  var cache = CacheService.getScriptCache();
  var fails = num(cache.get("pinfail"));
  if (fails >= LOCK_MAX) return false;
  var hit = staffRows().filter(function (r) { return r.active && r.pin && r.pin === cred; })[0];
  if (!hit) { Utilities.sleep(1000); cache.put("pinfail", String(fails + 1), LOCK_SEC); return null; }
  return { name: hit.name, role: hit.role, sourcing: !!hit.sourcing, viaPin: true };
}
function tokenUser_(tok) {
  var pr = PropertiesService.getScriptProperties(), raw = pr.getProperty("tok_" + tok);
  if (!raw) return null;
  var t; try { t = JSON.parse(raw); } catch (e) { return null; }
  if (!t || !t.name || num(t.exp) < Date.now()) { pr.deleteProperty("tok_" + tok); return null; }
  var hit = staffRows().filter(function (r) { return r.active && r.name === t.name; })[0];   // 「有効」を外した人のトークンは使えない。権限は今のスタッフタブの値
  return hit ? { name: hit.name, role: hit.role, sourcing: !!hit.sourcing } : null;
}
function issueToken_(name) {
  var chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789", tok = "";
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, name + "|" + Date.now() + "|" + Math.random() + "|" + Utilities.getUuid());
  for (var i = 0; i < TOKEN_LEN; i++) tok += chars.charAt(((bytes[i % bytes.length] + 256) * 31 + Math.floor(Math.random() * 1e6)) % chars.length);
  var pr = PropertiesService.getScriptProperties();
  pr.setProperty("tok_" + tok, JSON.stringify({ name: name, exp: Date.now() + TOKEN_DAYS * 86400000, at: nowIso() }));
  try {   // 期限切れのトークンを掃除（プロパティを増やし続けない）
    var all = pr.getProperties(), now = Date.now();
    Object.keys(all).forEach(function (k) { if (k.indexOf("tok_") !== 0) return; var v; try { v = JSON.parse(all[k]); } catch (e) { v = null; } if (!v || num(v.exp) < now) pr.deleteProperty(k); });
  } catch (e) {}
  return tok;
}
function revokeToken_(tok) { tok = clean(tok); if (tok.length === TOKEN_LEN) { try { PropertiesService.getScriptProperties().deleteProperty("tok_" + tok); } catch (e) {} } }
/* 管理者がエディタから実行：全員のトークンを無効にする（全端末でログインし直し） */
function revokeAllTokens() {
  var pr = PropertiesService.getScriptProperties(), all = pr.getProperties(), n = 0;
  Object.keys(all).forEach(function (k) { if (k.indexOf("tok_") === 0) { pr.deleteProperty(k); n++; } });
  return n + " 件のトークンを無効にしました";
}
/* スタッフ（管理者以外）が書いてよい settings の id：自分の「確認済み」「目標」と、全員で足していく pcFeedback／issueFixed、景品の表示設定 prizeOpt。
   visitPay（給与単価）・bizGoal（利益目標）・decisions（けさの判断）・team などは管理者だけ（2026-12-06） */
function settingsAllowed_(me, id) {
  if (!me || me.role === "admin") return true;
  id = String(id || "");
  return id === "issueDone-" + me.name || id === "goal-" + me.name || id === "pcFeedback" || id === "issueFixed" || id === "prizeOpt";
}
var STAFF_HIDDEN_SETTINGS = ["bizGoal", "decisions", "team"];   // 管理者だけが使う設定。スタッフの起動データには入れない
function staffNames() {
  return staffRows().filter(function (r) { return r.active; }).map(function (r) { return r.name; });
}

/* ===================== _app_db（アプリの記録） ===================== */
function dbSheet() {
  var sh = ss().getSheetByName(DB_SHEET);
  if (!sh) {
    sh = ss().insertSheet(DB_SHEET);
    sh.getRange(1, 1, 1, 6).setValues([["col", "id", "createdAt", "updatedAt", "by", "json"]]);
    sh.hideSheet();
  }
  return sh;
}
function readAllDocs() {
  var sh = dbSheet();
  var last = sh.getLastRow();
  var docs = {}; COLS.forEach(function (c) { docs[c] = []; });
  if (last < 2) return docs;
  var v = sh.getRange(2, 1, last - 1, 6).getValues();
  v.forEach(function (r) {
    var col = String(r[0]); if (!docs[col]) return;
    var rec; try { rec = JSON.parse(r[5]); } catch (e) { return; }
    rec.id = String(r[1]);
    docs[col].push(rec);
  });
  return docs;
}
function findDbRow(col, id) {
  var sh = dbSheet();
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var v = sh.getRange(2, 1, last - 1, 2).getValues();
  for (var i = 0; i < v.length; i++) if (String(v[i][0]) === col && String(v[i][1]) === String(id)) return i + 2;
  return 0;
}
/* 端末が付けた cid を持つ記録を _app_db から探す（json に '"cid":"…"' を含む行だけ読む） */
function findDocByCid(col, cid) {
  cid = String(cid || ""); if (!cid || !/^[a-z0-9]{6,40}$/i.test(cid)) return null;
  var sh = dbSheet(); var last = sh.getLastRow(); if (last < 2) return null;
  var v = sh.getRange(2, 1, last - 1, 6).getValues(); var key = '"cid":"' + cid + '"';
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][0]) !== col || String(v[i][5]).indexOf(key) < 0) continue;
    var rec; try { rec = JSON.parse(v[i][5]); } catch (e) { continue; }
    if (rec && rec.cid === cid) { rec.id = String(v[i][1]); return rec; }
  }
  return null;
}
function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function stripId(rec) { var o = {}; for (var k in rec) if (k !== "id") o[k] = rec[k]; return o; }

function addDoc(me, col, rec) {
  if (COLS.indexOf(col) < 0) throw new Error("不明な保存先: " + col);
  rec = rec || {};
  if (col === "settings" && !settingsAllowed_(me, rec.id)) throw new Error("この設定は管理者だけが変えられます");
  // 同じ cid（端末が付けた id）の記録が既にあれば、それを返す（電波が弱くて応答だけ落ちたあとの送り直しで二重に保存しない。2026-11-13）
  if (rec.cid) { var dup = findDocByCid(col, rec.cid); if (dup) return { ok: true, rec: dup, dup: true }; }
  var now = nowIso();
  rec.id = newId();
  rec.createdAt = rec.createdAt || now;
  rec.by = me.name;
  if (col !== "settings") {
    if (me.role !== "admin" || !rec.staff) rec.staff = me.name;   // 担当は PIN の本人（管理者だけ別の担当で記録できる）
    rec.sentAt = now;                                              // スプレッドシートへ即時に書くので「転記済み」
  }
  if (col === "prizes") normalizePrizeTax_(rec);            // 単価は税抜で持つ（税込で入力された分は換算。2026-11-13）
  var docs = readAllDocs();
  if (col === "weekly") applySalesDelta(rec, docs.weekly);   // 売上は月の累計入力 → 前回との差分を記録
  if (col === "weekly") rewriteAutoBox_(rec, boxSetOfFn_(docs, readPrizeMaster().rows));   // BOX のメモは枠数（個数）の表記に（古い版のアプリから来ても揃える。依頼㉗）
  materialize(col, rec, docs);
  dbSheet().appendRow([col, rec.id, rec.createdAt, now, me.name, JSON.stringify(stripId(rec))]);
  if (col === "stock" || col === "weekly" || col === "prizes") { try { rebuildStock(); } catch (e) { Logger.log("rebuildStock: " + e); } }
  if (col === "prizes") dropCache("sheet_master");
  if (col === "prizes" || col === "weekly") markMetricsDirty_();
  return { ok: true, rec: rec };
}

/* ===================== 売上：今回分と累計 =====================
   記録は sAB/sCD/sBox/sales/plays に「今回分」、cum に「累計」、prevId に前回の記録 ID を持つ。
   ・salesMode:"count"（2026-11-30 依頼⑲。アプリの既定）：スタッフが「今日数えたお金」を入れた記録。inSales に入力そのもの。
     今回分 ＝ 入力そのもの、累計 ＝ 前回の累計 ＋ 今回分。前の記録が直されて前回の累計が変わっても今回分は変わらない（累計だけ付け替える）。
   ・それ以外（salesMode:"cum"、または 11/30 より前の記録）：機械に出ている累計を入れた記録。今回分 ＝ 累計 − 前回の累計。
     古い記録（cum なし）は入力値を累計とみなす。累計が前回より小さいときはリセット扱いで入力値をそのまま今回分にする。
   前回＝同じ店・同じ機械で、作成時刻がこの記録より前の直近の記録（月をまたいでよい） */
var PLAY_PRICE = 100;
function cumOf(r) { var c = r && r.cum; return c ? { sAB: num(c.sAB), sCD: num(c.sCD), sBox: num(c.sBox) } : { sAB: num(r && r.sAB), sCD: num(r && r.sCD), sBox: num(r && r.sBox) }; }
function applySalesDelta(rec, allWeekly) {
  var cum = cumOf(rec);
  // 前回＝同じ店舗・同じ機械の直近の記録（月をまたいでもよい。2026-10-23：月初の記録が累計をまるごと今回分にしてしまう二重計上を防ぐ）
  var prev = (allWeekly || []).filter(function (o) {
    return o.id !== rec.id && o.store === rec.store && o.machine === rec.machine && String(o.createdAt || "") < String(rec.createdAt || "");
  }).sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); })[0];
  var pc = prev ? cumOf(prev) : { sAB: 0, sCD: 0, sBox: 0 };
  // 「売上は見ていない（補充だけ）」の記録：今回分 0、累計は前回のまま（アプリの salesDelta と同じ）。
  // 2026-11-13：以前はここで通常の差分計算をしていたので、修正・削除で前回が変わって再計算されると、持ち越した累計から売上が生まれてしまった（依頼⑩）
  if (rec.noSales) {
    rec.sAB = 0; rec.sCD = 0; rec.sBox = 0; rec.sales = 0; rec.plays = 0;
    rec.cum = { sAB: pc.sAB, sCD: pc.sCD, sBox: pc.sBox }; rec.prevId = prev ? prev.id : "";
    return rec;
  }
  // 「今日数えたお金（今回分）」で入れた記録（salesMode:"count"。2026-11-30 依頼⑲）：今回分＝入力そのもの、累計＝前回の累計＋今回分。空欄は 0（見ていない＝累計は前回のまま）
  if (rec.salesMode === "count") {
    var inS = rec.inSales || { sAB: rec.sAB, sCD: rec.sCD, sBox: rec.sBox };
    function c(f) { var v = inS[f]; v = (v === "" || v === null || v === undefined) ? 0 : num(v); if (v < 0) throw new Error("今日数えた売上がマイナス（" + f + " " + v + "）です。保存しませんでした"); return v; }
    rec.sAB = c("sAB"); rec.sCD = c("sCD"); rec.sBox = c("sBox");
    if (rec.mtype === "box") { rec.sAB = 0; rec.sCD = 0; } else { rec.sBox = 0; }
    rec.inSales = { sAB: inS.sAB === undefined ? "" : inS.sAB, sCD: inS.sCD === undefined ? "" : inS.sCD, sBox: inS.sBox === undefined ? "" : inS.sBox };
    rec.sales = rec.mtype === "box" ? rec.sBox : rec.sAB + rec.sCD;
    if (rec.sales > 1000000) throw new Error("今回分の売上が " + Math.round(rec.sales).toLocaleString("ja-JP") + " 円になります。入力ミス（桁違い）の可能性が高いので保存しませんでした。金額を確認してください");
    rec.plays = Math.round(rec.sales / PLAY_PRICE);
    rec.cum = { sAB: pc.sAB + rec.sAB, sCD: pc.sCD + rec.sCD, sBox: pc.sBox + rec.sBox }; rec.prevId = prev ? prev.id : "";
    return rec;
  }
  // 「集金してからの箱の合計」で入れた記録（salesMode:"since"。2026-12-01）：今回分 ＝ 入力 − 集金のあとに記録した同じ店・機械の今回分の合計（集金日 sinceDate より後の訪問日の記録）。
  // 入力のほうが少なければ「集金のあと（箱が空になった）」とみなし入力をそのまま今回分に。空欄は 0（見ていない）。累計 ＝ 前回の累計 ＋ 今回分
  if (rec.salesMode === "since") {
    var inQ = rec.inSince || {}, d0 = String(rec.sinceDate || "").slice(0, 10);
    var earlier = (allWeekly || []).filter(function (o) {
      return o.id !== rec.id && o.store === rec.store && o.machine === rec.machine && String(o.createdAt || "") < String(rec.createdAt || "") && (!d0 || String(o.week || "") > d0);
    });
    function q(f) {
      var v = inQ[f]; if (v === "" || v === null || v === undefined) return 0; v = num(v);
      if (v < 0) throw new Error("箱の合計がマイナス（" + f + " " + v + "）です。保存しませんでした");
      var base = earlier.reduce(function (a, o) { return a + num(o[f]); }, 0);
      return v < base ? v : v - base;
    }
    rec.sAB = q("sAB"); rec.sCD = q("sCD"); rec.sBox = q("sBox");
    if (rec.mtype === "box") { rec.sAB = 0; rec.sCD = 0; } else { rec.sBox = 0; }
    rec.inSince = { sAB: inQ.sAB === undefined ? "" : inQ.sAB, sCD: inQ.sCD === undefined ? "" : inQ.sCD, sBox: inQ.sBox === undefined ? "" : inQ.sBox };
    rec.sinceDate = d0;
    rec.sales = rec.mtype === "box" ? rec.sBox : rec.sAB + rec.sCD;
    if (rec.sales > 1000000) throw new Error("今回分の売上が " + Math.round(rec.sales).toLocaleString("ja-JP") + " 円になります。入力ミス（桁違い）の可能性が高いので保存しませんでした。金額を確認してください");
    rec.plays = Math.round(rec.sales / PLAY_PRICE);
    rec.cum = { sAB: pc.sAB + rec.sAB, sCD: pc.sCD + rec.sCD, sBox: pc.sBox + rec.sBox }; rec.prevId = prev ? prev.id : "";
    return rec;
  }
  // 累計が空（0）のときは「見ていない」扱い：今回分 0、累計は前回のまま（マイナスの今回分を作らない）。累計が前回より小さいときは機械のリセット扱い
  function d(f) { var c = cum[f], p = pc[f]; if (!prev) return c; if (!(c > 0)) { cum[f] = p; return 0; } return c < p ? c : c - p; }
  rec.sAB = d("sAB"); rec.sCD = d("sCD"); rec.sBox = d("sBox");
  rec.sales = rec.mtype === "box" ? rec.sBox : rec.sAB + rec.sCD;
  if (rec.sales > 1000000) throw new Error("今回分の売上が " + Math.round(rec.sales).toLocaleString("ja-JP") + " 円になります。累計の入力ミス（桁違い）の可能性が高いので保存しませんでした。累計の金額を確認してください");
  rec.plays = Math.round(rec.sales / PLAY_PRICE);
  rec.cum = cum; rec.prevId = prev ? prev.id : "";
  return rec;
}
/* メモ（auto）の先頭の金額部分を「今回分（累計）」の表記に書き換える */
function yen(n) { return Math.round(num(n)).toLocaleString("ja-JP"); }
function rewriteAutoMoney(rec) {
  var auto = String(rec.auto || "");
  var prev = rec.prevId ? "" : null;                                  // 月の初回は累計表記なし
  var money = rec.mtype === "box"
    ? "売上" + yen(rec.sBox) + "円" + (rec.prevId ? "（累計" + yen(cumOf(rec).sBox) + "円）" : "")
    : "AB" + yen(rec.sAB) + "/CD" + yen(rec.sCD) + "円" + (rec.prevId ? "（累計 AB" + yen(cumOf(rec).sAB) + "/CD" + yen(cumOf(rec).sCD) + "）" : "");
  var parts = auto.split(" ｜ ").filter(Boolean), re = /^(売上[\d,]+円|AB[\d,]+\/CD[\d,]+円)/, at = -1;
  for (var i = 0; i < parts.length; i++) if (re.test(parts[i])) { at = i; break; }   // 「補充だけ（売上なし）」が先頭の記録でも、金額の部分だけ置き換える（2026-11-13）
  if (at >= 0) parts[at] = money; else parts.unshift(money);
  rec.auto = parts.join(" ｜ ");
  return rec;
}
/* ===== BOX のメモ（auto）の「出／補充／回収」を枠数（個数）の表記にする（2026-12-21 依頼㉗） =====
   竹下 BOX 12/19：枠 1 のピカチュウセレクション（3 こ入り）が取られ原価は 3 こ分で正しいのに、メモが「出 モンコレ ピカチュウセレクション①1」
   （末尾の 1 は枠数）だったので「1 個で記録された」と誤解された。アプリの boxMemoParts と同じ並び・同じ表記：「名前 1枠（3こ）」「名前 2枠（6こ）」。
   個数は枠ごとの pset（取られた・回収）／fset（入れた）。無い古い記録は景品の BOX 1 枠の個数（アプリ登録 → prizeOpt → 景品マスタ → 1） */
function boxSetOfFn_(docs, master) {
  var app = {}; (docs.prizes || []).forEach(function (d) { if (d.name && !(d.name in app)) app[d.name] = d; });
  var sheet = {}; (master || []).forEach(function (r) { if (r.name && !(r.name in sheet)) sheet[r.name] = r; });
  var opt = {}; (docs.settings || []).forEach(function (d) { if (d.id === "prizeOpt" && d.opts) opt = d.opts; });
  return function (n) { n = clean(n); var p = app[n]; if (p && num(p.boxSet) > 1) return Math.round(num(p.boxSet)); var o = opt[n] || {}; if (num(o.boxSet) > 1) return Math.round(num(o.boxSet)); var s = sheet[n]; if (s && num(s.boxSet) > 1) return Math.round(num(s.boxSet)); return 1; };
}
function boxMemoParts_(slots, setOf) {
  var ps = function (sl) { return num(sl.pset) > 0 ? Math.round(num(sl.pset)) : setOf(sl.prize); };
  var fs = function (sl) { return num(sl.fset) > 0 ? Math.round(num(sl.fset)) : setOf(sl.filled); };
  var outN = {}, outQ = {}, retN = {}, retQ = {}, startN = {}, startQ = {}, endN = {}, endQ = {}, filN = {}, filQ = {};
  (slots || []).forEach(function (sl) {
    var pz = clean(sl.prize), fl = clean(sl.filled);
    if (sl.out && pz) { outN[pz] = (outN[pz] || 0) + 1; outQ[pz] = (outQ[pz] || 0) + ps(sl); }
    if (sl.ret && pz) { retN[pz] = (retN[pz] || 0) + 1; retQ[pz] = (retQ[pz] || 0) + ps(sl); }
    if (pz && !sl.out && !sl.ret) { startN[pz] = (startN[pz] || 0) + 1; startQ[pz] = (startQ[pz] || 0) + ps(sl); }   // アプリの boxRefill／boxRefillQty と同じ：新しく入れた数＝帰るときの数 − 着いたとき残っていた数
    if (fl) { endN[fl] = (endN[fl] || 0) + 1; endQ[fl] = (endQ[fl] || 0) + fs(sl); }
  });
  Object.keys(endN).forEach(function (n) { var d = endN[n] - (startN[n] || 0); if (d > 0) filN[n] = d; var q = endQ[n] - (startQ[n] || 0); if (q > 0) filQ[n] = q; });
  var line = function (N, Q) { return Object.keys(N).map(function (k) { return k + " " + N[k] + "枠（" + (Q[k] || N[k]) + "こ）"; }).join("、"); };
  return { out: line(outN, outQ), fill: line(filN, filQ), ret: line(retN, retQ) };
}
/* 記録の auto の「出／補充／回収」の部分だけを slots から作り直す（4人機・slots の無い記録は触らない）。setOf は boxSetOfFn_ */
function rewriteAutoBox_(rec, setOf) {
  if (!rec || !(rec.slots || []).length) return rec;
  var bm = boxMemoParts_(rec.slots, setOf);
  var fresh = [bm.out ? "出 " + bm.out : "", bm.fill ? "補充 " + bm.fill : "", bm.ret ? "回収 " + bm.ret : ""].filter(Boolean);
  var parts = String(rec.auto || "").split(" ｜ ").filter(Boolean), rest = parts.filter(function (p) { return !/^(出|補充|回収) /.test(p); });
  var at = -1; for (var i = 0; i < rest.length; i++) if (/^売上[\d,]+円/.test(rest[i])) { at = i; break; }
  at = at < 0 ? (rest.length && /^補充だけ/.test(rest[0]) ? 1 : 0) : at + 1;
  rec.auto = rest.slice(0, at).concat(fresh, rest.slice(at)).join(" ｜ ");
  return rec;
}
/* 一度だけ：保存済みの BOX の記録のメモ（auto）を新しい表記にし、_app_db の json と巡回ログの メモ列 を書き換える。
   原価・払出・売上・editedAt は触らない（表記だけ）。何度走っても同じ（すでに新しい表記の記録は飛ばす）。budgetMs を超えたら残りは次回 */
function fixBoxAutoMemo_(budgetMs) {
  var t0 = Date.now(), docs = readAllDocs(), setOf = boxSetOfFn_(docs, readPrizeMaster().rows), sh = dbSheet();
  var list = (docs.weekly || []).filter(function (r) { return (r.slots || []).length && /(^| ｜ )(出|補充|回収) /.test(String(r.auto || "")); });
  var todo = list.filter(function (r) { var before = String(r.auto || ""); rewriteAutoBox_(r, setOf); return r.auto !== before; });
  if (!todo.length) return { done: true, msg: "直す記録なし（BOX の記録 " + list.length + " 件）" };
  var log = ss().getSheetByName("巡回ログ"), logId = log ? idColumn(log, false) : 0, memoCol = log ? (hcol_(headerMap_(log), "メモ") || 10) : 0;
  var logVals = (log && logId && log.getLastRow() > 1) ? log.getRange(2, 1, log.getLastRow() - 1, Math.max(logId, memoCol)).getValues() : [];
  var logRow = {}; logVals.forEach(function (rv, i) { logRow[String(rv[logId - 1])] = i + 2; });
  var n = 0, left = 0, lines = [];
  for (var i = 0; i < todo.length; i++) {
    if (budgetMs && Date.now() - t0 > budgetMs) { left = todo.length - i; break; }
    var rec = todo[i], row = findDbRow("weekly", rec.id); if (!row) continue;
    sh.getRange(row, 4, 1, 3).setValues([[nowIso(), "memo", JSON.stringify(stripId(rec))]]);
    if (logRow[rec.id]) log.getRange(logRow[rec.id], memoCol).setValue(sheetMemo(rec));
    n++; if (lines.length < 6) lines.push(rec.week + " " + rec.store + " " + rec.machine + "：" + rec.auto.split(" ｜ ").filter(function (p) { return /^(出|補充|回収) /.test(p); }).join(" ｜ "));
  }
  if (n) bumpDbVersion_();
  return { done: !left, msg: "メモを直した " + n + " 件（BOX の記録 " + list.length + " 件、対象 " + todo.length + " 件" + (left ? "、残り " + left + " 件は次回" : "") + "）" + (lines.length ? "：" + lines.join("； ") : "") };
}
/* 既存の記録を全部、累計入力→差分のルールで計算し直し、_app_db と巡回ログ（プレイ数）・部屋別ログ（ペア売上）を更新する。
   何度実行しても結果は同じ。エディタから実行 */
function recomputeSalesDeltas() {
  var sh = dbSheet(); var last = sh.getLastRow(); if (last < 2) return "記録なし";
  var v = sh.getRange(2, 1, last - 1, 6).getValues();
  var rows = [];
  v.forEach(function (r, i) { if (String(r[0]) !== "weekly") return; var rec; try { rec = JSON.parse(r[5]); } catch (e) { return; } rec.id = String(r[1]); rows.push({ row: i + 2, rec: rec }); });
  rows.sort(function (a, b) { return String(a.rec.createdAt || "").localeCompare(String(b.rec.createdAt || "")); });
  var done = [], changed = 0;
  var log = ss().getSheetByName("巡回ログ"), room = ss().getSheetByName("部屋別ログ");
  var logId = log ? idColumn(log, false) : 0, roomId = room ? idColumn(room, false) : 0;
  var logIds = (log && logId && log.getLastRow() > 1) ? log.getRange(2, logId, log.getLastRow() - 1, 1).getValues().map(function (x) { return String(x[0]); }) : [];
  var roomVals = (room && roomId && room.getLastRow() > 1) ? room.getRange(2, 1, room.getLastRow() - 1, roomId).getValues() : [];
  rows.forEach(function (x) {
    var rec = x.rec, before = JSON.stringify([rec.sAB, rec.sCD, rec.sBox, rec.sales, rec.plays]);
    applySalesDelta(rec, done); rewriteAutoMoney(rec);
    done.push(rec);
    if (JSON.stringify([rec.sAB, rec.sCD, rec.sBox, rec.sales, rec.plays]) !== before || !x.rec.cum) changed++;
    sh.getRange(x.row, 4, 1, 2).setValues([[nowIso(), "recompute"]]);
    sh.getRange(x.row, 6).setValue(JSON.stringify(stripId(rec)));
    // 巡回ログ：E列 プレイ数、J列 メモ（金額表記を今回分に）
    logIds.forEach(function (id, i) { if (id === rec.id) { log.getRange(i + 2, 5).setValue(num(rec.plays)); log.getRange(i + 2, 10).setValue(sheetMemo(rec)); } });
    // 部屋別ログ：G列 ペア売上（A/B→sAB、C/D→sCD、枠・本体→sBox）、F列 カウンター差（直前の訪問と比較）
    var prevR = done.filter(function (o) { return o.id !== rec.id && o.store === rec.store && o.machine === rec.machine && String(o.createdAt || "") < String(rec.createdAt || "") && o.rooms; })
      .sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); })[0];
    roomVals.forEach(function (rv, i) {
      if (String(rv[roomId - 1]) !== rec.id) return;
      var k = String(rv[3]); var pair = (k === "A" || k === "B") ? rec.sAB : (k === "C" || k === "D") ? rec.sCD : rec.sBox;
      room.getRange(i + 2, 7).setValue(num(pair));
      var x = (rec.rooms || []).filter(function (y) { return (y.k === "-" ? "本体" : y.k) === k; })[0];
      var pv = (prevR && x) ? (prevR.rooms || []).filter(function (y) { return y.k === x.k; })[0] : null;
      if (x) room.getRange(i + 2, 6).setValue(pv ? ctrDiff_(x.counter, pv.counter) : "");
    });
  });
  var msg = "売上の差分を計算し直しました：" + rows.length + " 件（値が変わった/累計を補った " + changed + " 件）";
  Logger.log(msg); SpreadsheetApp.getActive().toast(msg); return msg;
}
function patchDoc(me, col, id, obj) {
  if (col === "prizes" || col === "weekly") markMetricsDirty_();
  if (COLS.indexOf(col) < 0) throw new Error("不明な保存先: " + col);
  var row = findDbRow(col, id);
  if (!row) throw new Error("記録が見つかりません");
  var sh = dbSheet();
  var rec; try { rec = JSON.parse(sh.getRange(row, 6).getValue()); } catch (e) { rec = {}; }
  if (me.role !== "admin") {   // 2026-12-06：スタッフは自分の記録だけ（以前は誰の記録でも書き換えられた）
    if (col === "settings") { if (!settingsAllowed_(me, id)) throw new Error("この設定は管理者だけが変えられます"); }
    else { var owner = rec.by || rec.staff || ""; if (owner !== me.name) throw new Error("この記録は " + (owner || "別の人") + " さんのものなので修正できません"); }
  }
  Object.keys(obj || {}).forEach(function (k) { if (k !== "id" && k !== "by" && k !== "createdAt") rec[k] = obj[k]; });
  rec.id = id;
  sh.getRange(row, 4, 1, 3).setValues([[nowIso(), me.name, JSON.stringify(stripId(rec))]]);
  return { ok: true, rec: rec };
}
/* 景品の修正（機械タイプ・買った数量など一部だけ）。本人か管理者。景品マスタの同じ行（アプリID で対応）も直す（2026-10-16 石原さん：カリーノ用を 4人機用で登録してしまった） */
var PRIZE_SHEET_FIELDS = { name: "品名", vendor: "仕入先", use: "機械タイプ", cost: "仕入単価（税抜）", qty: "買った数量" };
function updatePrize_(me, id, obj) {
  var row = findDbRow("prizes", id);
  if (!row) throw new Error("記録が見つかりません");
  var sh = dbSheet();
  var old; try { old = JSON.parse(sh.getRange(row, 6).getValue()); } catch (e) { old = {}; }
  var owner = old.by || old.staff || "";
  if (me.role !== "admin" && owner && owner !== me.name) throw new Error("この記録は " + owner + " さんが登録したものなので修正できません");
  var rec = Object.assign({}, old);
  Object.keys(obj || {}).forEach(function (k) { if (k !== "id" && k !== "createdAt" && k !== "by") rec[k] = obj[k]; });
  if ("cost" in (obj || {}) || "costIn" in (obj || {}) || "tax" in (obj || {})) { if (!("costIn" in (obj || {}))) delete rec.costIn; normalizePrizeTax_(rec); obj = Object.assign({}, obj, { cost: rec.cost }); }   // 単価を変えたときも税抜で持つ
  rec.id = id; rec.editedAt = nowIso(); rec.editedBy = me.name;
  sh.getRange(row, 4, 1, 3).setValues([[nowIso(), me.name, JSON.stringify(stripId(rec))]]);
  var ps = ss().getSheetByName("景品マスタ");
  if (ps) {
    var idc = idColumn(ps, false), last = ps.getLastRow();
    if (idc && last >= 2) {
      var ids = ps.getRange(2, idc, last - 1, 1).getValues(), m = headerMap_(ps);
      for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) {
        Object.keys(PRIZE_SHEET_FIELDS).forEach(function (k) {
          if (!(k in (obj || {}))) return;
          var c = hcol_(m, PRIZE_SHEET_FIELDS[k]); if (!c) return;
          var v = rec[k]; if (k === "cost" || k === "qty") v = (v === "" || v === null || v === undefined) ? "" : num(v);
          ps.getRange(i + 2, c).setValue(v === undefined || v === null ? "" : v);
        });
        break;
      }
    }
  }
  dropCache("sheet_master");
  try { rebuildStock(); } catch (e) { Logger.log("rebuildStock: " + e); }
  return { ok: true, rec: rec };
}
function removeDoc(me, col, id) {
  if (col === "prizes" || col === "weekly") markMetricsDirty_();
  if (COLS.indexOf(col) < 0) throw new Error("不明な保存先: " + col);
  var row = findDbRow(col, id);
  if (row && me.role !== "admin") {                     // 削除は登録した本人か管理者だけ（2026-12-06：持ち主が空の古い記録・他人の設定も不可に）
    var rec; try { rec = JSON.parse(dbSheet().getRange(row, 6).getValue()); } catch (e) { rec = {}; }
    if (col === "settings") { if (!settingsAllowed_(me, id)) throw new Error("この設定は管理者だけが消せます"); }
    else { var owner = rec.by || rec.staff || ""; if (owner !== me.name) throw new Error("この記録は " + (owner || "別の人") + " さんが登録したものなので削除できません"); }
  }
  var old = null;
  if (row) {
    try { old = JSON.parse(dbSheet().getRange(row, 6).getValue()); } catch (e) { old = {}; }
    (old.photos || []).forEach(function (p) { try { DriveApp.getFileById(p.fid).setTrashed(true); } catch (e) {} });
    dbSheet().deleteRow(row);
  }
  dematerialize(col, id);
  // 巡回の記録を消すと、あとの訪問の「前回」が変わる（2026-10-23：消した記録を前回にしていた訪問が累計まるごと今回分のまま残っていた）
  var recs = [];
  if (col === "weekly" && old && old.store && old.machine) recs = recomputeLater_(old.store, old.machine, old.createdAt, id, readAllDocs(), 12000);
  if (col === "prizes") dropCache("sheet_master");
  return { ok: true, recs: recs };
}
/* 記録の修正（登録した本人か管理者）。巡回の記録のみ。
   createdAt・by・sentAt・photos は元の値を保ち、売上の差分を計算し直して、巡回ログ・部屋別ログ・景品実績の行を作り直す。
   同じ店舗・機械のあとの訪問は「前回」が変わるので、差分と行を同じように作り直す（写真タブの行はそのまま） */
var REFRESH_TABS = ["巡回ログ", "部屋別ログ", "景品実績"];
/* 同じ店舗・機械の、createdAt より後の訪問の売上差分と行を作り直す（修正・削除で「前回」が変わるため） */
/* 2026-11-28：あとの訪問 1 件の作り直しに 10 秒以上かかり、4 件あるとアプリの待ち時間（30 秒）を超えて「時間切れ（電波が弱い）」になっていた
   （柳瀬さん 11/27〜28：保存は届いていたのに失敗に見えて何度もやり直し）。budgetMs を渡すと、その時間内で済む分だけ今やり、残りは
   pendingRecompute（スクリプトのプロパティ）に積んで 10 分ごとの importPhotoChecks → processPendingRecompute_ が続きをやる */
function recomputeLater_(store, machine, createdAt, excludeId, docs, budgetMs) {
  var sh = dbSheet(), t0 = Date.now();
  var later = docs.weekly.filter(function (r) { return r.id !== excludeId && r.store === store && r.machine === machine && String(r.createdAt || "") > String(createdAt || ""); })
    .sort(function (a, b) { return String(a.createdAt || "").localeCompare(String(b.createdAt || "")); });
  var recs = [];
  for (var i = 0; i < later.length; i++) {
    var r = later[i];
    if (budgetMs !== undefined && (i > 0 ? Date.now() - t0 > budgetMs : budgetMs < 2000)) { queueRecompute_(store, machine, i > 0 ? later[i - 1].createdAt : createdAt); break; }   // 直前まで終わった所から続きを後回し（残り時間が無ければ最初から）
    applySalesDelta(r, docs.weekly); rewriteAutoMoney(r);
    var rr = findDbRow("weekly", r.id); if (!rr) continue;
    sh.getRange(rr, 4, 1, 3).setValues([[nowIso(), "recompute", JSON.stringify(stripId(r))]]);
    rematerialize(r, docs); recs.push(r);
  }
  return recs;
}
var PENDING_RECOMPUTE = "pendingRecompute";
function queueRecompute_(store, machine, createdAt) {
  var pr = PropertiesService.getScriptProperties(), q = {};
  try { q = JSON.parse(pr.getProperty(PENDING_RECOMPUTE) || "{}") || {}; } catch (e) { q = {}; }
  var k = store + "|" + machine, cur = q[k];
  if (!cur || String(createdAt || "") < String(cur)) q[k] = String(createdAt || "");   // 同じ店舗・機械は一番古い所から
  pr.setProperty(PENDING_RECOMPUTE, JSON.stringify(q));
}
/* 後回しにした「あとの訪問の作り直し」を進める（10 分ごと）。1 回の実行は 4 分まで。残りは次回 */
function processPendingRecompute_() {
  var pr = PropertiesService.getScriptProperties(), q;
  try { q = JSON.parse(pr.getProperty(PENDING_RECOMPUTE) || "{}") || {}; } catch (e) { q = {}; }
  var keys = Object.keys(q); if (!keys.length) return "";
  pr.setProperty(PENDING_RECOMPUTE, "{}");                        // 先に空にする（処理中に積まれた新しい修正は残る）
  var t0 = Date.now(), done = [];
  withLock(function () {
    var docs = readAllDocs();
    keys.forEach(function (k) {
      var sm = k.split("|");
      if (Date.now() - t0 > 240000) { queueRecompute_(sm[0], sm[1], q[k]); return; }   // 時間切れの分は次回へ戻す
      recomputeLater_(sm[0], sm[1], q[k], "", docs, 230000 - (Date.now() - t0));
      done.push(k); bumpDbVersion_();
    });
  });
  var msg = nowIso() + " " + done.join(", ") + " " + Math.round((Date.now() - t0) / 1000) + "s";
  pr.setProperty("pendingRecomputeAt", msg.slice(0, 400));
  return msg;
}
function updateDoc(me, col, id, obj) {
  if (col === "prizes" || col === "weekly") markMetricsDirty_();
  if (col === "prizes") return updatePrize_(me, id, obj);
  if (col !== "weekly") throw new Error("この記録は修正できません");
  var row = findDbRow(col, id), t0 = Date.now();
  if (!row) throw new Error("記録が見つかりません");
  var sh = dbSheet();
  var old; try { old = JSON.parse(sh.getRange(row, 6).getValue()); } catch (e) { old = {}; }
  var owner = old.by || old.staff || "";
  if (me.role !== "admin" && owner && owner !== me.name) throw new Error("この記録は " + owner + " さんが登録したものなので修正できません");
  var rec = Object.assign({}, obj || {});
  rec.id = id; rec.createdAt = old.createdAt || rec.createdAt || nowIso(); rec.by = old.by || me.name; rec.sentAt = old.sentAt || nowIso();
  if (old.photos) rec.photos = old.photos;
  if (me.role !== "admin" || !rec.staff) rec.staff = old.staff || me.name;
  rec.editedAt = nowIso(); rec.editedBy = me.name;
  var docs = readAllDocs();
  docs.weekly = docs.weekly.map(function (r) { return r.id === id ? rec : r; });
  applySalesDelta(rec, docs.weekly); rewriteAutoBox_(rec, boxSetOfFn_(docs, readPrizeMaster().rows));
  sh.getRange(row, 4, 1, 3).setValues([[nowIso(), me.name, JSON.stringify(stripId(rec))]]);
  rematerialize(rec, docs);
  var recs = recomputeLater_(rec.store, rec.machine, rec.createdAt, id, docs, Math.max(0, 18000 - (Date.now() - t0)));   // あとの訪問（同じ店舗・機械）を作り直す。保存開始から 18 秒で終わらない分は 10 分ごとの処理に回す（アプリの時間切れ対策）
  return { ok: true, rec: rec, recs: recs };
}
function rematerialize(rec, docs) {
  REFRESH_TABS.forEach(function (n) {
    var sh = ss().getSheetByName(n); if (!sh) return;
    var idc = idColumn(sh, false); if (!idc) return;
    var last = sh.getLastRow(); if (last < 2) return;
    var v = sh.getRange(2, idc, last - 1, 1).getValues();
    for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0]) === String(rec.id)) sh.deleteRow(i + 2);
  });
  var earlier = { weekly: docs.weekly.filter(function (o) { return String(o.createdAt || "") < String(rec.createdAt || ""); }) };
  materialize("weekly", rec, earlier);
}
function putDoc(me, col, id, obj) {
  if (COLS.indexOf(col) < 0) throw new Error("不明な保存先: " + col);
  if (me.role !== "admin" && (col !== "settings" || !settingsAllowed_(me, id))) throw new Error("この設定は管理者だけが変えられます");   // 2026-12-06：給与単価・利益目標などをスタッフが書き換えられないように
  var rec = Object.assign({}, obj || {}); rec.id = id;
  var now = nowIso();
  var row = findDbRow(col, id);
  var sh = dbSheet();
  if (row) sh.getRange(row, 4, 1, 3).setValues([[now, me.name, JSON.stringify(stripId(rec))]]);
  else sh.appendRow([col, id, now, now, me.name, JSON.stringify(stripId(rec))]);
  return { ok: true, rec: rec };
}

/* ===================== 起動時にアプリへ渡すもの ===================== */
function bootstrap(me) {
  // 2026-11-19（依頼⑪）：以前は 10 分トリガーが無いとき（ScriptProperties photoTrigger 無し）に、ここで importPhotoChecks（写真チェックの取り込み＋一度だけ処理＋在庫の作り直し＋必要指標）を
  // 起動の中で動かしていた。利用者の起動が数十秒〜数分止まる原因になるので、起動の中では重い処理をいっさいしない。取り込みは 10 分トリガー（setup／installTriggers）だけで行う。
  var docs = readAllDocs();
  if (me.role !== "admin") {
    docs.settings = (docs.settings || []).filter(function (d) { return STAFF_HIDDEN_SETTINGS.indexOf(String(d.id)) < 0; })   // 利益目標・けさの判断は管理者だけ（2026-12-06）
      .map(function (d) {
        if (String(d.id) !== "visitPay") return d;
        // 給与単価は本人の分だけ渡す。他の人は「単価あり／なし」だけ（ガソリン代を経費に数えない判定に使う）。菊地さん 2026-12-06「人件費は見えないようにして」
        var rates = d.rates || {}, mine = {}; if (rates[me.name] !== undefined) mine[me.name] = rates[me.name];
        var paid = Object.keys(rates).filter(function (n) { return n !== me.name && num(rates[n]) > 0; });
        return { id: d.id, rates: mine, paid: paid };
      });
  }
  return {
    me: { name: me.name, role: me.role, sourcing: me.sourcing },
    staff: staffNames(),
    docs: docs,
    sheet_master: cachedJson("sheet_master", 120, readPrizeMaster),
    stores: cachedJson("stores", 300, readPastStores),
    photo_checks: cachedJson("photo_checks", 300, readPhotoChecks),   // 写真の自動チェックの結果（fid → 結果）。アプリで登録者に見せる
    time: nowIso()
  };
}
/* 読むだけで変わりにくいものは CacheService に数分置く（アプリの起動を速くする） */
function cachedJson(key, sec, fn) {
  var c = CacheService.getScriptCache();
  try { var hit = c.get("bs_" + key); if (hit) return JSON.parse(hit); } catch (e) {}
  var val = fn();
  try { c.put("bs_" + key, JSON.stringify(val), sec); } catch (e) {}
  return val;
}
function dropCache(key) { try { CacheService.getScriptCache().remove("bs_" + key); } catch (e) {} }

/* 景品マスタタブ → {updatedAt, source, rows:[{name,vendor,kind,cost,rate,qty,stock,memo}]} */
function readPrizeMaster() {
  var sh = ss().getSheetByName("景品マスタ");
  var res = { updatedAt: nowIso(), source: "クレーンゲーム日報／景品マスタ", rows: [] };
  if (!sh) return res;
  var v = sh.getDataRange().getValues();
  if (v.length < 2) return res;
  var hdr = v[0].map(function (h) { return String(h || "").replace(/\s/g, ""); });
  function ci(name) { for (var i = 0; i < hdr.length; i++) if (hdr[i].indexOf(name) === 0) return i; return -1; }
  var C = { name: ci("品名"), vendor: ci("仕入先"), kind: ci("機械タイプ"), cost: ci("仕入単価"), rate: ci("設定獲得率"), qty: ci("買った数量"), stock: ci("残り在庫"), memo: ci("メモ"), boxSet: ci("BOX1枠"), appId: ci("アプリID") };
  function g(r, k) { return C[k] >= 0 ? r[C[k]] : ""; }
  function n(x, d) { if (x === "" || x === null || x === undefined) return d; var f = parseFloat(x); return isFinite(f) ? f : d; }
  for (var i = 1; i < v.length; i++) {
    var r = v[i]; var name = clean(g(r, "name")); if (!name) continue;
    res.rows.push({
      name: name, vendor: clean(g(r, "vendor")), kind: clean(g(r, "kind")),
      cost: n(g(r, "cost"), 0), rate: n(g(r, "rate"), null), qty: n(g(r, "qty"), 0), stock: n(g(r, "stock"), null), memo: clean(g(r, "memo")),
      boxSet: Math.max(1, n(g(r, "boxSet"), 1)),   // BOX 1 枠に入れる個数（3 個セットなど）。空なら 1
      appId: clean(g(r, "appId")),                    // アプリで登録した景品の行（アプリ側は買った数量を二重に数えないための目印。2026-11-12）
      free: isFreeMemo_(g(r, "memo"), g(r, "cost"))   // 無料（0 円）の景品（単価 0 ＋ メモに「無料」）。単価未入力の 0 と区別する（依頼㉘）
    });
  }
  return res;
}

/* 過去他社データタブ（見出しは4行目）→ {months:[...], rows:{店舗名:[月売上...]}} 自社引継ぎ店のみ */
function readPastStores() {
  var sh = ss().getSheetByName("過去他社データ");
  var res = { updatedAt: nowIso(), source: "クレーンゲーム日報／過去他社データ", months: [], rows: {} };
  if (!sh) return res;
  var v = sh.getDataRange().getValues();
  if (v.length < 5) return res;
  var hdr = v[3];
  var mcols = [];
  hdr.forEach(function (h, i) { if (/^\d{4}-\d{2}$/.test(String(h).trim())) mcols.push(i); });
  res.months = mcols.map(function (i) { return String(hdr[i]).trim(); });
  for (var r = 4; r < v.length; r++) {
    var row = v[r]; var name = canonStore_(row[2]); var memo = clean(row[15]);   // 店名は別名（STORE_ALIASES）を店舗マスタの表記にそろえる
    if (!name) continue;
    if (MY_STORES.indexOf(name) >= 0 || memo.indexOf("自社引継ぎ店") >= 0) {
      var vals = mcols.map(function (i) { var x = row[i]; return (x === "" || x === null) ? null : (isFinite(parseFloat(x)) ? parseFloat(x) : null); })
        .filter(function (x) { return x !== null; });
      if (vals.length) res.rows[name] = vals;
    }
  }
  return res;
}

/* ===================== 各タブへの書き込み（旧「転記」） ===================== */
function materialize(col, rec, docs) {
  if (col === "weekly") {
    var sh = ss().getSheetByName("巡回ログ");
    if (sh) {
      var r = appendValues(sh, [dateOf(rec.week), rec.store || "", rec.machine || "", rec.prize || "", num(rec.plays), num(rec.pays), num(rec.cost), timeFrac(rec.time), rec.staff || "", sheetMemo(rec)], rec.id);
      sh.getRange(r, 1).setNumberFormat("yyyy/mm/dd");
      sh.getRange(r, 8).setNumberFormat("h:mm");
    }
    var rs = ss().getSheetByName("部屋別ログ");
    if (rs) {
      var lines = roomLines(rec, (docs && docs.weekly) || []);
      lines.forEach(function (line) {
        var rr = appendValues(rs, line, rec.id);
        rs.getRange(rr, 1).setNumberFormat("yyyy/mm/dd");
      });
    }
    appendPrizeStats(rec, (docs && docs.weekly) || []);
  } else if (col === "prizes") {
    var ps = ss().getSheetByName("景品マスタ");
    if (ps) {
      var rate = num(rec.rateN) > 0 ? 1 / num(rec.rateN) : "";
      var row = appendValues(ps, [rec.name || "", rec.vendor || "", rec.use || "", num(rec.cost), rate, rec.qty ? num(rec.qty) : ""], rec.id);
      if (rate !== "") ps.getRange(row, 5).setNumberFormat("0.00%");
      ps.getRange(row, 4).setNumberFormat("#,##0.##");   // 税込入力を税抜に換算した単価は小数 2 桁まで持つ（×1.1 で元の税込に戻る）
      if (rec.memo) { var mc = hcol_(headerMap_(ps), "メモ"); if (mc) ps.getRange(row, mc).setValue(clean(rec.memo)); }   // メモ列は見出しで探す（列が増えても壊れない）
      try { writePrizeExtras_(ps, row, rec); } catch (e) { Logger.log("景品マスタの追加項目: " + e); }   // 仕入日・納品日・店舗・購入者（右端の列）
    }
  } else if (col === "collect") {
    var cs = collectSheet_();
    var lines = (rec.readings || []).map(function (x) { return x.machine + " " + (x.label || "") + "：" + yen(x.prev) + "→" + yen(x.cur) + "＝" + yen(x.sales) + "円" + (x.reset ? "（リセット扱い）" : ""); }).join("\n");
    var cr = appendValues(cs, [dateOf(rec.date), rec.time || "", rec.store || "", rec.fromDate ? dateOf(rec.fromDate) : "初回", num(rec.total), rec.cash === "" || rec.cash === null || rec.cash === undefined ? "" : num(rec.cash),
      rec.cash === "" || rec.cash === null || rec.cash === undefined ? "" : num(rec.cash) - num(rec.total), lines, num(rec.visitSales), rec.staff || rec.by || "", rec.memo || ""], rec.id);
    cs.getRange(cr, 1).setNumberFormat("yyyy/mm/dd"); if (rec.fromDate) cs.getRange(cr, 4).setNumberFormat("yyyy/mm/dd");
  } else if (col === "expenses") {
    var es = ss().getSheetByName("経費台帳");
    if (es) {
      var er = appendValues(es, [dateOf(rec.date), rec.store || "", rec.kind || "", num(rec.net), rec.payee || "", rec.memo || ""], rec.id);
      es.getRange(er, 1).setNumberFormat("yyyy/mm/dd");
    }
  }
}
/* 集金タブ（無ければ作る。既存のタブは触らない） */
var COLLECT_SHEET = "集金";
var COLLECT_HEADERS = ["集金日", "時刻", "店舗", "前回の集金", "売上合計（確定）", "実際の現金", "差額（現金−売上）", "機械ごとの累計（前回→今回＝今回分）", "巡回記録の合計（参考）", "担当", "メモ"];
function collectSheet_() {
  var sh = ss().getSheetByName(COLLECT_SHEET);
  if (!sh) {
    sh = ss().insertSheet(COLLECT_SHEET);
    sh.getRange(1, 1, 1, COLLECT_HEADERS.length).setValues([COLLECT_HEADERS]).setFontWeight("bold");
    sh.setFrozenRows(1); sh.setColumnWidth(8, 360); sh.setColumnWidth(3, 160);
    sh.getRange(1, COLLECT_HEADERS.length + 2).setValue("アプリの「集金する」で確定した内容。売上合計＝機械の累計表示の差（前回集金→今回）。巡回記録の合計は突き合わせ用の参考値。").setFontColor("#999999");
  }
  return sh;
}
function dematerialize(col, id) {
  var names = col === "weekly" ? ["巡回ログ", "部屋別ログ", PRIZE_STATS_SHEET, PHOTO_SHEET] : col === "prizes" ? ["景品マスタ"] : col === "expenses" ? ["経費台帳"] : col === "collect" ? [COLLECT_SHEET] : [];
  names.forEach(function (n) {
    var sh = ss().getSheetByName(n); if (!sh) return;
    var idc = idColumn(sh, false); if (!idc) return;
    var last = sh.getLastRow(); if (last < 2) return;
    var v = sh.getRange(2, idc, last - 1, 1).getValues();
    for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0]) === String(id)) sh.deleteRow(i + 2);
  });
}
/* A列で見た最終データ行の次に values を書き、アプリID列に id を書く。行番号を返す */
function appendValues(sh, values, id) {
  var colA = sh.getRange(1, 1, sh.getMaxRows(), 1).getValues();
  var last = 1;
  for (var i = colA.length - 1; i >= 1; i--) { if (colA[i][0] !== "" && colA[i][0] !== null) { last = i + 1; break; } }
  var row = last + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
  sh.getRange(row, 1, 1, values.length).setValues([values.map(function (v) { return v === undefined ? "" : v; })]);
  var idc = idColumn(sh, true);
  sh.getRange(row, idc).setValue(id);
  return row;
}
function idColumn(sh, create) {
  var lastCol = Math.max(1, sh.getLastColumn());
  var hdr = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  for (var i = 0; i < hdr.length; i++) if (String(hdr[i]).trim() === ID_HEADER) return i + 1;
  if (!create) return 0;
  var c = lastCol + 1;
  if (c > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), 1);
  sh.getRange(1, c).setValue(ID_HEADER).setFontColor("#999999").setFontSize(9);
  sh.setColumnWidth(c, 70);
  return c;
}
/* "YYYY-MM-DD" → スプレッドシートのタイムゾーンでその日の0時の Date。
   new Date(y,m,d) はスクリプトのタイムゾーン基準になり、スプシ側のタイムゾーンと違うと日付が1日ずれるため、
   必ずスプシのタイムゾーンで解釈する */
function sheetTz() { try { return ss().getSpreadsheetTimeZone() || TZ; } catch (e) { return TZ; } }
function dateOf(isoStr) {
  var m = String(isoStr || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoStr || "";
  return Utilities.parseDate(m[1] + "-" + m[2] + "-" + m[3], sheetTz(), "yyyy-MM-dd");
}
function timeFrac(t) {
  var m = String(t || "").match(/^(\d{1,2}):(\d{2})/);
  if (!m) return t || "";
  return (+m[1] * 60 + +m[2]) / 1440;
}
function sheetMemo(r) {
  return [r.auto || "", r.memo || ""].filter(Boolean).join(" ｜ ");
}
/* アプリの「部屋別ログ」行（アプリ内の roomLines と同じ並び） */
function roomLines(r, all) {
  var out = [];
  var wk = dateOf(r.week);
  if ((r.slots || []).length && r.counter !== "" && r.counter !== undefined && r.counter !== null) {   // BOX 機のカウンター（本体 1 行）
    var prevB = all.filter(function (o) { return o.id !== r.id && o.store === r.store && o.machine === r.machine && String(o.createdAt || "") < String(r.createdAt || "") && o.counter !== "" && o.counter !== undefined && o.counter !== null; })
      .sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); })[0];
    var difB = prevB ? ctrDiff_(r.counter, prevB.counter) : "";
    out.push([wk, r.store, r.machine, "本体", num(r.counter), difB, num(r.sBox), "", "", "", "", num(r.pays)]);
  }
  (r.slots || []).forEach(function (x) {
    if (!x.out && !x.ret && (x.filled || "") === (x.prize || "")) return;   // 動きのあった枠だけ
    out.push([wk, r.store, r.machine, "枠" + x.i, "", "", num(r.sBox), x.prize || "", (x.prize && !x.out) ? 1 : 0, x.filled || "", x.filled ? 1 : 0, x.out ? 1 : 0,
      (x.ret && x.prize) ? 1 : 0]);                                        // M列 回収数（BOX：機械から抜いて在庫へ戻した枠＝1）
  });
  (r.rooms || []).forEach(function (x) {
    var pair = r.mtype === "4p" ? ((x.k === "A" || x.k === "B") ? r.sAB : r.sCD) : r.sBox;
    // 直前の訪問（同じ週でもよい）。記録の作成時刻で比べる
    var prevR = all.filter(function (o) { return o.id !== r.id && o.store === r.store && o.machine === r.machine && String(o.createdAt || "") < String(r.createdAt || "") && o.rooms; })
      .sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); })[0];
    var pv = prevR ? (prevR.rooms || []).filter(function (y) { return y.k === x.k; })[0] : null;
    var dif = pv ? ctrDiff_(x.counter, pv.counter) : "";
    out.push([wk, r.store, r.machine, x.k === "-" ? "本体" : x.k, x.counter === "" ? "" : num(x.counter), dif, num(pair),
      x.prize || "", (x.before === "" || x.before === undefined) ? "" : num(x.before), x.addPrize || "", num(x.add), (x.pays === null || x.pays === undefined) ? "" : x.pays,
      num(x.take) > 0 ? num(x.take) : ""]);                                       // M列 回収数（機械から抜いて在庫へ戻した数）
  });
  return out;
}

/* ===================== 旧アプリ（claude.ai アーティファクト版）からのデータ移行 =====================
   Drive 上の移行JSON（{weekly:[...], settings:[...]}）を読み、_app_db に取り込む。
   - 旧アプリで未転記（sentAt なし）の記録は、巡回ログ・部屋別ログにも行を追加する
   - 旧アプリで転記済みの記録は、巡回ログの既存行を探して「アプリID」を付け、部屋別ログの行だけ追加する
   - 同じ id が _app_db にあれば飛ばす（何度実行しても二重にならない）
   実行：エディタで importFromDrive を選んで ▶。ウェブアプリの再デプロイは不要 */
var MIGRATION_FILE_ID = "1VMiTTV6WhZJvxlVaIRccI90-q7NS18dG";   // クレーン日報_旧アプリ移行データ_20261006.json

function importFromDrive() {
  var text = DriveApp.getFileById(MIGRATION_FILE_ID).getBlob().getDataAsString("UTF-8");
  var data = JSON.parse(text);
  var sh = dbSheet();
  var docs = readAllDocs();
  var existing = {};
  COLS.forEach(function (c) { docs[c].forEach(function (r) { existing[c + "/" + r.id] = true; }); });
  var now = nowIso(), added = 0, skipped = 0, toSheet = 0, tagged = 0;

  var weekly = (data.weekly || []).slice().sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); });
  weekly.forEach(function (rec) {
    if (!rec || !rec.id) return;
    if (existing["weekly/" + rec.id]) { skipped++; return; }
    if (!rec.sentAt) {
      materialize("weekly", rec, docs);                 // 巡回ログ＋部屋別ログに行を追加
      rec.sentAt = now; toSheet++;
    } else {
      if (tagExistingLogRow(rec)) tagged++;             // 巡回ログの既存行に アプリID を付ける
      var rs = ss().getSheetByName("部屋別ログ");        // 旧アプリ時代は部屋別ログが空だったので、ここで追加
      if (rs) roomLines(rec, docs.weekly).forEach(function (line) {
        var rr = appendValues(rs, line, rec.id); rs.getRange(rr, 1).setNumberFormat("yyyy/mm/dd");
      });
    }
    rec.by = rec.by || rec.staff || "import";
    sh.appendRow(["weekly", rec.id, rec.createdAt || now, now, "import", JSON.stringify(stripId(rec))]);
    docs.weekly.push(rec); added++;
  });
  (data.settings || []).forEach(function (s0) {
    if (!s0 || !s0.id || existing["settings/" + s0.id]) { skipped++; return; }
    sh.appendRow(["settings", s0.id, now, now, "import", JSON.stringify(stripId(s0))]); added++;
  });
  var msg = "移行完了：取り込み " + added + " 件（うちシートへ新規追加 " + toSheet + " 件、既存行にID付与 " + tagged + " 件）、スキップ " + skipped + " 件";
  Logger.log(msg);
  SpreadsheetApp.getActive().toast(msg);
  return msg;
}
/* 巡回ログで、週・店舗・機械・プレイ数が一致し アプリID が空の行に id を書く */
function tagExistingLogRow(rec) {
  var sh = ss().getSheetByName("巡回ログ"); if (!sh) return false;
  var last = sh.getLastRow(); if (last < 2) return false;
  var idc = idColumn(sh, true);
  var v = sh.getRange(2, 1, last - 1, Math.max(5, idc)).getValues();
  var tz = sheetTz();
  var wk = dateOf(rec.week); var wkKey = wk instanceof Date ? Utilities.formatDate(wk, tz, "yyyy-MM-dd") : String(wk);
  for (var i = 0; i < v.length; i++) {
    var a = v[i][0]; var aKey = a instanceof Date ? Utilities.formatDate(a, tz, "yyyy-MM-dd") : String(a);
    if (aKey === wkKey && String(v[i][1]) === String(rec.store) && String(v[i][2]) === String(rec.machine)
        && num(v[i][4]) === num(rec.plays) && String(v[i][idc - 1] || "") === "") {
      sh.getRange(i + 2, idc).setValue(rec.id); return true;
    }
  }
  return false;
}

/* ===================== 景品実績（景品ごとの区間データ。再現性のための元データ） =====================
   訪問ごとに「前回訪問から今回まで」の区間を景品単位で1行にする。
   4人機：部屋のカウンター差＝その景品のプレイ数、在庫差＝払出。区間の景品＝前回訪問時にその部屋へ入れていた景品。
   BOX：売上は景品に分けられないので払出だけ（プレイ数・売上は空欄）。
   列：訪問日 / 店舗 / 機械 / 部屋 / 景品 / 日数 / プレイ数 / 払出数 / 仕入単価 / 景品原価 / 売上 / 原価率 / 獲得率(1/N) / 担当 / アプリID */
var PRIZE_STATS_SHEET = "景品実績";
function prizeStatsSheet() {
  var sh = ss().getSheetByName(PRIZE_STATS_SHEET);
  if (!sh) {
    sh = ss().insertSheet(PRIZE_STATS_SHEET);
    sh.getRange(1, 1, 1, 15).setValues([["訪問日", "店舗", "機械", "部屋", "景品", "日数", "プレイ数", "払出数", "仕入単価（税込）", "景品原価（税込）", "売上", "原価率", "獲得率(1/N)", "担当", ID_HEADER]]).setFontWeight("bold");
    sh.getRange(1, 17).setValue("アプリが自動で書く。1行＝前回訪問から今回までの区間 × 景品。4人機はカウンター差がプレイ数、BOX機は払出数のみ。");
    sh.setFrozenRows(1);
  }
  return sh;
}
function unitCostMap() {                 // 景品実績の「仕入単価」「景品原価」は税込（売上が税込の現金なので原価も税込で揃える。2026-11-13）
  // 単価未入力の景品は入れない（undefined → 景品実績の単価・原価は空欄のまま）。無料（0 円）の景品は 0 を入れる（原価 0 円と書く。依頼㉘）
  var m = {}; readPrizeMaster().rows.forEach(function (r) { if (!r.name || (r.name in m)) return; if (num(r.cost) > 0) m[r.name] = taxIn_(r.cost); else if (r.free) m[r.name] = 0; });
  return m;
}
function hasUnit_(u) { return u !== undefined && u !== null && u !== ""; }   // 単価がある（0 円の無料も含む）
function daysBetween(a, b) {               // "YYYY-MM-DD" 同士
  var da = dateOf(a), db = dateOf(b);
  if (!(da instanceof Date) || !(db instanceof Date)) return 1;
  return Math.max(1, Math.round((db.getTime() - da.getTime()) / 864e5));
}
function prizeStatRows(rec, allWeekly, units) {
  var prev = allWeekly.filter(function (o) { return o.id !== rec.id && o.store === rec.store && o.machine === rec.machine && String(o.createdAt || "") < String(rec.createdAt || "") && ((o.rooms && o.rooms.length) || (o.slots && o.slots.length)); })
    .sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); })[0];
  if (!prev) return [];
  var days = daysBetween(prev.week, rec.week), wk = dateOf(rec.week), out = [];
  if (rec.mtype !== "box" && rec.rooms && rec.rooms.length) {
    (rec.rooms || []).forEach(function (x) {
      var pv = (prev.rooms || []).filter(function (y) { return y.k === x.k; })[0]; if (!pv) return;
      var prize = (pv.addPrize && num(pv.add) > 0) ? pv.addPrize : (pv.prize || ""); if (!prize) return;
      var dC = ctrDiff_(x.counter, pv.counter);
      var plays = dC === "" ? "" : Math.max(0, dC);
      var pays = (x.pays === null || x.pays === undefined) ? "" : num(x.pays);
      var unit = units[prize]; var cost = (pays !== "" && hasUnit_(unit)) ? pays * unit : "";
      var sales = plays !== "" ? plays * PLAY_PRICE : "";
      var ratio = (sales !== "" && sales > 0 && cost !== "") ? cost / sales : "";
      var nOf = (plays !== "" && pays !== "" && pays > 0) ? plays / pays : "";
      out.push([wk, rec.store, rec.machine, x.k === "-" ? "本体" : x.k, prize, days, plays, pays, hasUnit_(unit) ? unit : "", cost, sales, ratio, nOf, rec.staff || ""]);
    });
  } else if (rec.mtype === "box" || (rec.slots && rec.slots.length)) {
    var outs = {}; (rec.slots || []).forEach(function (x) { if (x.out && x.prize) outs[x.prize] = (outs[x.prize] || 0) + 1; });
    var inPlace = {}; (prev.slots || []).forEach(function (x) { var n = x.filled || x.prize; if (n) inPlace[n] = true; });
    Object.keys(inPlace).forEach(function (prize) {
      var pays = outs[prize] || 0, unit = units[prize];
      out.push([wk, rec.store, rec.machine, "BOX", prize, days, "", pays, hasUnit_(unit) ? unit : "", hasUnit_(unit) ? pays * unit : "", "", "", "", rec.staff || ""]);
    });
  }
  return out;
}
function appendPrizeStats(rec, allWeekly) {
  var rows = prizeStatRows(rec, allWeekly, unitCostMap()); if (!rows.length) return 0;
  var sh = prizeStatsSheet();
  rows.forEach(function (row) {
    var r = appendValues(sh, row, rec.id);
    sh.getRange(r, 1).setNumberFormat("yyyy/mm/dd"); sh.getRange(r, 12).setNumberFormat("0.0%"); sh.getRange(r, 13).setNumberFormat("0.0");
  });
  return rows.length;
}
/* 景品実績タブを全記録から作り直す（エディタから実行。再実行しても同じ結果） */
function rebuildPrizeStats() {
  // 2026-11-13：以前は 1 行ずつ appendValues していたため 600 行超で 6 分の制限に掛かり、10 分トリガー（recomputeWeeklyCostsTax_ 経由）が毎回タイムアウト → 景品実績が 41 行で止まり、
  // maintenanceOnce_ のあとの処理も動かなかった。全行をメモリで作って一度に書く
  var sh = prizeStatsSheet();
  var docs = readAllDocs(), units = unitCostMap();
  var all = docs.weekly.slice().sort(function (a, b) { return String(a.createdAt || "").localeCompare(String(b.createdAt || "")); });
  var rows = [], ids = [];
  all.forEach(function (rec, i) { prizeStatRows(rec, all.slice(0, i), units).forEach(function (row) { rows.push(row.map(function (v) { return v === undefined ? "" : v; })); ids.push([rec.id]); }); });
  var idc = idColumn(sh, true), n = rows.length;
  if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(sh.getMaxColumns(), idc)).clearContent();
  if (n) {
    if (sh.getMaxRows() < n + 1) sh.insertRowsAfter(sh.getMaxRows(), n + 1 - sh.getMaxRows());
    sh.getRange(2, 1, n, 14).setValues(rows);
    sh.getRange(2, idc, n, 1).setValues(ids);
    sh.getRange(2, 1, n, 1).setNumberFormat("yyyy/mm/dd"); sh.getRange(2, 12, n, 1).setNumberFormat("0.0%"); sh.getRange(2, 13, n, 1).setNumberFormat("0.0");
  }
  var msg = "景品実績を作り直しました：" + n + " 行";
  Logger.log(msg); SpreadsheetApp.getActive().toast(msg); return msg;
}
function appendPrizeStatsWith(rec, prevAll, units, sh) {
  var rows = prizeStatRows(rec, prevAll, units); if (!rows.length) return 0;
  rows.forEach(function (row) {
    var r = appendValues(sh, row, rec.id);
    sh.getRange(r, 1).setNumberFormat("yyyy/mm/dd"); sh.getRange(r, 12).setNumberFormat("0.0%"); sh.getRange(r, 13).setNumberFormat("0.0");
  });
  return rows.length;
}

/* ===================== 写真（巡回報告に添付した機械の写真） =====================
   アプリから action:"photo" で base64 の JPEG が届く。Drive の「クレーンログ写真／店舗／yyyy-MM」に保存し、
   記録（_app_db の photos[]）と「写真」タブに 1 行追加する。リンクを知っている人は見られる設定にする
   （アプリでサムネイルを出すため。写真は機械の正面だけなので個人情報は写らない運用）。
   種別は 補充前（着いてすぐ）／補充後（補充・入れ替え後）。「写真」タブの I 列以降は、毎日の自動チェック（Claude のルーティン）が Drive の
   「クレーンログ写真／_チェック結果」に置く JSON を importPhotoChecks() が取り込んで埋める。 */
var PHOTO_SHEET = "写真";
var PHOTO_ROOT = "クレーンログ写真";
var PHOTO_CHECK_DIR = "_チェック結果";
var PHOTO_HEADERS = ["訪問日", "店舗", "機械", "担当", "種別", "写真URL", "ファイルID", "登録日時",
  "チェック日時", "空き部屋", "空き数", "報告の払出", "照合", "POP数", "陳列スコア", "所見", "競合メモ"];
var PHOTO_NOTE = "A〜H はアプリが書く（種別＝補充前／補充後）。I〜Q は毎日の自動チェック（Drive の _チェック結果 から取り込み）。アプリID の右の 2 列＝入力ミスの疑い（はい／いいえ）と本人に確認してほしいこと。";
var PHOTO_EXTRA = ["入力ミス疑い", "確認してほしいこと"];   // アプリID 列の右に置く（2026-11-21）。R＝注記、S＝アプリID は従来のまま
var PHOTO_KINDS = { before: "補充前", after: "補充後" };
var PHOTO_MAX_BYTES = 6 * 1024 * 1024;

function photoSheet() {
  var sh = ss().getSheetByName(PHOTO_SHEET);
  if (!sh) {
    sh = ss().insertSheet(PHOTO_SHEET);
    sh.getRange(1, 1, 1, PHOTO_HEADERS.length).setValues([PHOTO_HEADERS]).setFontWeight("bold");
    sh.getRange(1, PHOTO_HEADERS.length + 1).setValue(PHOTO_NOTE);
    sh.setFrozenRows(1); sh.setColumnWidth(6, 220); sh.setColumnWidth(16, 320);
  }
  return sh;
}
/* 写真タブの追加 2 列（入力ミス疑い／確認してほしいこと）は アプリID 列の右。見出しが無ければ足し、
   2026-11-21a が R（注記）・S（アプリID）の見出しを上書きしてしまった分も元に戻す。返り値＝「入力ミス疑い」の列番号（1 始まり） */
function photoExtraCol_(sh) {
  var n = PHOTO_HEADERS.length;
  var lastc = Math.max(sh.getLastColumn(), n + 2);
  var hdr = sh.getRange(1, 1, 1, lastc).getValues()[0].map(function (x) { return String(x || "").trim(); });
  // 1) 2026-11-21a の上書きを戻す（R＝注記、S＝アプリID）。idColumn を呼ぶ前にやる（呼ぶと新しい アプリID 列を作ってしまう）
  if (hdr[n] === PHOTO_EXTRA[0]) { sh.getRange(1, n + 1).setValue(PHOTO_NOTE); hdr[n] = PHOTO_NOTE; }
  if (hdr[n + 1] === PHOTO_EXTRA[1]) { sh.getRange(1, n + 2).setValue(ID_HEADER).setFontColor("#999999").setFontSize(9); hdr[n + 1] = ID_HEADER; }
  // 2) 上書き中に addPhoto が別の アプリID 列を作っていたら、その値を S に寄せて見出しを消す
  for (var c = n + 2; c < hdr.length; c++) if (hdr[c] === ID_HEADER && hdr[n + 1] === ID_HEADER) {
    var last = sh.getLastRow();
    if (last >= 2) { var a = sh.getRange(2, n + 2, last - 1, 1).getValues(), b = sh.getRange(2, c + 1, last - 1, 1).getValues(), ch = false;
      for (var i = 0; i < a.length; i++) if (!a[i][0] && b[i][0]) { a[i][0] = b[i][0]; ch = true; }
      if (ch) sh.getRange(2, n + 2, last - 1, 1).setValues(a); sh.getRange(1, c + 1, last, 1).clearContent(); }
    else sh.getRange(1, c + 1).clearContent();
    hdr[c] = "";
  }
  var idc = idColumn(sh, true);
  // 3) アプリID の右の 2 列に見出し。T 以降に逃げていた注記は消す
  if (hdr[idc] !== PHOTO_EXTRA[0] || hdr[idc + 1] !== PHOTO_EXTRA[1]) {
    sh.getRange(1, idc + 1, 1, 2).setValues([PHOTO_EXTRA]).setFontWeight("bold");
    sh.setColumnWidth(idc + 2, 320);
  }
  for (var c2 = idc + 2; c2 < hdr.length; c2++) if (hdr[c2].indexOf("A〜H") === 0) sh.getRange(1, c2 + 1).clearContent();
  return idc + 1;
}
function folderUnder(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function photoRoot() { return folderUnder(DriveApp.getRootFolder(), PHOTO_ROOT); }
function photoCheckDir() { return folderUnder(photoRoot(), PHOTO_CHECK_DIR); }

/* 写真の指紋（SHA-256 の 16 進）。同じ写真を 同じ種別に 2 回付ける・別の機械の記録に付ける ミスを止めるために、
   記録の photos[].h に残し、同じ指紋の写真が既にどこかの記録にあれば保存を断る（アプリ側も送る前に同じ検査をする） */
function photoHash(bytes) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes);
  return d.map(function (b) { b = (b + 256) % 256; return (b < 16 ? "0" : "") + b.toString(16); }).join("");
}
/* _app_db の巡回記録のうち、指紋 h の写真を持つものを探す（自分の記録 id は除く）。json に '"h":"…"' を含む行だけ読む */
function findPhotoByHash(h, skipId) {
  if (!h) return null;
  var sh = dbSheet(); var last = sh.getLastRow(); if (last < 2) return null;
  var v = sh.getRange(2, 1, last - 1, 6).getValues(); var key = '"h":"' + h + '"';
  for (var i = 0; i < v.length; i++) {
    if (String(v[i][0]) !== "weekly" || String(v[i][1]) === String(skipId)) continue;
    if (String(v[i][5]).indexOf(key) < 0) continue;
    var rec; try { rec = JSON.parse(v[i][5]); } catch (e) { continue; }
    var p = (rec.photos || []).filter(function (x) { return x.h === h; })[0];
    if (p) return { rec: rec, photo: p };
  }
  return null;
}
function addPhoto(me, id, data, mime, kind) {
  kind = kind === "after" ? "after" : "before";
  var row = findDbRow("weekly", id);
  if (!row) throw new Error("記録が見つかりません");
  var sh = dbSheet();
  var rec; try { rec = JSON.parse(sh.getRange(row, 6).getValue()); } catch (e) { rec = {}; }
  var owner = rec.by || rec.staff || "";
  if (me.role !== "admin" && owner && owner !== me.name) throw new Error("この記録は " + owner + " さんのものなので写真を付けられません");
  var b64 = String(data || "").replace(/^data:[^;]+;base64,/, "");
  if (!b64) throw new Error("写真のデータがありません");
  var bytes = Utilities.base64Decode(b64);
  if (bytes.length > PHOTO_MAX_BYTES) throw new Error("写真が大きすぎます（" + Math.round(bytes.length / 1024 / 1024) + "MB）");
  var h = photoHash(bytes);
  // 同じ記録の同じ種別に同じ写真は 2 回付けない。補充前と補充後が同じ写真なのは可（何も変えなかった訪問は同じ写真を上げる運用。2026-11-09）
  var same = (rec.photos || []).filter(function (p) { return p.h === h && (p.kind || "before") === kind; })[0];
  if (same) { rec.id = id; return { ok: true, rec: rec, photo: same, dup: true }; }   // 送り直し（応答だけ落ちた）なら成功扱いで返す（2026-11-13。以前はエラー）
  var other = findPhotoByHash(h, id);
  if (other) throw new Error("この写真は " + String(other.rec.week || "").slice(5).replace("-", "/") + " " + clean(other.rec.store) + "／" + clean(other.rec.machine) + " の" + PHOTO_KINDS[other.photo.kind || "before"] + "として保存済みです。同じ写真は 2 回付けられません");
  var ext = /png/i.test(mime || "") ? "png" : "jpg";
  var n = (rec.photos || []).filter(function (p) { return (p.kind || "before") === kind; }).length + 1;
  var day = String(rec.week || "").slice(0, 10) || Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  var name = day + "_" + clean(rec.store) + "_" + clean(rec.machine).replace(/[\/\\:*?"<>|]/g, "") + "_" + PHOTO_KINDS[kind] + n + "_" + id + "." + ext;
  var folder = folderUnder(folderUnder(photoRoot(), clean(rec.store) || "店舗不明"), day.slice(0, 7));
  var file = folder.createFile(Utilities.newBlob(bytes, ext === "png" ? "image/png" : "image/jpeg", name));
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  var p = { fid: file.getId(), url: "https://drive.google.com/file/d/" + file.getId() + "/view", at: nowIso(), by: me.name, kind: kind, h: h };
  rec.photos = (rec.photos || []).concat([p]);
  rec.id = id;
  sh.getRange(row, 4, 1, 3).setValues([[nowIso(), me.name, JSON.stringify(stripId(rec))]]);
  var ps = photoSheet();
  var r = appendValues(ps, [dateOf(rec.week), rec.store || "", rec.machine || "", rec.staff || "", PHOTO_KINDS[kind], p.url, p.fid, p.at], id);
  ps.getRange(r, 1).setNumberFormat("yyyy/mm/dd");
  return { ok: true, rec: rec, photo: p };
}

/* 自動チェックの結果を取り込む。_チェック結果 フォルダの JSON（1 回分）：
   { "checkedAt": "2026-10-08T22:10:00+09:00",
     "items": [ { "fid": "<DriveファイルID>", "emptyRooms": [5,6], "emptyCount": 2, "reportedPays": 2, "match": "一致|不一致|不明",
                  "popCount": 9, "score": 4, "note": "…", "competitor": "…" } ] }
   取り込んだファイルは名前の先頭に done_ を付ける（何度実行しても二重にならない） */
/* 一度だけ自動で行う保守（ローダー経由で push だけで走らせるため。済んだらスクリプト プロパティに記録して二度と走らない） */
/* 2026-12-14（菊地さん「売上の記録で下の3店舗の売上が倍？に過剰計上されてそうだから確認して直して」）
   石原さんの 12/2〜12/11 の記録（平尾 BOX・福大 カリーノIII・福大 ミニSP・下山門 カリーノIII・下山門 ミニSP）は、
   集金せず箱に貯めたお金の合計を「今日数えた売上（今回分）」に入れていたので、前回までの分を含んだ二重計上になっていた
   （11/30 の記録は正しく、12/2 以降は「前回の記録 ＋ 今回の分」。累計で約 48 万円の過大）。
   今回分 ＝ その日に数えた箱の合計 − 前回に数えた箱の合計（本人が数えた現金の差。カウンターの差 ×100 円と ±100 円で一致）に直し、
   記録（_app_db）・巡回ログ・部屋別ログを作り直す。本人の「⚠ 要確認」に出ていた売上の指摘カード（17 件）も消す（直したので）。
   maintenanceOnce_ から一度だけ実行（ScriptProperties ishiharaSales1214At）。2 回目以降は何もしない */
var ISHIHARA_FIX_1214 = [   // [記録ID, 今回分 AB, 今回分 CD, 今回分 BOX]（空文字＝その機械には無い欄）
  ["mx5qf08r3s9ro", "", "", 7600],  ["mx5sf7mgzkl67", "", "", 1200],  ["mx5speu6rcrky", 800, 600, ""],   ["mx5v82cfuou6r", "", "", 2400],  ["mx5vdutpexsev", 1100, 1700, ""],   // 12/2
  ["mx78ltg7jb8qa", "", "", 4400],  ["mx7bie0ir1id2", "", "", 2200],  ["mx7chixa0y3e1", 500, 1800, ""],  ["mx7dv9596ba00", "", "", 800],   ["mx7e0n452ri0j", 600, 200, ""],     // 12/3
  ["mxeah81b7luaw", "", "", 27400], ["mxebqkudfjcj5", "", "", 2800],  ["mxect9aczqd2n", 2400, 3700, ""], ["mxeepre19se3g", "", "", 11300], ["mxef13gjzkkor", 9900, 4000, ""],   // 12/8
  ["mxfqcjctvtavl", "", "", 4500],  ["mxfru714fnpb3", "", "", 500],   ["mxfscxqj934m0", 1100, 100, ""],  ["mxftqj763v4vw", "", "", 900],   ["mxftz9ylb6mof", 1100, 1300, ""],   // 12/9
  ["mxiev1jfh271b", "", "", 13500], ["mxihv52ip08l1", "", "", 900],   ["mxii8lgs6cd1z", 700, 1100, ""],  ["mxio3m7z42ru3", "", "", 4600]                                        // 12/11
];
var ISHIHARA_FIX_BY = "管理者（二重計上の補正）";
/* 2026-12-14 夜：同じ日の巡回でも同じ入れ方（箱の合計を今回分に）が続いたので、同じ方法で直す 4 件（12/14 の 3 件と、12/14 に追加された 12/11 下山門 ミニSP） */
var ISHIHARA_FIX_1214B = [
  ["mxn2iof776y9u", "", "", 9400],      // 12/14 平尾 BOX：85,600 − 76,200
  ["mxn4bhqkdmxys", "", "", 2600],      // 12/14 福大 カリーノIII：11,600 − 9,000
  ["mxn4kdbi7l345", 2100, 1800, ""],    // 12/14 福大 ミニSP：AB 9,100（91001 は打ち間違い）− 7,000、CD 9,500 − 7,700
  ["mxn7lckuk0svf", 7100, 2000, ""]     // 12/11 下山門 ミニSP（12/14 に追加）：AB 23,600 − 16,500、CD 17,600 − 15,600
];
function fixIshiharaSales1214_(budgetMs) { return fixIshiharaSales_(ISHIHARA_FIX_1214, budgetMs); }
function fixIshiharaSales1214b_(budgetMs) { return fixIshiharaSales_(ISHIHARA_FIX_1214B, budgetMs); }
function fixIshiharaSales_(FIX, budgetMs) {
  var sh = dbSheet(), docs = readAllDocs(), n = 0, skip = 0, miss = [], byId = {}, t0 = Date.now(), left = 0;
  docs.weekly.forEach(function (r) { byId[r.id] = r; });
  var list = FIX.filter(function (x) { if (!byId[x[0]]) { miss.push(x[0]); return false; } return true; })
    .sort(function (a, b) { return String(byId[a[0]].createdAt || "").localeCompare(String(byId[b[0]].createdAt || "")); });   // 古い順（累計を前から積み直す）
  for (var i = 0; i < list.length; i++) {
    var x = list[i], rec = byId[x[0]];
    var want = { sAB: x[1], sCD: x[2], sBox: x[3] };
    if (rec.editedBy === ISHIHARA_FIX_BY && rec.salesMode === "count" && JSON.stringify(rec.inSales || {}) === JSON.stringify(want)) { skip++; continue; }   // 前回の実行で直した分（1 回 6 分の制限で途中で止まることがある）
    if (budgetMs && Date.now() - t0 > budgetMs) { left = list.length - i; break; }
    var row = findDbRow("weekly", x[0]); if (!row) { miss.push(x[0]); continue; }
    rec.salesMode = "count"; rec.noSales = false; rec.inSales = want;
    rec.editedAt = nowIso(); rec.editedBy = ISHIHARA_FIX_BY;
    applySalesDelta(rec, docs.weekly); rewriteAutoMoney(rec);
    sh.getRange(row, 4, 1, 3).setValues([[nowIso(), "fix", JSON.stringify(stripId(rec))]]);
    rematerialize(rec, docs); n++;
  }
  if (n) bumpDbVersion_();
  if (left) { markMetricsDirty_(); return { done: false, msg: "直した " + n + " 件（済み " + skip + " 件）、残り " + left + " 件は次回" }; }
  // 同じ店舗・機械で、直した記録より後に登録されたもの（あれば）の累計を 10 分トリガーで作り直す
  var latest = {};
  list.forEach(function (x) { var r = byId[x[0]], k = r.store + "|" + r.machine; if (!latest[k] || String(r.createdAt || "") > latest[k]) latest[k] = String(r.createdAt || ""); });
  Object.keys(latest).forEach(function (k) { var sm = k.split("|"); queueRecompute_(sm[0], sm[1], latest[k]); });
  // 本人の「⚠ 要確認」に出ている売上の指摘（写真チェックの入力ミス疑いで、確認してほしいことに「売上」とあるもの）を既読にする
  var fixed = {}; list.forEach(function (x) { fixed[x[0]] = true; });
  var keys = {}, kc = 0;
  try {
    var ps = photoSheet(), xc = photoExtraCol_(ps), last = ps.getLastRow();
    if (xc && last >= 2) ps.getRange(2, 1, last - 1, xc + 1).getValues().forEach(function (r) {
      var fid = String(r[6] || ""), at = String(r[8] || "").slice(0, 10), app = String(r[xc - 2] || ""), iss = String(r[xc - 1] || ""), ask = String(r[xc] || "");
      if (fid && at && fixed[app] && iss === "はい" && /売上/.test(ask)) { keys["weekly/" + app + "/pc:" + fid + ":" + at] = todayStr_(); kc++; }
    });
    var who = (byId[list[0] && list[0][0]] || {}).by || "石原里基", sid = "issueDone-" + who;
    var cur = (docs.settings || []).filter(function (d) { return d.id === sid; })[0] || {};
    var merged = Object.assign({}, cur.keys || {}, keys), drow = findDbRow("settings", sid), now = nowIso();
    if (drow) sh.getRange(drow, 4, 1, 3).setValues([[now, "fix", JSON.stringify({ keys: merged })]]);
    else sh.appendRow(["settings", sid, now, now, "fix", JSON.stringify({ keys: merged })]);
  } catch (e) { Logger.log("fixIshiharaSales1214 issueDone: " + e); }
  markMetricsDirty_(); dropCache("photo_checks");
  return { done: true, msg: "直した " + n + " 件（済み " + skip + " 件）、指摘カードを消した " + kc + " 件" + (miss.length ? "／見つからない " + miss.join(",") : "") };
}
/* 2026-12-24（依頼㉙）菊地さん「追加した 3 店舗の過去のデータってなかったっけ？アプリに他の店舗同様、過去平均売上を入れてほしい」：
   12/17 追加の 3 店（筑紫野通比恵町店・博多区南五丁目店・福岡港店）は 過去他社データ に 2026/4〜8 の実績がある（運営者は阿部さん＝今の 5 店と同じ引継ぎ元）のに、
   店名の表記が違う 2 店（筑紫通比恵町店・博多南五丁目店）が拾えず、店舗マスタ F 列「引継ぎ前 月平均」も空・メモ「引継ぎ前の実績なし」のままだった。
   別名は STORE_ALIASES（readPastStores）で吸収。この一度だけの処理で
   (1) 過去他社データ P 列（備考）に「自社引継ぎ店（2026-12-17〜）」の印（表記が違う店は店舗マスタの名前も添える）、
   (2) 店舗マスタ F 列に月平均（稼働月の平均。51,720／57,620／80,660）、G 列のメモを「引継ぎ前 2026/4〜8 の実績あり」に、
   (3) 福岡港店のエリアを 福岡市博多区 → 福岡市中央区（実住所 中央区港3丁目。店舗マスタの誤記）、
   (4) 店舗マスタ G5:G6 の「=メーカー提供実績…」（文字列が数式扱いで #ERROR!）を文字列に直す。
   最後に stores のキャッシュを捨てる（次の bootstrap から 3 店の bench が届く）。何度走っても同じ結果 */
var NEW_STORES_1217 = ["筑紫野通比恵町店", "博多区南五丁目店", "福岡港店"];
var NEW_STORES_AREA_FIX = { "福岡港店": ["福岡市博多区", "福岡市中央区"] };
function fixNewStoresBench1224_() {
  var past = ss().getSheetByName("過去他社データ"), master = ss().getSheetByName("店舗マスタ");
  if (!past || !master) throw new Error("過去他社データ／店舗マスタ のタブが見つかりません");
  var pv = past.getDataRange().getValues(), hdr = pv[3] || [], mcols = [];
  hdr.forEach(function (h, i) { if (/^\d{4}-\d{2}$/.test(String(h).trim())) mcols.push(i); });
  var avg = {}, out = [], marked = 0;
  for (var r = 4; r < pv.length; r++) {
    var raw = clean(pv[r][2]), name = canonStore_(raw); if (!raw || NEW_STORES_1217.indexOf(name) < 0) continue;
    var vals = mcols.map(function (i) { var x = pv[r][i]; return (x === "" || x === null) ? null : parseFloat(String(x).replace(/,/g, "")); }).filter(function (x) { return x !== null && isFinite(x); });
    if (vals.length) avg[name] = Math.round(vals.reduce(function (a, b) { return a + b; }, 0) / vals.length);
    var memo = clean(pv[r][15]);
    if (memo.indexOf("自社引継ぎ店") < 0) {
      var add = "自社引継ぎ店（2026-12-17〜）" + (raw !== name ? "。店舗マスタ・アプリの表記は「" + name + "」" : "");
      past.getRange(r + 1, 16).setValue(memo ? memo + "。" + add : add); marked++;
    }
    out.push(name + (raw !== name ? "（過去他社データでは " + raw + "）" : "") + " " + vals.join("/") + " 平均 " + (avg[name] || "-"));
  }
  var mv = master.getDataRange().getValues(), fixed = 0, errFixed = 0, areaFixed = 0, missing = [];
  for (var m = 1; m < mv.length; m++) {
    var sn = clean(mv[m][0]); if (!sn) continue;
    var gCell = master.getRange(m + 1, 7), gf = gCell.getFormula();
    if (gf && /^=[^A-Za-z0-9(+\-'"]/.test(gf) && /^#/.test(String(gCell.getValue()))) { gCell.setValue(gf.slice(1)); errFixed++; }   // (4) 文字列が数式扱いになっていたメモ
    var af = NEW_STORES_AREA_FIX[sn];
    if (af && clean(mv[m][2]) === af[0]) { master.getRange(m + 1, 3).setValue(af[1]); areaFixed++; }                          // (3) エリアの誤記
    if (NEW_STORES_1217.indexOf(sn) < 0) continue;
    if (!avg[sn]) { missing.push(sn); continue; }
    var fCell = master.getRange(m + 1, 6);
    if (num(fCell.getValue()) !== avg[sn]) { fCell.setValue(avg[sn]); fCell.setNumberFormat("#,##0"); fixed++; }                // (2) 引継ぎ前 月平均
    var memoNew = "2026-12-17 追加（引継ぎ前 2026/4〜8 の実績あり：過去他社データ）";
    if (clean(gCell.getValue()) !== memoNew) gCell.setValue(memoNew);
  }
  dropCache("stores");
  return "過去他社データの印 " + marked + " 件／店舗マスタ 月平均 " + fixed + " 件・エリア " + areaFixed + " 件・#ERROR! のメモ " + errFixed + " 件" +
    (missing.length ? "／実績が見つからない " + missing.join(",") : "") + "：" + out.join("、");
}
/* 2026-12-19 菊地さん「南五丁目 BOX の枠数を 15 → 10 に直して」：実機は Keeper 5 ×2 の 10 枠。保存済みの記録から 11〜15 番（すべて空）を外す。
   以後の新しい記録は直前の記録の枠数（10）を引き継ぐ。中身のある枠が 11 番以降にあれば触らない */
var MINAMI5_FIX_BY = "管理者（枠数 10 に修正）";
function fixMinami5Slots_() {
  var sh = dbSheet(), docs = readAllDocs(), n = 0, kept = 0;
  docs.weekly.forEach(function (rec) {
    if (rec.store !== "博多区南五丁目店" || rec.machine !== "BOX（カリーノ10）") return;
    var sl = rec.slots || []; if (sl.length <= 10) return;
    var extra = sl.filter(function (x) { return num(x.i) > 10; });
    if (extra.some(function (x) { return clean(x.prize) || clean(x.filled) || x.out || x.ret; })) { kept++; return; }
    var row = findDbRow("weekly", rec.id); if (!row) return;
    rec.slots = sl.filter(function (x) { return num(x.i) <= 10; });
    rec.editedAt = nowIso(); rec.editedBy = MINAMI5_FIX_BY;
    sh.getRange(row, 4, 1, 3).setValues([[nowIso(), "fix", JSON.stringify(stripId(rec))]]); n++;
  });
  if (n) bumpDbVersion_();
  return "枠数を 10 にした記録 " + n + " 件" + (kept ? "／11 番以降に中身があり触らなかった " + kept + " 件" : "");
}
/* 2026-12-21（依頼㉖）スタッフ「南五丁目は箱が小さいのでピカチュウセレクションは 1 つで出す。今ある在庫で修正して」：
   博多区南五丁目店 BOX（カリーノ10）の保存済みの記録では、モンコレ ピカチュウセレクション① の枠が景品の既定（BOX 1 枠 3 こ）のまま pset/fset＝3 で保存されていた
   （12/17 入れた、12/18・12/19・12/21 取られた→入れた）。実際は 1 こずつなので、その店の記録の pset/fset を 1 に直し、景品原価（取られた枠 × 税込単価 × 入っていた個数）を計算し直す。
   在庫（在庫整理タブ・景品マスタ K 列）は pset/fset から作り直す（rebuildStock）。巡回ログ・部屋別ログ・景品実績の行は rematerialize。
   保存時の自動計算と一致しない原価（手入力）は変えずに報告だけ。何度走っても同じ結果（直し済みなら 0 件）。他店（竹下・平尾）の 3 こ入りは触らない */
var MINAMI5_PIKA = { store: "博多区南五丁目店", machine: "BOX（カリーノ10）", prize: "モンコレ ピカチュウセレクション①", set: 1, by: "自動修正（1 枠 1 こ）" };
function fixMinami5Pikachu_() {
  var T = MINAMI5_PIKA, sh = dbSheet(), docs = readAllDocs(), master = readPrizeMaster().rows;
  var app = {}; (docs.prizes || []).forEach(function (d) { if (d.name && !(d.name in app)) app[d.name] = d; });
  var sheet = {}; master.forEach(function (r) { if (r.name && !(r.name in sheet)) sheet[r.name] = r; });
  var opt = {}; (docs.settings || []).forEach(function (d) { if (d.id === "prizeOpt" && d.opts) opt = d.opts; });
  var setOf = function (n) { var p = app[n]; if (p && num(p.boxSet) > 1) return Math.round(num(p.boxSet)); var o = opt[n] || {}; if (num(o.boxSet) > 1) return Math.round(num(o.boxSet)); var s = sheet[n]; if (s && num(s.boxSet) > 1) return Math.round(num(s.boxSet)); return 1; };
  var unit = function (n) { var p = app[n] || sheet[n]; return p ? taxIn_(p.cost) : 0; };
  var psOf = function (sl) { return num(sl.pset) > 0 ? Math.round(num(sl.pset)) : setOf(clean(sl.prize)); };
  var fsOf = function (sl) { return num(sl.fset) > 0 ? Math.round(num(sl.fset)) : setOf(clean(sl.filled)); };
  var costOf = function (rec) { var t = 0; (rec.slots || []).forEach(function (sl) { if (!sl.out || !clean(sl.prize)) return; t += (unit(clean(sl.prize)) || 0) * psOf(sl); }); return Math.round(t); };
  var list = (docs.weekly || []).filter(function (r) { return r.store === T.store && r.machine === T.machine && (r.slots || []).length; })
    .sort(function (a, b) { return String(a.createdAt || "").localeCompare(String(b.createdAt || "")); });
  var n = 0, lines = [], kept = [];
  list.forEach(function (rec) {
    var before = costOf(rec), changed = [], outDelta = 0;   // outDelta＝取られた枠の個数を減らしたぶんの原価（税込）
    (rec.slots || []).forEach(function (sl) {
      if (clean(sl.prize) === T.prize) { var ps = psOf(sl); if (ps !== T.set) { changed.push("枠" + sl.i + (sl.out ? " 取られた" : sl.ret ? " 回収" : " 入っていた") + " ×" + ps + "→×" + T.set); if (sl.out) outDelta += unit(T.prize) * (ps - T.set); sl.pset = T.set; } }
      if (clean(sl.filled) === T.prize) { var fs = fsOf(sl); if (fs !== T.set) { changed.push("枠" + sl.i + " 入れた ×" + fs + "→×" + T.set); sl.fset = T.set; } }
    });
    if (!changed.length) return;
    var row = findDbRow("weekly", rec.id); if (!row) { kept.push(rec.id + " _app_db に行なし"); return; }
    var stored = Math.round(num(rec.cost)), after = costOf(rec), costNote;
    if (stored === before || stored === 0) { rec.cost = after; costNote = "原価 " + yen(stored) + "→" + yen(after) + " 円"; }   // 保存時の自動計算と一致 → 1 こ分で計算し直す
    else { rec.cost = Math.max(0, stored - Math.round(outDelta)); costNote = "原価 " + yen(stored) + "→" + yen(rec.cost) + " 円（保存時の自動計算 " + yen(before) + " と一致しないので、ピカチュウの差分 " + yen(outDelta) + " 円だけ引いた。全部計算し直すと " + yen(after) + " 円）"; kept.push(rec.week + " " + costNote); }   // 単価が変わった・手入力などで一致しないときは差分だけ
    rec.editedAt = nowIso(); rec.editedBy = T.by;
    var note = "ピカチュウセレクションは 1 枠 1 こに修正（" + changed.join("、") + "。2026-12-21 依頼㉖ 自動修正）";
    rec.memo = clean(rec.memo) ? clean(rec.memo) + " ／ " + note : note;
    sh.getRange(row, 4, 1, 3).setValues([[nowIso(), "fix", JSON.stringify(stripId(rec))]]);
    rematerialize(rec, docs); n++;
    lines.push(rec.week + " " + (rec.time || "") + " " + rec.id + "：" + changed.join("、") + "／" + costNote);
  });
  if (n) { bumpDbVersion_(); markMetricsDirty_(); try { rebuildStock(); } catch (e) { Logger.log("rebuildStock: " + e); } }
  return "直した " + n + " 件（南五丁目 BOX の記録 " + list.length + " 件）" + (lines.length ? "：" + lines.join("； ") : "") + (kept.length ? "／差分だけ引いた：" + kept.join("； ") : "");
}
/* 巡回ログに行が無い記録（id の一覧のうち）を作り直す。rematerialize は削除→追加なので、途中で実行が止まると行が消えたままになる */
function rematerializeMissing_(ids) {
  var log = ss().getSheetByName("巡回ログ"); if (!log) return "巡回ログなし";
  var idc = idColumn(log, false); if (!idc) return "ID 列なし";
  var last = log.getLastRow(), have = {};
  if (last >= 2) log.getRange(2, idc, last - 1, 1).getValues().forEach(function (r) { have[String(r[0])] = true; });
  var docs = readAllDocs(), byId = {}; docs.weekly.forEach(function (r) { byId[r.id] = r; });
  var done = [];
  ids.forEach(function (id) { if (have[id] || !byId[id]) return; rematerialize(byId[id], docs); done.push(id); });
  if (done.length) bumpDbVersion_();
  return "作り直した " + done.length + " 件" + (done.length ? "：" + done.join(",") : "");
}
function todayStr_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"); }
function maintenanceOnce_() {
  var pr = PropertiesService.getScriptProperties();
  if (!pr.getProperty("repairChainAt")) {           // 2026-10-13：景品名が空のまま保存された記録（10/9 下山門ミニSP など）の復元
    try { var m = repairChain(); pr.setProperty("repairChainAt", nowIso() + " " + String(m).slice(0, 200)); } catch (e) { Logger.log("repairChain: " + e); }
  }
  if (FREE_FIX.length && pr.getProperty("freeFixList") !== FREE_FIX.join("|")) {   // 2026-12-24（依頼㉘）：既存の 0 円の景品を「無料」に直す（菊地さんの確認後に FREE_FIX へ品名を入れる）
    try { var mF = markFreePrizes_(); pr.setProperty("freeFixList", FREE_FIX.join("|")); pr.setProperty("freeFixAt", nowIso() + " " + String(mF).slice(0, 400)); } catch (e) { Logger.log("markFreePrizes: " + e); pr.setProperty("freeFixErr", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("stockRebaseAt")) {           // 2026-10-15：在庫の定義を「倉庫＋機械の中」に変更 → 保存済みの棚卸の差を取り直す
    try { var m3 = rebaseStockCounts_(); pr.setProperty("stockRebaseAt", nowIso() + " " + String(m3).slice(0, 200)); } catch (e) { Logger.log("rebaseStockCounts: " + e); }
  }
  if (!pr.getProperty("masterStockFormula2At")) {   // 2026-11-12：景品マスタ「残り在庫」の数式を在庫の定義（買った − 累計払出 ± 棚卸の調整）に合わせる
    try { var m4 = upgradeStockFormulas(); pr.setProperty("masterStockFormula2At", nowIso() + " " + String(m4).slice(0, 200)); } catch (e) { Logger.log("upgradeStockFormulas: " + e); }
  }
  if (!pr.getProperty("anpanman72At")) {          // 2026-11-12：菊地さん「アンパンマンをアプリ外で 72 個発注した。在庫に足して（単価 545 変更なし）。全部そっちでやって」
    try { var m5 = addOffAppOrder_(); pr.setProperty("anpanman72At", nowIso() + " " + String(m5).slice(0, 200)); } catch (e) { Logger.log("addOffAppOrder: " + e); }
  }
  if (!pr.getProperty("anpanman72FixAt")) {       // 2026-11-12：菊地さん「発注日は 11/10 だったから直しといて」
    try { var m6 = fixOffAppOrders_(); pr.setProperty("anpanman72FixAt", nowIso() + " " + String(m6).slice(0, 200)); } catch (e) { Logger.log("fixOffAppOrders: " + e); }
  }
  if (!pr.getProperty("higashi1112FixAt")) {       // 2026-11-13（依頼⑩）：東平尾 11/12 09:45 の記録（4人機①）が 11/13 に 4人機② の内容で上書きされていたのを直す
    try { var m9 = fixHigashihirao1112_(); pr.setProperty("higashi1112FixAt", nowIso() + " " + String(m9).slice(0, 400)); } catch (e) { Logger.log("fixHigashihirao1112: " + e); pr.setProperty("higashi1112FixErr", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("exaImgFixAt")) {          // 2026-12-07（依頼㉕）：商品一覧 U 列の画像を画像一覧のファイル名から振り直す（PalVerse 19 商品のずれ）。以後は importPhotoChecks で 1 時間に 1 回
    try { var m10 = fixExaImages_(true); pr.setProperty("exaImgFixAt", nowIso() + " " + String(m10).slice(0, 400)); } catch (e) { Logger.log("fixExaImages: " + e); pr.setProperty("exaImgFixErr", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("ishiharaSales1214At")) {    // 2026-12-14：菊地さん「下の3店舗の売上が倍に過剰計上されてそうだから確認して直して」→ 石原さんの 12/2〜12/11 の 24 件（箱の合計を今回分に入れた二重計上）を直す
    // 1 回の実行は 150 秒まで（10 分トリガー全体の 6 分制限に収める）。残りは次回の実行で続きから。全部終わったときだけ At を立てる
    try { var m11 = fixIshiharaSales1214_(150000); pr.setProperty(m11.done ? "ishiharaSales1214At" : "ishiharaSales1214Progress", nowIso() + " " + String(m11.msg).slice(0, 400)); } catch (e) { Logger.log("fixIshiharaSales1214: " + e); pr.setProperty("ishiharaSales1214Err", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (pr.getProperty("ishiharaSales1214At") && !pr.getProperty("ishiharaSales1214bAt")) {   // 2026-12-14 夜：同じ日に続いた 4 件も同じ方法で直す
    try { var m13 = fixIshiharaSales1214b_(150000); pr.setProperty(m13.done ? "ishiharaSales1214bAt" : "ishiharaSales1214bProgress", nowIso() + " " + String(m13.msg).slice(0, 400)); } catch (e) { Logger.log("fixIshiharaSales1214b: " + e); pr.setProperty("ishiharaSales1214bErr", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (pr.getProperty("ishiharaSales1214bAt") && !pr.getProperty("ishiharaSales1214bLogAt")) {
    try { var m14 = rematerializeMissing_(ISHIHARA_FIX_1214B.map(function (x) { return x[0]; })); pr.setProperty("ishiharaSales1214bLogAt", nowIso() + " " + String(m14).slice(0, 300)); } catch (e) { Logger.log("rematerializeMissing b: " + e); }
  }
  if (pr.getProperty("ishiharaSales1214At") && !pr.getProperty("ishiharaSales1214LogAt")) {   // 2026-12-14：上の修正が 6 分制限で途中で止まったとき、巡回ログ・部屋別ログの行が消えたまま（削除→追加の間で止まった）になった記録を作り直す
    try { var m12 = rematerializeMissing_(ISHIHARA_FIX_1214.map(function (x) { return x[0]; })); pr.setProperty("ishiharaSales1214LogAt", nowIso() + " " + String(m12).slice(0, 300)); } catch (e) { Logger.log("rematerializeMissing: " + e); }
  }
  if (!pr.getProperty("newStoresBench1224At")) {  // 2026-12-24（依頼㉙）：12/17 追加の 3 店に引継ぎ前（2026/4〜8）の実績をつなぐ（過去他社データの印・店舗マスタ F 列の月平均・福岡港店のエリア）
    try { var m18 = fixNewStoresBench1224_(); pr.setProperty("newStoresBench1224At", nowIso() + " " + String(m18).slice(0, 900)); } catch (e) { Logger.log("fixNewStoresBench1224: " + e); pr.setProperty("newStoresBench1224Err", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("minami5Slots1219At")) {    // 2026-12-19：菊地さん「南五丁目 BOX の枠数を 15 → 10 に直して」
    try { var m15 = fixMinami5Slots_(); pr.setProperty("minami5Slots1219At", nowIso() + " " + String(m15).slice(0, 300)); } catch (e) { Logger.log("fixMinami5Slots: " + e); pr.setProperty("minami5Slots1219Err", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("boxMemo1221At")) {         // 2026-12-21（依頼㉗）：BOX のメモ（auto）の「出 ○○1」を「出 ○○ 1枠（3こ）」に。_app_db と巡回ログのメモ列を書き換える（1 回 150 秒まで、残りは次回）
    try { var m17 = fixBoxAutoMemo_(150000); pr.setProperty(m17.done ? "boxMemo1221At" : "boxMemo1221Progress", nowIso() + " " + String(m17.msg).slice(0, 900)); } catch (e) { Logger.log("fixBoxAutoMemo: " + e); pr.setProperty("boxMemo1221Err", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("zeroStock1224At")) {     // 2026-12-24（依頼㉜）：在庫がマイナスの 2 景品（たまごっちみずいろ・ちいかわバスフィズ）を菊地さん確認「実際の在庫 0」で「数えた数 0」の棚卸 1 件にする
    try { var m19 = fixZeroStock1224_(); pr.setProperty("zeroStock1224At", nowIso() + " " + String(m19).slice(0, 900)); } catch (e) { Logger.log("fixZeroStock1224: " + e); pr.setProperty("zeroStock1224Err", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("minami5Pika1221At")) {     // 2026-12-21（依頼㉖）：南五丁目 BOX のピカチュウセレクションは 1 枠 1 こ → 保存済みの記録の個数・原価を直す
    try { var m16 = fixMinami5Pikachu_(); pr.setProperty("minami5Pika1221At", nowIso() + " " + String(m16).slice(0, 900)); } catch (e) { Logger.log("fixMinami5Pikachu: " + e); pr.setProperty("minami5Pika1221Err", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("taxBasisAt")) {            // 2026-11-13：菊地さん「景品の表示を全て税込に。個店は税込で入力、インフィニティは税抜で混ざっている」→ 個店の単価を税抜に換算して 1 つの基準（D 列＝税抜）にそろえる
    try { var m7 = normalizeMasterTax_(true); pr.setProperty("taxBasisAt", nowIso() + " " + String(m7).slice(0, 300)); } catch (e) { Logger.log("normalizeMasterTax: " + e); }
  }
  if (pr.getProperty("taxBasisAt") && !pr.getProperty("weeklyCostTaxAt")) {   // 2026-11-13：保存済みの巡回記録の景品原価を税込で計算し直す（上の換算のあと）
    try { var m8 = recomputeWeeklyCostsTax_(); pr.setProperty("weeklyCostTaxAt", nowIso() + " " + String(m8).slice(0, 300)); } catch (e) { Logger.log("recomputeWeeklyCostsTax: " + e); }
  }
  if (pr.getProperty("weeklyCostTaxAt") && pr.getProperty("higashi1112FixAt") && !pr.getProperty("prizeStatsRebuild2At")) {   // 2026-11-13：タイムアウトで 41 行で止まっていた景品実績を一括書き込みで作り直す（上の 2 つのあと）
    try { var m10 = rebuildPrizeStats(); pr.setProperty("prizeStatsRebuild2At", nowIso() + " " + String(m10).slice(0, 200)); } catch (e) { Logger.log("rebuildPrizeStats: " + e); }
  }
  if (!pr.getProperty("stockAcctTriggerAt")) {      // 2026-11-19（依頼⑬）：在庫会計タブの基準日を変えたときに作り直す onEdit トリガーを一度だけ入れる（タブ自体は 10 分ごとの rebuildStockAcct が作る）
    try { var m11 = installStockAcctTrigger_(); pr.setProperty("stockAcctTriggerAt", nowIso() + " " + String(m11).slice(0, 200)); } catch (e) { Logger.log("installStockAcctTrigger: " + e); pr.setProperty("stockAcctTriggerErr", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (!pr.getProperty("pikachuMergeAt")) {          // 2026-10-14：菊地さん「ピカチュウセレクションは モンコレ ピカチュウセレクション① と同じ。BOX は 3 個セット、4人機と BOX の両方に入れる」
    try { var m2 = mergePikachu_(); pr.setProperty("pikachuMergeAt", nowIso() + " " + String(m2).slice(0, 200)); } catch (e) { Logger.log("mergePikachu: " + e); }
  }
  if (!pr.getProperty("eh20261120_1At")) {          // 2026-11-27（依頼⑱）：手で送った下書き EH-20261120-1 を ④ と同じく「発注済み＋発注履歴＋景品マスタ」に（菊地さん「④ を君が押して」）
    try { var m12 = registerManualSentOrders_(); pr.setProperty("eh20261120_1At", nowIso() + " " + String(m12).slice(0, 400)); } catch (e) { Logger.log("registerManualSentOrders: " + e); pr.setProperty("eh20261120_1Err", nowIso() + " " + String(e).slice(0, 300)); }
  }
  if (pr.getProperty("eh20261120_1At") && !pr.getProperty("eh20261120_1TzFixAt")) {   // 2026-11-27：上の初回実行が書いた発注履歴の日時（タイムゾーンずれ）を直す
    try { var m13 = fixManualSentHistoryTz_(); pr.setProperty("eh20261120_1TzFixAt", nowIso() + " " + String(m13).slice(0, 200)); } catch (e) { Logger.log("fixManualSentHistoryTz: " + e); }
  }
  if (!pr.getProperty("takeshita1130FixAt")) {       // 2026-12-07（依頼㉓）：竹下 BOX 11/30 の 3,600 円は「集金（11/25）後の箱の合計」だった → 今回分 1,100 円に直し、あとの記録の累計を付け替える
    try { var m14 = fixTakeshita1130_(); pr.setProperty("takeshita1130FixAt", nowIso() + " " + String(m14).slice(0, 400)); } catch (e) { Logger.log("fixTakeshita1130: " + e); pr.setProperty("takeshita1130FixErr", nowIso() + " " + String(e).slice(0, 300)); }
  }
}
/* 2026-12-07（依頼㉓）：博多竹下2丁目店 BOX（カリーノ4）11/30 10:54（柳瀬さん、mx2m7iaqrr8rv）。
   11/25 11:51 に集金（石原さん。BOX の累計 29,500）。11/30 に柳瀬さんが入れた 3,600 円は「集金してからの箱の合計」で、11/26 の 700 ＋ 11/28 の 1,800 ＝ 2,500 円を含んでいた。
   機械の累計として扱われ、前回 32,300 より小さいのでリセット扱い → 今回分 3,600 円（36 回。カウンターの差は 8864→8875 の 11 回）。
   12/7 時点で箱に実際に入っているお金は 9,800 円、アプリの「箱の合計（集金してから）」の基準は 12,300 円で 2,500 円ずれていた（菊地さん確認）。
   直し方（一度だけ。ScriptProperties takeshita1130FixAt、失敗時 takeshita1130FixErr）：
   記録の入れ方を「箱の合計（集金してから）」（salesMode:"since"、inSince.sBox 3,600、sinceDate 2026-11-25）に直して applySalesDelta で計算し直す
   → 今回分 ＝ 3,600 − 2,500 ＝ 1,100 円、累計 ＝ 32,300 ＋ 1,100 ＝ 33,400。あとの count の記録（12/01〜）は今回分そのまま・累計だけ付け替え（recomputeLater_。依頼⑲と同じ）。
   巡回ログ・部屋別ログ・景品実績の行は rematerialize／recomputeLater_ が作り直す。11 月の竹下の売上は 2,500 円減る。何度走っても同じ結果（直し済みなら何もしない） */
var TAKESHITA_1130 = {
  id: "mx2m7iaqrr8rv", store: "博多竹下2丁目店", machine: "BOX（カリーノ4）", week: "2026-11-30", inBox: 3600, sinceDate: "2026-11-25", expect: 1100,
  memo: "11/30 は集金（11/25）のあとの箱の合計 3,600 円を機械の累計として入力していたため、入れ方を「箱の合計（集金してから）」に直し、今回分を 1,100 円（＝3,600 − 11/26 700 − 11/28 1,800。カウンターの差 11 回と一致）に修正（2026-12-07 菊地さん確認・自動修正）"
};
function fixTakeshita1130_() {
  var T = TAKESHITA_1130, docs = readAllDocs(), sh = dbSheet(), now = nowIso(), who = "自動修正";
  var X = docs.weekly.filter(function (r) { return r.id === T.id; })[0];
  if (!X) return "対象の記録 " + T.id + " が無いので何もしない";
  if (X.salesMode === "since" && num((X.inSince || {}).sBox) === T.inBox) return "直し済み（" + T.id + " 今回分 " + yen(X.sBox) + " 円・累計 " + yen(cumOf(X).sBox) + " 円）";
  if (X.store !== T.store || X.machine !== T.machine || X.week !== T.week || X.salesMode || num(X.sBox) !== T.inBox) {
    return "想定と違う状態（" + X.store + " " + X.machine + " " + X.week + " salesMode=" + (X.salesMode || "") + " sBox=" + X.sBox + "）なので何もしない";
  }
  var monthTotal = function (m) { return docs.weekly.filter(function (r) { return r.store === T.store && String(r.week || "").indexOf(m) === 0; }).reduce(function (a, r) { return a + num(r.sales); }, 0); };
  var sinceTotal = function () { return docs.weekly.filter(function (r) { return r.store === T.store && r.machine === T.machine && String(r.week || "") > T.sinceDate; }).reduce(function (a, r) { return a + num(r.sBox); }, 0); };
  var before = { s1130: num(X.sBox), nov: monthTotal("2026-11"), dec: monthTotal("2026-12"), since: sinceTotal() };
  // 計算し直し（書き込む前に期待どおりか確かめる。違えば何も書かない）
  var Xn = Object.assign({}, X, { salesMode: "since", inSince: { sAB: "", sCD: "", sBox: T.inBox }, sinceDate: T.sinceDate,
    memo: [X.memo, T.memo].filter(Boolean).join(" ｜ "), editedAt: now, editedBy: who });
  var trial = docs.weekly.map(function (r) { return r.id === X.id ? Xn : r; });
  applySalesDelta(Xn, trial); rewriteAutoMoney(Xn);
  if (num(Xn.sBox) !== T.expect) return "計算し直すと今回分が " + yen(Xn.sBox) + " 円になる（期待 " + yen(T.expect) + " 円）ので何も書かない。前の記録が変わっていないか確認";
  var row = findDbRow("weekly", X.id); if (!row) throw new Error("_app_db に " + X.id + " の行が無い");
  docs.weekly = trial;
  sh.getRange(row, 4, 1, 3).setValues([[now, who, JSON.stringify(stripId(Xn))]]);
  rematerialize(Xn, docs);                                                       // 巡回ログ・部屋別ログ・景品実績の行を作り直す
  var later = recomputeLater_(T.store, T.machine, Xn.createdAt, Xn.id, docs);   // あとの訪問：今回分そのまま、累計だけ付け替え
  markMetricsDirty_();
  var after = { nov: monthTotal("2026-11"), dec: monthTotal("2026-12"), since: sinceTotal() };
  var msg = "竹下 BOX 11/30：今回分 " + yen(before.s1130) + " → " + yen(Xn.sBox) + " 円（累計 " + yen(cumOf(Xn).sBox) + "）。"
    + "集金（" + T.sinceDate + "）後の記録の合計 " + yen(before.since) + " → " + yen(after.since) + " 円。"
    + "竹下の売上 11 月 " + yen(before.nov) + " → " + yen(after.nov) + " 円、12 月 " + yen(before.dec) + " → " + yen(after.dec) + " 円。"
    + "あとの記録 " + later.length + " 件の累計を付け替え（" + later.map(function (r) { return (r.week || "") + " " + yen(r.sBox) + "→累計 " + yen(cumOf(r).sBox); }).join("、") + "）";
  Logger.log(msg); return msg;
}
/* アプリ外で発注した追加仕入れを、アプリの景品登録と同じ形で入れる（2026-11-12 菊地さん：アンパンマン 72 個・単価 545）。
   クラウド側からスプシに直接書けず、PIN を使った API 呼び出しもしないので、push だけで一度だけ走るここに入れる。
   addDoc と同じ道（_app_db ＋ 景品マスタに同名の新しい行（アプリID 付き）＋ 在庫作り直し）を通るので、既存の行（買った 35）はそのまま、合計 107 になる。
   同じメモの登録がすでにあれば何もしない（二重計上しない） */
var OFF_APP_ORDERS = [
  { name: "アンパンマン", vendor: "株式会社インフィニティ", use: "4人機用", cost: 545, qty: 72, buyDate: "2026-11-10", by: "菊地翔平",
    memo: "アプリ外発注 2026-11-12：追加分 72 個 @545（菊地さんの依頼で自動登録。発注日が違えば仕入日を直す）",
    fix: { buyDate: "2026-11-10", memo: "アプリ外発注（発注日 2026-11-10）：追加分 72 個 @545（菊地さんの依頼で 11/12 に自動登録）" } }   // 2026-11-12 菊地さん「発注日は 11/10」
];
/* 登録済みの OFF_APP_ORDERS の仕入日・メモを直す（fix があるものだけ。_app_db の記録と景品マスタの同じ行（アプリID）の 仕入日・メモ）。再実行しても同じ結果 */
function fixOffAppOrders_() {
  var docs = readAllDocs(), done = [];
  var ps = ss().getSheetByName("景品マスタ"), idc = ps ? idColumn(ps, false) : 0, pm = ps ? headerMap_(ps) : {};
  OFF_APP_ORDERS.forEach(function (o) {
    if (!o.fix) return;
    (docs.prizes || []).forEach(function (d) {
      if (clean(d.name) !== o.name || String(d.memo || "").indexOf("アプリ外発注") !== 0) return;
      if (d.buyDate === o.fix.buyDate && d.memo === o.fix.memo) { done.push(d.id + "：直し済み"); return; }
      var row = findDbRow("prizes", d.id); if (!row) return;
      var rec = Object.assign({}, d, o.fix); rec.editedAt = nowIso(); rec.editedBy = o.by;
      dbSheet().getRange(row, 4, 1, 3).setValues([[nowIso(), o.by, JSON.stringify(stripId(rec))]]);
      if (ps && idc && ps.getLastRow() >= 2) {
        var ids = ps.getRange(2, idc, ps.getLastRow() - 1, 1).getValues();
        for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(d.id)) {
          writePrizeExtras_(ps, i + 2, rec);
          var mc = hcol_(pm, "メモ"); if (mc) ps.getRange(i + 2, mc).setValue(o.fix.memo);
          break;
        }
      }
      done.push(d.id + "：仕入日 " + (d.buyDate || "") + "→" + o.fix.buyDate);
    });
  });
  dropCache("sheet_master"); markMetricsDirty_();
  var msg = done.join("、") || "対象なし"; Logger.log(msg); return msg;
}
function addOffAppOrder_() {
  var docs = readAllDocs(), done = [];
  OFF_APP_ORDERS.forEach(function (o) {
    var dup = (docs.prizes || []).some(function (p) { return clean(p.name) === o.name && String(p.memo || "").indexOf(o.memo.slice(0, 20)) === 0; });
    if (dup) { done.push(o.name + "：登録済み"); return; }
    var rec = { name: o.name, vendor: o.vendor, cost: o.cost, qty: o.qty, use: o.use, costRate: 0, rateN: 0, retail: 0, proof: "", memo: o.memo, staff: o.by,
                buyDate: o.buyDate, deliveryDate: "", store: "共通", buyer: o.by, boxSet: 1 };
    var r = addDoc({ name: o.by, role: "admin" }, "prizes", rec);
    done.push(o.name + " " + o.qty + " 個を登録（" + r.rec.id + "）");
  });
  var msg = done.join("、") || "対象なし"; Logger.log(msg); return msg;
}
/* ===================== 2026-11-27（依頼⑱）：手で送った下書き EH-20261120-1 を「発注済み＋景品マスタ登録」に（スプシのメニュー ④ の代行） =====================
   起きたこと：11/20 10:06 に おかわり 2 商品（NICIビーンバッグキーリング売れ筋BEST14 84 個・ミニミニChibiぬいぐるみマスコット・サンリオキャラ② 96 個）の下書き（EH-20261120-1）を
   Mac が作り、菊地さんが手で送って商品は 11/27 に届いた。しかし Mac の送信済み検知（tools/examuse check_sent）が拾わず、商品一覧は「下書き作成」のまま・景品マスタに行が無い
   （在庫未計上）・仕入れアプリで「📦 受け取った」が押せない。同日の EH-20261120-2 は検知済み。菊地さん「④ を君が押して」。
   やること（④・送信済み検知 _check_one と同じ 4 点。一度だけ・何度走っても同じ結果）：
   ①商品一覧 S 発注状況を「発注済 2026-11-20 (EH-20261120-1)」に（その番号の「下書き作成」の行だけ。すでに発注済なら触らない）
   ②発注履歴の先頭（2 行目）に送信区分「送信（下書きから手動）」で商品ごとに 1 行（Mac と同じ 11 列。その番号の「送信」行がすでにあれば足さない）
   ③景品マスタ（このスプシ）に同名の行の直下に 1 行ずつ挿入（A 品名・B 仕入先・C 機械タイプ・D 税抜単価・F 数量・L メモ・O 商品キー・P 仕入日。Mac の master_append と同じ列。
     メモにその番号がある同名の行があれば足さない＝菊地さんが先に ④ を押していても二重にならない）
   ④発注要求の行を状態「完了（送信済）」にして結果欄に追記（メニュー ④ の候補から外す）。
   メールは送らない・Mac の db.json は触らない（Mac がいつか同じメールを検知しても、商品一覧が「発注済」なので「記録のみ」になる） */
var MANUAL_SENT_ORDERS = [
  { no: "EH-20261120-1", date: "2026-11-20", sentAt: "2026-11-20 10:06", reqId: "R20261120100336", file: "発注書_20261120_1.xlsx", person: "菊地翔平",
    mode: "送信済（下書きから手動送信・代行登録）", by: "菊地翔平" }
];
function exaTz_() { try { return exaSs().getSpreadsheetTimeZone() || "Asia/Tokyo"; } catch (e) { return "Asia/Tokyo"; } }
/* 2026-11-27 18:44 の初回実行で、発注履歴 A 列を Asia/Tokyo の Date で書いたため、スプシ（別のタイムゾーン）では 11/19 17:06 と表示された。
   その番号の「送信」行の日時をスプシのタイムゾーンで書き直す（何度走っても同じ結果） */
function fixManualSentHistoryTz_() {
  var hist = exaSs().getSheetByName("発注履歴"); if (!hist) return "発注履歴なし";
  var v = hist.getDataRange().getValues(), n = 0, tz = exaTz_();
  MANUAL_SENT_ORDERS.forEach(function (o) {
    var when = Utilities.parseDate(o.sentAt, tz, "yyyy-MM-dd HH:mm");
    for (var i = 1; i < v.length; i++) if (clean(v[i][1]) === o.no && String(v[i][2] || "").indexOf("送信") >= 0) { hist.getRange(i + 1, 1).setValue(when).setNumberFormat("yyyy-mm-dd h:mm"); n++; }
  });
  return "発注履歴の日時を " + n + " 行書き直し（" + tz + "）";
}
function registerManualSentOrders_() {
  var out = [], tz = "Asia/Tokyo", today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  var x = exaSs(), items = x.getSheetByName("商品一覧"), hist = x.getSheetByName("発注履歴"), rq = x.getSheetByName("発注要求");
  if (!items || !hist || !rq) throw new Error("仕入れ想定商品スプシのタブ（商品一覧・発注履歴・発注要求）が見つかりません");
  var ps = ss().getSheetByName("景品マスタ"); if (!ps) throw new Error("景品マスタがありません");
  MANUAL_SENT_ORDERS.forEach(function (o) {
    var msg = [o.no], label = "発注済 " + o.date + " (" + o.no + ")";
    // 発注要求の行（内容 JSON ＝ 発注した商品。④ と同じ材料）
    var rv = rq.getDataRange().getValues(), rqRow = 0, list = [];
    for (var i = 1; i < rv.length; i++) if (clean(rv[i][0]) === o.reqId || clean(rv[i][7]) === o.no) { rqRow = i + 1; break; }
    if (!rqRow) { out.push(o.no + "：発注要求に行が無い → 何もしない"); return; }
    try { list = JSON.parse(String(rv[rqRow - 1][8] || "[]")); } catch (e) { list = []; }
    if (!list.length) { out.push(o.no + "：発注要求の内容(JSON)が読めない → 何もしない"); return; }
    // ① 商品一覧：下書き作成 → 発注済（行の ハーフ・注意・機械タイプ・備考 は景品マスタのメモに使う）
    var ncol = Math.max(items.getLastColumn(), EXA.raw), marked = 0, rows = {};
    list.forEach(function (it) {
      var row = exaRowByKey(items, it.key); if (!row) { msg.push(it.name + "：商品一覧に無い"); return; }
      var r = items.getRange(row, 1, 1, ncol).getValues()[0]; rows[it.key] = r;
      var st = clean(r[EXA.status - 1]);
      if (/発注済/.test(st)) return;                                  // すでに発注済（④ 済み）
      if (st.indexOf(o.no) < 0 || !/下書き作成/.test(st)) { msg.push(it.name + "：発注状況「" + st + "」が " + o.no + " の下書きではないので触らない"); return; }
      items.getRange(row, EXA.status).setValue(label); marked++;
    });
    msg.push("商品一覧 " + marked + " 行を発注済に");
    // ② 発注履歴：先頭に挿入（Mac の G.history と同じ列。すでに「送信」行があれば足さない）
    var hv = hist.getDataRange().getValues(), has = false;
    for (var j = 1; j < hv.length; j++) if (clean(hv[j][1]) === o.no && String(hv[j][2] || "").indexOf("送信") >= 0) { has = true; break; }
    if (has) msg.push("発注履歴は登録済み");
    else {
      var when = Utilities.parseDate(o.sentAt, exaTz_(), "yyyy-MM-dd HH:mm");   // 仕入れ想定商品スプシのタイムゾーン（Asia/Tokyo ではない）で読ませる。Mac は文字列で書くのでスプシ側の解釈になる
      var hrows = list.map(function (it) { return [when, o.no, "送信（下書きから手動）", it.name, it.code || "", num(it.cases), num(it.pcs), num(it.price), num(it.amount), o.file, o.person]; });
      hist.insertRowsBefore(2, hrows.length);
      hist.getRange(2, 1, hrows.length, 11).setValues(hrows);
      hist.getRange(2, 1, hrows.length, 1).setNumberFormat("yyyy-mm-dd h:mm");
      hist.getRange(2, 8, hrows.length, 2).setNumberFormat("#,##0");
      msg.push("発注履歴 " + hrows.length + " 行追加");
    }
    // ③ 景品マスタ：同名の最後の行の直下に挿入（Mac の master_append と同じ列・メモの書式）
    var pm = headerMap_(ps), cMemo = hcol_(pm, "メモ"), cKey = hcol_(pm, "商品キー"), cBuy = hcol_(pm, "仕入日"), added = 0;
    var vendor = clean(exaSetting("発注先会社名")) || "株式会社インフィニティ";
    list.forEach(function (it) {
      var name = clean(it.name); if (!name) return;
      var av = ps.getRange(1, 1, ps.getLastRow(), Math.max(cMemo, 1)).getValues(), lastSame = 0, dup = false, lastFilled = 1;
      for (var k = 1; k < av.length; k++) {
        if (clean(av[k][0]) !== "") lastFilled = k + 1;
        if (clean(av[k][0]) !== name) continue;
        lastSame = k + 1;
        if (cMemo && String(av[k][cMemo - 1] || "").indexOf(o.no) >= 0) dup = true;
      }
      if (dup) { msg.push(name + "：景品マスタに登録済み"); return; }
      var r0 = rows[it.key] || [];
      var half = clean(r0[EXA.half - 1] || ""), caution = clean(r0[EXA.caution - 1] || ""), kind = clean(it.kind || r0[EXA.machine - 1] || "");
      var casesTxt = (num(it.cases) === 0.5 ? "0.5" : String(num(it.cases))) + "ケース";
      var memo = "発注No " + o.no + "（" + o.date.replace(/-/g, "/") + "・" + o.mode + "） / " + casesTxt;
      if (half) memo += " / ハーフ" + (/不可|NG|×/.test(half) ? "不可" : /可|OK|○/.test(half) ? "可" : half);
      if (caution) memo += " / 注意: " + caution;
      var om = clean(it.memo || r0[EXA.memo - 1] || ""); if (om) memo += " / " + om;
      var row;
      if (lastSame) { ps.insertRowAfter(lastSame); row = lastSame + 1; }
      else { row = lastFilled + 1; if (row > ps.getMaxRows()) ps.insertRowsAfter(ps.getMaxRows(), 10); }
      ps.getRange(row, 1, 1, 6).setValues([[name, vendor, kind, num(it.price), "", num(it.pcs)]]);
      ps.getRange(row, 4).setNumberFormat("#,##0.##");
      if (cMemo) ps.getRange(row, cMemo).setValue(memo);
      if (cKey) ps.getRange(row, cKey).setValue(it.key);
      if (cBuy) ps.getRange(row, cBuy).setValue(dateOf(o.date)).setNumberFormat("yyyy/mm/dd");
      added++;
    });
    msg.push("景品マスタ " + added + " 行追加");
    // ④ 発注要求：状態を「完了（送信済）」に（メニュー ④ の候補から外す）
    var st0 = clean(rv[rqRow - 1][2]);
    if (st0 === "完了") {
      rq.getRange(rqRow, 3).setValue("完了（送信済）");
      rq.getRange(rqRow, 7).setValue(clean(rv[rqRow - 1][6]) + " ／ " + today + " 下書きの手動送信を代行登録（クレーンログ Apps Script・景品マスタ " + added + " 行追加）");
      msg.push("発注要求を完了（送信済）に");
    } else msg.push("発注要求は「" + st0 + "」のまま");
    out.push(msg.join("、"));
  });
  try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {}
  dropCache("sheet_master"); markMetricsDirty_();
  try { rebuildStock(); } catch (e) { Logger.log("rebuildStock: " + e); }
  var res = out.join(" ／ "); Logger.log(res); return res;
}
/* ===================== 2026-11-13（依頼⑩）：博多東平尾1丁目店 11/12〜13 の記録の取り違えを直す =====================
   起きたこと（_app_db・写真タブ・石原さんの記録の prevId から確定）：
   - 11/12 09:45 柳瀬さんが 4人機① を記録（累計 AB14,200／CD22,800。写真 3 枚：①の前後＋②の 1 枚）。10:00 に 4人機② を記録（累計 21,000／14,600）。
   - 11/12 17:29 石原さんの 4人機①（補充だけ）は 09:45 の記録を前回にした（prevId＝mwctttb56fc36、累計 14,200／22,800 を持ち越し）。
   - 11/13 12:17 柳瀬さんが 09:45 の記録を ✎ で開き、機械を 4人機② に変えて 11/13 の②の内容（累計 21,800／15,600、A まっくろモンスター→FUGGLER、写真 2 枚）で保存。
     → サーバーは「11/12 09:45 の②の記録」として差分を計算（4,200 円）、10:00 の記録は前回が 21,800 になって累計が小さいのでリセット扱い（35,600 円）。
       4人機① の 11/12 朝の記録は消え、石原さんの記録は②の記録を前回に持ったまま残った。
   直し方（一度だけ。ScriptProperties higashi1112FixAt）：
   1. mwctttb56fc36 を 11/12 09:45 の 4人機① の記録に戻す。部屋は 11/11 の記録（到着時の景品・残り）と 石原さんの記録の「補充前数」（＝この記録のあとの残り）から復元。
      カウンターは 石原さんの行の「カウンター差」から逆算（C は 3941 で入力ミスのため空欄）。累計 A＋B 14,200 はそのまま、C＋D は入力 22,800 が前日 23,000 より小さいので前回のまま（今回分 0）。
      写真は①の 2 枚を残し、②の 1 枚（09:46:19）は 10:00 の②の記録の「補充前」へ。
   2. 11/13 12:17 の②の内容は新しい記録（11/13 12:17、柳瀬さん、写真 2 枚）に移す。部屋の景品名・残りは 10:00 の記録の帰るときの状態に合わせる
      （B しろたん／D ミニミニ に入れ替わっているため）。A は回収 46 が記録上の残り 41 を超えるので「数え直し 46」として扱う（補充 FUGGLER 18 → 残り 18）。
      柳瀬さんがすでに 11/13 の②を登録し直していれば、新しい記録は作らず、写真 2 枚だけその記録に付ける。
   3. ①（石原さん 11/12・柳瀬さん 11/13）と ②（10:00・11/13）の差分と各タブの行を作り直す。写真タブの行のアプリID・機械・訪問日を付け替える。在庫も作り直す */
var HIGASHI_FIX = {
  store: "博多東平尾1丁目店", staff: "柳瀬百香",
  x: "mwctttb56fc36",          // 11/12 09:45：もともと 4人機①。11/13 に②の内容で上書きされた
  r1000: "mwcucjl529xqt",      // 11/12 10:00 4人機②（正）
  prev1: "mwbecba6u9fr2",      // 11/11 09:44 4人機①（x の前回）
  ishihara: "mwdajhe561h3l",   // 11/12 17:29 4人機① 石原さん（補充だけ）。この記録の「補充前数」＝x のあとの残り
  photoTo1000: "16pUrJ2Q4nXqoyijuMFQhwwBTUVf6sIDC",   // 09:46:19 の写真は②（写真チェック「この写真は 4人機①ではなく 4人機②」）
  counters1: { A: 2329, B: 2564, C: "", D: 2840 },  // 石原さんの部屋別ログの行（カウンター 2332/2564/2941/2841、差 3/0/−1000/1）から逆算。C は 3941 の入力ミス
  cumAB1: 14200,                                      // 入力どおり。C＋D の 22,800 は前日 23,000 より小さいので前回のまま
  z: { week: "2026-11-13", time: "12:17", createdAt: "2026-11-13T03:17:47.000Z" }   // 写真の登録（12:18:32）の直前
};
function roomAfter_(x) {   // 部屋の帰るときの状態 {prize, n}（アプリの roomAfter と同じ：残り ＋ 補充 − 回収）
  var prize = (x.addPrize && num(x.add) > 0) ? x.addPrize : (x.prize || "");
  var b = (x.before === "" || x.before === undefined || x.before === null) ? null : num(x.before);
  return { prize: prize, n: b === null ? null : Math.max(0, b + num(x.add) - num(x.take)) };
}
function autoRooms4p_(rec) {   // アプリの autoMemo（4人機）と同じ並びの部屋・カウンターの部分（金額は rewriteAutoMoney が付ける）
  var parts = (rec.rooms || []).map(function (rm) {
    var ap = rm.addPrize || rm.prize, b = (rm.before === "" || rm.before === undefined || rm.before === null) ? "" : num(rm.before);
    var add = num(rm.add) > 0 ? (ap && ap !== rm.prize ? "＋" + ap + num(rm.add) : "＋" + num(rm.add)) : "";
    var take = num(rm.take) > 0 ? "−回収" + num(rm.take) : "";
    return rm.k + " " + (rm.prize || "?") + b + add + take;
  });
  var cnt = (rec.rooms || []).filter(function (rm) { return rm.counter !== "" && rm.counter !== undefined && rm.counter !== null; }).map(function (rm) { return rm.k + num(rm.counter); }).join(" ");
  return [parts.join(" / "), cnt ? "カウンター " + cnt : ""].filter(Boolean).join(" ｜ ");
}
function fixHigashihirao1112_() {
  var F = HIGASHI_FIX, docs = readAllDocs(), sh = dbSheet(), now = nowIso(), who = "自動修正";
  var byId = {}; docs.weekly.forEach(function (r) { byId[r.id] = r; });
  var X = byId[F.x], R10 = byId[F.r1000], P1 = byId[F.prev1], I = byId[F.ishihara];
  if (!X) return "対象の記録 " + F.x + " が無いので何もしない";
  if (X.machine === "4人機①") return "直し済み（" + F.x + " は 4人機①）";
  if (X.machine !== "4人機②" || X.week !== "2026-11-12" || !R10 || !P1 || !I) return "想定と違う状態（" + X.machine + " " + X.week + "）なので何もしない";
  var novTotal = function () { return docs.weekly.filter(function (r) { return r.store === F.store && String(r.week || "").indexOf("2026-11") === 0; }).reduce(function (a, r) { return a + num(r.sales); }, 0); };
  var before = { s1112_2: num(R10.sales) + num(X.sales), nov: novTotal() };
  var units = unitCostMap();
  var costOf = function (rooms) { var t = 0; rooms.forEach(function (rm) { if (rm.pays === null || rm.pays === undefined || rm.pays === "") return; var u = units[rm.prize]; if (u) t += num(rm.pays) * u; }); return Math.round(t); };
  var mainOf = function (rooms) { var best = "", bp = -1; rooms.forEach(function (rm) { var p = num(rm.pays); if (rm.prize && p > bp) { bp = p; best = rm.prize; } }); return best || ((rooms.filter(function (rm) { return rm.prize; })[0] || {}).prize || ""); };
  var roomOf = function (rec, k) { return (rec.rooms || []).filter(function (y) { return y.k === k; })[0] || {}; };

  // 1) 写真の振り分け：①の 2 枚は残す／②の 1 枚は 10:00 の記録へ／11/13 の 2 枚は 11/13 の②の記録へ
  var keep = [], to10 = [], to13 = [];
  (X.photos || []).forEach(function (p) {
    if (p.fid === F.photoTo1000) to10.push(Object.assign({}, p, { kind: "before" }));
    else if (String(p.at || "") >= "2026-11-13") to13.push(p);
    else keep.push(p);
  });

  // 2) 11/13 12:17 の②の内容 → 新しい記録 Z（柳瀬さんが登録し直していれば Y に写真だけ）
  var Y = docs.weekly.filter(function (r) { return r.id !== X.id && r.store === F.store && r.machine === "4人機②" && r.week === F.z.week; })
    .sort(function (a, b) { return String(a.createdAt || "").localeCompare(String(b.createdAt || "")); })[0];
  var Z = null, zNote = "";
  if (!Y) {
    var rooms13 = ["A", "B", "C", "D"].map(function (k) {
      var a = roomAfter_(roomOf(R10, k)), xr = roomOf(X, k);              // 到着時＝10:00 の記録の帰るときの状態
      var pays = (xr.pays === null || xr.pays === undefined) ? null : num(xr.pays);
      var swapped = num(xr.add) > 0 && xr.addPrize && xr.addPrize !== xr.prize;
      var rm = { k: k, counter: (xr.counter === "" || xr.counter === undefined || xr.counter === null) ? "" : num(xr.counter), prize: a.prize,
                 before: "", addPrize: swapped ? xr.addPrize : a.prize, add: num(xr.add), take: num(xr.take), pays: pays };
      if (a.n === null) rm.before = "";
      else if (num(xr.take) > a.n) { rm.before = num(xr.take); rm.recount = true; }   // 回収が記録上の残りを超えている＝数え直して全部抜いた（A：41 → 46）
      else rm.before = Math.max(0, a.n - (pays || 0));
      return rm;
    });
    Z = { week: F.z.week, time: F.z.time, store: F.store, machine: "4人機②", mtype: "4p", rooms: rooms13, slots: [],
          cum: { sAB: cumOf(X).sAB, sCD: cumOf(X).sCD, sBox: 0 }, noSales: false, counter: "", photoMiss: [],
          pays: rooms13.reduce(function (a, rm) { return a + num(rm.pays); }, 0), cost: costOf(rooms13), prize: mainOf(rooms13),
          staff: F.staff, by: F.staff, photos: to13, createdAt: F.z.createdAt, sentAt: now,
          memo: "11/13 12:17 に 11/12 4人機① の記録を ✎ で開いて保存された 4人機② の内容を、この日の記録として移した（自動修正 11/13）。部屋の景品名・残りは 11/12 10:00 の記録に合わせ、A は回収 46 に合わせて数え直し 46 とした",
          movedFrom: X.id, editedAt: now, editedBy: who };
    Z.auto = autoRooms4p_(Z);
    zNote = "11/13 の②は新しい記録 ";
  } else {
    var hs = {}; (Y.photos || []).forEach(function (p) { hs[p.h] = 1; });
    var added = to13.filter(function (p) { return !hs[p.h]; });
    if (added.length) { Y.photos = (Y.photos || []).concat(added); var ry = findDbRow("weekly", Y.id); if (ry) sh.getRange(ry, 4, 1, 3).setValues([[now, who, JSON.stringify(stripId(Y))]]); }
    zNote = "11/13 の②は柳瀬さんが登録し直した記録 " + Y.id + " があるので写真 " + added.length + " 枚だけ付けた。";
  }

  // 3) X を 11/12 09:45 の 4人機① に戻す
  var rooms12 = ["A", "B", "C", "D"].map(function (k) {
    var a = roomAfter_(roomOf(P1, k)), ir = roomOf(I, k);
    var left = (ir.before === "" || ir.before === undefined || ir.before === null) ? null : num(ir.before);   // 石原さん到着時の残り（石原さんの取られた数は 0）
    var pays = (a.n === null || left === null) ? 0 : Math.max(0, a.n - left);
    return { k: k, counter: F.counters1[k], prize: a.prize, before: a.n === null ? "" : Math.max(0, a.n - pays), addPrize: a.prize, add: 0, take: 0, pays: pays };
  });
  var Xn = { week: "2026-11-12", time: "09:45", store: F.store, machine: "4人機①", mtype: "4p", rooms: rooms12, slots: [],
             cum: { sAB: F.cumAB1, sCD: cumOf(P1).sCD, sBox: 0 }, noSales: false, counter: "", photoMiss: [],
             pays: rooms12.reduce(function (a, rm) { return a + num(rm.pays); }, 0), cost: costOf(rooms12), prize: mainOf(rooms12),
             staff: X.staff || F.staff, by: X.by || F.staff, photos: keep, createdAt: X.createdAt, sentAt: X.sentAt || now,
             memo: "11/13 12:17 に 4人機② の 11/13 の内容で上書き保存されていたため、11/11 の記録と 石原さん 17:29 の記録から 4人機① の記録として復元（自動修正 11/13）。C＋D の累計は入力 22,800 が前日 23,000 より小さいので前回のまま（今回分 0）、C のカウンター 3941 は入力ミスとみて空欄",
             editedAt: now, editedBy: who, restoredAt: now, id: X.id };
  Xn.auto = autoRooms4p_(Xn);
  docs.weekly = docs.weekly.map(function (r) { return r.id === X.id ? Xn : r; });
  applySalesDelta(Xn, docs.weekly); rewriteAutoMoney(Xn);
  var rx = findDbRow("weekly", X.id); if (!rx) throw new Error("_app_db に " + X.id + " の行が無い");
  sh.getRange(rx, 4, 1, 3).setValues([[now, who, JSON.stringify(stripId(Xn))]]);

  if (Z) {
    Z.id = newId();
    applySalesDelta(Z, docs.weekly); rewriteAutoMoney(Z);                                      // 前回＝10:00 の記録（X は①になったので外れる）
    sh.appendRow(["weekly", Z.id, Z.createdAt, now, who, JSON.stringify(stripId(Z))]);
    docs.weekly.push(Z);
    zNote += Z.id + "（売上 " + yen(Z.sales) + " 円）。";
  }
  if (to10.length) {
    var hs10 = {}; (R10.photos || []).forEach(function (p) { hs10[p.h] = 1; });
    R10.photos = (R10.photos || []).concat(to10.filter(function (p) { return !hs10[p.h]; }));
    var r10 = findDbRow("weekly", R10.id); if (r10) sh.getRange(r10, 4, 1, 3).setValues([[now, who, JSON.stringify(stripId(R10))]]);
  }

  // 4) 各タブの行を作り直す（X 自身 ＋ ①②それぞれの、あとの訪問）
  rematerialize(Xn, docs);
  var l1 = recomputeLater_(F.store, "4人機①", Xn.createdAt, Xn.id, docs);
  var l2 = recomputeLater_(F.store, "4人機②", Xn.createdAt, Xn.id, docs);

  // 5) 写真タブ：ファイルID で行を探し、アプリID・訪問日・機械・種別を付け替える
  var ps = ss().getSheetByName(PHOTO_SHEET), moved = 0;
  if (ps && ps.getLastRow() > 1) {
    var idc = idColumn(ps, false), v = ps.getRange(2, 1, ps.getLastRow() - 1, Math.max(idc, 8)).getValues();
    var dest = {};
    to10.forEach(function (p) { dest[p.fid] = { id: R10.id, week: R10.week, machine: "4人機②", kind: "補充前" }; });
    to13.forEach(function (p) { dest[p.fid] = { id: Z ? Z.id : Y.id, week: F.z.week, machine: "4人機②", kind: PHOTO_KINDS[p.kind || "before"] }; });
    keep.forEach(function (p) { dest[p.fid] = { id: Xn.id, week: Xn.week, machine: "4人機①", kind: PHOTO_KINDS[p.kind || "before"] }; });
    v.forEach(function (row, i) {
      var d = dest[String(row[6])]; if (!d) return;
      ps.getRange(i + 2, 1).setValue(dateOf(d.week)).setNumberFormat("yyyy/mm/dd");
      ps.getRange(i + 2, 3).setValue(d.machine); ps.getRange(i + 2, 5).setValue(d.kind);
      if (idc) ps.getRange(i + 2, idc).setValue(d.id);
      moved++;
    });
  }
  try { rebuildStock(); } catch (e) { Logger.log("rebuildStock: " + e); }
  markMetricsDirty_();
  var after = { s1112_2: num(R10.sales), nov: novTotal() };
  var msg = "東平尾 11/12 4人機②：" + yen(before.s1112_2) + " → " + yen(after.s1112_2) + " 円。11 月の東平尾 売上合計：" + yen(before.nov) + " → " + yen(after.nov) + " 円。"
    + F.x + " を 11/12 4人機①（売上 " + yen(Xn.sales) + " 円）に復元。" + zNote
    + " ①の後続 " + l1.length + " 件（" + l1.map(function (r) { return (r.week || "") + " " + yen(r.sales); }).join("、") + "）、②の後続 " + l2.length + " 件（" + l2.map(function (r) { return (r.week || "") + " " + yen(r.sales); }).join("、") + "）を再計算。写真タブ " + moved + " 行を付け替え";
  Logger.log(msg); return msg;
}
/* 保存済みの棚卸（stock）の computed／delta を、「買った数量 − その時点までの払出 ± それまでの調整」（倉庫＋機械の中）で取り直す。
   10/14〜15 の棚卸は倉庫だけの式（補充・BOX を引いた数）と比べて差を出していたが、実際には機械の中の分も数えていた（2026-10-15 菊地さん）。
   数えた数（counted）はそのまま。一度やった記録には basis:"total" を付けて二度やらない */
function rebaseStockCounts_() {
  var docs = readAllDocs(), pb = prizeBase_(), base = pb.base;
  (docs.prizes || []).forEach(function (d) { var n = clean(d.name); if (!n) return; var k = normKey_(n); if (!base[k] && num(d.qty) > 0) base[k] = { qty: num(d.qty) }; });
  var opt = {}; (docs.settings || []).forEach(function (d) { if (d.id === "prizeOpt" && d.opts) Object.keys(d.opts).forEach(function (n) { opt[normKey_(n)] = d.opts[n]; }); });
  var setOf = function (name) { var k = normKey_(name); var p = (docs.prizes || []).filter(function (d) { return normKey_(d.name) === k && num(d.boxSet) > 1; })[0]; if (p) return num(p.boxSet); if (opt[k] && num(opt[k].boxSet) > 1) return num(opt[k].boxSet); var b = pb.base[k]; return b && b.boxSet > 1 ? b.boxSet : 1; };
  var paysBefore = function (key, t) {   // その時刻より前に記録された払出（4人機の pays ＋ BOX の出た枠×1枠の個数）
    var n = 0;
    (docs.weekly || []).forEach(function (w) {
      if (String(w.createdAt || "") >= t) return;
      (w.rooms || []).forEach(function (x) { if (normKey_(x.prize) === key && x.pays !== null && x.pays !== undefined && x.pays !== "") n += num(x.pays); });
      (w.slots || []).forEach(function (s) { if (s.out && normKey_(s.prize) === key) n += (num(s.pset) > 0 ? num(s.pset) : setOf(s.prize)); });   // 枠ごとの個数（pset）があればそれ
    });
    return n;
  };
  var stocks = (docs.stock || []).slice().sort(function (a, b) { return String(a.createdAt || "") < String(b.createdAt || "") ? -1 : 1; });
  var adjSoFar = {}, changed = 0, sh = dbSheet();
  stocks.forEach(function (d) {
    var items = (d.items && d.items.length) ? d.items : [d];
    var t = String(d.createdAt || ""), touched = false;
    items.forEach(function (it) {
      var k = normKey_(it.name); if (!k) return;
      if (d.basis !== "total") {
        var qty = base[k] ? num(base[k].qty) : 0;
        var computed = qty - paysBefore(k, t) + (adjSoFar[k] || 0);
        it.computed = computed; it.delta = num(it.counted) - computed; touched = true;
      }
      adjSoFar[k] = (adjSoFar[k] || 0) + num(it.delta);
    });
    if (!touched) return;
    d.basis = "total";
    var r = findDbRow("stock", d.id); if (!r) return;
    sh.getRange(r, 4).setValue(nowIso()); sh.getRange(r, 6).setValue(JSON.stringify(stripId(d)));
    changed++;
  });
  if (changed) { try { rebuildStock(); } catch (e) {} }
  return "棚卸 " + changed + " 件の差を取り直しました";
}
/* 「ピカチュウセレクション」（BOX の枠に入れた名前）を「モンコレ ピカチュウセレクション①」に統一し、
   景品ごとの設定（settings/prizeOpt）に BOX1枠＝3・両方の機械で使う を入れる。いじる用の重複 2 行（数量空）も消す。景品マスタ本体は触らない（反映ボタンで） */
function mergePikachu_() {
  var FROM = "ピカチュウセレクション", TO = "モンコレ ピカチュウセレクション①";
  var sh = dbSheet(), last = sh.getLastRow(), n = 0, docs = readAllDocs();
  if (last >= 2) {
    var v = sh.getRange(2, 1, last - 1, 6).getValues();
    v.forEach(function (r, i) {
      if (String(r[0]) !== "weekly") return;
      var rec; try { rec = JSON.parse(r[5]); } catch (e) { return; }
      var changed = false;
      (rec.slots || []).forEach(function (s) { if (clean(s.prize) === FROM) { s.prize = TO; changed = true; } if (clean(s.filled) === FROM) { s.filled = TO; changed = true; } });
      (rec.rooms || []).forEach(function (x) { if (clean(x.prize) === FROM) { x.prize = TO; changed = true; } if (clean(x.addPrize) === FROM) { x.addPrize = TO; changed = true; } });
      if (changed) { rec.id = String(r[1]); sh.getRange(i + 2, 4, 1, 3).setValues([[nowIso(), "merge", JSON.stringify(stripId(rec))]]); docs.weekly = docs.weekly.map(function (d) { return d.id === rec.id ? rec : d; }); rematerialize(rec, docs); n++; }
    });
  }
  var opt = (docs.settings || []).filter(function (d) { return d.id === "prizeOpt"; })[0] || { opts: {} };
  opt.opts = opt.opts || {}; opt.opts[TO] = Object.assign({}, opt.opts[TO] || {}, { boxSet: 3, both: true });
  putDoc({ name: "自動" }, "settings", "prizeOpt", { opts: opt.opts });
  var es = ss().getSheetByName(EDIT_MASTER_SHEET), d = 0;
  if (es && es.getLastRow() >= 2) {
    var em = headerMap_(es), eN = hcol_(em, "品名"), eQ = hcol_(em, "買った数量");
    var ev = es.getRange(2, 1, es.getLastRow() - 1, es.getLastColumn()).getValues();
    for (var i = ev.length - 1; i >= 0; i--) { if (clean(ev[i][eN - 1]) === FROM && (!eQ || ev[i][eQ - 1] === "" || ev[i][eQ - 1] === null)) { es.deleteRow(i + 2); d++; } }
  }
  if (n) { try { rebuildPrizeStats(); } catch (e) {} }
  return "記録 " + n + " 件の名前を統一、いじる用の重複 " + d + " 行を削除、設定（BOX1枠3・両方）を保存";
}
function importPhotoChecks() {
  try { maintenanceOnce_(); } catch (e) {}
  try { processPendingRecompute_(); } catch (e) { Logger.log("processPendingRecompute: " + e); }   // 修正・削除で後回しにした「あとの訪問の作り直し」
  try { if (PropertiesService.getScriptProperties().getProperty("weeklyCostTaxAt")) normalizeMasterTax_(false); } catch (e) { Logger.log("normalizeMasterTax(sweep): " + e); }   // 景品マスタに手で入れた個店の税込単価を税抜に換算（10 分ごと）
  try { fixExaImages_(false); } catch (e) { Logger.log("fixExaImages(sweep): " + e); }   // 仕入れ想定商品の U 列の画像を画像一覧のファイル名から直す（1 時間に 1 回。依頼㉕）
  var dir = photoCheckDir();
  var files = dir.getFiles(), n = 0, m = 0;
  var ps = photoSheet();
  var xc = 0; try { xc = photoExtraCol_(ps); } catch (e) { Logger.log("写真タブ見出し: " + e); }
  var last = ps.getLastRow();
  var fids = last >= 2 ? ps.getRange(2, 7, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
  while (files.hasNext()) {
    var f = files.next();
    var name = f.getName();
    if (/^done_/.test(name) || !/\.json$/i.test(name)) continue;
    var data; try { data = JSON.parse(f.getBlob().getDataAsString("UTF-8")); } catch (e) { Logger.log("JSON不正: " + name); continue; }
    var at = data.checkedAt || nowIso();
    (data.items || []).forEach(function (it) {
      var i = fids.indexOf(String(it.fid || "")); if (i < 0) return;
      var rooms = Array.isArray(it.emptyRooms) ? it.emptyRooms.join(",") : String(it.emptyRooms || "");
      var issue = (it.inputIssue === true || it.inputIssue === false) ? (it.inputIssue ? "はい" : "いいえ") : "";   // 無い（古い形式）なら空
      ps.getRange(i + 2, 9, 1, 9).setValues([[at, rooms, it.emptyCount == null ? "" : num(it.emptyCount), it.reportedPays == null ? "" : num(it.reportedPays),
        it.match || "", it.popCount == null ? "" : num(it.popCount), it.score == null ? "" : num(it.score), clean(it.note || ""), clean(it.competitor || "")]]);
      if (xc) ps.getRange(i + 2, xc, 1, 2).setValues([[issue, clean(it.ask || "")]]);   // アプリID の右：入力ミス疑い／確認してほしいこと
      m++;
    });
    f.setName("done_" + name); n++;
  }
  PropertiesService.getScriptProperties().setProperty("photoChecksAt", String(Date.now()));
  if (m > 0) { dropCache("photo_checks"); bumpDbVersion_(); }
  try { syncStockSheet_(); rebuildStock(); } catch (e) { Logger.log("在庫整理: " + e); }   // 在庫整理タブの手入力を取り込み、在庫を作り直す
  try { rebuildStockAcct(); } catch (e) { Logger.log("在庫会計: " + e); }                   // 在庫会計タブ（基準日時点の在庫数・単価・棚卸残高）も作り直す（2026-11-19 依頼⑬）
  updateMetricsIfDue();   // 必要指標（在庫）の作り直しも 10 分ごとのトリガーで
  var msg = "チェック結果を取り込みました：" + n + " ファイル / " + m + " 枚";
  Logger.log(msg); return msg;
}
/* 写真タブの I〜Q（自動チェックの結果）を fid ごとに返す。2026-10-25 菊地さん「写真を見た結果もアプリで登録者に通知」 */
function readPhotoChecks() {
  var ps = ss().getSheetByName(PHOTO_SHEET); if (!ps) return {};
  var last = ps.getLastRow(); if (last < 2) return {};
  var xc = 0; try { xc = photoExtraCol_(ps); } catch (e) { Logger.log("写真タブ見出し: " + e); }
  var w = Math.max(PHOTO_HEADERS.length, xc ? xc + 1 : 0);
  var v = ps.getRange(2, 1, last - 1, w).getValues(), out = {};
  v.forEach(function (r) {
    if (!r[6] || !r[8]) return;
    var iss = xc ? r[xc - 1] : "", ask = xc ? r[xc] : "";
    out[String(r[6])] = { at: r[8] instanceof Date ? r[8].toISOString() : String(r[8]), rooms: String(r[9] || ""), empty: r[10] === "" ? null : num(r[10]), pays: r[11] === "" ? null : num(r[11]),
      match: String(r[12] || ""), pop: r[13] === "" ? null : num(r[13]), score: r[14] === "" ? null : num(r[14]), note: String(r[15] || ""), comp: String(r[16] || ""),
      issue: (iss === "" || iss === undefined) ? null : String(iss) === "はい", ask: String(ask || "") };   // issue：null＝古い形式（アプリ側で所見から判断）
  });
  return out;
}
/* アプリ起動（bootstrap）のたびに呼ばれる。10 分に 1 回だけ Drive を見に行く */
function importPhotoChecksIfDue() {
  var pr = PropertiesService.getScriptProperties();
  var at = num(pr.getProperty("photoChecksAt"));
  if (Date.now() - at < 10 * 60 * 1000) return;
  pr.setProperty("photoChecksAt", String(Date.now()));
  importPhotoChecks();
}
/* 自動チェック用：未チェックの写真を JSON で返す（エディタから実行して確認する用） */
function pendingPhotos() {
  var ps = photoSheet(); var last = ps.getLastRow(); if (last < 2) return [];
  var v = ps.getRange(2, 1, last - 1, PHOTO_HEADERS.length).getValues();
  var out = [];
  v.forEach(function (r) { if (r[6] && !r[8]) out.push({ date: r[0], store: r[1], machine: r[2], staff: r[3], kind: r[4], url: r[5], fid: r[6] }); });
  Logger.log(JSON.stringify(out)); return out;
}

/* ===================== 仕入れ（EXAmuse 仕入れ想定商品スプシとの連携） =====================
   アプリの「仕入れ」タブ用。インフィニティからのメールを Mac が解析して書く「商品一覧」を読み、
   見送り／保留／発注の判断は _app_db（col=sourcing、id=商品キー）に持つ。
   「発注」にした商品は 商品一覧 の N 発注ケース数・Q 機械タイプ・R 発注備考 にも書く（スプシ側のメニューと同じ状態になる）。
   「発注要求を出す」は、EXAmuse 側 Apps Script の submitRequest と同じ形で「発注要求」タブの 2 行目に行を挿入する
   （状態=待機中、モード=下書き、内容(JSON)）。あとは Mac の examuse_sync が 2 分以内に拾い、発注書と Mail 下書きを作る。 */
var EXAMUSE_SHEET_ID = "1c2dDei3-fMUtsAFXl4cnqvTMTuhjKrLEVSi0NSwEtAw";
var EXA = { date: 1, name: 2, code: 3, maker: 4, qty: 5, price: 6, caseAmt: 7, retail: 8, variety: 9, lead: 10, half: 11, ship: 12, caution: 13,
  cases: 14, pcs: 15, amount: 16, machine: 17, memo: 18, status: 19, check: 20, image: 21, subject: 22, mailId: 23, key: 24, raw: 25 };
var SOURCING_DAYS = 60;      // 何日前までの商品を返すか
function exaSs() { return SpreadsheetApp.openById(EXAMUSE_SHEET_ID); }
function requireSourcing(me) { if (!me || !(me.role === "admin" || me.sourcing)) throw new Error("仕入れの操作は許可された人だけです（スタッフタブの「仕入れ」にチェック）"); }
function exaItems() {
  var sh = exaSs().getSheetByName("商品一覧"); if (!sh) return [];
  var last = sh.getLastRow(); if (last < 2) return [];
  var ncol = Math.max(sh.getLastColumn(), EXA.raw);
  var v = sh.getRange(2, 1, last - 1, ncol).getValues();
  var f = sh.getRange(2, EXA.image, last - 1, 1).getFormulas();
  var tz = sheetTz(), out = [];
  var since = new Date(Date.now() - SOURCING_DAYS * 864e5), sinceOrdered = new Date(Date.now() - SOURCING_ORDERED_DAYS * 864e5);
  for (var i = 0; i < v.length; i++) {
    var r = v[i]; if (!clean(r[EXA.key - 1])) continue;
    var d = r[EXA.date - 1];
    // 直近 60 日の商品だけ返す。ただし発注済（＝おかわりの元になる）は 1 年まで残す（依頼⑫。受取済の商品が 60 日で消えると「🔁 おかわり」が押せない）
    if (d instanceof Date && d < since && !(/発注済/.test(clean(r[EXA.status - 1])) && d >= sinceOrdered)) continue;
    out.push(exaRowItem(r, f[i][0], i + 2, tz));
  }
  try { exaAttachImages_(out, exaImageList_()); } catch (e) { Logger.log("exaAttachImages: " + e); }
  out.forEach(exaStripInternal_);
  return out;
}
var SOURCING_ORDERED_DAYS = 365;
function exaStripInternal_(it) { ["imgH", "imgW", "imgMatch", "imgMatchH", "imgMatchW"].forEach(function (k) { delete it[k]; }); }

/* ===== 依頼㉕（2026-12-07）：商品名と画像が合っていない =====
   Mac の解析（assign_images）は「商品名の先頭 6 文字がファイル名に含まれるか」で画像を当てていたため、PalVerse のように
   シリーズ名が全商品に共通なメール（ID 90963：19 商品・19 枚）では先頭から順に隣の商品の画像が U 列に入っていた。
   ここでは 画像一覧タブ（キー＝メールID|ファイル名）のファイル名と商品名を突き合わせ（tools/examuse/examuse_common.py の img_match と同じ計算）、
   - 確信して紐づいた画像は imgSure=true。U 列が Mac の古いサムネ（高さ 190 以下）で違う画像なら、アプリにはその画像を返し、fixExaImages_ で U 列も直す
   - 他の商品に紐づかなかった残りの画像を imgs2（同じメールの画像＝別の商品の可能性あり）として返す（multi＝同じメールに商品が 2 つ以上）
   商品一覧 U 列の画像（lh3 の URL）は 1 商品 1 枚で、他の商品の画像は画像一覧にしか無い。 */
/* 画像一覧タブ → {メールID: [{fn, url, h, w}]}。行は新しいものが上（メール内の逆順）なので元の順に戻す */
function exaImageList_() {
  var sh = exaSs().getSheetByName("画像一覧"); if (!sh) return {};
  var last = sh.getLastRow(); if (last < 2) return {};
  var keys = sh.getRange(2, 5, last - 1, 1).getValues(), f = sh.getRange(2, 4, last - 1, 1).getFormulas(), out = {};
  for (var i = keys.length - 1; i >= 0; i--) {
    var k = String(keys[i][0] || ""), p = k.indexOf("|"); if (p < 0) continue;
    var m = String(f[i][0] || "").match(/IMAGE\("([^"]+)"(?:\s*,\s*\d+\s*,\s*(\d+)\s*,\s*(\d+))?/); if (!m) continue;
    var mid = k.slice(0, p).replace(/\.0$/, "");
    (out[mid] = out[mid] || []).push({ fn: k.slice(p + 1), url: m[1], h: num(m[2]), w: num(m[3]) });
  }
  return out;
}
/* items（exaRowItem の配列）に imgs2／multi／imgSure／imgMatch(内部) を付け、確信のある画像で img を差し替える */
function exaAttachImages_(items, imgList) {
  var byMail = {};
  items.forEach(function (it) { if (it.mailId) (byMail[it.mailId] = byMail[it.mailId] || []).push(it); });
  Object.keys(byMail).forEach(function (mid) {
    var its = byMail[mid], imgs = imgList[mid] || [];
    its.forEach(function (it) { it.multi = its.length > 1; });
    if (!imgs.length) return;
    var m = exaImgMatch_(its.map(function (it) { return it.name; }), imgs.map(function (im) { return im.fn; }));
    var taken = {}; Object.keys(m).forEach(function (i) { taken[m[i]] = true; });
    its.forEach(function (it, i) {
      var own = m[i] !== undefined ? imgs[m[i]] : null;
      it.imgSure = !!own;
      if (own) {
        it.imgMatch = own.url; it.imgMatchH = own.h; it.imgMatchW = own.w;
        if (!it.img || (it.imgH > 0 && it.imgH <= 190 && it.img !== own.url)) it.img = own.url;   // U 列が無い／古いサムネで別の画像 → 確信した画像を出す
      }
      // 商品が 1 つだけで名前から当たらないメールは、U 列＝添付の 1 枚目（Mac の決め方）なので同じ写真を 2 回出さない
      var skip0 = its.length === 1 && !own && !!it.img;
      it.imgs2 = imgs.filter(function (im, j) { return !taken[j] && im.url !== it.img && !(skip0 && j === 0); }).map(function (im) { return im.url; });
    });
  });
}
/* 商品一覧 U 列の画像を直す掃き出し（依頼㉕）。対象：同じメールに商品が 2 つ以上、ファイル名から確信した画像が U 列と違い、U 列が古いサムネ（高さ 190 以下）の行。
   表示サイズは元の高さのまま（幅は縦横比で）。Mac 側を直したあとの行（大きい画像）は触らない。初回は maintenanceOnce_（全行）、以後は importPhotoChecks から 1 時間に 1 回 */
function fixExaImages_(force) {
  var pr = PropertiesService.getScriptProperties(), last = pr.getProperty("exaImgFixSweepAt") || "";
  if (!force && last && Date.now() - new Date(last).getTime() < 55 * 60000) return "skip";
  var sh = exaSs().getSheetByName("商品一覧"); if (!sh) return "商品一覧なし";
  var lastRow = sh.getLastRow(); if (lastRow < 2) return "行なし";
  var v = sh.getRange(2, 1, lastRow - 1, Math.max(sh.getLastColumn(), EXA.raw)).getValues(), f = sh.getRange(2, EXA.image, lastRow - 1, 1).getFormulas(), tz = sheetTz();
  var items = [];
  for (var i = 0; i < v.length; i++) { if (!clean(v[i][EXA.key - 1])) continue; items.push(exaRowItem(v[i], f[i][0], i + 2, tz)); }
  exaAttachImages_(items, exaImageList_());
  var todo = [];   // [{row, key, formula}]
  items.forEach(function (it) {
    if (!it.multi || !it.imgMatch) return;
    var cur = String(f[it.row - 2][0] || "").match(/IMAGE\("([^"]+)"/);
    if (cur && cur[1] === it.imgMatch) return;                       // もう直っている
    if (cur && !(it.imgH > 0 && it.imgH <= 190)) return;             // 大きい画像（Mac 側を直したあとの新しい行）は触らない
    var h = cur && it.imgH > 0 ? it.imgH : 190, w = (it.imgMatchH > 0 && it.imgMatchW > 0) ? Math.round(h * it.imgMatchW / it.imgMatchH) : (it.imgW || h);
    todo.push({ row: it.row, key: it.key, formula: '=IMAGE("' + it.imgMatch + '",4,' + h + ',' + w + ')' });
  });
  // 連続する行はまとめて書く。書く直前に商品キー（X 列）がずれていないか確かめる（Mac が同時に行を足していても別の行を壊さない）
  todo.sort(function (a, b) { return a.row - b.row; });
  var n = 0, skipped = 0, keys = [];
  for (var s0 = 0; s0 < todo.length;) {
    var e0 = s0; while (e0 + 1 < todo.length && todo[e0 + 1].row === todo[e0].row + 1) e0++;
    var run = todo.slice(s0, e0 + 1), kv = sh.getRange(run[0].row, EXA.key, run.length, 1).getValues();
    var same = run.every(function (t, k) { return clean(kv[k][0]) === t.key; });
    if (same) { sh.getRange(run[0].row, EXA.image, run.length, 1).setFormulas(run.map(function (t) { return [t.formula]; })); n += run.length; run.forEach(function (t) { keys.push(t.key); }); }
    else skipped += run.length;
    s0 = e0 + 1;
  }
  pr.setProperty("exaImgFixSweepAt", nowIso());
  var msg = n + " 行の画像を直した" + (skipped ? "（行がずれていて見送り " + skipped + "）" : "") + (n ? "：" + keys.slice(0, 40).join(",") + (keys.length > 40 ? "…" : "") : "");
  if (n) { try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {} pr.setProperty("exaImgFixLast", nowIso() + " " + msg.slice(0, 400)); }
  return msg;
}
function exaImgNorm_(s) {
  s = String(s == null ? "" : s).normalize("NFKC").toLowerCase();
  s = s.replace(/\.(jpe?g|png|gif|webp|bmp|heic)$/, "");
  s = s.replace(/(のコピー|copy|再販|new|【|】)/g, "");
  s = s.replace(/[ァ-ヶ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0x60); });   // カタカナ→ひらがな
  s = s.replace(/[ー〜~]/g, "");
  return s.replace(/[^0-9a-z぀-ヿ㐀-鿿]+/g, "");
}
function exaLcs_(a, b) {   // 最長共通部分文字列 [長さ, aの開始, bの開始]
  var best = [0, 0, 0], prev = new Array(b.length + 1).fill(0);
  for (var i = 1; i <= a.length; i++) {
    var cur = new Array(b.length + 1).fill(0);
    for (var j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best[0]) best = [cur[j], i - cur[j], j - cur[j]]; }
    }
    prev = cur;
  }
  return best;
}
function exaImgCommon_(a, b) {   // 2 文字以上の共通部分を長い順に取り除きながら数えた合計
  var total = 0;
  while (a && b) {
    var r = exaLcs_(a, b); if (r[0] < 2) break;
    total += r[0]; a = a.slice(0, r[1]) + "\u0000" + a.slice(r[1] + r[0]); b = b.slice(0, r[2]) + "\u0001" + b.slice(r[2] + r[0]);
  }
  return total;
}
function exaCommonPrefix_(xs) {
  if (xs.length < 2) return "";
  var p = xs[0];
  for (var k = 1; k < xs.length && p; k++) { var x = xs[k], n = 0; while (n < p.length && n < x.length && p[n] === x[n]) n++; p = p.slice(0, n); }
  return p;
}
/* names: 商品名[]、files: 画像ファイル名[] → {商品index: 画像index}（確信のある対応だけ。1 対 1） */
function exaImgMatch_(names, files) {
  var N = names.map(exaImgNorm_), F = files.map(exaImgNorm_);
  var nz = N.filter(Boolean), fz = F.filter(Boolean);
  var pn = exaCommonPrefix_(nz), pf = exaCommonPrefix_(fz);
  var uniq = function (xs) { var o = {}; xs.forEach(function (x) { o[x] = 1; }); return Object.keys(o).length; };
  if (uniq(N) > 1 && pn && nz.every(function (n) { return n.length - pn.length >= 2; })) N = N.map(function (n) { return n.indexOf(pn) === 0 ? n.slice(pn.length) : n; });
  if (uniq(F) > 1 && pf && fz.every(function (f) { return f.length - pf.length >= 2; })) F = F.map(function (f) { return f.indexOf(pf) === 0 ? f.slice(pf.length) : f; });
  var digits = function (s) { return s.replace(/\D/g, ""); };
  var pairs = [];
  for (var i = 0; i < N.length; i++) {
    var n = N[i]; if (n.length < 2) continue;
    for (var j = 0; j < F.length; j++) {
      var f = F[j]; if (f.length < 2) continue;
      var c = exaImgCommon_(n, f); if (c < 2) continue;
      var ratio = c / Math.min(n.length, f.length); if (ratio < 0.5) continue;
      var score = c + (digits(n) === digits(f) ? 0.5 : 0) + ((n.indexOf(f) >= 0 || f.indexOf(n) >= 0) ? 1 : 0);
      pairs.push([score, ratio, i, j]);
    }
  }
  pairs.sort(function (a, b) { return (b[0] - a[0]) || (b[1] - a[1]) || (a[2] - b[2]) || (a[3] - b[3]); });
  var out = {}, used = {};
  pairs.forEach(function (p) { if (out[p[2]] !== undefined || used[p[3]]) return; out[p[2]] = p[3]; used[p[3]] = 1; });
  return out;
}

/* 商品一覧の 1 行 → アプリのカード用オブジェクト */
function exaRowItem(r, imgFormula, rowNo, tz) {
  var d = r[EXA.date - 1]; var date = d instanceof Date ? Utilities.formatDate(d, tz || sheetTz(), "yyyy-MM-dd") : String(d || "").slice(0, 10);
  var m = String(imgFormula || "").match(/IMAGE\("([^"]+)"(?:\s*,\s*\d+\s*,\s*(\d+)\s*,\s*(\d+))?/);   // =IMAGE("url",4,高さ,幅)
  return {
    imgH: m ? num(m[2]) : 0, imgW: m ? num(m[3]) : 0,   // U 列の表示サイズ（Mac の古いサムネは高さ 190。依頼㉕の掃き出しで使い、アプリには返さない）
    row: rowNo, key: clean(r[EXA.key - 1]), date: date, name: clean(r[EXA.name - 1]), code: clean(r[EXA.code - 1]), maker: clean(r[EXA.maker - 1]),
    qty: numOrNull(r[EXA.qty - 1]), price: numOrNull(r[EXA.price - 1]), retail: numOrNull(r[EXA.retail - 1]),
    variety: clean(r[EXA.variety - 1]), lead: clean(r[EXA.lead - 1]), half: clean(r[EXA.half - 1]), ship: clean(r[EXA.ship - 1]), caution: clean(r[EXA.caution - 1]),
    cases: numOrNull(r[EXA.cases - 1]), machine: clean(r[EXA.machine - 1]), memo: clean(r[EXA.memo - 1]), status: clean(r[EXA.status - 1]), check: clean(r[EXA.check - 1]),
    img: m ? m[1] : "", subject: clean(r[EXA.subject - 1]), mailId: String(r[EXA.mailId - 1] || "").replace(/\.0$/, ""), raw: clean(r[EXA.raw - 1])
  };
}
function numOrNull(x) { if (x === "" || x === null || x === undefined) return null; var n = parseFloat(x); return isFinite(n) ? n : null; }
function exaRequests(n) {
  var sh = exaSs().getSheetByName("発注要求"); if (!sh) return [];
  var last = sh.getLastRow(); if (last < 2) return [];
  var v = sh.getRange(2, 1, Math.min(last - 1, n || 10), 10).getValues(), out = [];
  v.forEach(function (r) { if (!r[0]) return; out.push({ id: String(r[0]), at: String(r[1]), state: String(r[2]), mode: String(r[3]), n: num(r[4]), amount: num(r[5]), result: String(r[6] || ""), orderNo: String(r[7] || ""), staff: String(r[9] || "") }); });
  return out;
}
/* 発注履歴タブ（直近 n 行）：過去に何を何ケース買ったか。仕入れランクの「再発注」判定に使う */
function exaHistory(n) {
  var sh = exaSs().getSheetByName("発注履歴"); if (!sh) return [];
  var last = sh.getLastRow(); if (last < 2) return [];
  var v = sh.getRange(2, 1, Math.min(last - 1, n || 200), 9).getValues(), out = [], tz = sheetTz();
  v.forEach(function (r) {
    if (!r[3]) return;
    var d = r[0] instanceof Date ? Utilities.formatDate(r[0], tz, "yyyy-MM-dd") : String(r[0] || "").slice(0, 10);
    out.push({ date: d, orderNo: String(r[1] || ""), mode: String(r[2] || ""), name: clean(r[3]), code: clean(r[4]), cases: num(r[5]), pcs: num(r[6]), price: num(r[7]), amount: num(r[8]) });
  });
  return out;
}
function exaSetting(name) {
  var sh = exaSs().getSheetByName("設定"); if (!sh) return "";
  var v = sh.getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (clean(v[i][0]) === name) return v[i][1];
  return "";
}
function readSourcing(force) {
  var cache = CacheService.getScriptCache(), hit = force ? null : cache.get("sourcing");
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  var res = { items: exaItems(), requests: exaRequests(10), history: exaHistory(200), limit: num(exaSetting("発注金額の上限警告")) || 300000, time: nowIso() };
  try { cache.put("sourcing", JSON.stringify(res), 90); } catch (e) {}
  return res;
}
function exaRowByKey(sh, key) {
  var last = sh.getLastRow(); if (last < 2) return 0;
  var v = sh.getRange(2, EXA.key, last - 1, 1).getValues();
  for (var i = 0; i < v.length; i++) if (clean(v[i][0]) === key) return i + 2;
  return 0;
}
/* 判断を保存。decision: skip（見送り）／hold（保留）／order（発注）／空（未判断に戻す） */
function sourcingSet(me, key, decision, cases, machine, note) {
  key = clean(key); if (!key) throw new Error("商品キーがありません");
  decision = clean(decision); if (["skip", "hold", "order", "received", "cancelled", "unreceive", ""].indexOf(decision) < 0) throw new Error("判断の値が不正です");
  var sh = exaSs().getSheetByName("商品一覧"); var row = exaRowByKey(sh, key);
  if (!row) throw new Error("商品一覧にこの商品が見つかりません");
  var status = clean(sh.getRange(row, EXA.status).getValue());
  var dbs = dbSheet(), r = findDbRow("sourcing", key), now = nowIso();
  if (decision === "received" || decision === "cancelled" || decision === "unreceive") {   // 発注済 → 受取済／キャンセル（戻すこともできる）
    if (!/発注済/.test(status)) throw new Error("発注済みの商品だけ受取済み・キャンセルにできます");
    var cur; try { cur = r ? JSON.parse(dbs.getRange(r, 6).getValue()) : {}; } catch (e) { cur = {}; }
    cur.key = key; cur.decision = "order";
    delete cur.receivedAt; delete cur.receivedBy; delete cur.cancelledAt; delete cur.cancelledBy;
    if (decision === "received") { cur.receivedAt = now.slice(0, 10); cur.receivedBy = me.name; }
    if (decision === "cancelled") { cur.cancelledAt = now.slice(0, 10); cur.cancelledBy = me.name; }
    if (r) dbs.getRange(r, 4, 1, 3).setValues([[now, me.name, JSON.stringify(cur)]]);
    else dbs.appendRow(["sourcing", key, now, now, me.name, JSON.stringify(cur)]);
    cur.id = key;
    try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {}
    return { ok: true, rec: cur };
  }
  if (/発注済/.test(status)) throw new Error("この商品は発注済みです");
  if (decision === "order") {
    cases = num(cases); if (!(cases > 0)) throw new Error("数量を選んでください");
    if (!(cases === 0.5 || cases === Math.floor(cases))) throw new Error("数量は ハーフ（0.5）か 1 ケース単位です");
    machine = clean(machine); if (["4人機用", "カリーノ用", ""].indexOf(machine) < 0) throw new Error("機械タイプの値が不正です");
    sh.getRange(row, EXA.cases).setValue(cases);
    if (machine) sh.getRange(row, EXA.machine).setValue(machine);
    sh.getRange(row, EXA.memo).setValue(clean(note || ""));
  } else {
    sh.getRange(row, EXA.cases).setValue("");          // 発注をやめたら N を空に（スプシ側の ① チェックに拾われないように）
  }
  var rec = { key: key, decision: decision, cases: decision === "order" ? num(cases) : null, machine: clean(machine || ""), note: clean(note || ""), by: me.name, at: nowIso() };
  if (decision === "") { if (r) dbs.deleteRow(r); return { ok: true, rec: null }; }
  if (r) dbs.getRange(r, 4, 1, 3).setValues([[now, me.name, JSON.stringify(rec)]]);
  else dbs.appendRow(["sourcing", key, now, now, me.name, JSON.stringify(rec)]);
  rec.id = key;
  try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {}
  return { ok: true, rec: rec };
}
/* 解析漏れの手直し：商品名・品番・入数・単価 を 商品一覧 に書く */
function sourcingFix(me, key, fields) {
  key = clean(key); fields = fields || {};
  var sh = exaSs().getSheetByName("商品一覧"); var row = exaRowByKey(sh, key);
  if (!row) throw new Error("商品一覧にこの商品が見つかりません");
  if (fields.name !== undefined) sh.getRange(row, EXA.name).setValue(clean(fields.name));
  if (fields.code !== undefined) sh.getRange(row, EXA.code).setValue(clean(fields.code));
  // 入数・単価は金額に直結するので管理者だけ（スタッフからの指定は無視する）
  if (me.role === "admin") {
    if (fields.qty !== undefined) sh.getRange(row, EXA.qty).setValue(fields.qty === "" ? "" : num(fields.qty));
    if (fields.price !== undefined) sh.getRange(row, EXA.price).setValue(fields.price === "" ? "" : num(fields.price));
  }
  var raw = clean(sh.getRange(row, EXA.raw).getValue());
  sh.getRange(row, EXA.raw).setValue((raw ? raw + " ／ " : "") + "アプリで修正(" + me.name + " " + nowIso().slice(0, 10) + ")");
  try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {}
  return { ok: true };
}
/* 「発注」にした商品をまとめて発注要求タブへ（EXAmuse 側 submitRequest と同じ行形式） */
function sourcingSubmit(me, keys) {
  keys = (keys || []).map(clean).filter(Boolean);
  if (!keys.length) throw new Error("発注する商品がありません");
  var ss2 = exaSs(), sh = ss2.getSheetByName("商品一覧"), rq = ss2.getSheetByName("発注要求");
  if (!sh || !rq) throw new Error("仕入れ想定商品スプシのタブが見つかりません");
  var items = [], errors = [], total = 0;
  keys.forEach(function (key) {
    var row = exaRowByKey(sh, key); if (!row) { errors.push(key + "：商品一覧にない"); return; }
    var r = sh.getRange(row, 1, 1, EXA.raw).getValues()[0];
    var name = clean(r[EXA.name - 1]), qty = num(r[EXA.qty - 1]), price = num(r[EXA.price - 1]), cases = num(r[EXA.cases - 1]);
    var status = clean(r[EXA.status - 1]);
    if (/発注済|下書き作成/.test(status)) { errors.push(name + "：すでに " + status); return; }
    if (!name) { errors.push(key + "：商品名が空（「直す」で入れてください）"); return; }
    if (!(qty > 0)) { errors.push(name + "：入数が空"); return; }
    if (!(price > 0)) { errors.push(name + "：単価が空"); return; }
    if (!(cases > 0)) { errors.push(name + "：ケース数が空"); return; }
    var pcs = Math.round(qty * cases), amount = Math.round(price * pcs); total += amount;
    items.push({ key: key, name: name, code: clean(r[EXA.code - 1]), qty: qty, price: price, cases: cases, pcs: pcs, amount: amount, memo: clean(r[EXA.memo - 1]), kind: clean(r[EXA.machine - 1]) });
  });
  if (errors.length) throw new Error("発注できない商品があります：\n" + errors.join("\n"));
  var tz = "Asia/Tokyo", now = new Date();
  var reqId = "R" + Utilities.formatDate(now, tz, "yyyyMMddHHmmss");
  rq.insertRowBefore(2);
  rq.getRange(2, 1, 1, 10).setValues([[reqId, Utilities.formatDate(now, tz, "yyyy-MM-dd HH:mm:ss"), "待機中", "下書き", items.length, total, "", "", JSON.stringify(items), me.name]]);
  rq.getRange(2, 6).setNumberFormat("#,##0");
  // 判断レコードを「要求済み」に
  var dbs = dbSheet();
  items.forEach(function (it) {
    var r = findDbRow("sourcing", it.key); var rec;
    try { rec = r ? JSON.parse(dbs.getRange(r, 6).getValue()) : {}; } catch (e) { rec = {}; }
    rec.key = it.key; rec.decision = "order"; rec.requestId = reqId; rec.requestedAt = nowIso(); rec.by = rec.by || me.name;
    if (r) dbs.getRange(r, 4, 1, 3).setValues([[nowIso(), me.name, JSON.stringify(rec)]]);
    else dbs.appendRow(["sourcing", it.key, nowIso(), nowIso(), me.name, JSON.stringify(rec)]);
  });
  try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {}
  return { ok: true, requestId: reqId, n: items.length, total: total, warn: total > (num(exaSetting("発注金額の上限警告")) || 300000) ? "合計が上限警告額を超えています" : "" };
}

/* おかわり発注（2026-11-19 依頼⑫）：一度発注して届いた商品を、前回と同じ内容（商品名・品番・入数・単価・機械タイプ・ケース数）で
   もう一度「発注予定」に入れる。商品一覧の元の行（発注済 … (EH-…)）は触らず、同じ内容の新しい行を末尾に足して（商品キー R＋日時＋元キー）
   その行を order にする。あとは既存の「発注要求を出す」→ Mac の examuse_sync → 発注済 → 📦 受け取った、と同じ道を通る。
   Mac は要求 JSON の key で商品一覧の行を探して発注状況を書き、景品マスタには同名の行を追加する（＝11/12 に決めた「追加仕入れは同名の行」）。
   最新のメールに同じ商品があるときはアプリ側がそちらの行を order にするので、ここには来ない（単価・納期の新しい情報を優先） */
function sourcingReorder(me, key, cases, machine, note) {
  key = clean(key); if (!key) throw new Error("商品キーがありません");
  cases = num(cases); if (!(cases > 0)) throw new Error("数量を選んでください");
  if (!(cases === 0.5 || cases === Math.floor(cases))) throw new Error("数量は ハーフ（0.5）か 1 ケース単位です");
  machine = clean(machine); if (["4人機用", "カリーノ用", ""].indexOf(machine) < 0) throw new Error("機械タイプの値が不正です");
  var sh = exaSs().getSheetByName("商品一覧"); var row = exaRowByKey(sh, key);
  if (!row) throw new Error("商品一覧にこの商品が見つかりません");
  var ncol = Math.max(sh.getLastColumn(), EXA.raw);
  var src = sh.getRange(row, 1, 1, ncol).getValues()[0];
  var status = clean(src[EXA.status - 1]);
  if (!/発注済/.test(status)) throw new Error("おかわりは発注済み（受取済）の商品だけです");
  if (!clean(src[EXA.name - 1]) || !(num(src[EXA.qty - 1]) > 0) || !(num(src[EXA.price - 1]) > 0)) throw new Error("商品名・入数・単価がそろっていないので、おかわりできません");
  var m = status.match(/EH-\d{8}-\d+/); var prevNo = m ? m[0] : "";
  var tz = "Asia/Tokyo", now = new Date();
  var newKey = "R" + Utilities.formatDate(now, tz, "yyyyMMddHHmmss") + "-" + key;
  var newRow = sh.getLastRow() + 1;
  sh.getRange(row, 1, 1, ncol).copyTo(sh.getRange(newRow, 1, 1, ncol));          // 書式・IMAGE 式ごと複製（相対参照は行に合わせて動く）
  sh.getRange(newRow, EXA.date).setValue(now);
  sh.getRange(newRow, EXA.cases).setValue(cases);
  if (machine) sh.getRange(newRow, EXA.machine).setValue(machine);
  sh.getRange(newRow, EXA.memo).setValue(clean(note || ""));
  sh.getRange(newRow, EXA.status).setValue(""); sh.getRange(newRow, EXA.check).setValue("");
  var subj = clean(src[EXA.subject - 1]); sh.getRange(newRow, EXA.subject).setValue("おかわり：" + subj);
  sh.getRange(newRow, EXA.key).setValue(newKey);
  var stamp = status.replace(/^発注済\s*/, "");
  sh.getRange(newRow, EXA.raw).setValue("おかわり（前回 " + stamp + "・" + me.name + " " + Utilities.formatDate(now, tz, "yyyy-MM-dd") + "）");
  // 判断レコード（order）。前回の情報を reorderOf／prevNo に残す（カードの「n回目・前回 …」表示に使う）
  var dbs = dbSheet(), nowS = nowIso();
  var rec = { key: newKey, decision: "order", cases: cases, machine: machine, note: clean(note || ""), by: me.name, at: nowS, reorderOf: key, prevNo: prevNo };
  var r = findDbRow("sourcing", newKey);
  if (r) dbs.getRange(r, 4, 1, 3).setValues([[nowS, me.name, JSON.stringify(rec)]]);
  else dbs.appendRow(["sourcing", newKey, nowS, nowS, me.name, JSON.stringify(rec)]);
  rec.id = newKey;
  try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {}
  var vals = sh.getRange(newRow, 1, 1, ncol).getValues()[0], f = sh.getRange(newRow, EXA.image).getFormula();
  return { ok: true, rec: rec, item: exaRowItem(vals, f, newRow, sheetTz()) };
}

/* ===================== 仕入れ専用アプリ（shiire/）の起動・同期（2026-11-19 依頼⑯） =====================
   クレーンログ本体の bootstrap（全記録＋景品マスタ＋過去他社データ＋写真チェック＝約 440KB）を仕入れアプリに読ませないための 1 本。
   返すもの：me／商品一覧・発注要求・発注履歴・上限（readSourcing と同じ）／判断レコード（_app_db の sourcing）／
   景品ごとの「ランク判定・おかわり」の材料（prizeStatsCompact_：税込単価・在庫・買った数・按分フラグ・払出の区間）。
   在庫は stockTable_（在庫整理タブと同じ式。まとめ先 alias も同じ）、払出の区間は prizeStatRows（景品実績タブと同じ式）を使うので、
   本体のアプリ・スプシと数字が食い違わない。巡回の記録そのもの（部屋・写真・メモ）は返さない。
   既存の action（sourcing／sourcingSet／sourcingFix／sourcingSubmit／sourcingReorder）はそのまま。本体は変更なし */
function sourcingBoot(me, force) {
  var docs = readAllDocs();
  var src = readSourcing(!!force);
  if (force) dropCache("prizeStats");
  var prizes = cachedJson("prizeStats", 300, function () { return prizeStatsCompact_(docs); });   // 5 分キャッシュ（巡回の記録はそう頻繫に増えない）。100KB を超えて置けなくても毎回計算するだけ
  return { me: me, build: CODE_BUILD, items: src.items, requests: src.requests, history: src.history, limit: src.limit,
           decisions: docs.sourcing || [], prizes: prizes, time: nowIso() };
}
/* 景品ごと：{name, unit（税込）, stock（在庫＝倉庫＋機械。数量未登録なら null）, qty（買った数）, est（単価が数量按分の目安）, vendor, kind,
   ev: [[訪問日, 店舗, 区間の日数, プレイ数(カウンター差。無ければ null), 払出数(無ければ null)], ...]（景品実績と同じ区間）} */
function prizeStatsCompact_(docs) {
  var table = stockTable_(docs);
  var master = readPrizeMaster().rows, mk = {};
  master.forEach(function (r) { var k = normKey_(r.name); var m = mk[k] = mk[k] || { vendor: "", memo: "", unit: 0, free: false }; if (!m.vendor) m.vendor = r.vendor || ""; if (/数量按分/.test(r.memo || "")) m.memo = "数量按分"; if (!m.unit && num(r.cost) > 0) m.unit = taxIn_(r.cost); if (r.free) m.free = true; });
  var ak = {}; (docs.prizes || []).forEach(function (d) { var k = normKey_(d.name); if (!ak[k]) ak[k] = d; });
  // まとめ先（alias）：記録の景品名 → まとめ先の名前（在庫と同じ名前に寄せる）
  var opt = {}; (docs.settings || []).forEach(function (d) { if (d.id === "prizeOpt" && d.opts) Object.keys(d.opts).forEach(function (n) { opt[normKey_(n)] = d.opts[n]; }); });
  var canon = function (name) { var k = normKey_(name); var a = opt[k] && clean(opt[k].alias || ""); return (a && normKey_(a) !== k) ? a : name; };
  var all = (docs.weekly || []).slice().sort(function (a, b) { return String(a.createdAt || "").localeCompare(String(b.createdAt || "")); });
  var ev = {}, evName = {}, tz = sheetTz();
  all.forEach(function (rec, i) {
    prizeStatRows(rec, all.slice(0, i), {}).forEach(function (row) {   // [日付(Date), 店舗, 機械, 部屋, 景品, 日数, プレイ, 払出, …]
      var cn = canon(row[4]), k = normKey_(cn); if (!k) return; evName[k] = evName[k] || cn;
      var d = row[0] instanceof Date ? Utilities.formatDate(row[0], tz, "yyyy-MM-dd") : String(rec.week || "").slice(0, 10);
      (ev[k] = ev[k] || []).push([d, String(row[1] || ""), num(row[5]) || 1, row[6] === "" ? null : num(row[6]), row[7] === "" ? null : num(row[7])]);
    });
  });
  var out = [], seen = {};
  table.forEach(function (t) {
    var k = normKey_(t.name); seen[k] = true;
    var m = mk[k] || {}, a = ak[k] || null;
    var unit = m.unit || (a && num(a.cost) > 0 ? taxIn_(a.cost) : 0);
    var stock = (t.qty || t.adj || t.pays) ? Math.max(0, t.left) : null;
    out.push({ name: t.name, unit: unit, stock: stock, qty: t.qty, est: !!(m.memo === "数量按分" || (a && /数量按分/.test(a.memo || ""))), free: !unit && !!(m.free || (a && isFreePrize_(a))),   // free＝無料（0 円）。仕入れアプリの原価率は 0 で計算（依頼㉘）
               vendor: m.vendor || (a && a.vendor) || "", kind: t.kind || (a && (a.use === "both" ? "両方" : a.use)) || "", ev: ev[k] || [] });
  });
  Object.keys(ev).forEach(function (k) { if (seen[k]) return; out.push({ name: evName[k] || k, unit: (mk[k] || {}).unit || 0, stock: null, qty: 0, est: false, vendor: (mk[k] || {}).vendor || "", kind: "", ev: ev[k] }); });   // 記録にはあるが在庫表に無い景品（ほぼ無い）
  return out;
}

/* 仕入れ連携の初回認可用：エディタで一度 ▶ 実行し、仕入れ想定商品スプシへのアクセスを承認する（以後は不要） */
function authorizeExamuse() {
  var name = exaSs().getName(); var n = exaItems().length;
  var msg = "仕入れ想定商品スプシ「" + name + "」を読めました：商品 " + n + " 件（直近 " + SOURCING_DAYS + " 日）";
  Logger.log(msg); SpreadsheetApp.getActive().toast(msg); return msg;
}

/* ===================== 手動メンテ用（エディタから実行） ===================== */
/* 巡回ログ・部屋別ログの A1「週」を「訪問日」に改名（記録は訪問ごと。K列の週キーは数式のまま） */
function renameDateHeaders() {
  ["巡回ログ", "部屋別ログ"].forEach(function (n) {
    var sh = ss().getSheetByName(n); if (!sh) return;
    if (String(sh.getRange(1, 1).getValue()).trim() === "週") sh.getRange(1, 1).setValue("訪問日");
  });
  upgradeStockFormulas();
}
/* 部屋別ログ M列「回収数」の見出しと、景品マスタ「残り在庫」列の数式。再実行しても安全。
   2026-11-12 菊地さん「アンパンマンがアプリ 17・スプシ 35」：残り在庫の数式が 10/7 の古い定義（買った − 補充 ＋ 回収）のままで、
   10/15 に決めた在庫の定義（買った − 累計払出 ± 棚卸の調整。アプリ・在庫整理タブと同じ）になっていなかった。
   棚卸の調整は「在庫整理」タブの「棚卸の調整（累計）」列（rebuildStock が 10 分ごとに書く）を品名で引く。
   列は見出しで探す（「BOXから引いた数」列が後から挿入されて K 列になっているため、列番号は決め打ちしない） */
var MASTER_STOCK_FORMULA_MARK = "'" + "在庫整理" + "'!$D$";   // 新しい数式の目印（在庫整理タブの累計払出数 D を参照するのは 2026-11-12 第 2 版だけ）
function upgradeStockFormulas() {
  var rs = ss().getSheetByName("部屋別ログ");
  if (rs && String(rs.getRange(1, 13).getValue()).trim() === "") rs.getRange(1, 13).setValue("回収数");
  var pm = ss().getSheetByName("景品マスタ"); if (!pm) return "景品マスタがありません";
  var m = headerMap_(pm), cK = hcol_(m, "残り在庫"), cF = hcol_(m, "買った数量");
  if (!cK || !cF) return "景品マスタの見出し（残り在庫・買った数量）が見つかりません";
  var cur = String(pm.getRange(2, cK).getFormula() || "");
  if (cur.indexOf(MASTER_STOCK_FORMULA_MARK) >= 0) return "残り在庫の数式は新しい定義のままです（変更なし）";
  var n = Math.max(500, pm.getMaxRows()), A = "A2:A" + n, F = colLetter_(cF) + "2:" + colLetter_(cF) + n;
  var S = "'" + STOCK_SHEET + "'!$A$2:$A$1000";
  var payCol = colLetter_(STOCK_HEADERS.indexOf("累計払出数") + 1), adjCol = colLetter_(STOCK_HEADERS.indexOf("棚卸の調整（累計）") + 1);
  var sum = function (c) { return "SUMIF(" + S + "," + A + ",'" + STOCK_SHEET + "'!$" + c + "$2:$" + c + "$1000)"; };
  // 残り在庫 ＝ 買った数量 − 累計払出数 ＋ 棚卸の調整（累計）。払出・調整は「在庫整理」タブ（アプリと同じ集計：BOX の 3 個セット・まとめた景品も込み）を品名で引く。
  // 同じ品名が複数行あるとき（追加仕入れ）は、最初の行だけが払出・調整を引き、2 行目以降はその行の買った数量のまま → 行の合計 ＝ アプリの在庫
  var first = "MATCH(" + A + "," + A + ",0)=ROW(" + A + ")-1";
  var f = "=ARRAYFORMULA(IF((" + A + "=\"\")+(" + F + "=\"\"),\"\"," + F + "-IF(" + first + "," + sum(payCol) + "-" + sum(adjCol) + ",0)))";
  pm.getRange(2, cK, Math.max(1, pm.getMaxRows() - 1), 1).clearContent();   // 古い配列数式の下に値が残っていると #REF! になるので先に空にする
  pm.getRange(2, cK).setFormula(f);
  var msg = "景品マスタ「残り在庫」（" + colLetter_(cK) + " 列）の数式を 買った数量 − 累計払出数 ＋ 棚卸の調整（在庫整理タブ参照・同名は最初の行で引く）に更新しました";
  Logger.log(msg); return msg;
}
/* アプリIDの付いた行の A列（週／日付）を _app_db の記録から書き直す。
   タイムゾーン差で日付が1日ずれて入った行の修復用。何度実行してもよい */
function repairDates() {
  var docs = readAllDocs(); var byId = {};
  docs.weekly.forEach(function (r) { byId[r.id] = r.week; });
  docs.expenses.forEach(function (r) { byId[r.id] = r.date; });
  var n = 0;
  ["巡回ログ", "部屋別ログ", "経費台帳"].forEach(function (name) {
    var sh = ss().getSheetByName(name); if (!sh) return;
    var idc = idColumn(sh, false); if (!idc) return;
    var last = sh.getLastRow(); if (last < 2) return;
    var ids = sh.getRange(2, idc, last - 1, 1).getValues();
    ids.forEach(function (v, i) {
      var d = byId[String(v[0] || "")]; if (!d) return;
      sh.getRange(i + 2, 1).setValue(dateOf(d)).setNumberFormat("yyyy/mm/dd"); n++;
    });
  });
  var msg = "日付を書き直しました：" + n + " 行（スプシのタイムゾーン " + sheetTz() + " 基準）";
  Logger.log(msg); SpreadsheetApp.getActive().toast(msg); return msg;
}
/* 旧アプリから移行した記録のうち、10/6 に入力されたのに訪問日が 10/5（当時の週キー）になっていた4件を 10/6 に直す。
   _app_db の week を書き換え、巡回ログ・部屋別ログの A列も repairDates() で書き直す。何度実行しても同じ結果 */
function fixVisitDates() {
  var FIX = { m7v9mtwhkj2lf1ga4ovx: "2026-10-06", "6sxqysgo5hojclaycvdn": "2026-10-06", zgjurui20aaixqesdaz6: "2026-10-06", y6k1s9p3ptibnslmheeu: "2026-10-06" };
  var sh = dbSheet(); var last = sh.getLastRow(); var n = 0;
  if (last >= 2) {
    var v = sh.getRange(2, 1, last - 1, 6).getValues();
    v.forEach(function (r, i) {
      if (String(r[0]) !== "weekly" || !FIX[String(r[1])]) return;
      var rec; try { rec = JSON.parse(r[5]); } catch (e) { return; }
      if (rec.week === FIX[String(r[1])]) return;
      rec.week = FIX[String(r[1])];
      sh.getRange(i + 2, 4, 1, 3).setValues([[nowIso(), "fixdate", JSON.stringify(rec)]]); n++;
    });
  }
  var msg = "訪問日を直しました：" + n + " 件 → " + repairDates();
  Logger.log(msg); SpreadsheetApp.getActive().toast(msg); return msg;
}
/* まとめ買いした景品（2026-10-08 エスプラン一括 ¥110,000 税抜）の仕入単価を景品マスタ D 列に入れる。
   ロット＝K 列メモに BULK_MARK（「一括¥110,000」）がある行 ＋ B 列仕入先が BULK_VENDOR で D 列が 0 の行。
   そのうち「単価が分かっている行」（D 列に手で入れた単価があり、メモに「数量按分」が無い行）はその単価のまま、
   残り ＝ 合計 − Σ(分かっている単価 × 数量) を、残りの行に数量で按分する（1 個 ＝ 残り ÷ Σ(数量 × 重み)）。
   重み BULK_WEIGHT_BIG は機械タイプ「カリーノ用」1 個を 4人機用の何個分と見るか。1 なら同じ単価。
   按分で入れた行はメモに「数量按分」が付くので、再実行すると按分し直される（手で入れた単価の行は触らない）。
   手順：resetBulkCost で按分分を 0 に戻す → 分かっている単価を D 列に手で入れる → allocateBulkCost */
var BULK_TOTAL = 110000, BULK_VENDOR = "株式会社エスプラン", BULK_WEIGHT_BIG = 1;
var BULK_MARK = "一括¥" + BULK_TOTAL.toLocaleString();
function bulkRows_() {
  var sh = ss().getSheetByName("景品マスタ"); if (!sh) throw new Error("景品マスタがありません");
  var v = sh.getDataRange().getValues();
  var hdr = v[0].map(function (h) { return String(h || "").replace(/\s/g, ""); });
  function ci(name) { for (var i = 0; i < hdr.length; i++) if (hdr[i].indexOf(name) === 0) return i; return -1; }
  var C = { name: ci("品名"), vendor: ci("仕入先"), kind: ci("機械タイプ"), cost: ci("仕入単価"), qty: ci("買った数量"), memo: ci("メモ") };
  var rows = [];
  for (var i = 1; i < v.length; i++) {
    var r = v[i]; var name = clean(r[C.name]); if (!name) continue;
    var memo = clean(r[C.memo]), cost = num(r[C.cost]), q = num(r[C.qty]);
    var inLot = memo.indexOf(BULK_MARK) >= 0 || (clean(r[C.vendor]) === BULK_VENDOR && !(cost > 0) && !isFreeMemo_(memo, cost));   // 無料（0円）の行は「単価が分からない」ではないので按分しない（依頼㉘）
    if (!inLot) continue;
    rows.push({ i: i + 1, name: name, q: q, cost: cost, memo: memo, w: /カリーノ/.test(clean(r[C.kind])) ? BULK_WEIGHT_BIG : 1,
                auto: memo.indexOf("数量按分") >= 0 });
  }
  return { sh: sh, C: C, rows: rows };
}
function resetBulkCost() {                      // 按分で入れた単価を 0 に戻す（ロットの印は残す）。手で入れた単価はそのまま
  var b = bulkRows_(), n = 0;
  b.rows.forEach(function (x) {
    if (!x.auto) return;
    b.sh.getRange(x.i, b.C.cost + 1).setValue(0);
    var base = x.memo.replace(/\s*／?\s*一括¥[\d,]+（税抜）を数量按分\s*[\d-]*/g, "").replace(/^\s*／\s*|\s*／\s*$/g, "");
    b.sh.getRange(x.i, b.C.memo + 1).setValue((base ? base + " ／ " : "") + BULK_MARK + "（税抜）");   // ロットの印は必ず残す
    n++;
  });
  dropCache("sheet_master");
  var msg = "按分していた " + n + " 行の単価を 0 に戻しました。分かっている単価を D 列に入れてから allocateBulkCost を実行してください";
  Logger.log(msg); SpreadsheetApp.getActive().toast(msg); return msg;
}
function allocateBulkCost() {
  var b = bulkRows_(), known = [], unknown = [], knownSum = 0, wsum = 0;
  b.rows.forEach(function (x) {
    if (x.cost > 0 && !x.auto) { known.push(x); knownSum += x.cost * x.q; }
    else if (x.q > 0) { unknown.push(x); wsum += x.q * x.w; }
  });
  if (!unknown.length) return "按分する行がありません（単価 0 の行、または「数量按分」の行が無い）";
  var remain = BULK_TOTAL - knownSum;
  if (!(remain > 0)) return "分かっている単価の合計 ¥" + knownSum.toLocaleString() + " が一括金額 ¥" + BULK_TOTAL.toLocaleString() + " を超えています。単価を見直してください";
  var unit = remain / wsum, total = knownSum, lines = [];
  unknown.forEach(function (x) {
    var c = Math.round(unit * x.w); total += c * x.q;
    b.sh.getRange(x.i, b.C.cost + 1).setValue(c);
    var base = x.memo.replace(/\s*／?\s*一括¥[\d,]+（税抜）を数量按分\s*[\d-]*/g, "").replace(/^\s*／\s*|\s*／\s*$/g, "");
    var note = BULK_MARK + "（税抜）を数量按分 " + nowIso().slice(0, 10);
    b.sh.getRange(x.i, b.C.memo + 1).setValue(base ? base + " ／ " + note : note);
    lines.push(x.name + " ×" + x.q + " @" + c);
  });
  known.forEach(function (x) {                   // 分かっている単価の行にはロットの印だけ付ける（既にあれば何もしない）
    if (x.memo.indexOf(BULK_MARK) < 0) b.sh.getRange(x.i, b.C.memo + 1).setValue((x.memo ? x.memo + " ／ " : "") + BULK_MARK + "（税抜）単価確定");
  });
  dropCache("sheet_master");
  var msg = "分かっている単価 " + known.length + " 行（合計 ¥" + knownSum.toLocaleString() + "）＋ 按分 " + unknown.length + " 行（残り ¥" + remain.toLocaleString() + " → 1個 ≒ ¥" + Math.round(unit) +
    (BULK_WEIGHT_BIG !== 1 ? "、カリーノ用は ×" + BULK_WEIGHT_BIG : "") + "）。単価×数量の合計 ¥" + total.toLocaleString() + "（端数の差 ¥" + (total - BULK_TOTAL).toLocaleString() + "）\n" +
    (known.length ? "【確定】" + known.map(function (x) { return x.name + " ×" + x.q + " @" + x.cost; }).join("、") + "\n" : "") + "【按分】\n" + lines.join("\n");
  Logger.log(msg); SpreadsheetApp.getActive().toast("按分 " + unknown.length + " 行（1個 ≒ ¥" + Math.round(unit) + "）、確定 " + known.length + " 行"); return msg;
}
/* テスト発注など、実際には出していない発注番号を EXAmuse 発注システムのスプシから消す（2026-10-08 EH-20261005-1）。
   消すもの：発注履歴タブ（B 列 発注No が一致する行）、発注要求タブ（H 列 発注No が一致、または G 列 結果にその番号を含む行）、
   商品一覧 S 列 発注状況・T 列 チェック結果（その番号を含むときだけ空にする）。景品マスタ（クレーンゲーム日報）は触らない。
   先頭の DELETE_ORDER_NO を変えれば他の番号にも使える。再実行しても安全（該当が無ければ何もしない） */
var DELETE_ORDER_NO = "EH-20261005-1";
function deleteOrderNo() {
  var no = clean(DELETE_ORDER_NO); if (!no) return "DELETE_ORDER_NO が空です";
  var x = exaSs(), msg = [];
  function dropRows(sheetName, test) {
    var sh = x.getSheetByName(sheetName); if (!sh) { msg.push(sheetName + "：タブなし"); return; }
    var v = sh.getDataRange().getValues(), n = 0;
    for (var i = v.length - 1; i >= 1; i--) if (test(v[i])) { sh.deleteRow(i + 1); n++; }
    msg.push(sheetName + "：" + n + " 行削除");
  }
  dropRows("発注履歴", function (r) { return clean(r[1]) === no; });
  dropRows("発注要求", function (r) { return clean(r[7]) === no || String(r[6] || "").indexOf(no) >= 0; });
  var items = x.getSheetByName("商品一覧");
  if (items) {
    var v = items.getDataRange().getValues(), n = 0;
    for (var i = 1; i < v.length; i++) {
      var st = String(v[i][EXA.status - 1] || "");
      if (st.indexOf(no) >= 0) { items.getRange(i + 1, EXA.status).setValue(""); items.getRange(i + 1, EXA.check).setValue(""); n++; }
    }
    msg.push("商品一覧：発注状況を空にした " + n + " 行");
  }
  try { CacheService.getScriptCache().remove("sourcing"); } catch (e) {}
  var out = no + " を消しました → " + msg.join("、");
  Logger.log(out); SpreadsheetApp.getActive().toast(out); return out;
}
/* 景品名が全部空のまま保存された記録を、同じ店舗・機械の直前の記録から復元する（2026-10-09）。
   起きたこと：端末のキャッシュに直前の訪問が無い状態で店舗・機械を選ぶと、部屋／枠の景品名が空のフォームになり、
   そのまま保存されると以後の訪問も空のまま引き継がれる（BOX は全枠「空き」、4人機は景品名なし）。
   直し方：BOX は 枠 i の景品名＝直前の記録の filled||prize、4人機は 部屋 k の景品名＝直前の addPrize(補充あり)||prize。
   出た枠・補充・払出の数は触らない。直したあと 景品実績 を作り直す。再実行しても安全 */
function repairChain() {
  var sh = dbSheet(), last = sh.getLastRow(); if (last < 2) return "記録なし";
  var v = sh.getRange(2, 1, last - 1, 6).getValues(), rows = [];
  v.forEach(function (r, i) { if (String(r[0]) !== "weekly") return; var rec; try { rec = JSON.parse(r[5]); } catch (e) { return; } rec.id = String(r[1]); rows.push({ row: i + 2, rec: rec }); });
  rows.sort(function (a, b) { return String(a.rec.createdAt || "").localeCompare(String(b.rec.createdAt || "")); });
  var lastNamed = {}, fixed = [], docs = readAllDocs();
  function slotName(s) { return clean(s.filled) || clean(s.prize); }
  function roomName(x) { return (x.addPrize && num(x.add) > 0) ? clean(x.addPrize) : clean(x.prize); }
  rows.forEach(function (x) {
    var rec = x.rec, key = rec.store + "|" + rec.machine, prev = lastNamed[key], changed = false;
    if (rec.slots && rec.slots.length) {
      var named = rec.slots.filter(function (s) { return slotName(s); }).length;
      if (!named && prev && prev.slots && prev.slots.length) {
        rec.slots.forEach(function (s) { var ps = prev.slots.filter(function (q) { return q.i === s.i; })[0]; if (ps && slotName(ps)) { s.prize = slotName(ps); changed = true; } });
      }
      if (rec.slots.filter(function (s) { return slotName(s); }).length) lastNamed[key] = rec;
    } else if (rec.rooms && rec.rooms.length) {
      var namedR = rec.rooms.filter(function (r) { return clean(r.prize); }).length;
      if (!namedR && prev && prev.rooms && prev.rooms.length) {
        rec.rooms.forEach(function (r) { var pr = prev.rooms.filter(function (q) { return q.k === r.k; })[0]; var nm = pr ? roomName(pr) : ""; if (nm) { r.prize = nm; if (!clean(r.addPrize)) r.addPrize = nm; changed = true; } });
      }
      if (rec.rooms.filter(function (r) { return clean(r.prize); }).length) lastNamed[key] = rec;
    }
    if (changed) {
      sh.getRange(x.row, 4, 1, 3).setValues([[nowIso(), "repair", JSON.stringify(stripId(rec))]]);
      docs.weekly = docs.weekly.map(function (r) { return r.id === rec.id ? rec : r; });
      rematerialize(rec, docs);
      fixed.push(rec.week + " " + rec.store + " " + rec.machine);
    }
  });
  var st = fixed.length ? rebuildPrizeStats() : "（景品実績はそのまま）";
  var msg = "景品名を復元した記録 " + fixed.length + " 件" + (fixed.length ? "：\n" + fixed.join("\n") : "") + "\n" + st;
  Logger.log(msg); SpreadsheetApp.getActive().toast("景品名を復元：" + fixed.length + " 件"); return msg;
}
/* ===================== 自動更新（GitHub の Code.gs を取り込み、新バージョンをデプロイ） =====================
   菊地さんの「Copy raw file → 貼り付け → デプロイ」を無くす仕組み（2026-10-09、菊地さん承認：push した内容がそのまま本番に反映されるリスクを了承済み）。
   15 分ごとのトリガー（installTriggers で登録）と、エディタから selfUpdate を実行したときに動く。内容が変わっていなければ何もしない。
   1. GitHub の raw Code.gs を取得 → 構文チェック（new Function）→ 前回取り込んだ内容と同じなら終了
   2. Apps Script API でこのプロジェクトのコードを置き換え（マニフェスト appsscript.json は触らない）
   3. 新しいバージョンを作り、既存のウェブアプリのデプロイをそのバージョンに付け替える（URL は変わらない）
   一回きりの準備：(a) https://script.google.com/home/usersettings で「Google Apps Script API」をオン
   (b) appsscript.json の oauthScopes に script.projects / script.deployments / script.external_request を追加（HANDOVER 参照）
   (c) エディタから selfUpdate を 1 回実行して権限を許可 */
/* ===================== 在庫・必要指標（2026-10-13 菊地さん「景品マスタに在庫管理表の項目を追加し、必要指標を計測したい」） =====================
   景品マスタの右端に「クレーン在庫管理表.xlsx」の項目を足す（既存の列は動かさない）：
     仕入日・納品日・店舗・購入者（アプリの景品登録で入る）／仕入単価（税込）・仕入額（税抜/税込）・棚卸残高（税抜/税込）・販売確認（数式）／確認日（残りが0になった日）
   棚卸残高 ＝ 残り在庫（買った数 − 補充 ＋ 回収）× 仕入単価。販売確認は残りが0になると〇。
   「必要指標」タブ（月ごと・全店／倉庫／店舗別）：
     全店：①期首棚卸高 ＋ ②仕入高（仕入日の月）− ③期末棚卸高 ＝ ④売上原価。③＝倉庫の在庫 ＋ 機械の中の景品（各店の最後の巡回時の残り数）
     倉庫（店に出していない在庫）：②仕入高、④＝店に出した分
     店舗：①③＝その店の機械の中の景品、②＝その店に入れた景品（補充 − 回収）、④＝その店で出た景品の原価
   金額は税抜で計算し、税込（×1.1）も並べる。10 分ごとのトリガー（importPhotoChecks）で必要なときに作り直す */
var PRIZE_EXTRA_HEADERS = ["仕入日", "納品日", "店舗", "購入者", "仕入単価（税込）", "仕入額（税抜）", "仕入額（税込）", "棚卸残高（税抜）", "棚卸残高（税込）", "販売確認", "確認日"];
var TAX_RATE = 0.1;
var METRICS_SHEET = "必要指標";
/* ===================== 単価の税区分（2026-11-13 菊地さん「景品の表示を全て税込に。個店は税込で入力、インフィニティは税抜で混ざっている」） =====================
   持ち方は 1 つ：景品マスタ D 列「仕入単価（税抜）」と _app_db の prizes.cost は 税抜。表示（アプリ・景品実績）は すべて 税込 ＝ ROUND(税抜 × 1.1)。
   理由：景品マスタの税込列・仕入額・棚卸残高・必要指標の数式と、EXAmuse 発注の自動登録（Mac が税抜で D 列に書く）が全部 D＝税抜 を前提にしているので、
   そこを動かさず「税込で入力された分だけ税抜に換算して入れる」のがいちばん影響が少ない。
   卸（インフィニティ・エスプラン）＝税抜で入力・発注。それ以外（ドン・キホーテ・ブックオフなどの個店）＝税込で入力 → 税抜に換算（小数 2 桁。×1.1 を四捨五入すると元の税込に戻る）。
   アプリの景品登録は 税込／税抜 の切替を送る（rec.tax＝"in"／"ex"、rec.costIn＝税込）。切替が無い古いアプリからの登録は仕入先で判定する。
   景品マスタに手で入れた行は 10 分ごとの normalizeMasterTax_ が同じ規則で換算し、メモに「税込 ¥X で入力 → 税抜 ¥Y に換算」と残す（メモに「税抜」と書いてある行は触らない） */
var TAX_EX_VENDOR_RE = /インフィニティ|エスプラン/;
var TAX_MARK = "税抜に換算";
/* 無料（0 円）で仕入れた景品（2026-12-24 依頼㉘ 菊地さん「無料で仕入れた在庫もあるので 0 円で在庫登録できるように」）。
   アプリ登録の記録は free:true、景品マスタの行は D 列 0 ＋ メモに「無料」。「単価 0 ＝ 無料」と「単価 0 ＝ 単価が分からない（未入力）」をここで区別する。
   無料の景品：単価 0 のまま保存（税込換算もしない）、在庫は数える、巡回の原価・景品実績・在庫会計の残高は 0 円。単価未入力を埋める処理（数量按分 allocateBulkCost など）の対象にしない */
var FREE_MARK = "無料（0円）";
function isFreePrize_(p) { return !!p && (p.free === true || (!(num(p.cost) > 0) && /無料/.test(String(p.memo || "")))); }
function isFreeMemo_(memo, cost) { return !(num(cost) > 0) && /無料/.test(String(memo || "")); }   // 景品マスタの行：単価 0 でメモに「無料」
function isTaxExVendor_(v) { return TAX_EX_VENDOR_RE.test(String(v || "")); }
/* すでに 0 円（単価不明の扱い）で入っている景品を「無料」に直す（依頼㉘）。菊地さんが「それは無料」と答えた品名を FREE_FIX に入れて push すると、
   maintenanceOnce_ が一度だけ実行する（ScriptProperties freeFixList＝実行した品名の一覧、freeFixAt＝結果）。一覧を増やせばその分だけまた動く。
   景品マスタ：同名の行の D 列を 0、メモに「無料（0円）」。_app_db の prizes：free:true・cost 0・costIn 0・メモ。景品実績も作り直す。再実行しても同じ */
var FREE_FIX = ["まっくろモンスター", "ちいかわツリー"];   // 2026-12-24 菊地さん「無料」（まっくろモンスター 単価 0・ちいかわツリー 単価 1 円 → 0）
function markFreePrizes_() {
  if (!FREE_FIX.length) return "対象なし";
  var ps = ss().getSheetByName("景品マスタ"); if (!ps) return "景品マスタなし";
  var m = headerMap_(ps), cN = hcol_(m, "品名"), cD = hcol_(m, "仕入単価（税抜）"), cM = hcol_(m, "メモ");
  var keys = {}; FREE_FIX.forEach(function (n) { keys[normKey_(n)] = 1; });
  var done = [], last = ps.getLastRow();
  if (last >= 2) {
    var v = ps.getRange(2, 1, last - 1, ps.getLastColumn()).getValues();
    v.forEach(function (r, i) {
      var name = clean(r[cN - 1]); if (!name || !keys[normKey_(name)]) return;
      var memo = cM ? String(r[cM - 1] || "") : "", cost = num(r[cD - 1]);
      if (!(cost > 0) && /無料/.test(memo)) return;                                   // もう無料
      ps.getRange(i + 2, cD).setValue(0);
      if (cM && !/無料/.test(memo)) ps.getRange(i + 2, cM).setValue((memo ? memo + " ／ " : "") + FREE_MARK + (cost > 0 ? "（単価 " + cost + " → 0 に修正）" : ""));
      done.push(name + "（景品マスタ " + (i + 2) + " 行目）");
    });
  }
  var sh = dbSheet(), dv = sh.getDataRange().getValues();
  dv.forEach(function (r, i) {
    if (String(r[0]) !== "prizes") return;
    var rec; try { rec = JSON.parse(r[5]); } catch (e) { return; }
    if (!keys[normKey_(rec.name)] || rec.free === true) return;
    rec.free = true; rec.cost = 0; rec.costIn = 0; rec.freeFixedAt = nowIso();
    var mm = clean(rec.memo || ""); if (!/無料/.test(mm)) rec.memo = (mm ? mm + " ／ " : "") + FREE_MARK;
    sh.getRange(i + 1, 4).setValue(nowIso()); sh.getRange(i + 1, 6).setValue(JSON.stringify(rec));
    done.push(rec.name + "（アプリの記録）");
  });
  if (done.length) { dropCache("sheet_master"); markMetricsDirty_(); try { rebuildStock(); } catch (e) { Logger.log("rebuildStock: " + e); } try { rebuildPrizeStats(); } catch (e) { Logger.log("rebuildPrizeStats: " + e); } }
  var msg = done.length ? "無料（0円）に直した：" + done.join("、") : "変更なし（すでに無料）";
  Logger.log(msg); return msg;
}
/* 在庫がマイナスの景品を「数えた数 0」で在庫 0 に合わせる（依頼㉜）。菊地さんが「実際の在庫 0」と確認した品名を ZERO_FIX_1224.names に入れて push すると、
   maintenanceOnce_ が一度だけ（ScriptProperties zeroStock1224At、失敗時 zeroStock1224Err）、アプリの在庫整理で「数えた数 0」を入れて保存したのと同じ形の
   棚卸の記録（collection "stock"、items[]（name／kind／counted 0／computed＝計算上の在庫／delta）、kind "棚卸"、basis "total"）を 1 件だけ _app_db に書く。
   日付＝実行日、担当（by／staff）＝菊地翔平、メモ＝「菊地さん確認：在庫 0（2026-12-24）」、印 fix:"zeroStock1224"。
   景品マスタ・巡回記録は触らない。書いたあと在庫整理タブ（rebuildStock）と在庫会計（rebuildStockAcct）を作り直す。
   印の付いた記録がすでにあれば何もしない（再実行しても二重にならない）。計算上の在庫がすでに 0 の景品・在庫の表に無い景品は入れず結果に残す */
var ZERO_FIX_1224 = { names: ["たまごっちみずいろ", "ちいかわバスフィズ"], by: "菊地翔平", memo: "菊地さん確認：在庫 0（2026-12-24）", tag: "zeroStock1224" };
function fixZeroStock1224_() {
  var T = ZERO_FIX_1224, docs = readAllDocs();
  var done = (docs.stock || []).filter(function (d) { return d.fix === T.tag; });
  if (done.length) return "直し済み（棚卸 " + done.map(function (d) { return d.id; }).join(",") + "）";
  var table = stockTable_(docs), byKey = {}; table.forEach(function (t) { byKey[t.key] = t; });
  var items = [], skipped = [];
  T.names.forEach(function (n) {
    var t = byKey[normKey_(n)];
    if (!t) { skipped.push(n + "：在庫の表に無い"); return; }
    if (t.left === 0) { skipped.push(t.name + "：すでに 0"); return; }
    items.push({ name: t.name, kind: t.kind, counted: 0, computed: t.left, delta: 0 - t.left });   // アプリ saveStock と同じ項目
  });
  if (!items.length) return "対象なし（" + skipped.join("、") + "）";
  var now = nowIso();
  var rec = { items: items, memo: T.memo, kind: "棚卸", date: now.slice(0, 10), basis: "total", fix: T.tag, createdAt: now, by: T.by, staff: T.by, sentAt: now };
  var id = newId();
  dbSheet().appendRow(["stock", id, rec.createdAt, now, T.by, JSON.stringify(rec)]);
  bumpDbVersion_(); markMetricsDirty_();
  try { rebuildStock(); } catch (e) { Logger.log("rebuildStock: " + e); }
  try { rebuildStockAcct(); } catch (e) { Logger.log("rebuildStockAcct: " + e); }
  var msg = "棚卸 1 件（" + id + "・" + rec.date + "・" + T.by + "）：" + items.map(function (i) { return i.name + " 計算 " + i.computed + " → 数えた 0（調整 " + (i.delta > 0 ? "+" : "") + i.delta + "）"; }).join("、") +
            (skipped.length ? "／入れなかった：" + skipped.join("、") : "");
  Logger.log(msg); return msg;
}
function taxIn_(c) { return Math.round(num(c) * (1 + TAX_RATE)); }                       // 税抜 → 税込（四捨五入）
function exOfIn_(c) { return Math.round(num(c) / (1 + TAX_RATE) * 100) / 100; }        // 税込 → 税抜（小数 2 桁）
function normalizePrizeTax_(rec) {
  var mode = (rec.tax === "in" || rec.tax === "ex") ? rec.tax : (isTaxExVendor_(rec.vendor) ? "ex" : "in");
  if (rec.free === true || (!(num(rec.cost) > 0) && !(num(rec.costIn) > 0) && /無料/.test(String(rec.memo || "")))) {   // 無料（0 円）：単価 0 で保存。拒否も空扱いもしない（依頼㉘）
    rec.free = true; rec.cost = 0; rec.costIn = 0; rec.tax = mode;
    var memo = clean(rec.memo || ""); if (!/無料/.test(memo)) rec.memo = (memo ? memo + " ／ " : "") + FREE_MARK;   // 景品マスタのメモ列にも「無料（0円）」が入る（手入力行と同じ印）
    return rec;
  }
  if (mode === "in") { var inv = num(rec.costIn) > 0 ? num(rec.costIn) : num(rec.cost); rec.costIn = inv; rec.cost = exOfIn_(inv); }
  else { rec.cost = num(rec.cost); rec.costIn = taxIn_(rec.cost); }
  rec.tax = mode;
  return rec;
}
/* 景品マスタと _app_db の prizes を「税抜」にそろえる。first＝true は一度だけの一括処理（アプリ登録の記録に tax を付ける）。
   以後は 10 分ごとに呼ばれ、手で足した個店の行（仕入先が卸でない・アプリID なし・メモに「税抜」が無い・単価あり）だけ換算する。何度呼んでも同じ結果 */
function normalizeMasterTax_(first) {
  var ps = ss().getSheetByName("景品マスタ"); if (!ps) return "景品マスタなし";
  var m = headerMap_(ps), cN = hcol_(m, "品名"), cV = hcol_(m, "仕入先"), cD = hcol_(m, "仕入単価（税抜）"), cM = hcol_(m, "メモ"), cI = idColumn(ps, false);
  if (!cN || !cV || !cD) return "列が見つかりません";
  var today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"), done = [], tagged = 0;
  var docs = readAllDocs(), byId = {}; (docs.prizes || []).forEach(function (d) { byId[d.id] = d; });
  var dbRows = {};
  if (first) {   // アプリ登録の記録：tax が無いものに付ける（個店＝税込で入力されていたので税抜に換算、卸＝そのまま税抜）
    var v = dbSheet().getDataRange().getValues();
    v.forEach(function (r, i) { if (String(r[0]) === "prizes") dbRows[String(r[1])] = i + 1; });
    (docs.prizes || []).forEach(function (d) {
      if (d.tax === "in" || d.tax === "ex") return;
      var rec = Object.assign({}, d); delete rec.costIn; normalizePrizeTax_(rec);
      rec.taxFixedAt = today;
      var row = dbRows[d.id]; if (!row) return;
      dbSheet().getRange(row, 4).setValue(nowIso()); dbSheet().getRange(row, 6).setValue(JSON.stringify(stripId(rec)));   // D 更新時刻・F JSON（E 担当はそのまま）
      byId[d.id] = rec; tagged++;
    });
  }
  var last = ps.getLastRow(); if (last < 2) return "行なし";
  var vals = ps.getRange(2, 1, last - 1, ps.getLastColumn()).getValues();
  vals.forEach(function (r, i) {
    var name = clean(r[cN - 1]); if (!name) return;
    var vendor = clean(r[cV - 1]), cost = num(r[cD - 1]), memo = cM ? String(r[cM - 1] || "") : "", id = cI ? clean(r[cI - 1]) : "";
    if (!(cost > 0) || !vendor || isTaxExVendor_(vendor)) return;          // 卸・仕入先空欄・単価なし（単価未入力も 無料（0円）も） は触らない（税抜のまま）
    if (/税抜/.test(memo)) return;                                          // 「税抜」と書いてあれば税抜入力（換算済みの印もここに含む）
    if (id) {                                                               // アプリ登録の行：記録の税区分に合わせる（記録が税込入力なら D も換算）
      var d = byId[id]; if (!d) return;
      if (d.tax === "in" && num(d.costIn) > 0) {
        if (Math.abs(cost - num(d.cost)) < 0.005) return;                   // すでに税抜
        if (Math.round(cost) !== Math.round(num(d.costIn))) return;         // 手で別の値に変えてある → 触らない
      } else return;
    }
    var ex = exOfIn_(cost);
    ps.getRange(i + 2, cD).setValue(ex).setNumberFormat("#,##0.##");
    if (cM) ps.getRange(i + 2, cM).setValue((memo ? memo + " ／ " : "") + "税込 ¥" + yen(cost) + " で入力 → " + today + " " + TAX_MARK + "（¥" + ex + "）");
    done.push(name + " ¥" + yen(cost) + "→" + ex);
  });
  if (done.length || tagged) { dropCache("sheet_master"); markMetricsDirty_(); }
  var msg = (tagged ? "アプリ登録 " + tagged + " 件に税区分を付けた。" : "") + (done.length ? "景品マスタ " + done.length + " 行を税抜に換算：" + done.join("、") : "景品マスタの換算対象なし");
  Logger.log(msg); return msg;
}
/* 保存済みの巡回記録（weekly）の景品原価 cost を税込で計算し直す。アプリが保存時に「払出 × 単価」で自動計算した値（＝旧単価で計算した額と一致）だけ置き換え、
   手で直した値（一致しない）はそのまま残す。0 円で保存されていた記録（単価未登録のまま保存）は計算し直す。巡回ログ G 列も直し、景品実績を作り直す */
function recomputeWeeklyCostsTax_() {
  var docs = readAllDocs(), master = readPrizeMaster().rows;
  var app = {}; (docs.prizes || []).forEach(function (d) { if (d.name && !(d.name in app)) app[d.name] = d; });
  var sheet = {}; master.forEach(function (r) { if (r.name && !(r.name in sheet)) sheet[r.name] = r; });
  var find = function (n) { return app[n] || sheet[n] || null; };
  var oldUnit = function (n) { var p = find(n); return p ? (isTaxExVendor_(p.vendor) ? num(p.cost) : taxIn_(p.cost)) : 0; };   // 直す前：個店は税込のまま・卸は税抜
  var newUnit = function (n) { var p = find(n); return p ? taxIn_(p.cost) : 0; };                                                 // 直した後：全部 税込
  var opt = {}; (docs.settings || []).forEach(function (d) { if (d.id === "prizeOpt" && d.opts) opt = d.opts; });
  var setOf = function (n) { var p = app[n]; if (p && num(p.boxSet) > 1) return Math.round(num(p.boxSet)); var o = opt[n] || {}; if (num(o.boxSet) > 1) return Math.round(num(o.boxSet)); var s = sheet[n]; if (s && num(s.boxSet) > 1) return Math.round(num(s.boxSet)); return 1; };
  var auto = function (rec, unit, setAware) {
    var t = 0;
    if (rec.mtype === "box" || (rec.slots || []).length) (rec.slots || []).forEach(function (sl) { if (!sl.out) return; var n = setAware ? (num(sl.pset) > 0 ? Math.round(num(sl.pset)) : setOf(sl.prize)) : 1; t += (unit(sl.prize) || 0) * n; });
    else (rec.rooms || []).forEach(function (rm) { if (rm.pays === null || rm.pays === undefined || rm.pays === "") return; var u = unit(rm.prize); if (u) t += num(rm.pays) * u; });
    return Math.round(t);
  };
  var sh = dbSheet(), v = sh.getDataRange().getValues(), rows = {};
  v.forEach(function (r, i) { if (String(r[0]) === "weekly") rows[String(r[1])] = i + 1; });
  var log = ss().getSheetByName("巡回ログ"), logId = log ? idColumn(log, false) : 0;
  var logIds = (log && logId && log.getLastRow() > 1) ? log.getRange(2, logId, log.getLastRow() - 1, 1).getValues().map(function (x) { return String(x[0]); }) : [];
  var n = 0, kept = [], same = 0;
  (docs.weekly || []).forEach(function (rec) {
    var stored = Math.round(num(rec.cost)), o1 = auto(rec, oldUnit, true), o2 = auto(rec, oldUnit, false), nv;
    if (stored === o1) nv = auto(rec, newUnit, true);
    else if (stored === o2) nv = auto(rec, newUnit, false);
    else if (stored === 0) nv = auto(rec, newUnit, true);
    else { kept.push((rec.week || "") + " " + (rec.store || "") + " " + (rec.machine || "") + " ¥" + yen(stored)); return; }
    if (nv === stored) { same++; return; }
    var row = rows[rec.id]; if (!row) return;
    var out = Object.assign({}, rec, { cost: nv, costTaxFixedAt: nowIso() });
    sh.getRange(row, 4, 1, 1).setValue(nowIso()); sh.getRange(row, 6).setValue(JSON.stringify(stripId(out)));
    logIds.forEach(function (id, i) { if (id === rec.id) log.getRange(i + 2, 7).setValue(nv); });
    n++;
  });
  try { var st = prizeStatsSheet(); st.getRange(1, 9, 1, 2).setValues([["仕入単価（税込）", "景品原価（税込）"]]); rebuildPrizeStats(); } catch (e) { Logger.log("rebuildPrizeStats: " + e); }
  markMetricsDirty_();
  var msg = "巡回記録 " + n + " 件の景品原価を税込に（変わらず " + same + " 件）" + (kept.length ? "。手入力とみて残した " + kept.length + " 件：" + kept.join("、") : "");
  Logger.log(msg); return msg;
}
function colLetter_(c) { var s = ""; while (c > 0) { var m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }
function hdrKey_(x) { return String(x == null ? "" : x).replace(/\s/g, ""); }
function headerMap_(sh) { var lc = Math.max(1, sh.getLastColumn()); var h = sh.getRange(1, 1, 1, lc).getValues()[0]; var m = {}; h.forEach(function (x, i) { var k = hdrKey_(x); if (k && !(k in m)) m[k] = i + 1; }); return m; }
function hcol_(m, name) { var k = hdrKey_(name); if (m[k]) return m[k]; for (var x in m) if (x.indexOf(k) === 0) return m[x]; return 0; }
function normKey_(s) { return String(s == null ? "" : s).normalize("NFKC").replace(/[\s　・･]/g, "").toLowerCase(); }
function ensurePrizeColumns() {
  var sh = ss().getSheetByName("景品マスタ"); if (!sh) return 0;
  var m = headerMap_(sh), added = 0;
  PRIZE_EXTRA_HEADERS.forEach(function (h) {
    if (m[hdrKey_(h)]) return;
    var c = sh.getLastColumn() + 1;
    if (c > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), 1);
    sh.getRange(1, c).setValue(h).setFontWeight("bold");
    added++; m = headerMap_(sh);
  });
  var D = colLetter_(hcol_(m, "仕入単価（税抜）")), F = colLetter_(hcol_(m, "買った数量")), J = colLetter_(hcol_(m, "残り在庫"));
  var R = function (L) { return L + "2:" + L + "1000"; };
  var f = {
    "仕入単価（税込）": '=ARRAYFORMULA(IF(' + R("A") + '="","",ROUND(' + R(D) + '*' + (1 + TAX_RATE) + ')))',
    "仕入額（税抜）": '=ARRAYFORMULA(IF(' + R("A") + '="","",' + R(D) + '*' + R(F) + '))',
    "仕入額（税込）": '=ARRAYFORMULA(IF(' + R("A") + '="","",ROUND(' + R(D) + '*' + R(F) + '*' + (1 + TAX_RATE) + ')))',
    "棚卸残高（税抜）": '=ARRAYFORMULA(IF(' + R("A") + '="","",IF(N(+' + R(J) + ')<0,0,N(+' + R(J) + '))*' + R(D) + '))',
    "棚卸残高（税込）": '=ARRAYFORMULA(IF(' + R("A") + '="","",ROUND(IF(N(+' + R(J) + ')<0,0,N(+' + R(J) + '))*' + R(D) + '*' + (1 + TAX_RATE) + ')))',
    "販売確認": '=ARRAYFORMULA(IF(' + R("A") + '="","",IF((' + R(F) + '<>"")*(' + R(J) + '<>"")*(' + R(J) + '<=0),"〇","")))'
  };
  Object.keys(f).forEach(function (h) {
    var c = hcol_(m, h); if (!c) return;
    var cell = sh.getRange(2, c);
    if (String(cell.getFormula() || "") === f[h]) return;
    if (sh.getMaxRows() > 2) sh.getRange(3, c, sh.getMaxRows() - 2, 1).clearContent();
    cell.setFormula(f[h]);
    sh.getRange(2, c, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat(h === "販売確認" ? "@" : "#,##0");
  });
  ["仕入日", "納品日", "確認日"].forEach(function (h) { var c = hcol_(m, h); if (c) sh.getRange(2, c, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat("yyyy/mm/dd"); });
  return added;
}
/* 景品登録（アプリ）の 仕入日・納品日・店舗・購入者 を右端の列に書く */
function writePrizeExtras_(ps, row, rec) {
  ensurePrizeColumns();
  var m = headerMap_(ps);
  var put = function (h, v, fmt) { var c = hcol_(m, h); if (!c || v === "" || v == null) return; var cell = ps.getRange(row, c); cell.setValue(v); if (fmt) cell.setNumberFormat(fmt); };
  var bd = /^\d{4}-\d{2}-\d{2}/.test(String(rec.buyDate || "")) ? String(rec.buyDate).slice(0, 10) : String(rec.createdAt || nowIso()).slice(0, 10);
  put("仕入日", dateOf(bd), "yyyy/mm/dd");
  if (/^\d{4}-\d{2}-\d{2}/.test(String(rec.deliveryDate || ""))) put("納品日", dateOf(String(rec.deliveryDate).slice(0, 10)), "yyyy/mm/dd");
  put("店舗", clean(rec.store || ""));
  put("購入者", clean(rec.buyer || rec.staff || ""));
}
function ymdOf_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, "yyyy-MM-dd");
  var t = String(v == null ? "" : v), m = t.match(/(20\d{2})[-\/年.]?(\d{1,2})[-\/月.]?(\d{1,2})/);
  return m ? m[1] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[3]).slice(-2) : "";
}
function monthEnd_(ym) { var y = +ym.slice(0, 4), mo = +ym.slice(5, 7); var d = new Date(Date.UTC(y, mo, 0)); return ym + "-" + ("0" + d.getUTCDate()).slice(-2); }
function prevYm_(ym) { var y = +ym.slice(0, 4), mo = +ym.slice(5, 7) - 1; if (mo === 0) { y--; mo = 12; } return y + "-" + ("0" + mo).slice(-2); }
function updateMetrics() {
  ensurePrizeColumns();
  var tz = sheetTz();
  var pm = ss().getSheetByName("景品マスタ"); if (!pm) return "景品マスタがありません";
  var v = pm.getDataRange().getValues(), m = headerMap_(pm);
  var c = function (h) { return hcol_(m, h) - 1; };
  var cN = c("品名"), cC = c("仕入単価（税抜）"), cQ = c("買った数量"), cBD = c("仕入日"), cST = c("店舗"), cMemo = c("メモ"), cJ = c("残り在庫"), cF = c("買った数量"), cCD = c("確認日"), cID = c("アプリID");
  var created = {}; (readAllDocs().prizes || []).forEach(function (r) { created[r.id] = String(r.buyDate || r.createdAt || "").slice(0, 10); });
  var purch = [], amt = {}, qty = {}, lastCost = {};
  for (var i = 1; i < v.length; i++) {
    var r = v[i], name = clean(r[cN]); if (!name) continue;
    var key = normKey_(name), q = num(r[cQ]), cost = num(r[cC]);
    var bd = cBD >= 0 ? ymdOf_(r[cBD], tz) : "";
    if (!bd) {   // 仕入日が空の行は、アプリの登録日・メモの日付（発注No EH-YYYYMMDD／YYYY-MM-DD）で埋める
      bd = (cID >= 0 && created[String(r[cID])]) || ymdOf_(cMemo >= 0 ? r[cMemo] : "", tz);
      if (bd && cBD >= 0) pm.getRange(i + 1, cBD + 1).setValue(dateOf(bd)).setNumberFormat("yyyy/mm/dd");
    }
    purch.push({ key: key, q: q, cost: cost, date: bd, store: cST >= 0 ? clean(r[cST]) : "" });
    amt[key] = (amt[key] || 0) + q * cost; qty[key] = (qty[key] || 0) + q; if (cost) lastCost[key] = cost;
  }
  var unit = function (k) { return qty[k] ? amt[k] / qty[k] : (lastCost[k] || 0); };
  // 部屋別ログ：A 訪問日 B 店舗 C 機械 D 部屋 H 景品 I 補充前数 J 補充景品 K 補充数 L 払出数 M 回収数
  var rs = ss().getSheetByName("部屋別ログ"), logs = [];
  if (rs && rs.getLastRow() >= 2) rs.getRange(2, 1, rs.getLastRow() - 1, 13).getValues().forEach(function (x, idx) {
    var d = ymdOf_(x[0], tz); if (!d) return;
    logs.push({ i: idx, date: d, store: clean(x[1]), machine: clean(x[2]), room: clean(x[3]), prize: normKey_(x[7]), before: x[8], fill: normKey_(x[9]), add: num(x[10]), pays: num(x[11]), take: num(x[12]) });
  });
  logs.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.i - b.i; });
  var stores = MY_STORES.slice(); logs.forEach(function (l) { if (l.store && stores.indexOf(l.store) < 0) stores.push(l.store); });
  // 月の一覧
  var today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd"), first = today.slice(0, 7);
  purch.forEach(function (p) { if (p.date && p.date.slice(0, 7) < first) first = p.date.slice(0, 7); });
  logs.forEach(function (l) { if (l.date.slice(0, 7) < first) first = l.date.slice(0, 7); });
  var months = []; for (var ym = first; ym <= today.slice(0, 7); ym = (function (x) { var y = +x.slice(0, 4), mo = +x.slice(5, 7) + 1; if (mo === 13) { y++; mo = 1; } return y + "-" + ("0" + mo).slice(-2); })(ym)) months.push(ym);
  // ある日の終わり時点の 倉庫在庫（景品ごと）と 店ごとの機械の中の景品（金額）
  var snap = function (end) {
    var wh = {};
    purch.forEach(function (p) { if (!p.date || p.date <= end) wh[p.key] = (wh[p.key] || 0) + p.q; });
    var rooms = {};
    logs.forEach(function (l) {
      if (l.date > end) return;
      if (l.fill && l.add) wh[l.fill] = (wh[l.fill] || 0) - l.add;
      if (l.prize && l.take) wh[l.prize] = (wh[l.prize] || 0) + l.take;
      var k = l.store + "|" + l.machine + "|" + l.room, prev = rooms[k] || {}, aft = {};
      if (/^枠/.test(l.room)) { if (l.fill && l.add > 0) aft[l.fill] = 1; else if (l.prize && num(l.before) > 0) aft[l.prize] = 1; }
      else {
        if (l.prize) { var b = (l.before === "" || l.before === null) ? Math.max(0, (prev[l.prize] || 0) - l.pays) : num(l.before); var left = Math.max(0, b - l.take); if (left) aft[l.prize] = left; }
        if (l.fill && l.add > 0) aft[l.fill] = (aft[l.fill] || 0) + l.add;
      }
      rooms[k] = aft;
    });
    var whVal = 0, neg = 0; Object.keys(wh).forEach(function (k) { if (wh[k] > 0) whVal += wh[k] * unit(k); else if (wh[k] < 0) neg++; });
    var st = {}; stores.forEach(function (s) { st[s] = 0; });
    Object.keys(rooms).forEach(function (k) { var s = k.split("|")[0]; var o = rooms[k]; Object.keys(o).forEach(function (p) { st[s] = (st[s] || 0) + o[p] * unit(p); }); });
    return { wh: whVal, st: st, neg: neg };
  };
  var out = [["月", "区分", "①期首棚卸高（税抜）", "②仕入高（税抜）", "③期末棚卸高（税抜）", "④売上原価（税抜）＝①＋②−③", "①税込", "②税込", "③税込", "④税込", "仕入高（この店の分として仕入れた額・税抜）", "メモ"]];
  var tax = function (x) { return Math.round(x * (1 + TAX_RATE)); };
  var prev = snap(monthEnd_(prevYm_(months[0])));
  months.forEach(function (ym) {
    var end = monthEnd_(ym), cur = snap(end), start = ym + "-01";
    var buy = 0, buyBy = {}; purch.forEach(function (p) { if (p.date && p.date >= start && p.date <= end) { buy += p.q * p.cost; var s = p.store || "（店舗指定なし）"; buyBy[s] = (buyBy[s] || 0) + p.q * p.cost; } });
    var recv = {}; logs.forEach(function (l) { if (l.date < start || l.date > end) return; recv[l.store] = (recv[l.store] || 0) + (l.fill ? l.add * unit(l.fill) : 0) - (l.prize ? l.take * unit(l.prize) : 0); });
    var sum = function (o) { return Object.keys(o).reduce(function (a, k) { return a + (o[k] || 0); }, 0); };
    var o1 = prev.wh + sum(prev.st), o3 = cur.wh + sum(cur.st);
    var row = function (lab, a1, a2, a3, extra, memo) { var a4 = a1 + a2 - a3; out.push([ym, lab, Math.round(a1), Math.round(a2), Math.round(a3), Math.round(a4), tax(a1), tax(a2), tax(a3), tax(a4), extra == null ? "" : Math.round(extra), memo || ""]); };
    row("全店", o1, buy, o3, buy, ym === today.slice(0, 7) ? "今月は途中（" + today + " 時点）" : "");
    var recvAll = sum(recv);
    row("倉庫（店に出していない在庫）", prev.wh, buy, cur.wh, null, "④＝店に出した景品（補充−回収）" + (Math.abs(prev.wh + buy - cur.wh - recvAll) > 1 ? "。差 " + Math.round(prev.wh + buy - cur.wh - recvAll) + " 円は未登録の景品・数え違いなど" : "") + (cur.neg ? "。景品マスタに無い・足りない景品 " + cur.neg + " 種類" : ""));
    stores.forEach(function (s) { if (!(prev.st[s] || cur.st[s] || recv[s] || buyBy[s])) return; row(s, prev.st[s] || 0, recv[s] || 0, cur.st[s] || 0, buyBy[s] || 0, "①③＝機械の中の景品／②＝この店に入れた景品（補充−回収）"); });
    if (buyBy["（店舗指定なし）"]) out.push([ym, "（店舗指定なしの仕入れ）", "", "", "", "", "", "", "", "", Math.round(buyBy["（店舗指定なし）"]), "景品登録で店舗を選ばなかった仕入れ"]);
    prev = cur;
  });
  var sh = ss().getSheetByName(METRICS_SHEET) || ss().insertSheet(METRICS_SHEET);
  sh.clearContents();
  sh.getRange(1, 1, out.length, out[0].length).setValues(out);
  sh.getRange(1, 1, 1, out[0].length).setFontWeight("bold").setWrap(true);
  if (out.length > 1) sh.getRange(2, 3, out.length - 1, 9).setNumberFormat("#,##0");
  sh.setFrozenRows(1); sh.setFrozenColumns(2);
  sh.getRange(out.length + 2, 1).setValue("自動で作り直します（1 日 1 回・深夜 0 時すぎ。すぐ見たいときは Apps Script で updateMetrics を実行）。単価は景品マスタの仕入単価（同じ品名が複数行なら数量で加重平均）。更新 " + nowIso()).setFontColor("#999999");
  // 確認日：残りが 0 以下になった景品に、最後に補充した日を入れる
  if (cCD >= 0 && cJ >= 0) {
    var lastFill = {}; logs.forEach(function (l) { if (l.fill && l.add) lastFill[l.fill] = l.date; });
    var v2 = pm.getDataRange().getValues();
    for (var j = 1; j < v2.length; j++) {
      var nm = clean(v2[j][cN]); if (!nm || v2[j][cCD] || v2[j][cJ] === "" || num(v2[j][cF]) <= 0 || num(v2[j][cJ]) > 0) continue;
      var d0 = lastFill[normKey_(nm)]; if (d0) pm.getRange(j + 1, cCD + 1).setValue(dateOf(d0)).setNumberFormat("yyyy/mm/dd");
    }
  }
  PropertiesService.getScriptProperties().setProperties({ metricsAt: String(Date.now()), metricsDirty: "" });
  return "必要指標を更新しました（" + months.length + " ヶ月）";
}
/* 保存のたびに「作り直しが必要」の印を付け、10 分ごとのトリガーで作り直す（保存を遅くしない）。1 時間たてば印が無くても作り直す */
function markMetricsDirty_() { try { PropertiesService.getScriptProperties().setProperty("metricsDirty", "1"); } catch (e) {} }
/* 必要指標は 1 日 1 回（日付が変わって最初の 10 分トリガー＝深夜 0 時すぎ）に作り直す（2026-10-13 菊地さん「1 日ごとでいい」）。
   すぐ見たいときはエディタで updateMetrics を実行 */
function updateMetricsIfDue() {
  var pr = PropertiesService.getScriptProperties();
  var today = Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
  if (pr.getProperty("metricsDay") !== today) {
    try { updateMetrics(); pr.setProperty("metricsDay", today); } catch (e) { Logger.log("必要指標: " + e); }
  }
}
/* ===================== 在庫整理（棚卸）と在庫の作り直し（2026-10-14 菊地さん「在庫を綺麗にする」） =====================
   在庫の計算はすべてここ（アプリ側の計算と同じ式）：
     残り在庫 ＝ 買った数量 − 4人機に補充した数 − BOXから引いた数 ＋ 回収した数 ＋ 棚卸の調整
     BOXから引いた数 ＝ BOX の枠に入れた数 × その景品の「BOX1枠の個数」（3 個セットなら 3）
     累計払出数 ＝ 4人機の取られた数 ＋ BOX で出た枠 × BOX1枠の個数
     棚卸の調整 ＝ 数えた在庫 − 数えた時点の計算上の在庫（_app_db の col=stock に 1 回ごとに残す。あとからの増減はそのまま効く）
   既存のタブは一切書き換えない（景品マスタの数式はそのまま）。この集計は「在庫整理」タブにだけ出す。
   「在庫整理」タブ：1 行＝1 景品。H 列「数えた在庫」だけ手入力できる（他の列は保護）。アプリの在庫整理画面からも同じ所に入る。
   10 分ごとのトリガーで H 列の手入力を取り込み（stock 文書を作る）、全部を作り直す */
var STOCK_SHEET = "在庫整理";
/* 在庫 ＝ 買った数量 − 累計払出数 ± 調整（倉庫＋機械の中の合計）。2026-10-15 菊地さん：数えるときは機械の中の分も数える */
var STOCK_HEADERS = ["品名", "機械タイプ", "買った数量", "累計払出数", "計算上の在庫（倉庫＋機械の中）", "数えた在庫（ここだけ入力）", "差（数えた−計算）", "数えた日", "担当", "メモ", "うち機械の中（記録からの目安）", "BOX1枠の個数", "棚卸の調整（累計）"];   // 調整（累計）は景品マスタ「残り在庫」の数式が参照する（2026-11-12）
var STOCK_OLD_WIDTH = 16;   // 以前の列構成（14 列＋説明）を消すため
function stockSheet_() {
  var sh = ss().getSheetByName(STOCK_SHEET);
  if (!sh) { sh = ss().insertSheet(STOCK_SHEET); sh.setFrozenRows(1); sh.setColumnWidth(1, 260); }
  sh.getRange(1, 1, 1, Math.max(STOCK_OLD_WIDTH, STOCK_HEADERS.length + 2)).clearContent().setFontWeight("normal").setFontColor("#000000");
  sh.getRange(1, 1, 1, STOCK_HEADERS.length).setValues([STOCK_HEADERS]).setFontWeight("bold");
  sh.setColumnWidth(10, 220);
  sh.getRange(1, STOCK_HEADERS.length + 2).setValue("数えた在庫（F 列）だけ入力してください。倉庫の分と機械の中の分を合わせた全部の数です。他はアプリが 10 分ごとに作り直します（アプリの景品タブ「在庫整理」と同じ内容）。数えた在庫を入れると、その差が在庫の調整として記録されます。景品マスタなど他のタブは書き換えません。").setFontColor("#999999");
  return sh;
}
/* 景品マスタから 景品ごとの 買った数量・機械タイプ・単価・BOX1枠の個数 を集める（同じ品名の行は合算） */
function prizeBase_() {
  var sh = ss().getSheetByName("景品マスタ"), base = {}, order = [];
  if (!sh || sh.getLastRow() < 2) return { base: base, order: order };
  var m = headerMap_(sh), v = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
  var cN = hcol_(m, "品名"), cK = hcol_(m, "機械タイプ"), cQ = hcol_(m, "買った数量"), cC = hcol_(m, "仕入単価（税抜）"), cS = hcol_(m, "BOX1枠の個数");
  v.forEach(function (r, i) {
    var name = clean(r[cN - 1]); if (!name) return;
    var key = normKey_(name);
    if (!base[key]) { base[key] = { name: name, kind: clean(cK ? r[cK - 1] : ""), qty: 0, cost: num(cC ? r[cC - 1] : 0), boxSet: 1, rows: [] }; order.push(key); }
    var b = base[key];
    b.qty += num(cQ ? r[cQ - 1] : 0);
    if (cS && num(r[cS - 1]) > 1) b.boxSet = num(r[cS - 1]);
    if (!b.kind && cK) b.kind = clean(r[cK - 1]);
    b.rows.push(i + 2);
  });
  return { base: base, order: order };
}
/* 巡回記録と棚卸記録から、景品ごとの動きを集計する */
/* 棚卸の記録を 1 景品 1 行にほどく。アプリの棚卸は 1 件に複数景品（items）、在庫整理タブからの取り込みは 1 件 1 景品 */
function stockEntries_(docs) {
  var out = [];
  (docs.stock || []).forEach(function (d) {
    var items = (d.items && d.items.length) ? d.items : [d];
    items.forEach(function (it) {
      var p = clean(it.name); if (!p) return;
      out.push({ name: p, counted: num(it.counted), computed: num(it.computed), delta: num(it.delta), createdAt: String(d.createdAt || ""),
                 date: String(it.date || d.date || "").slice(0, 10), by: d.by || d.staff || "", memo: clean(d.memo || it.memo || "") });
    });
  });
  return out;
}
function stockTable_(docs) {
  var pb = prizeBase_(), base = pb.base, order = pb.order;
  // アプリで登録したが景品マスタに行が無い景品（買った数量あり）も載せる（アプリの在庫整理と同じ見え方にする）
  (docs.prizes || []).forEach(function (d) {
    var n = clean(d.name); if (!n) return; var k = normKey_(n);
    if (base[k] || !(num(d.qty) > 0)) return;
    base[k] = { name: n, kind: d.use === "both" ? "両方" : clean(d.use || ""), qty: num(d.qty), cost: num(d.cost), boxSet: num(d.boxSet) > 1 ? num(d.boxSet) : 1, rows: [], app: true };
    order.push(k);
  });
  var opt = {}; (docs.settings || []).forEach(function (d) { if (d.id === "prizeOpt" && d.opts) Object.keys(d.opts).forEach(function (n) { opt[normKey_(n)] = d.opts[n]; }); });
  var appSet = {}; (docs.prizes || []).forEach(function (d) { if (num(d.boxSet) > 1) appSet[normKey_(d.name)] = num(d.boxSet); });
  var setOf = function (name) { var k = normKey_(name); if (appSet[k]) return appSet[k]; if (opt[k] && num(opt[k].boxSet) > 1) return num(opt[k].boxSet); var b = base[k]; return b ? b.boxSet : 1; };
  Object.keys(base).forEach(function (k) { base[k].boxSet = setOf(base[k].name); });
  // 同じ景品にまとめる（prizeOpt[名前].alias ＝ まとめ先。2026-10-30）：買った数・行はまとめ先へ、払出・調整もまとめ先の名前で数える
  var canon = function (name) { var k = normKey_(name); var a = opt[k] && clean(opt[k].alias || ""); return (a && normKey_(a) !== k) ? a : name; };
  Object.keys(opt).forEach(function (k) {
    var a = clean(opt[k].alias || ""); if (!a || normKey_(a) === k || !base[k]) return;
    var t = normKey_(a);
    if (!base[t]) { base[t] = { name: a, kind: base[k].kind, qty: 0, cost: base[k].cost, boxSet: base[k].boxSet, rows: [] }; order.push(t); }
    base[t].qty += base[k].qty; base[t].rows = (base[t].rows || []).concat(base[k].rows || []);
    delete base[k]; var oi = order.indexOf(k); if (oi >= 0) order.splice(oi, 1);
  });
  var mv = {};
  var row = function (name) { name = canon(name); var k = normKey_(name); if (!mv[k]) mv[k] = { name: name, pays: 0, pays4p: 0, paysBox: 0, add4p: 0, boxUsed: 0, ret: 0, ret4p: 0, retBox: 0, adj: 0, lastCount: null }; return mv[k]; };
  (docs.weekly || []).forEach(function (w) {
    (w.rooms || []).forEach(function (x) {
      var p = clean(x.prize), ap = clean(x.addPrize) || p;
      if (p && x.pays !== null && x.pays !== undefined && x.pays !== "") { row(p).pays += num(x.pays); row(p).pays4p += num(x.pays); }
      if (ap && num(x.add) > 0) row(ap).add4p += num(x.add);
      if (p && num(x.take) > 0) { row(p).ret += num(x.take); row(p).ret4p += num(x.take); }
    });
    if ((w.slots || []).length) {
      var start = {}, end = {};
      // 枠ごとの個数（2026-11-12）：pset＝着いたとき入っていた個数、fset＝入れた個数。無い古い記録は景品ごとの boxSet（アプリの slotSet／fillSet と同じ式）
      w.slots.forEach(function (s) {
        var p = clean(s.prize), f = clean(s.filled);
        var ps = num(s.pset) > 0 ? num(s.pset) : setOf(p), fs = num(s.fset) > 0 ? num(s.fset) : setOf(f);
        if (p && s.out) { row(p).pays += ps; row(p).paysBox += ps; }
        if (p && s.ret) { row(p).ret += ps; row(p).retBox += ps; }
        if (p && !s.out && !s.ret) start[p] = (start[p] || 0) + ps;
        if (f) end[f] = (end[f] || 0) + fs;
      });
      Object.keys(end).forEach(function (n) { var d = end[n] - (start[n] || 0); if (d > 0) row(n).boxUsed += d; });
    }
  });
  stockEntries_(docs).forEach(function (d) {
    var r = row(d.name);
    r.adj += d.delta;
    if (!r.lastCount || d.createdAt > String(r.lastCount.createdAt || "")) r.lastCount = d;
  });
  var out = [];
  var keys = order.slice(); Object.keys(mv).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });   // マスタに無い景品も出す（買った数 0）
  keys.forEach(function (k) {
    var b = base[k], m = mv[k] || { name: (b || {}).name, pays: 0, pays4p: 0, paysBox: 0, add4p: 0, boxUsed: 0, ret: 0, ret4p: 0, retBox: 0, adj: 0, lastCount: null };
    var qty = b ? b.qty : 0;
    var inMach = Math.max(0, m.add4p - m.pays4p - m.ret4p) + Math.max(0, m.boxUsed - m.paysBox - m.retBox);   // 記録から見た「いま機械の中にある数」の目安
    out.push({ key: k, name: (b || m).name, kind: b ? b.kind : "", qty: qty, cost: b ? b.cost : 0, boxSet: b ? b.boxSet : 1, rows: b ? b.rows : [],
      pays: m.pays, add4p: m.add4p, boxUsed: m.boxUsed, ret: m.ret, adj: m.adj, lastCount: m.lastCount, inMach: inMach,
      left: qty - m.pays + m.adj, inMaster: !!b });                                                            // 在庫 ＝ 倉庫＋機械の中
  });
  return out;
}
/* 景品マスタの集計列と「在庫整理」タブを作り直す（何度実行しても同じ結果） */
function rebuildStock() {
  var docs = readAllDocs(), table = stockTable_(docs);
  // 既存のタブ（景品マスタなど）は触らない。書くのは「在庫整理」タブだけ（2026-10-14 菊地さん：整理が終わったら元に戻す一時的な処理）
  // 2) 在庫整理タブ
  var sh = stockSheet_();
  var rows = table.map(function (t) {
    var lc = t.lastCount;
    return [t.name, t.kind, t.qty, t.pays, t.left,
      lc ? num(lc.counted) : "", lc ? num(lc.delta) : "", lc ? dateOf(lc.date || lc.createdAt) : "", lc ? (lc.by || "") : "", lc ? (lc.memo || "") : "", t.inMach, t.boxSet, t.adj];
  });
  if (sh.getMaxRows() < rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows());
  sh.getRange(2, 1, Math.max(1, sh.getMaxRows() - 1), Math.max(STOCK_OLD_WIDTH, STOCK_HEADERS.length)).clearContent().setBackground(null).setFontWeight("normal");
  if (rows.length) {
    sh.getRange(2, 1, rows.length, STOCK_HEADERS.length).setValues(rows).setNumberFormat("General");   // 以前の列構成の日付書式（K 列など）を消す
    sh.getRange(2, 8, rows.length, 1).setNumberFormat("yyyy/mm/dd");
    sh.getRange(2, 5, rows.length, 1).setFontWeight("bold");
    sh.getRange(2, 6, rows.length, 1).setBackground("#fff8dc");
  }
  try {   // 数えた在庫（F 列）とメモ（J 列）以外は編集できないようにする（オーナーは常に編集可）
    var prots = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET);
    var pr = prots.length ? prots[0] : sh.protect();
    pr.setDescription("在庫整理：数えた在庫とメモだけ入力");
    pr.setUnprotectedRanges([sh.getRange("F2:F1000"), sh.getRange("J2:J1000")]);
    pr.setWarningOnly(true);
  } catch (e) {}
  PropertiesService.getScriptProperties().setProperty("stockAt", nowIso());
  var msg = "在庫を作り直しました：" + table.length + " 景品";
  Logger.log(msg); return msg;
}
/* 在庫整理タブの I 列（数えた在庫）に手で入れた数を、棚卸の記録（col=stock）として取り込む */
function syncStockSheet_() {
  var sh = ss().getSheetByName(STOCK_SHEET); if (!sh || sh.getLastRow() < 2) return 0;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, STOCK_HEADERS.length).getValues();
  var docs = readAllDocs(), last = {};
  stockEntries_(docs).forEach(function (d) { var k = normKey_(d.name); if (!last[k] || d.createdAt > String(last[k].createdAt || "")) last[k] = d; });
  var n = 0, now = nowIso();
  v.forEach(function (r) {
    var name = clean(r[0]); if (!name) return;
    var counted = r[5];                                     // F 列：数えた在庫（倉庫＋機械の中）
    if (counted === "" || counted === null || counted === undefined || isNaN(parseFloat(counted))) return;
    counted = Math.round(parseFloat(counted));
    var lc = last[normKey_(name)];
    if (lc && num(lc.counted) === counted) return;          // すでに取り込み済み（表示用に書き戻した値）
    var computed = num(r[4]);                               // E 列：その行の「計算上の在庫」（最後に作り直した時点）
    var rec = { id: newId(), name: name, counted: counted, computed: computed, delta: counted - computed, memo: clean(r[9] || ""), source: "sheet", createdAt: now, by: "シート入力", staff: "シート入力", basis: "total", date: now.slice(0, 10) };
    dbSheet().appendRow(["stock", rec.id, rec.createdAt, now, "シート入力", JSON.stringify(stripId(rec))]);
    n++;
  });
  if (n) Logger.log("在庫整理タブから " + n + " 件の棚卸を取り込みました");
  return n;
}
/* ===================== 景品マスタ(いじる用) → 景品マスタ への反映（2026-10-14 菊地さんの運用：いじる用で直す → 反映 → 在庫を確定 → いじる用を消す） =====================
   反映の中身（菊地さん了承）：品名を手がかりに 機械タイプ・買った数量 を上書き。いじる用から消えた品名の行は景品マスタからも消す（重複整理）。
   いじる用にだけある品名は景品マスタに追加（仕入先・単価は空）。残り在庫の確定方法は未決（菊地さんが決める）ので、ここでは触らない。
   dry＝true なら変更せず一覧だけ返す（アプリの確認カード用） */
var EDIT_MASTER_SHEET = "景品マスタ(いじる用)";
function requireAdmin_(me) { if (!me || me.role !== "admin") throw new Error("この操作は管理者だけができます"); }
function cleanupMaster(me, dry) {
  var es = ss().getSheetByName(EDIT_MASTER_SHEET);
  if (!es) throw new Error("「" + EDIT_MASTER_SHEET + "」タブがありません");
  var pm = ss().getSheetByName("景品マスタ"); if (!pm) throw new Error("景品マスタがありません");
  var em = headerMap_(es), eN = hcol_(em, "品名"), eK = hcol_(em, "機械タイプ"), eQ = hcol_(em, "買った数量");
  if (!eN) throw new Error("いじる用に「品名」列がありません");
  var ev = es.getLastRow() >= 2 ? es.getRange(2, 1, es.getLastRow() - 1, es.getLastColumn()).getValues() : [];
  var want = {}, order = [];
  ev.forEach(function (r) {
    var name = clean(r[eN - 1]); if (!name) return;
    var k = normKey_(name);
    if (!want[k]) { want[k] = { name: name, kind: clean(eK ? r[eK - 1] : ""), qty: eQ ? r[eQ - 1] : "", n: 0 }; order.push(k); }
    want[k].n++;
  });
  if (order.length < 10) throw new Error("いじる用の行が " + order.length + " 行しかありません。消えていませんか？（10 行未満では反映しません）");
  var mm = headerMap_(pm), mN = hcol_(mm, "品名"), mK = hcol_(mm, "機械タイプ"), mQ = hcol_(mm, "買った数量"), mI = hcol_(mm, ID_HEADER);
  var mv = pm.getLastRow() >= 2 ? pm.getRange(2, 1, pm.getLastRow() - 1, pm.getLastColumn()).getValues() : [];
  var have = {};
  mv.forEach(function (r, i) { var name = clean(r[mN - 1]); if (!name) return; var k = normKey_(name); (have[k] = have[k] || []).push({ row: i + 2, name: name, kind: clean(r[mK - 1]), qty: r[mQ - 1], app: !!(mI && clean(r[mI - 1])) }); });
  var upd = [], add = [], del = [];
  order.forEach(function (k) {
    var w = want[k], rows = have[k];
    if (!rows) { add.push(w); return; }
    var first = rows[0], ch = [];
    if (w.kind && w.kind !== first.kind) ch.push("機械タイプ " + (first.kind || "空") + "→" + w.kind);
    if (String(w.qty) !== "" && num(w.qty) !== num(first.qty)) ch.push("買った数量 " + (first.qty === "" ? "空" : first.qty) + "→" + num(w.qty));
    if (ch.length) upd.push({ row: first.row, name: first.name, changes: ch, kind: w.kind, qty: w.qty });
    rows.slice(1).forEach(function (d) { del.push({ row: d.row, name: d.name, why: "同じ品名の重複行" }); });
  });
  // いじる用に無い行は消す。ただし アプリID の付いた行（いじる用を作ったあとにアプリで登録した景品）は残す（2026-10-16）
  Object.keys(have).forEach(function (k) { if (!want[k]) have[k].forEach(function (d) { if (!d.app) del.push({ row: d.row, name: d.name, why: "いじる用に無い" }); }); });
  var summary = { update: upd.map(function (u) { return u.name + "：" + u.changes.join("、"); }), add: add.map(function (a) { return a.name + "（" + (a.kind || "機械タイプ空") + "・" + (a.qty === "" ? "数量空" : a.qty) + "）"; }), remove: del.map(function (d) { return d.name + "（" + d.why + "）"; }), dry: !!dry };
  if (dry) return summary;
  upd.forEach(function (u) { if (u.kind && mK) pm.getRange(u.row, mK).setValue(u.kind); if (String(u.qty) !== "" && mQ) pm.getRange(u.row, mQ).setValue(num(u.qty)); });
  add.forEach(function (a) { var vals = []; vals[mN - 1] = a.name; if (mK) vals[mK - 1] = a.kind; if (mQ) vals[mQ - 1] = a.qty === "" ? "" : num(a.qty); for (var i = 0; i < Math.max(mN, mK, mQ); i++) if (vals[i] === undefined) vals[i] = ""; appendValues(pm, vals, ""); });
  del.sort(function (a, b) { return b.row - a.row; }).forEach(function (d) { pm.deleteRow(d.row); });
  dropCache("sheet_master"); markMetricsDirty_();
  try { rebuildStock(); } catch (e) {}
  PropertiesService.getScriptProperties().setProperty("cleanupAt", nowIso() + " " + (me ? me.name : ""));
  return summary;
}
var SELF_UPDATE_URL = "https://raw.githubusercontent.com/skikuchi-hub/cursor-/claude/examuse-prize-handover-8s2xx8/apps-script/Code.gs";
/* 最後に走った結果を ScriptProperties に残し、doGet で見えるようにする（トリガーのログを開かなくても外から確かめられる） */
function selfUpdate() {
  if (typeof refreshCode_ === "function") return refreshCode_();   // Loader.gs 経由：GitHub からいますぐ取り直すだけ（Apps Script API は使わない）
  var props = PropertiesService.getScriptProperties();
  try {
    var msg = selfUpdate_(props);
    props.setProperty("selfUpdateLast", nowIso() + " OK " + msg);
    return msg;
  } catch (e) {
    props.setProperty("selfUpdateLast", nowIso() + " ERR " + String(e && e.message || e).slice(0, 400));
    throw e;
  }
}
function selfUpdate_(props) {
  var res = UrlFetchApp.fetch(SELF_UPDATE_URL + "?t=" + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return "GitHub から取得できません（HTTP " + res.getResponseCode() + "）";
  var code = res.getContentText("UTF-8");
  if (!/function doPost\(/.test(code) || code.length < 20000) return "取得した内容がおかしいので更新しません（長さ " + code.length + "）";
  try { new Function(code); } catch (e) { return "構文エラーのため更新しません：" + e.message; }
  var hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, code, Utilities.Charset.UTF_8));
  if (props.getProperty("deployedHash") === hash) return "変更なし（デプロイ済みの内容と同じ）";
  var id = ScriptApp.getScriptId(), base = "https://script.googleapis.com/v1/projects/" + id;
  var call = function (method, url, payload) {
    var o = { method: method, muteHttpExceptions: true, headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() } };
    if (payload) { o.contentType = "application/json"; o.payload = JSON.stringify(payload); }
    var r = UrlFetchApp.fetch(url, o), c = r.getResponseCode(), t = r.getContentText();
    if (c >= 300) {
      if (c === 403 && /not been used|is disabled|accessNotConfigured/i.test(t)) throw new Error("Apps Script API がオフです。https://script.google.com/home/usersettings でオンにしてください（オンにした直後は反映に数分かかるので、少し待ってから再実行）。Google の応答：" + t.replace(/\s+/g, " ").slice(0, 200));
      if (c === 403 && /insufficient|scope/i.test(t)) throw new Error("権限が足りません。appsscript.json の oauthScopes に script.projects / script.deployments を足して、selfUpdate をエディタから 1 回実行してください");
      throw new Error("API エラー " + c + "：" + t.slice(0, 300));
    }
    return t ? JSON.parse(t) : {};
  };
  // 1) いまのファイル一覧（マニフェストを保つため）。置き換えるのは「コード」（無ければ唯一の .gs）
  var cur = call("get", base + "/content");
  var js = (cur.files || []).filter(function (f) { return f.type === "SERVER_JS"; });
  var target = js.filter(function (f) { return f.name === "コード" || f.name === "Code"; })[0] || (js.length === 1 ? js[0] : null);
  if (!target) throw new Error("置き換えるスクリプトファイルが特定できません（SERVER_JS が " + js.length + " 個）");
  var files = cur.files.map(function (f) { return { name: f.name, type: f.type, source: (f.name === target.name && f.type === "SERVER_JS") ? code : f.source }; });
  call("put", base + "/content", { files: files });
  // 2) ウェブアプリのデプロイを探す（WEB_APP の入口を持つもの。複数ならバージョン付きを優先し、最近更新したもの）
  var all = call("get", base + "/deployments").deployments || [];
  var web = all.filter(function (d) { return (d.entryPoints || []).some(function (e) { return e.entryPointType === "WEB_APP"; }); });
  var versioned = web.filter(function (d) { return d.deploymentConfig && d.deploymentConfig.versionNumber; });
  versioned.sort(function (a, b) { return String(b.updateTime || "").localeCompare(String(a.updateTime || "")); });
  var vn = "HEAD";
  if (versioned.length) {
    // 3) 新バージョンを作って、そのデプロイに割り当てる
    var ver = call("post", base + "/versions", { description: "auto " + nowIso() });
    vn = ver.versionNumber;
    var dep = versioned[0];
    call("put", base + "/deployments/" + dep.deploymentId, { deploymentConfig: { scriptId: id, versionNumber: vn, manifestFileName: "appsscript", description: "auto " + nowIso() } });
  } else if (!web.length) {
    throw new Error("ウェブアプリのデプロイが見つかりません（デプロイ " + all.length + " 件）。先に 1 回だけ手動で「デプロイ」してください");
  }
  // バージョン付きが無ければ HEAD で公開されているので、コードの置き換えだけで反映される
  props.setProperties({ deployedHash: hash, deployedAt: nowIso(), deployedVersion: String(vn) });
  var msg = "更新しました：バージョン " + vn + " を反映（" + nowIso() + "）";
  Logger.log(msg); try { SpreadsheetApp.getActive().toast(msg); } catch (e) {}
  return msg;
}
/* ===================== 在庫会計（2026-11-19 菊地さん：依頼⑬「何月何日時点での在庫数と仕入単価、棚卸し残高が見れる表」） =====================
   タブ「在庫会計」：B2 の基準日（空欄＝今日）の「その日の終わり」時点で、景品ごとの 仕入数量・払出数・棚卸の調整・在庫数・仕入単価・棚卸残高 を出す。
     在庫数 ＝ 基準日までの仕入数量 − 基準日までの払出数 ＋ 基準日までの棚卸の調整（在庫整理タブ・アプリの在庫と同じ定義。基準日＝今日なら同じ数になる）
       仕入の日付 ＝ 景品マスタ「仕入日」（空ならアプリの登録日・メモの日付）／払出の日付 ＝ 巡回記録の訪問日／調整の日付 ＝ 棚卸の日
     仕入単価 ＝ 最終仕入原価法（基準日までの最後の仕入の単価・税抜。同じ品名で単価が違う仕入があるときはいちばん新しい仕入の単価）
       理由：個人・中小の法定評価方法（届出なしの既定）で、景品マスタ D 列（税抜）をそのまま使えて説明しやすい。参考に先入先出法の残高も併記（新しい仕入から順に在庫を割り当てた金額）
     棚卸残高（税抜）＝ 在庫数 × 仕入単価（税抜）。税込は × 1.1 を四捨五入（会計は税抜を基準に。表示用に税込も）
   タブ「在庫会計_月末」：月ごとの 月末時点の 在庫数・棚卸残高（期末）、期首残高、仕入高、売上原価（期首＋仕入−期末）。決算・月次用
   作り直し：基準日（B2）やチェック（E2）を変えたとき（onEdit トリガー onStockAcctEdit）と、10 分ごとのトリガー（importPhotoChecks → rebuildStockAcct）。一括書き込みなので数秒
   既存のタブ（景品マスタ・在庫整理）と既存の在庫計算（stockTable_）は変えない。ここは読むだけ */
var ACCT_SHEET = "在庫会計", ACCT_MONTH_SHEET = "在庫会計_月末";
var ACCT_HEADERS = ["品名", "仕入先", "機械タイプ", "仕入数量（基準日まで）", "払出数（基準日まで）", "棚卸の調整（基準日まで）", "在庫数（基準日時点）",
  "仕入単価（税抜・最終仕入）", "仕入単価（税込）", "棚卸残高（税抜）", "棚卸残高（税込）", "先入先出法 残高（税抜・参考）", "最終仕入日", "仕入回数", "メモ"];
var ACCT_MONTH_HEADERS = ["月", "時点", "在庫数（期末）", "①期首残高（税抜）", "②仕入高（税抜）", "③期末棚卸残高（税抜）", "④売上原価（税抜）＝①＋②−③", "①税込", "②税込", "③税込", "④税込", "メモ"];
var ACCT_HEAD_ROW = 4;   // 見出しの行。データは 5 行目から
/* 仕入のロット（景品マスタ 1 行＝1 ロット。マスタに無いアプリ登録も）と、日付つきの払出・棚卸調整を、まとめ先（alias）の品名で集める */
function stockAcctMoves_(docs) {
  var tz = sheetTz();
  var pb = prizeBase_(), base = pb.base, order = pb.order.slice();
  var opt = {}; (docs.settings || []).forEach(function (d) { if (d.id === "prizeOpt" && d.opts) Object.keys(d.opts).forEach(function (n) { opt[normKey_(n)] = d.opts[n]; }); });
  var appSet = {}; (docs.prizes || []).forEach(function (d) { if (num(d.boxSet) > 1) appSet[normKey_(d.name)] = num(d.boxSet); });
  var setOf = function (name) { var k = normKey_(name); if (appSet[k]) return appSet[k]; if (opt[k] && num(opt[k].boxSet) > 1) return num(opt[k].boxSet); var b = base[k]; return b && b.boxSet > 1 ? b.boxSet : 1; };
  var canon = function (name) { var k = normKey_(name); var a = opt[k] && clean(opt[k].alias || ""); return (a && normKey_(a) !== k) ? a : name; };
  var jst = function (iso) { var d = new Date(String(iso || "")); return isNaN(d.getTime()) ? "" : Utilities.formatDate(d, tz, "yyyy-MM-dd"); };
  var items = {}, keys = [];
  var item = function (name) { name = canon(name); var k = normKey_(name); if (!items[k]) { items[k] = { key: k, name: name, kind: "", lots: [], pays: [], adj: [], inMaster: false, merged: [] }; keys.push(k); } return items[k]; };
  // 仕入ロット：景品マスタ
  var created = {}; (docs.prizes || []).forEach(function (d) { created[d.id] = /^\d{4}-\d{2}-\d{2}/.test(String(d.buyDate || "")) ? String(d.buyDate).slice(0, 10) : jst(d.createdAt); });
  var sh = ss().getSheetByName("景品マスタ");
  if (sh && sh.getLastRow() >= 2) {
    var m = headerMap_(sh), v = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
    var c = function (h) { return hcol_(m, h) - 1; };
    var cN = c("品名"), cV = c("仕入先"), cK = c("機械タイプ"), cC = c("仕入単価（税抜）"), cQ = c("買った数量"), cD = c("仕入日"), cID = c("アプリID"), cM = c("メモ");
    v.forEach(function (r, i) {
      var name = clean(r[cN]); if (!name) return;
      var date = cD >= 0 ? ymdOf_(r[cD], tz) : "";
      if (!date) date = (cID >= 0 && created[clean(r[cID])]) || (cM >= 0 ? ymdOf_(r[cM], tz) : "");
      var it = item(name);
      it.inMaster = true;
      if (normKey_(name) !== it.key && it.merged.indexOf(name) < 0) it.merged.push(name);
      if (!it.kind && cK >= 0) it.kind = clean(r[cK]);
      it.lots.push({ date: date, qty: num(cQ >= 0 ? r[cQ] : 0), cost: num(cC >= 0 ? r[cC] : 0), vendor: cV >= 0 ? clean(r[cV]) : "", row: i + 2,
                     free: isFreeMemo_(cM >= 0 ? r[cM] : "", cC >= 0 ? r[cC] : 0) });   // 無料（0 円）のロット（依頼㉘）
    });
  }
  // 景品マスタに行が無いアプリ登録（買った数量あり）
  (docs.prizes || []).forEach(function (d) {
    var n = clean(d.name); if (!n || !(num(d.qty) > 0)) return;
    var k = normKey_(canon(n)); if (items[k] && items[k].inMaster) return;
    if (base[normKey_(n)]) return;
    var it = item(n);
    if (!it.kind) it.kind = d.use === "both" ? "両方" : clean(d.use || "");
    it.lots.push({ date: created[d.id] || "", qty: num(d.qty), cost: num(d.cost), vendor: clean(d.vendor || ""), row: 0, app: true, free: isFreePrize_(d) });
  });
  // 払出（日付＝訪問日）：4人機の取られた数 ＋ BOX の出た枠 × 入れたときの個数（stockTable_ と同じ式）
  (docs.weekly || []).forEach(function (w) {
    var date = /^\d{4}-\d{2}-\d{2}/.test(String(w.week || "")) ? String(w.week).slice(0, 10) : jst(w.createdAt);
    (w.rooms || []).forEach(function (x) { var p = clean(x.prize); if (p && x.pays !== null && x.pays !== undefined && x.pays !== "") item(p).pays.push({ date: date, n: num(x.pays) }); });   // 0 でも行を作る（在庫整理タブと同じ景品が並ぶように）
    (w.slots || []).forEach(function (s) { var p = clean(s.prize); if (p && s.out) item(p).pays.push({ date: date, n: num(s.pset) > 0 ? num(s.pset) : setOf(p) }); });
  });
  // 棚卸の調整（日付＝数えた日）
  stockEntries_(docs).forEach(function (d) { if (d.delta !== 0) item(d.name).adj.push({ date: d.date || jst(d.createdAt), n: d.delta }); });
  // 並び＝景品マスタの順（まとめた景品はまとめ先の位置）、マスタに無いものは後ろ
  var ordered = [], seen = {};
  order.forEach(function (k) { var it = items[normKey_(canon(base[k].name))]; if (it && !seen[it.key]) { seen[it.key] = 1; ordered.push(it); } });
  keys.forEach(function (k) { if (!seen[k]) { seen[k] = 1; ordered.push(items[k]); } });
  ordered.forEach(function (it) { it.lots.sort(function (a, b) { return (a.date || "") < (b.date || "") ? -1 : (a.date || "") > (b.date || "") ? 1 : a.row - b.row; }); });
  return ordered;
}
/* 基準日（"YYYY-MM-DD"）の終わり時点の 1 景品分 */
function stockAcctRow_(it, asOf) {
  var lots = it.lots.filter(function (l) { return !l.date || l.date <= asOf; });
  var buy = 0, nBuy = 0, lastDate = "", vendors = [];
  lots.forEach(function (l) { buy += l.qty; if (l.qty > 0) nBuy++; if (l.date > lastDate) lastDate = l.date; if (l.vendor && vendors.indexOf(l.vendor) < 0) vendors.push(l.vendor); });
  var pays = 0; it.pays.forEach(function (p) { if (p.date <= asOf) pays += p.n; });
  var adj = 0; it.adj.forEach(function (a) { if (a.date <= asOf) adj += a.n; });
  var left = buy - pays + adj;
  // 最終仕入原価：基準日までの最後の仕入（単価あり）の単価。日付が同じなら景品マスタの下の行
  var unit = 0; lots.forEach(function (l) { if (l.cost > 0) unit = l.cost; });
  // 先入先出法（参考）：在庫は新しい仕入から順に残っているとみなす
  var fifo = 0, rest = Math.max(0, left);
  for (var i = lots.length - 1; i >= 0 && rest > 0; i--) { var take = Math.min(rest, Math.max(0, lots[i].qty)); fifo += take * lots[i].cost; rest -= take; }
  fifo += rest * unit;   // 仕入より多く残っている分（棚卸でプラス）は最終仕入単価で
  var memo = [], freeLot = lots.some(function (l) { return l.free; });
  if (!it.inMaster) memo.push("景品マスタに行なし（アプリ登録）");
  if (it.merged.length) memo.push("まとめ：" + it.merged.join("、"));
  if (left < 0) memo.push("在庫がマイナス（払出が仕入を超えています。記録を確認）");
  if (left > 0 && !unit) memo.push(freeLot ? "無料（0円）で仕入れた景品（単価 0・残高 0。在庫数は数えています）" : "単価が未設定（残高 0 で計算）");   // 無料と単価未入力を分けて書く（依頼㉘）
  else if (freeLot) memo.push("無料（0円）の仕入あり（最終仕入原価法：単価のある最後の仕入の単価で評価。先入先出法の残高は無料分を 0 円で計算）");
  if (lots.some(function (l) { return !l.date; })) memo.push("仕入日なしの行あり（最初からある在庫として全期間で数えます）");
  if (lots.some(function (l) { return l.cost > 0 && l.cost !== unit; })) memo.push("単価の違う仕入あり（最終仕入 " + unit + "）");
  var exBal = Math.max(0, left) * unit;
  return { name: it.name, vendor: vendors.join("、"), kind: it.kind, buy: buy, pays: pays, adj: adj, left: left, unit: unit, unitIn: taxIn_(unit),
    exBal: Math.round(exBal), inBal: Math.round(exBal * (1 + TAX_RATE)), fifo: Math.round(fifo), lastDate: lastDate, nBuy: nBuy, memo: memo.join("。") };
}
function stockAcctTable_(moves, asOf) { return moves.map(function (it) { return stockAcctRow_(it, asOf); }); }
/* 在庫会計タブの枠（見出し・基準日の入力欄）。無ければ作る。何度呼んでも同じ */
function stockAcctSheet_() {
  var sh = ss().getSheetByName(ACCT_SHEET), isNew = !sh;
  if (!sh) { sh = ss().insertSheet(ACCT_SHEET); sh.setFrozenRows(ACCT_HEAD_ROW); sh.setColumnWidth(1, 260); sh.setColumnWidth(2, 150); sh.setColumnWidth(15, 320); }
  sh.getRange(1, 1).setValue("在庫会計：基準日の終わり時点の 在庫数・仕入単価・棚卸残高（在庫 ＝ 仕入数量 − 払出数 ＋ 棚卸の調整。アプリの在庫整理と同じ定義）").setFontWeight("bold");
  sh.getRange(2, 1).setValue("基準日（空欄＝今日）→").setFontWeight("bold");
  sh.getRange(2, 2).setNumberFormat("yyyy/mm/dd").setBackground("#fff8dc");
  sh.getRange(2, 4).setValue("在庫 0 の行を隠す →").setFontWeight("bold");
  if (isNew || sh.getRange(2, 5).getValue() === "") { try { sh.getRange(2, 5).insertCheckboxes(); } catch (e) {} sh.getRange(2, 5).setValue(false); }
  sh.getRange(2, 6).setValue("評価方法：最終仕入原価法（基準日までの最後の仕入単価 × 在庫数。税抜が基準、税込は ×1.1 四捨五入）。参考に先入先出法の残高も右に出します").setFontColor("#666666");
  sh.getRange(3, 1).setValue("使い方：B2 に日付を入れると数秒でその日の終わり時点の表に変わります（10 分ごとにも自動で作り直し）。在庫 0 の行は下にまとめ、E2 にチェックで隠せます。この表は入力しないでください（B2・E2 以外は上書きされます）。月ごとの月末残高はタブ「" + ACCT_MONTH_SHEET + "」").setFontColor("#999999");
  sh.getRange(ACCT_HEAD_ROW, 1, 1, ACCT_HEADERS.length).setValues([ACCT_HEADERS]).setFontWeight("bold").setWrap(true).setBackground("#eef1f6");
  try {
    var prots = sh.getProtections(SpreadsheetApp.ProtectionType.SHEET);
    var pr = prots.length ? prots[0] : sh.protect();
    pr.setDescription("在庫会計：基準日（B2）と在庫 0 を隠す（E2）だけ入力");
    pr.setUnprotectedRanges([sh.getRange("B2"), sh.getRange("E2")]);
    pr.setWarningOnly(true);
  } catch (e) {}
  return sh;
}
/* B2 の基準日を "YYYY-MM-DD" で（空欄・読めないときは今日） */
function stockAcctAsOf_(sh) {
  var v = sh.getRange(2, 2).getValue(), d = ymdOf_(v, sheetTz());
  if (!d && v !== "" && v !== null) { var t = new Date(v); if (!isNaN(t.getTime())) d = Utilities.formatDate(t, sheetTz(), "yyyy-MM-dd"); }
  return d || Utilities.formatDate(new Date(), sheetTz(), "yyyy-MM-dd");
}
function rebuildStockAcct() {
  var docs = readAllDocs(), moves = stockAcctMoves_(docs);
  var sh = stockAcctSheet_(), asOf = stockAcctAsOf_(sh), hideZero = sh.getRange(2, 5).getValue() === true;
  var today = Utilities.formatDate(new Date(), sheetTz(), "yyyy-MM-dd");
  var rows = stockAcctTable_(moves, asOf);
  var live = rows.filter(function (r) { return r.left !== 0; }), zero = rows.filter(function (r) { return r.left === 0; });
  var all = live.concat(zero);
  var vals = all.map(function (r) { return [r.name, r.vendor, r.kind, r.buy, r.pays, r.adj, r.left, r.unit, r.unitIn, r.exBal, r.inBal, r.fifo, r.lastDate ? dateOf(r.lastDate) : "", r.nBuy, r.memo]; });
  var sum = function (f) { return all.reduce(function (a, r) { return a + (r[f] || 0); }, 0); };
  var totalRow = ["合計（" + all.length + " 景品・在庫あり " + live.length + "）", "", "", sum("buy"), sum("pays"), sum("adj"), sum("left"), "", "", sum("exBal"), sum("inBal"), sum("fifo"), "", "", asOf === today ? "基準日＝今日。アプリの在庫整理と同じ数" : ""];
  var top = ACCT_HEAD_ROW + 1, need = top + vals.length + 1;
  if (sh.getMaxRows() < need + 1) sh.insertRowsAfter(sh.getMaxRows(), need + 1 - sh.getMaxRows());
  var nClear = Math.max(1, sh.getMaxRows() - top + 1);
  sh.showRows(top, nClear);
  sh.getRange(top, 1, nClear, ACCT_HEADERS.length + 1).clearContent().setBackground(null).setFontWeight("normal").setNumberFormat("General");
  if (vals.length) {
    sh.getRange(top, 1, vals.length, ACCT_HEADERS.length).setValues(vals);
    sh.getRange(top, 4, vals.length, 4).setNumberFormat("#,##0");
    sh.getRange(top, 8, vals.length, 1).setNumberFormat("#,##0.##");
    sh.getRange(top, 9, vals.length, 4).setNumberFormat("#,##0");
    sh.getRange(top, 13, vals.length, 1).setNumberFormat("yyyy/mm/dd");
    sh.getRange(top, 7, vals.length, 1).setFontWeight("bold");
    if (zero.length) sh.getRange(top + live.length, 1, zero.length, ACCT_HEADERS.length).setFontColor("#999999");
    if (live.length) sh.getRange(top, 1, live.length, ACCT_HEADERS.length).setFontColor("#000000");
    if (hideZero && zero.length) sh.hideRows(top + live.length, zero.length);
  }
  var tr = top + vals.length;
  sh.getRange(tr, 1, 1, totalRow.length).setValues([totalRow]).setFontWeight("bold").setBackground("#eef1f6");
  sh.getRange(tr, 4, 1, 4).setNumberFormat("#,##0"); sh.getRange(tr, 10, 1, 3).setNumberFormat("#,##0");
  sh.getRange(2, 3).setValue("→ " + asOf.replace(/-/g, "/") + " の終わり時点" + (asOf === today ? "（今日）" : "") + "　更新 " + nowIso().slice(0, 16).replace("T", " ")).setFontColor("#666666");
  var mm = rebuildStockAcctMonths_(moves, today);
  var msg = "在庫会計を作り直しました：基準日 " + asOf + "・" + all.length + " 景品（在庫あり " + live.length + "）・在庫 " + sum("left") + " 個・棚卸残高（税抜）" + yen(sum("exBal")) + " 円。月末表 " + mm + " ヶ月";
  Logger.log(msg); return msg;
}
/* 月ごとの月末残高（決算・月次用） */
function stockAcctMonths_(moves, today) {
  var first = today.slice(0, 7);
  moves.forEach(function (it) {
    it.lots.forEach(function (l) { if (l.date && l.date.slice(0, 7) < first) first = l.date.slice(0, 7); });
    it.pays.forEach(function (p) { if (p.date && p.date.slice(0, 7) < first) first = p.date.slice(0, 7); });
  });
  var months = []; for (var ym = first; ym <= today.slice(0, 7) && months.length < 120; ym = nextYm_(ym)) months.push(ym);
  var snap = function (end) { var rows = stockAcctTable_(moves, end), o = { qty: 0, ex: 0, inc: 0 }; rows.forEach(function (r) { o.qty += r.left; o.ex += r.exBal; o.inc += r.inBal; }); return o; };
  var out = [], prev = snap(monthEnd_(prevYm_(months[0])));
  months.forEach(function (ym) {
    var cur = ym === today.slice(0, 7), end = cur ? today : monthEnd_(ym), s = snap(end);
    var buy = 0; moves.forEach(function (it) { it.lots.forEach(function (l) { if (l.date && l.date.slice(0, 7) === ym) buy += l.qty * l.cost; }); });
    buy = Math.round(buy);
    var cogs = prev.ex + buy - s.ex, tax = function (x) { return Math.round(x * (1 + TAX_RATE)); };
    out.push([ym, dateOf(end), s.qty, prev.ex, buy, s.ex, cogs, tax(prev.ex), tax(buy), tax(s.ex), tax(cogs), cur ? "今月は途中（" + end + " 時点）" : ""]);
    prev = s;
  });
  return out;
}
function nextYm_(ym) { var y = +ym.slice(0, 4), mo = +ym.slice(5, 7) + 1; if (mo === 13) { y++; mo = 1; } return y + "-" + ("0" + mo).slice(-2); }
function rebuildStockAcctMonths_(moves, today) {
  var out = stockAcctMonths_(moves, today);
  var sh = ss().getSheetByName(ACCT_MONTH_SHEET);
  if (!sh) { sh = ss().insertSheet(ACCT_MONTH_SHEET); sh.setFrozenRows(2); sh.setColumnWidth(12, 260); }
  sh.getRange(1, 1).setValue("在庫会計（月末）：各月末の終わり時点の 在庫数・棚卸残高（税抜・税込）。売上原価 ＝ 期首残高 ＋ 仕入高 − 期末残高（払い出した景品の原価＋数え違い）。単価は最終仕入原価法（在庫会計タブと同じ）。仕入高 ＝ その月の仕入日の 数量 × 単価").setFontWeight("bold");
  sh.getRange(2, 1, 1, ACCT_MONTH_HEADERS.length).setValues([ACCT_MONTH_HEADERS]).setFontWeight("bold").setWrap(true).setBackground("#eef1f6");
  var nClear = Math.max(1, sh.getMaxRows() - 2);
  sh.getRange(3, 1, nClear, ACCT_MONTH_HEADERS.length + 1).clearContent().setNumberFormat("General");
  if (out.length) {
    sh.getRange(3, 1, out.length, ACCT_MONTH_HEADERS.length).setValues(out);
    sh.getRange(3, 2, out.length, 1).setNumberFormat("yyyy/mm/dd");
    sh.getRange(3, 3, out.length, 9).setNumberFormat("#,##0");
  }
  sh.getRange(out.length + 4, 1).setValue("在庫会計タブと一緒に自動で作り直します（基準日を変えたとき・10 分ごと）。更新 " + nowIso()).setFontColor("#999999");
  return out.length;
}
/* 基準日（B2）・在庫 0 を隠す（E2）を変えたら作り直す（インストール型の onEdit トリガー。installStockAcctTrigger_ で登録） */
function onStockAcctEdit(e) {
  try {
    var rg = e && e.range; if (!rg) return;
    if (rg.getSheet().getName() !== ACCT_SHEET || rg.getRow() > 2) return;
    rebuildStockAcct();
  } catch (err) { Logger.log("onStockAcctEdit: " + err); }
}
function installStockAcctTrigger_() {
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === "onStockAcctEdit"; });
  if (has) return "onStockAcctEdit のトリガーはあります（変更なし）";
  ScriptApp.newTrigger("onStockAcctEdit").forSpreadsheet(ss()).onEdit().create();
  return "在庫会計の基準日を変えたときに作り直す onEdit トリガー（onStockAcctEdit）を入れました";
}
/* 取り込み（importPhotoChecks 10 分ごと）と自動更新（selfUpdate 15 分ごと）のトリガー。再実行しても各 1 本だけ */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) { var h = t.getHandlerFunction(); if (h === "importPhotoChecks" || h === "selfUpdate") ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("importPhotoChecks").timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger("selfUpdate").timeBased().everyMinutes(15).create();
  PropertiesService.getScriptProperties().setProperty("photoTrigger", "1");
  var acct = ""; try { acct = installStockAcctTrigger_(); } catch (e) { acct = "在庫会計の onEdit トリガーは入れられませんでした：" + e; }
  return "importPhotoChecks を 10 分ごと、selfUpdate を 15 分ごとに実行するトリガーを入れました。" + acct;
}
function setup() {            // 初回：スタッフタブと _app_db を作る（再実行しても安全）
  ensureStaffSheet(); dbSheet(); renameDateHeaders(); photoSheet(); photoCheckDir();
  var sc = ensureSourcingColumn(); var tr = installTriggers();
  SpreadsheetApp.getActive().toast("スタッフタブ（仕入れ列 " + sc + "）・_app_db・写真タブ・Drive の写真フォルダ・" + tr);
}
