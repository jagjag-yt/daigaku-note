// App Store Connect に上げたビルドを、そのまま審査に出す(.github/workflows/release.yml の「審査にも出す」から呼ぶ)。
//
// やること(App Store Connect API。キーは「ストア用に作る」と同じ APPSTORE_API_KEY_*):
//   1. 出せる状態かを確かめる(審査中・リリース待ちのバージョン、断られたまま、手で始めた審査の下書きなどがあれば、何も変えずに止まる)
//   2. 上げたビルドの処理が終わるのを待つ(TestFlight に出るまで。ふつう 10〜30 分)
//   3. もう一度 1 を確かめてから、App Store のバージョンを作り(リリースは手動)、ビルドを選び、「このバージョンの新機能」を書く
//   4. リリースが手動のままかを確かめて、審査に出す
//
// しないこと: スクリーンショット・説明・プライバシーの申告・年齢制限・審査用のサインイン情報は、前のバージョンのものを
// App Store Connect がそのまま引き継ぐ。変えるときは、走らせる前に App Store Connect で手で直す。
// 最初のバージョンと、断られたバージョンの出し直しは、App Store Connect で手でする(このスクリプトは止まる)。
// リリースは手動なので、審査が通ってもストアには出ない(App Store Connect で「このバージョンをリリース」を押す)。
//
// 環境変数: KEY_ID・ISSUER_ID・KEY_P8(.p8 の中身)・VERSION_NAME・BUILD_NUMBER・WHATS_NEW・BUNDLE_ID(省略時は本番のもの)
//   PREFLIGHT=1 … 1 だけをする(ビルドを作る前に、出せるかを確かめる)
//   DRY_RUN=1   … 読むだけで何も変えない(何をするかを表示する。ビルドがまだなければ待たない)
//
// 手元で試すとき: KEY_ID=… ISSUER_ID=… KEY_P8="$(cat AuthKey_….p8)" VERSION_NAME=1.0.3 BUILD_NUMBER=499644 \
//   WHATS_NEW='・…' DRY_RUN=1 node scripts/asc-submit.mjs

import { createPrivateKey, sign } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const API = 'https://api.appstoreconnect.apple.com';
export const DEFAULT_BUNDLE_ID = 'io.github.jagjagyt.daigakunote';

// 審査に出したあと・通ってストアに出るまでの状態(このあいだに次を出すと、通ったバージョンが置き換えられることがある)
const IN_FLIGHT = new Set([
  'WAITING_FOR_REVIEW', 'IN_REVIEW', 'WAITING_FOR_EXPORT_COMPLIANCE',
  'PENDING_DEVELOPER_RELEASE', 'PENDING_APPLE_RELEASE', 'PROCESSING_FOR_DISTRIBUTION', 'PROCESSING_FOR_APP_STORE', 'ACCEPTED',
]);
// 断られた状態(直して出し直すのは手で。審査の記録に未解決の問題が残っているため)
const REJECTED = new Set(['REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
// まだ審査に出していない状態(このバージョンを使い回してよい)。READY_FOR_REVIEW は審査の下書きに入っている
const DRAFT = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'READY_FOR_REVIEW']);
// ストアに出ている状態(これがひとつもなければ最初のバージョン)
const LIVE = new Set(['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE']);
// 審査の記録で、次の審査を始められない状態
const SUBMISSION_BUSY = ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'UNRESOLVED_ISSUES', 'CANCELING', 'COMPLETING'];

/** App Store Connect API のトークン(JWT。ES256)。有効なのは 20 分まで(長く待つので、頼むたびに作り直す) */
export function makeToken({ keyId, issuerId, p8, now = Date.now() }) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(now / 1000) - 60; // 時計が少し進んでいても断られないように
  const input = `${b64({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${b64({ iss: issuerId, iat, exp: iat + 15 * 60, aud: 'appstoreconnect-v1' })}`;
  const key = createPrivateKey(String(p8).replace(/\\n/g, '\n'));
  const sig = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  return `${input}.${sig.toString('base64url')}`;
}

/** 状態(新しい appVersionState、なければ古い appStoreState) */
export const stateOf = (v) => v.attributes.appVersionState || v.attributes.appStoreState;

/** 入力の「新機能」: 1行の入力欄からも改行を書けるように、文字の \n を改行にする */
export const normalizeWhatsNew = (s) => String(s || '').replace(/\\n/g, '\n').trim();

export class AscError extends Error {}

/**
 * 審査に出す。opts:
 *   fetch・token(() => トークン)・log・sleep(ms)・now(() => ms)
 *   bundleId・version・build・whatsNew・dryRun・preflight
 *   pollMs(処理待ちの間隔)・waitMs(処理を待つ長さ)
 * 返り値: { appId, versionId, buildId, submissionId }(preflight・dryRun では分かったものだけ)
 */
export async function submitForReview(opts) {
  const { fetch, token, log = () => {}, sleep, now = Date.now } = opts;
  const { bundleId = DEFAULT_BUNDLE_ID, version, build, whatsNew, dryRun = false, preflight = false } = opts;
  const pollMs = opts.pollMs ?? 60_000;
  const waitMs = opts.waitMs ?? 75 * 60_000;
  if (!/^\d+(\.\d+){1,2}$/.test(String(version || ''))) throw new AscError(`バージョンの形がおかしい: ${version}`);
  if (!/^\d+$/.test(String(build || ''))) throw new AscError(`ビルドの番号がおかしい: ${build}`);
  if (!whatsNew) throw new AscError('「このバージョンの新機能」が空です');
  if (whatsNew.length > 4000) throw new AscError('「このバージョンの新機能」は 4000 文字までです');

  const api = async (method, path, body) => {
    const res = await fetch(API + path, {
      method,
      headers: { authorization: `Bearer ${token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* 下でそのまま見せる */ }
    if (!res.ok) {
      const detail = json?.errors?.map((e) => [e.title, e.detail].filter(Boolean).join(': ')).join(' / ') || text.slice(0, 500);
      throw new AscError(`${method} ${path.split('?')[0]} が ${res.status} で失敗: ${detail}`);
    }
    return json;
  };
  const write = async (what, method, path, body) => {
    if (dryRun) { log(`(試しなので、しない) ${what}`); return null; }
    log(what);
    return api(method, path, body);
  };

  // アプリ
  const apps = await api('GET', `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId,name`);
  const app = apps.data.find((a) => a.attributes.bundleId === bundleId);
  if (!app) throw new AscError(`App Store Connect に ${bundleId} のアプリがありません`);
  const appId = app.id;

  /** 出せる状態かを確かめる(読むだけ)。使い回すバージョンと審査の下書きを返す */
  const check = async () => {
    const versions = await api('GET', `/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&fields[appStoreVersions]=versionString,appVersionState,appStoreState,releaseType&limit=200`);
    const same = versions.data.find((v) => v.attributes.versionString === version) || null;
    for (const v of versions.data) {
      const s = stateOf(v);
      const name = v.attributes.versionString;
      if (IN_FLIGHT.has(s)) {
        throw new AscError(`バージョン ${name} が審査中か、通ってリリースを待っています(${s})。審査が終わり、リリースしてから(または取り下げてから)、もう一度走らせてください`);
      }
      if (REJECTED.has(s)) {
        throw new AscError(`バージョン ${name} が断られたままです(${s})。断られた理由に答えて出し直すのは、App Store Connect で手でしてください`);
      }
      if (v !== same && DRAFT.has(s)) {
        throw new AscError(`まだ出していないバージョン ${name}(${s})があります。App Store Connect で番号を ${version} に変えるか消してから、もう一度走らせてください`);
      }
    }
    if (same && !DRAFT.has(stateOf(same))) {
      throw new AscError(`バージョン ${version} はもう出しています(${stateOf(same)})。バージョンの番号を上げてください`);
    }
    if (!versions.data.some((v) => LIVE.has(stateOf(v)))) {
      throw new AscError('ストアに出ているバージョンがありません。最初のバージョンは、App Store Connect で手で審査に出してください');
    }
    const busy = await api('GET', `/v1/reviewSubmissions?filter[app]=${appId}&filter[platform]=IOS&filter[state]=${SUBMISSION_BUSY.join(',')}&limit=5`);
    if (busy.data.length) {
      throw new AscError(`審査の途中のものがあります(${busy.data.map((d) => d.attributes?.state).join('・')})。App Store Connect の「App Review」で終わらせてから、もう一度走らせてください`);
    }
    const drafts = await api('GET', `/v1/reviewSubmissions?filter[app]=${appId}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW&limit=5`);
    if (drafts.data.length > 1) throw new AscError('審査の下書きが2つ以上あります。App Store Connect の「App Review」で整理してください');
    const draft = drafts.data[0] || null;
    let hasItem = false;
    if (draft) {
      const items = await api('GET', `/v1/reviewSubmissions/${draft.id}/items?include=appStoreVersion&limit=50`);
      for (const i of items.data) {
        const vid = i.relationships?.appStoreVersion?.data?.id;
        if (same && vid === same.id) { hasItem = true; continue; }
        throw new AscError('審査の下書きに、このバージョン以外のもの(イベント・ページなど)が入っています。App Store Connect の「App Review」で外すか、手で審査に出してください');
      }
    }
    if (same && stateOf(same) === 'READY_FOR_REVIEW' && !hasItem) {
      throw new AscError(`バージョン ${version} が別の審査の下書きに入っています。App Store Connect の「App Review」で確かめてください`);
    }
    return { same, draft, hasItem };
  };

  // 1. 出せるか(ビルドを待つ前に)
  await check();
  log('審査に出せる状態です');
  if (preflight) return { appId };

  // 2. ビルドの処理が終わるのを待つ
  const deadline = now() + waitMs;
  let buildRow = null;
  for (;;) {
    const builds = await api('GET', `/v1/builds?filter[app]=${appId}&filter[version]=${build}&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&fields[builds]=version,processingState,expired&limit=5`);
    buildRow = builds.data.find((b) => b.attributes.version === String(build)) || null;
    const st = buildRow?.attributes.processingState;
    if (st === 'VALID') break;
    if (st === 'INVALID' || st === 'FAILED') throw new AscError(`ビルド ${build} の処理が失敗しました(${st})。Apple からのメールを見てください`);
    if (dryRun) { log(`(試しなので、待たない) ビルド ${build} の処理が終わるのを待つ(今は ${st || 'まだない'})`); break; }
    if (now() >= deadline) throw new AscError(`ビルド ${build} の処理が ${Math.round(waitMs / 60_000)} 分たっても終わりません。終わってから、審査にだけ出し直してください`);
    log(buildRow ? `ビルド ${build} は処理中(${st})。待ちます` : `ビルド ${build} はまだ App Store Connect に出ていません。待ちます`);
    await sleep(pollMs);
  }
  if (buildRow?.attributes.expired) throw new AscError(`ビルド ${build} は期限切れです`);
  const buildId = buildRow?.id || null;
  if (buildRow?.attributes.processingState === 'VALID') log(`ビルド ${build} の処理が終わりました`);

  // 3. 待っているあいだに変わっていないか、もう一度確かめてから変える
  const { same, draft, hasItem } = await check();
  let versionId = same?.id || null;
  if (same) {
    if (same.attributes.releaseType !== 'MANUAL') {
      await write(`バージョン ${version} のリリースを手動にする`, 'PATCH', `/v1/appStoreVersions/${versionId}`,
        { data: { type: 'appStoreVersions', id: versionId, attributes: { releaseType: 'MANUAL', earliestReleaseDate: null } } });
    }
  } else {
    const made = await write(`バージョン ${version} を作る(リリースは手動)`, 'POST', '/v1/appStoreVersions', {
      data: {
        type: 'appStoreVersions',
        attributes: { platform: 'IOS', versionString: version, releaseType: 'MANUAL' },
        relationships: { app: { data: { type: 'apps', id: appId } } },
      },
    });
    versionId = made?.data.id || null;
  }

  await write(`バージョン ${version} にビルド ${build} を選ぶ`, 'PATCH', `/v1/appStoreVersions/${versionId}/relationships/build`,
    { data: { type: 'builds', id: buildId } });

  // 新機能(言語ごと。作ったばかりのバージョンにも、前のバージョンの言語が引き継がれている)
  if (versionId) {
    const locs = await api('GET', `/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?fields[appStoreVersionLocalizations]=locale,whatsNew&limit=50`);
    if (!locs.data.length) throw new AscError(`バージョン ${version} に言語がありません`);
    for (const l of locs.data) {
      await write(`「このバージョンの新機能」を書く(${l.attributes.locale})`, 'PATCH', `/v1/appStoreVersionLocalizations/${l.id}`,
        { data: { type: 'appStoreVersionLocalizations', id: l.id, attributes: { whatsNew } } });
    }
  } else {
    log('(試しなので、しない) 「このバージョンの新機能」を書く');
  }

  // 4. 審査に出す(出していない下書きがあれば使う)
  let submissionId = draft?.id || null;
  if (!submissionId) {
    const made = await write('審査に出す準備をする', 'POST', '/v1/reviewSubmissions', {
      data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: appId } } } },
    });
    submissionId = made?.data.id || null;
  }
  if (!hasItem) {
    await write(`バージョン ${version} を審査の対象に入れる`, 'POST', '/v1/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: versionId } },
        },
      },
    });
  }
  if (versionId) {
    const v = await api('GET', `/v1/appStoreVersions/${versionId}?fields[appStoreVersions]=releaseType`);
    if (v.data.attributes.releaseType !== 'MANUAL') {
      throw new AscError(`バージョン ${version} のリリースが手動になっていません(${v.data.attributes.releaseType})。審査には出していません`);
    }
  }
  await write('審査に出す', 'PATCH', `/v1/reviewSubmissions/${submissionId}`,
    { data: { type: 'reviewSubmissions', id: submissionId, attributes: { submitted: true } } });

  return dryRun ? { appId, versionId, buildId } : { appId, versionId, buildId, submissionId };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const env = process.env;
  const preflight = env.PREFLIGHT === '1';
  const dryRun = env.DRY_RUN === '1';
  const need = ['KEY_ID', 'ISSUER_ID', 'KEY_P8', 'VERSION_NAME', ...(preflight ? [] : ['BUILD_NUMBER'])];
  const missing = need.filter((k) => !env[k]);
  if (missing.length) {
    console.error(`::error::環境変数 ${missing.join('・')} がありません`);
    process.exit(1);
  }
  const summary = (line) => { if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, line + '\n'); };
  try {
    await submitForReview({
      fetch: globalThis.fetch,
      token: () => makeToken({ keyId: env.KEY_ID, issuerId: env.ISSUER_ID, p8: env.KEY_P8 }),
      log: (s) => console.log(s),
      sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
      bundleId: env.BUNDLE_ID || DEFAULT_BUNDLE_ID,
      version: env.VERSION_NAME,
      build: env.BUILD_NUMBER || '0',
      whatsNew: normalizeWhatsNew(env.WHATS_NEW),
      dryRun,
      preflight,
    });
    if (!preflight) {
      const done = dryRun
        ? `試しに確かめました(何も変えていません): バージョン ${env.VERSION_NAME}・ビルド ${env.BUILD_NUMBER}`
        : `審査に出しました: バージョン ${env.VERSION_NAME}(ビルド ${env.BUILD_NUMBER})。リリースは手動なので、通ったら App Store Connect で「このバージョンをリリース」を押す`;
      console.log(done);
      summary(done);
    }
  } catch (err) {
    const msg = err instanceof AscError ? err.message : `思わぬ失敗: ${err?.stack || err}`;
    console.error(`::error::${msg.replace(/\n/g, ' ')}`);
    summary(`審査に出せませんでした: ${msg}`);
    process.exit(1);
  }
}
