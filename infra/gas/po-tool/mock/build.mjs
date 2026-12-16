// モックの HTML を作る：node infra/gas/po-tool/mock/build.mjs → infra/gas/po-tool/mock/po-tool-mock.html
// 本物の Index.html と .gs をそのまま埋め込み、GAS の部品だけ shim.js で模す。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mock = path.dirname(fileURLToPath(import.meta.url));
// --demo：架空データ（demo-data.js）で作る。マニュアルのスクショ用で、こちらは git に入れてよい
const demo = process.argv.includes('--demo');
const out = demo ? 'po-tool-demo.html' : 'po-tool-mock.html';
const root = path.join(mock, '..');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/<\/script/gi, '<\\/script');
// Excel を読む部品（SheetJS）。mock/node_modules に入れてあれば埋め込む（npm install --no-save --prefix infra/gas/po-tool/mock xlsx@0.18.5）
const sheetjs = path.join(mock, 'node_modules', 'xlsx', 'dist', 'xlsx.full.min.js');
const parts = [
  ...(fs.existsSync(sheetjs) ? [sheetjs] : []),
  path.join(mock, demo ? 'demo-data.js' : 'sample-data.js'), path.join(mock, 'shim.js'),
  ...['Lib.gs', 'Config.gs', 'Store.gs', 'Import.gs', 'PoHtml.gs', 'Render.gs', 'Issue.gs', 'Manage.gs', 'Code.gs'].map((f) => path.join(root, f)),
  path.join(mock, 'after.js')
];
// 発注書の CSS・約款（HtmlService.createHtmlOutputFromFile で読む部品）
const files = { PoStyle: fs.readFileSync(path.join(root, 'PoStyle.html'), 'utf8'), Terms: fs.readFileSync(path.join(root, 'Terms.html'), 'utf8') };
const filesJs = `<script>var MOCK_FILES = ${JSON.stringify(files).replace(/<\//g, '<\\/')};</script>`;
const scripts = filesJs + '\n' + parts.map((p) => `<script>/* ${path.basename(p)} */\n${read(p)}\n</script>`).join('\n');
let html = fs.readFileSync(path.join(root, 'Index.html'), 'utf8')
  .replace('<?!= JSON.stringify(initialTitle) ?>', '""')
  .replace('</head>', () => `<title>（モック）業務委託 発注書 作成ツール</title>\n${scripts}\n</head>`);   // 関数で渡す（$' などを置換の記号にしない）
fs.writeFileSync(path.join(mock, out), html);
console.log('wrote', path.join(mock, out), html.length, 'bytes');
