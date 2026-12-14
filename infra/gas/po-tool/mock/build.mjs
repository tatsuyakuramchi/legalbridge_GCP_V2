// モックの HTML を作る：node infra/gas/po-tool/mock/build.mjs → infra/gas/po-tool/mock/po-tool-mock.html
// 本物の Index.html と .gs をそのまま埋め込み、GAS の部品だけ shim.js で模す。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mock = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(mock, '..');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/<\/script/gi, '<\\/script');
const parts = [
  path.join(mock, 'sample-data.js'), path.join(mock, 'shim.js'),
  ...['Lib.gs', 'Config.gs', 'Store.gs', 'Import.gs', 'Render.gs', 'Issue.gs', 'Code.gs'].map((f) => path.join(root, f)),
  path.join(mock, 'after.js')
];
const scripts = parts.map((p) => `<script>/* ${path.basename(p)} */\n${read(p)}\n</script>`).join('\n');
let html = fs.readFileSync(path.join(root, 'Index.html'), 'utf8')
  .replace('<?!= JSON.stringify(initialTitle) ?>', '""')
  .replace('</head>', () => `<title>（モック）業務委託 発注書 作成ツール</title>\n${scripts}\n</head>`);   // 関数で渡す（$' などを置換の記号にしない）
fs.writeFileSync(path.join(mock, 'po-tool-mock.html'), html);
console.log('wrote', path.join(mock, 'po-tool-mock.html'), html.length, 'bytes');
