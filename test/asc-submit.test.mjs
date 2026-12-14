// scripts/asc-submit.mjs(上げたビルドを審査に出す)を、作り物の App Store Connect で確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { submitForReview, makeToken, normalizeWhatsNew, stateOf, AscError, API } from '../scripts/asc-submit.mjs';

const LIVE = { id: 'live', versionString: '1.0.2', state: 'READY_FOR_DISTRIBUTION' };

/**
 * 作り物の App Store Connect。
 * versions: [{ id, versionString, state, releaseType }]・buildStates: 呼ぶたびに進む処理の状態(null はまだない)
 * submissions: [{ id, state, items: [versionId] }]・onBuildPoll: 処理を待つたびに呼ぶ(待っているあいだの変化を作る)
 */
function fakeAsc({ versions = [LIVE], buildStates = ['VALID'], submissions = [], locales = ['ja'], onBuildPoll } = {}) {
  const calls = [];
  let buildCalls = 0;
  let nextId = 100;
  const st = { versions: versions.map((v) => ({ ...v })), subs: submissions.map((s) => ({ ...s, items: [...(s.items || [])] })), locs: {}, submitted: [] };
  const json = (body, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  const fetch = async (url, init) => {
    const u = new URL(url);
    assert.equal(u.origin, API);
    const method = init.method;
    const body = init.body ? JSON.parse(init.body) : null;
    assert.equal(init.headers.authorization, 'Bearer tok');
    calls.push(`${method} ${u.pathname}`);
    const p = u.pathname;
    const q = (k) => u.searchParams.get(k);
    let m;
    if (method === 'GET' && p === '/v1/apps') {
      const ok = q('filter[bundleId]') === 'io.github.jagjagyt.daigakunote';
      return json({ data: ok ? [{ id: 'app1', attributes: { bundleId: 'io.github.jagjagyt.daigakunote' } }] : [] });
    }
    if (method === 'GET' && p === '/v1/apps/app1/appStoreVersions') {
      assert.equal(q('filter[platform]'), 'IOS');
      return json({ data: st.versions.map((v) => ({ id: v.id, attributes: { versionString: v.versionString, appVersionState: v.state, releaseType: v.releaseType || 'MANUAL' } })) });
    }
    if (method === 'GET' && p === '/v1/builds') {
      assert.equal(q('filter[app]'), 'app1');
      assert.equal(q('filter[preReleaseVersion.version]'), '1.0.3');
      onBuildPoll?.(st, buildCalls);
      const s = buildStates[Math.min(buildCalls++, buildStates.length - 1)];
      return json({ data: s ? [{ id: `build-${q('filter[version]')}`, attributes: { version: q('filter[version]'), processingState: s, expired: false } }] : [] });
    }
    if (method === 'POST' && p === '/v1/appStoreVersions') {
      const id = `ver${nextId++}`;
      st.versions.push({ id, versionString: body.data.attributes.versionString, state: 'PREPARE_FOR_SUBMISSION', releaseType: body.data.attributes.releaseType });
      st.created = body.data.attributes;
      return json({ data: { id } }, 201);
    }
    if (method === 'PATCH' && (m = p.match(/^\/v1\/appStoreVersions\/(\w+)\/relationships\/build$/))) {
      st.build = { version: m[1], build: body.data.id };
      return { ok: true, status: 204, text: async () => '' };
    }
    if (method === 'PATCH' && (m = p.match(/^\/v1\/appStoreVersions\/(\w+)$/))) {
      Object.assign(st.versions.find((v) => v.id === m[1]), { releaseType: body.data.attributes.releaseType });
      st.patchedRelease = body.data.attributes;
      return json({ data: {} });
    }
    if (method === 'GET' && (m = p.match(/^\/v1\/appStoreVersions\/(\w+)$/))) {
      const v = st.versions.find((x) => x.id === m[1]);
      return json({ data: { id: v.id, attributes: { releaseType: v.releaseType || 'MANUAL' } } });
    }
    if (method === 'GET' && (m = p.match(/^\/v1\/appStoreVersions\/(\w+)\/appStoreVersionLocalizations$/))) {
      return json({ data: locales.map((l) => ({ id: `loc-${m[1]}-${l}`, attributes: { locale: l } })) });
    }
    if (method === 'PATCH' && (m = p.match(/^\/v1\/appStoreVersionLocalizations\/(.+)$/))) {
      st.locs[m[1]] = body.data.attributes.whatsNew;
      return json({ data: {} });
    }
    if (method === 'GET' && p === '/v1/reviewSubmissions') {
      assert.equal(q('filter[app]'), 'app1');
      const want = q('filter[state]').split(',');
      return json({ data: st.subs.filter((s) => want.includes(s.state)).map((s) => ({ id: s.id, attributes: { state: s.state } })) });
    }
    if (method === 'POST' && p === '/v1/reviewSubmissions') {
      const id = `sub${nextId++}`;
      st.subs.push({ id, state: 'READY_FOR_REVIEW', items: [] });
      return json({ data: { id } }, 201);
    }
    if (method === 'GET' && (m = p.match(/^\/v1\/reviewSubmissions\/(\w+)\/items$/))) {
      const s = st.subs.find((x) => x.id === m[1]);
      return json({ data: s.items.map((v) => ({ relationships: { appStoreVersion: { data: v ? { id: v } : null } } })) });
    }
    if (method === 'POST' && p === '/v1/reviewSubmissionItems') {
      const s = st.subs.find((x) => x.id === body.data.relationships.reviewSubmission.data.id);
      s.items.push(body.data.relationships.appStoreVersion.data.id);
      return json({ data: { id: 'item' } }, 201);
    }
    if (method === 'PATCH' && (m = p.match(/^\/v1\/reviewSubmissions\/(\w+)$/))) {
      assert.equal(body.data.attributes.submitted, true);
      st.submitted.push(m[1]);
      return json({ data: {} });
    }
    return json({ errors: [{ title: 'not found', detail: `${method} ${p}` }] }, 404);
  };
  const writes = () => calls.filter((c) => !c.startsWith('GET'));
  return { fetch, calls, writes, st };
}

const base = (asc, extra = {}) => {
  let t = 0;
  const logs = [];
  return {
    fetch: asc.fetch, token: () => 'tok', log: (s) => logs.push(s), logs,
    sleep: async (ms) => { t += ms; }, now: () => t,
    version: '1.0.3', build: '499644', whatsNew: '・直しました', pollMs: 60_000, waitMs: 10 * 60_000, ...extra,
  };
};

test('新しいバージョンを手動リリースで作り、ビルド・新機能を入れて審査に出す', async () => {
  const asc = fakeAsc({ buildStates: [null, 'PROCESSING', 'VALID'], locales: ['ja', 'en-US'] });
  const r = await submitForReview(base(asc));
  assert.equal(asc.st.created.versionString, '1.0.3');
  assert.equal(asc.st.created.releaseType, 'MANUAL');
  assert.deepEqual(asc.st.build, { version: r.versionId, build: 'build-499644' });
  assert.equal(asc.st.locs[`loc-${r.versionId}-ja`], '・直しました');
  assert.equal(asc.st.locs[`loc-${r.versionId}-en-US`], '・直しました');
  assert.deepEqual(asc.st.subs.find((s) => s.id === r.submissionId).items, [r.versionId]);
  assert.deepEqual(asc.st.submitted, [r.submissionId]);
  assert.equal(asc.calls.filter((c) => c === 'GET /v1/builds').length, 3, '処理が終わるまで待つ');
});

for (const state of ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE', 'PROCESSING_FOR_DISTRIBUTION']) {
  test(`審査中・リリース待ちのバージョンがあれば、何も変えずに止まる(${state})`, async () => {
    const asc = fakeAsc({ versions: [{ id: 'old', versionString: '1.0.2', state }, { id: 'live', versionString: '1.0.1', state: 'READY_FOR_DISTRIBUTION' }] });
    await assert.rejects(submitForReview(base(asc)), (e) => e instanceof AscError && e.message.includes('1.0.2') && e.message.includes(state));
    assert.deepEqual(asc.writes(), []);
    assert.ok(!asc.calls.includes('GET /v1/builds'), 'ビルドを待つ前に止まる');
  });
}

test('断られたまま・同じ番号をもう出した・別の番号の下書き・最初のバージョンでは止まる', async () => {
  const cases = [
    [[LIVE, { id: 'v', versionString: '1.0.3', state: 'REJECTED' }], /断られたまま/],
    [[{ id: 'v', versionString: '1.0.3', state: 'READY_FOR_DISTRIBUTION' }], /もう出しています/],
    [[LIVE, { id: 'v', versionString: '1.0.4', state: 'PREPARE_FOR_SUBMISSION' }], /まだ出していないバージョン 1\.0\.4/],
    [[{ id: 'v', versionString: '1.0.3', state: 'PREPARE_FOR_SUBMISSION' }], /最初のバージョン/],
  ];
  for (const [versions, re] of cases) {
    const asc = fakeAsc({ versions });
    await assert.rejects(submitForReview(base(asc)), re);
    assert.deepEqual(asc.writes(), []);
  }
});

test('審査の途中の記録・ほかのものが入った下書きがあれば止まる', async () => {
  const a = fakeAsc({ submissions: [{ id: 's', state: 'UNRESOLVED_ISSUES', items: [] }] });
  await assert.rejects(submitForReview(base(a)), /審査の途中のもの/);
  const b = fakeAsc({ submissions: [{ id: 's', state: 'READY_FOR_REVIEW', items: [null] }] });
  await assert.rejects(submitForReview(base(b)), /このバージョン以外のもの/);
  const c = fakeAsc({ versions: [LIVE, { id: 'v3', versionString: '1.0.3', state: 'READY_FOR_REVIEW' }] });
  await assert.rejects(submitForReview(base(c)), /別の審査の下書き/);
  assert.deepEqual([...a.writes(), ...b.writes(), ...c.writes()], []);
});

test('待っているあいだに審査が始まったら、変える前に止まる', async () => {
  const asc = fakeAsc({
    buildStates: ['PROCESSING', 'VALID'],
    onBuildPoll: (st, n) => { if (n === 1) st.versions.push({ id: 'x', versionString: '1.0.9', state: 'WAITING_FOR_REVIEW' }); },
  });
  await assert.rejects(submitForReview(base(asc)), /1\.0\.9 が審査中/);
  assert.deepEqual(asc.writes(), []);
});

test('途中で止まったあとの走らせ直し: 下書きに入っているバージョンをそのまま審査に出す', async () => {
  const asc = fakeAsc({
    versions: [LIVE, { id: 'v3', versionString: '1.0.3', state: 'READY_FOR_REVIEW', releaseType: 'SCHEDULED' }],
    submissions: [{ id: 'subX', state: 'READY_FOR_REVIEW', items: ['v3'] }],
  });
  const r = await submitForReview(base(asc));
  assert.equal(r.versionId, 'v3');
  assert.equal(asc.st.created, undefined);
  assert.deepEqual(asc.st.patchedRelease, { releaseType: 'MANUAL', earliestReleaseDate: null });
  assert.deepEqual(asc.st.subs[0].items, ['v3'], 'もう入っているので足さない');
  assert.deepEqual(asc.st.submitted, ['subX']);
  assert.ok(!asc.calls.includes('POST /v1/reviewSubmissions'));
  assert.ok(!asc.calls.includes('POST /v1/reviewSubmissionItems'));
});

test('出す直前にリリースが手動でなければ、審査に出さない', async () => {
  const asc = fakeAsc();
  const orig = asc.fetch;
  const o = base({ fetch: async (url, init) => {
    if (init.method === 'GET' && /\/v1\/appStoreVersions\/ver\d+$/.test(new URL(url).pathname)) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ data: { attributes: { releaseType: 'AFTER_APPROVAL' } } }) };
    }
    return orig(url, init);
  } });
  await assert.rejects(submitForReview(o), /手動になっていません/);
  assert.deepEqual(asc.st.submitted, []);
});

test('処理が失敗・待ちすぎたら止まり、審査には出さない', async () => {
  const a = fakeAsc({ buildStates: ['INVALID'] });
  await assert.rejects(submitForReview(base(a)), /処理が失敗/);
  const b = fakeAsc({ buildStates: ['PROCESSING'] });
  await assert.rejects(submitForReview(base(b)), /10 分たっても終わりません/);
  assert.deepEqual([...a.writes(), ...b.writes()], []);
});

test('試し(DRY_RUN)では読むだけで、ビルドがまだなくても待たない', async () => {
  const asc = fakeAsc({ buildStates: [null] });
  const o = base(asc, { dryRun: true });
  const r = await submitForReview(o);
  assert.equal(r.submissionId, undefined);
  assert.deepEqual(asc.writes(), []);
  assert.equal(asc.calls.filter((c) => c === 'GET /v1/builds').length, 1);
  assert.ok(o.logs.some((l) => /しない.*審査に出す$/.test(l)));
});

test('PREFLIGHT は出せるかだけを確かめ、ビルドを見ない', async () => {
  const asc = fakeAsc();
  assert.deepEqual(await submitForReview(base(asc, { preflight: true })), { appId: 'app1' });
  assert.deepEqual(asc.writes(), []);
  assert.ok(!asc.calls.includes('GET /v1/builds'));
});

test('入力の確かめ・失敗したときの説明・古い状態の名前', async () => {
  const asc = fakeAsc();
  await assert.rejects(submitForReview(base(asc, { whatsNew: '' })), /新機能」が空/);
  await assert.rejects(submitForReview(base(asc, { whatsNew: 'あ'.repeat(4001) })), /4000 文字/);
  await assert.rejects(submitForReview(base(asc, { version: '1.0.x' })), /バージョンの形/);
  await assert.rejects(submitForReview(base(asc, { bundleId: 'other' })), /other のアプリがありません/);
  const bad = { ...base(asc), fetch: async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ errors: [{ title: 'Unauthorized', detail: 'bad token' }] }) }) };
  await assert.rejects(submitForReview(bad), /GET \/v1\/apps が 401 で失敗: Unauthorized: bad token/);
  assert.equal(normalizeWhatsNew('・a\\n・b\n'), '・a\n・b');
  assert.equal(normalizeWhatsNew('\\n\\n'), '');
  assert.equal(stateOf({ attributes: { appStoreState: 'READY_FOR_SALE' } }), 'READY_FOR_SALE');
});

test('トークン(JWT)は ES256 で、公開鍵で確かめられる', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const p8 = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const tok = makeToken({ keyId: 'KID', issuerId: 'ISS', p8, now: 1_700_000_000_000 });
  const [h, p, s] = tok.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KID', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.iss, 'ISS');
  assert.equal(claims.aud, 'appstoreconnect-v1');
  assert.ok(claims.iat <= 1_700_000_000);
  assert.ok(claims.exp - claims.iat <= 20 * 60);
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  // Secrets に改行を \n と書いて入れた場合も読める
  assert.ok(makeToken({ keyId: 'K', issuerId: 'I', p8: p8.replace(/\n/g, '\\n') }));
});
