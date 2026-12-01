// AdMob の ID が3か所でそろっているかを確かめる(npm test と「ストア用に作る」で実行)。
//   js/ads.js の AD_UNITS(広告ユニットの ID)
//   android/app/src/main/res/values/strings.xml の admob_app_id(Android のアプリ ID)
//   ios/App/App/Info.plist の GADApplicationIdentifier(iOS のアプリ ID)
// 広告ユニットの ID が空のあいだは広告を出さないので、アプリ ID は Google のテスト用のままでよい。
// 広告ユニットの ID を入れたら、同じ AdMob アカウントの本物のアプリ ID も入れる(テスト用のアプリ ID のままだと広告が出ない)。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_PUB = 'ca-app-pub-3940256099942544';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

/** 問題の一覧を返す(空ならそろっている) */
export function problems() {
  const out = [];
  const js = read('js/ads.js');
  const units = /export const AD_UNITS = \{ android: '([^']*)', ios: '([^']*)' \}/.exec(js);
  if (!units) return ['js/ads.js の AD_UNITS が読めません(形を変えたら、このスクリプトも直してください)'];
  const android = /<string name="admob_app_id">([^<]*)<\/string>/.exec(read('android/app/src/main/res/values/strings.xml'))?.[1];
  const ios = /<key>GADApplicationIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(read('ios/App/App/Info.plist'))?.[1];
  const app = { android, ios };
  const unit = { android: units[1], ios: units[2] };
  for (const p of ['android', 'ios']) {
    const a = app[p];
    if (!a || !/^ca-app-pub-\d{16}~\d{10}$/.test(a)) { out.push(`${p}: アプリ ID の形が正しくありません(${a ?? 'なし'})`); continue; }
    const u = unit[p];
    if (!u) continue; // 広告を出さない
    if (!/^ca-app-pub-\d{16}\/\d{10}$/.test(u)) { out.push(`${p}: 広告ユニットの ID の形が正しくありません(${u})`); continue; }
    if (u.startsWith(TEST_PUB)) out.push(`${p}: AD_UNITS にテスト用の ID が入っています。テスト広告は localStorage の kakitame.adsTest で出します`);
    else if (a.startsWith(TEST_PUB)) out.push(`${p}: 広告ユニットの ID は本物なのに、アプリ ID がテスト用のままです`);
    else if (a.split('~')[0] !== u.split('/')[0]) out.push(`${p}: アプリ ID と広告ユニットの ID が別の AdMob アカウントのものです`);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const p = problems();
  if (p.length) { console.error(p.join('\n')); process.exit(1); }
  console.log('AdMob の ID はそろっています');
}
