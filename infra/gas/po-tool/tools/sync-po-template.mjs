// 発注台帳（アプリ）の発注書と同じ見た目・約款にそろえるため、アプリのひな形から GAS 用のファイルを作る。
//   node infra/gas/po-tool/tools/sync-po-template.mjs
// 作るもの（どちらも生成物。直接直さない）：
//   PoStyle.html … 発注書の CSS（アプリの共通の体裁 ＋ 発注書 r6 の CSS）
//   Terms.html   … 業務委託基本契約約款（スポット契約用・第2版）。発注書番号は %%ORDER_NO%% に置き換える
// アプリ側のひな形（infra/v3/templates）を直したら、これを流し直して clasp push する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..');
const repo = path.join(tool, '..', '..', '..');
const tpl = (f) => fs.readFileSync(path.join(repo, 'infra', 'v3', 'templates', f), 'utf8');

// 共通の体裁：発注書と同じ体裁の検収書（152）の <style> から取る（発注書の元の <head> は DB にしかないため）
const sql = fs.readFileSync(path.join(repo, 'infra', 'v3', '152_intl_inspection_certificate.sql'), 'utf8');
const base = sql.slice(sql.indexOf('<style>') + 7, sql.indexOf('</style>'))
  .replace(/font-family:[^;]*;/, 'font-family: "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", "Meiryo", sans-serif;');
// アプリの発注書の元の <head> にあって、上の 2 つに無い指定（本番の PDF の見た目に合わせて補う）
const extra = `
  .center { text-align: center; }
  th.l, td.l { text-align: left; }
  .item-detail td { font-size: 8.5pt; color: #333; line-height: 1.6; }
  .item-detail ul { margin: 4px 0 2px; padding-left: 18px; }
  .incl-note { font-size: 7.5pt; color: #555; font-weight: 400; }`;
const css = `/* 生成物：tools/sync-po-template.mjs が作る。直接直さない */\n${base}\n${tpl('purchase_order_v3_css.txt')}\n${extra}`;
fs.writeFileSync(path.join(tool, 'PoStyle.html'), `<style>\n${css}\n</style>\n`);

let terms = tpl('terms_spot_2026_r2.html').replace(/\{\{!--[\s\S]*?--\}\}\s*/g, '');
terms = terms.replace(/\{\{#if DOCUMENT_NUMBER\}\}\{\{DOCUMENT_NUMBER\}\}\{\{else\}\}\{\{ORDER_NO\}\}\{\{\/if\}\}/g, '%%ORDER_NO%%');
const left = terms.match(/\{\{[^}]*\}\}/g);
if (left) throw new Error('約款に置き換えていない差し込みがあります：' + left.join(' '));
fs.writeFileSync(path.join(tool, 'Terms.html'), `<!-- 生成物：tools/sync-po-template.mjs が作る。直接直さない -->\n${terms}`);
console.log('wrote PoStyle.html, Terms.html');
