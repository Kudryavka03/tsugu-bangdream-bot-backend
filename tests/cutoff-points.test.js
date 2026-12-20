require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const express = require('express');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const now = Date.now();
const minute = 60_000;
const bucket = Math.floor(now / minute) * minute;
const cn = 3;
const active = { mainServer: cn, eventId: 100, tier: 1000 };
const sample = { ...active, time: bucket - 2 * minute + 20_000, pt: 150 };
const recorded = { time: sample.time - minute, ep: 100 };
const local = new Map();
let fetchCount = 0;
let upstream = () => ({ result: true, cutoffs: [] });

function event(start, end) {
    return {
        startAt: [String(start), null, null, String(start)],
        endAt: [String(end), null, null, String(end)],
        attributes: [], characters: [{ characterId: 1 }], eventType: 'story',
    };
}

stub('@/types/_Main', { __esModule: true, default: {
    events: {
        100: event(now - 3600000, now + 3600000),
        101: event(now - 3600000, now - 500),
        102: event(now + 3600000, now + 7200000),
        103: event(now - 7200000, now + 1800000), // Older, overlapping schedule.
    },
    characters: { 1: { bandId: 1 } }, rates: [],
} });
stub('@/WorkerPool', { piscina: null });
stub('@/api/getApi', {
    existLocalCache: async url => local.has(url),
    async callAPIAndCacheResponse(url, ttl, retries, force) {
        if (force) {
            assert.equal(ttl, Infinity);
            assert.ok(local.has(url));
            return local.get(url);
        }
        fetchCount++;
        return upstream(url);
    },
});

const { cutoffCacheRouter } = require('@/routers/cutoffCache');
const { Cutoff, loadCutoff } = require('@/types/Cutoff');
const { getCutoffCacheTemp, readCutoffData, pruneCutoffPoints } = require('@/types/CutoffPoints');
const { CutoffManager_Url, HHWX_Url, StarFx_Url } = require('@/config');
const {
    addSubscriptCache, readSubscriptCacheStatusTotal, subscriptCacheTtlSeconds,
    loadSubscriptCacheList, saveSubscriptCacheList,
} = require('@/types/CutoffCacheSystem');

let server;
const token = process.env.CUTOFF_WRITE_TOKEN;
before(async () => {
    delete process.env.CUTOFF_WRITE_TOKEN;
    const app = express();
    app.use(express.json());
    app.use('/cutoffCache', cutoffCacheRouter);
    server = await new Promise(resolve => {
        const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    });
});
after(async () => {
    if (token == null) delete process.env.CUTOFF_WRITE_TOKEN;
    else process.env.CUTOFF_WRITE_TOKEN = token;
    await new Promise(resolve => server.close(resolve));
});

async function request(path, body, headers = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/cutoffCache/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
}

test('append requires direct loopback or a configured token and validates numbers and the event window', async () => {
    const before = fetchCount;
    for (const headers of [{ 'X-Forwarded-For': '127.0.0.1' }, { Forwarded: 'for=203.0.113.21' }, { 'X-Real-IP': '::1' }]) {
        assert.equal((await request('append', sample, headers)).status, 401);
    }
    process.env.CUTOFF_WRITE_TOKEN = 'test-token';
    try {
        assert.equal((await request('append', sample)).status, 401);
        assert.equal((await request('append', sample, { Authorization: 'Bearer bad-token!' })).status, 401);
        assert.equal((await request('append', { ...sample, tier: 50000 }, {
            Authorization: 'Bearer test-token', 'X-Forwarded-For': '203.0.113.21',
        })).status, 200);
    } finally {
        delete process.env.CUTOFF_WRITE_TOKEN;
    }
    for (const invalid of [
        { mainServer: 1 }, { mainServer: 9 }, { mainServer: '3' }, { eventId: 101 }, { eventId: 102 },
        { eventId: 103 }, { eventId: 999 }, { tier: 1 }, { tier: 70000 }, { tier: 100000 }, { tier: '1000' }, { time: now - 7200000 }, { time: now + 60000 },
        { pt: '150' }, { pt: 0 }, { pt: 1.5 }, { pt: Number.MAX_SAFE_INTEGER + 1 }, { time: now / 1000 },
    ]) {
        assert.equal((await request('append', { ...sample, ...invalid })).status, 400);
    }
    assert.equal((await request('latest', { ...active, tier: 999 })).status, 400);
    assert.deepEqual((await request('latest', { ...active, eventId: 102 })).body, { status: 'success', data: null });
    assert.equal(fetchCount, before + 2); // Only the authenticated T50000 push starts a refresh (empty CutoffManager falls back to StarFX).
});

test('a first CN append accepts once, checks local tails and refreshes once without changing source JSON', async () => {
    const start = fetchCount;
    const url = '/api/tracker/data?server=3&event=100&tier=1000';
    local.set(StarFx_Url + url, { result: true, cutoffs: [{ time: recorded.time - 1000, ep: 50 }] });
    const raw = { result: true, cutoffs: [{ ...recorded }] };
    local.set(HHWX_Url + url, raw);
    assert.equal((await request('append', { ...sample, pt: 80 })).status, 409);
    assert.deepEqual((await request('append', { ...sample, time: recorded.time, pt: recorded.ep })).body,
        { status: 'success', data: { appended: false } });
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => request('append', sample)));
    assert.deepEqual(concurrent.map(r => r.body.data.appended).sort(), [false, false, false, true]);
    for (const conflict of [
        { pt: 151 }, { time: sample.time - 1, pt: 160 }, { time: now, pt: 149 },
    ]) {
        assert.equal((await request('append', { ...sample, ...conflict })).status, 409);
    }
    assert.deepEqual(readSubscriptCacheStatusTotal(), []);
    assert.deepEqual((await request('latest', active)).body, { status: 'success', data: { time: sample.time, pt: sample.pt } });
    assert.equal(fetchCount, start + 2);
    upstream = () => raw;
    const cutoff = new Cutoff(active.eventId, cn, active.tier);
    await cutoff.initFull();
    assert.deepEqual(cutoff.cutoffs, [recorded, { time: sample.time, ep: sample.pt }]);
    assert.deepEqual(cutoff.latestCutoff, cutoff.cutoffs.at(-1));
    assert.deepEqual(raw.cutoffs, [recorded]);
    assert.equal(fetchCount, start + 2);
    assert.deepEqual((await request('latest', active)).body, { status: 'success', data: { time: sample.time, pt: sample.pt } });
    assert.equal(fetchCount, start + 2);

    upstream = () => ({ result: true, cutoffs: [] });
    const fallback = loadCutoff(active.eventId, cn, active.tier);
    await fallback.initFull();
    assert.deepEqual(fallback.cutoffs, cutoff.cutoffs);
    // 原样重传上游尾点应幂等；同分但时间更新的采样仍然写入临时缓存。
    local.set(HHWX_Url + url, { result: true, cutoffs: [{ time: now - 100, ep: sample.pt }] });
    assert.deepEqual((await request('append', { ...sample, time: now - 100 })).body.data, { appended: false });
    assert.deepEqual((await request('append', { ...sample, time: now })).body.data, { appended: true });
    assert.deepEqual((await request('latest', active)).body.data, { time: now, pt: sample.pt });
});

test('CN accepts unchanged PT at newer times but an exact replay cannot extend the 3-minute TTL', async t => {
    const tier = 10000;
    const key = { server: cn, eventId: 100, tier, endAt: now + 3600000 };
    let clock = bucket;
    t.mock.method(Date, 'now', () => clock);
    upstream = () => ({ result: true, cutoffs: [] });
    const before = fetchCount;
    const point = { ...sample, tier, time: bucket };
    for (const time of [bucket, bucket + 10_000, bucket + minute]) {
        clock = time;
        assert.deepEqual(await request('append', { ...point, time }), {
            status: 200, body: { status: 'success', data: { appended: true } },
        });
    }
    const tail = { ...point, time: clock };
    assert.deepEqual((await readCutoffData(key, false)).data.cutoffs, [
        { time: bucket + 10_000, ep: point.pt }, { time: tail.time, ep: point.pt },
    ]);
    clock = tail.time + 3 * minute - 1;
    assert.deepEqual((await request('append', tail)).body.data, { appended: false });
    assert.deepEqual((await request('latest', tail)).body.data, { time: tail.time, pt: tail.pt });
    assert.equal(fetchCount, before + 2);
    clock++;
    assert.equal((await request('latest', tail)).body.data, null);
    assert.equal(fetchCount, before + 4);
});

test('CN pushes are visible before the background request completes; only missing minutes are merged', { timeout: 5000 }, async () => {
    assert.equal(subscriptCacheTtlSeconds, 300);
    const tier = 40000;
    const point = { ...sample, tier };
    const url = CutoffManager_Url + '/api/tracker/data?server=3&event=100&tier=40000';
    upstream = () => ({ result: true, cutoffs: [recorded] });
    await addSubscriptCache(cn, active.eventId, tier, true);
    assert.equal(readSubscriptCacheStatusTotal()[0].id, 'S3E100T40000D300');
    const before = fetchCount;
    local.set(url, { result: true, cutoffs: [recorded] });
    let resolve, requested;
    upstream = address => new Promise(done => { resolve = done; requested = address; });
    assert.equal((await request('append', { ...point, pt: recorded.ep - 1 })).status, 409);
    assert.equal(fetchCount, before);
    assert.equal((await request('append', point)).body.data.appended, true);
    assert.equal(requested, url);
    const warmed = loadCutoff(active.eventId, cn, tier);
    assert.deepEqual(warmed.latestCutoff, { time: sample.time, ep: sample.pt });
    warmed.cutoffs.pop();
    warmed.cutoffs[0].ep = -1;
    assert.equal(loadCutoff(active.eventId, cn, tier).cutoffs.length, 2);
    const tail = { ...point, time: point.time + minute, pt: 180 };
    assert.equal((await request('append', tail)).body.data.appended, true);
    assert.equal((await request('append', { ...tail, time: tail.time + 500, pt: 190 })).body.data.appended, true);
    assert.deepEqual((await request('latest', point)).body.data, { time: tail.time + 500, pt: 190 });
    const cold = new Cutoff(active.eventId, cn, tier);
    await cold.initFull();
    assert.deepEqual(cold.cutoffs.map(p => p.ep), [100, 150, 190]);
    resolve({ result: true, cutoffs: [
        { time: recorded.time - minute, ep: 80 },
        { time: point.time - 3000, ep: 140 }, // same minute as first push
        { time: tail.time + 1000, ep: 200 }, // same minute as last push
    ] });
    await new Promise(done => setImmediate(done));
    const merged = loadCutoff(active.eventId, cn, tier);
    await merged.initFull();
    assert.deepEqual(merged.cutoffs.map(p => p.ep), [80, 100, 150, 190]);
    assert.equal(fetchCount, before + 1);
    assert.equal(recorded.ep, 100);
});

test('CN queries choose temp until 180s, then a fresh subscription, then upstream at 300s', async t => {
    const tier = 2000;
    const point = { ...sample, tier };
    const key = { server: cn, eventId: 100, tier, endAt: now + 3600000 };
    let clock = now;
    t.mock.method(Date, 'now', () => clock);
    upstream = () => ({ result: true, cutoffs: [recorded] });
    await addSubscriptCache(cn, 100, tier, true);
    assert.equal(getCutoffCacheTemp(key), undefined);
    assert.equal((await request('append', point)).body.data.appended, true);
    const start = fetchCount;
    clock = point.time + 179_999;
    const hot = loadCutoff(100, cn, tier);
    await hot.initFull();
    assert.equal(hot.latestCutoff.ep, 150);
    assert.equal((await request('latest', point)).body.data.pt, 150);
    assert.equal(fetchCount, start);

    clock++;
    const latest = { time: clock, ep: 200 };
    upstream = () => ({ result: true, cutoffs: [recorded, latest] });
    const warm = loadCutoff(100, cn, tier);
    await warm.initFull();
    assert.deepEqual(warm.cutoffs, [recorded]);
    warm.cutoffs[0].ep = -1;
    const direct = new Cutoff(100, cn, tier);
    await direct.initFull();
    assert.deepEqual(direct.cutoffs, [recorded]);
    direct.cutoffs[0].ep = -1;
    assert.deepEqual((await request('latest', point)).body.data, { time: recorded.time, pt: recorded.ep });
    clock = now + 299_999;
    assert.deepEqual((await readCutoffData(key, false)).data.cutoffs, [recorded]);
    assert.equal(fetchCount, start);
    assert.equal(getCutoffCacheTemp(key).fresh, false);

    clock++;
    const stale = loadCutoff(100, cn, tier);
    await stale.initFull();
    assert.deepEqual(stale.cutoffs, [recorded, latest]);
    assert.equal(fetchCount, start + 1);
    assert.deepEqual((await request('latest', point)).body.data, { time: latest.time, pt: latest.ep });
    assert.equal(fetchCount, start + 2);
    assert.equal((await request('append', { ...point, pt: 220, time: clock })).body.data.appended, true);
    assert.equal(fetchCount, start + 3);
    assert.equal((await readCutoffData(key, false)).data.cutoffs.at(-1).ep, 220);
    assert.equal(fetchCount, start + 3);
    clock = key.endAt;
    pruneCutoffPoints();
    assert.equal(getCutoffCacheTemp(key), undefined);
});

test('manual refresh bypasses both caches and only a successful fetch renews the subscription', async t => {
    const tier = 4000;
    const key = { server: cn, eventId: 100, tier, endAt: now + 3600000 };
    const point = { ...sample, tier, time: now };
    let clock = now;
    t.mock.method(Date, 'now', () => clock);
    const { getSubscription } = require('@/types/CutoffSubscriptions');
    upstream = () => ({ result: true, cutoffs: [recorded] });
    await addSubscriptCache(cn, 100, tier, true);
    const subscription = getSubscription(cn, 100, tier);
    const before = fetchCount;
    assert.deepEqual((await readCutoffData(key, false)).data.cutoffs, [recorded]);
    assert.equal((await request('latest', point)).body.data.pt, recorded.ep);
    assert.equal(fetchCount, before);
    assert.equal((await request('append', point)).body.data.appended, true);
    clock += minute;
    const refreshed = { time: clock, ep: 180 };
    upstream = () => ({ result: true, cutoffs: [recorded, refreshed] });
    await subscription.fetchNewData();
    assert.equal(fetchCount, before + 2);
    assert.equal(subscription.prevUpdate, clock);
    assert.deepEqual(subscription.cutoffObj.cutoffs, [recorded, refreshed]);
    assert.equal((await request('latest', point)).body.data.pt, point.pt);
    assert.equal((await readCutoffData(key, false)).data.cutoffs.at(-1).ep, point.pt);
    clock = now + 3 * minute;
    assert.deepEqual((await readCutoffData(key, false)).data.cutoffs, [recorded, refreshed]);
    assert.equal(fetchCount, before + 2);

    // 空响应不能让上一次成功预热的时间往后推。
    upstream = () => ({ result: true, cutoffs: [] });
    await subscription.fetchNewData();
    assert.equal(subscription.prevUpdate, now + minute);
    clock = now + 6 * minute;
    const remote = { time: clock, ep: 210 };
    upstream = () => ({ result: true, cutoffs: [remote] });
    assert.equal((await request('latest', point)).body.data.pt, remote.ep);
    assert.equal(fetchCount, before + 5);
    assert.equal(subscription.prevUpdate, now + minute);
});

test('without a temp, an expired or removed CN subscription is not an extra latest cache', async t => {
    const tier = 5000;
    const key = { ...active, tier };
    let clock = now;
    t.mock.method(Date, 'now', () => clock);
    upstream = () => ({ result: true, cutoffs: [recorded] });
    await addSubscriptCache(cn, 100, tier, true);
    const before = fetchCount;
    clock += 299_999;
    assert.equal((await request('latest', key)).body.data.pt, recorded.ep);
    assert.equal(fetchCount, before);
    clock++;
    const remote = { time: clock, ep: 210 };
    upstream = () => ({ result: true, cutoffs: [remote] });
    const cutoff = new Cutoff(100, cn, tier);
    await cutoff.initFull();
    assert.deepEqual(cutoff.cutoffs, [remote]);
    assert.equal(fetchCount, before + 1);
    const { delSubscriptCache } = require('@/types/CutoffCacheSystem');
    const fs = require('node:fs/promises');
    t.mock.method(fs, 'writeFile', async () => {});
    t.mock.method(fs, 'rename', async () => {});
    await addSubscriptCache(cn, 100, tier, true);
    await delSubscriptCache(cn, 100, tier);
    upstream = () => ({ result: true, cutoffs: [{ time: clock, ep: 220 }] });
    assert.equal((await request('latest', key)).body.data.pt, 220);
    assert.equal(fetchCount, before + 3);
});

test('queries alone and non-CN pushes never activate a temp cache', async () => {
    const key = { server: cn, eventId: 100, tier: 500, endAt: now + 3600000 };
    const before = fetchCount;
    upstream = () => ({ result: true, cutoffs: [recorded] });
    await readCutoffData(key, false);
    await readCutoffData(key, false);
    assert.equal(fetchCount, before + 2);
    assert.equal(getCutoffCacheTemp(key), undefined);
    const jp = { ...key, server: 0 };
    assert.equal((await request('append', { ...sample, mainServer: 0, tier: 500 })).body.data.appended, true);
    assert.equal((await request('append', { ...sample, mainServer: 0, tier: 500, time: now })).status, 409);
    assert.equal(fetchCount, before + 2);
    assert.equal(getCutoffCacheTemp(jp), undefined);
    assert.deepEqual((await readCutoffData(jp, false)).data.cutoffs.map(p => p.ep), [100, 150]);
    assert.equal(fetchCount, before + 3);
});

test('an overlapping CN event loses its temp cache the instant the next event starts', async t => {
    const boundary = now - 3600000;
    let clock = boundary - 30_000;
    t.mock.method(Date, 'now', () => clock);
    const point = { ...sample, eventId: 103, time: clock };
    const key = { server: cn, eventId: 103, tier: point.tier, endAt: now + 1800000 };
    upstream = () => ({ result: true, cutoffs: [] });
    assert.equal((await request('append', point)).body.data.appended, true);
    const before = fetchCount;
    clock = boundary - 1;
    assert.equal((await readCutoffData(key, false)).data.cutoffs.at(-1).ep, point.pt);
    assert.equal(fetchCount, before);
    clock = boundary;
    assert.equal(getCutoffCacheTemp(key), undefined);
    assert.deepEqual((await readCutoffData(key, false)).data.cutoffs, []);
    assert.equal(fetchCount, before + 2);
    assert.equal((await request('append', { ...point, time: clock, pt: 151 })).status, 400);
});

test('expired reads and a concurrent append share one fetch without losing the new tail', { timeout: 5000 }, async t => {
    const tier = 1500;
    const key = { server: cn, eventId: 100, tier, endAt: now + 3600000 };
    let clock = now;
    t.mock.method(Date, 'now', () => clock);
    upstream = () => ({ result: true, cutoffs: [] });
    assert.equal((await request('append', { ...sample, tier })).body.data.appended, true);
    const before = fetchCount;
    clock = sample.time + 3 * minute;
    let finish;
    upstream = () => new Promise(resolve => { finish = resolve; });
    const pending = Promise.all([readCutoffData(key, false), readCutoffData(key, false)]);
    assert.equal(fetchCount, before + 1);
    const latest = { ...sample, tier, time: clock, pt: 250 };
    assert.equal((await request('append', latest)).body.data.appended, true);
    assert.equal((await request('latest', latest)).body.data.pt, 250);
    finish({ result: true, cutoffs: [recorded, { time: clock - minute, ep: 180 }] });
    for (const result of await pending) assert.deepEqual(result.data.cutoffs.map(p => p.ep), [100, 150, 180, 250]);
    assert.equal(fetchCount, before + 1);
});

test('a failed fill keeps the pushed point usable and a stale sample never renews freshness', async t => {
    const tier = 3000;
    const key = { server: cn, eventId: 100, tier, endAt: now + 3600000 };
    let clock = now;
    t.mock.method(Date, 'now', () => clock);
    const source = require('@/api/cutoffDataSource');
    let calls = 0;
    t.mock.method(source, 'getCutoffTrackerData', async opts => {
        if (opts.localOnly) return null;
        if (++calls === 1) throw new Error('offline');
        return { sourceName: 'upstream', data: { cutoffs: [{ time: clock, ep: 260 }] } };
    });
    assert.equal((await request('append', { ...sample, tier })).body.data.appended, true);
    assert.deepEqual((await readCutoffData(key, false)).data.cutoffs, [{ time: sample.time, ep: 150 }]);
    assert.equal(calls, 1);
    clock = sample.time + 3 * minute;
    assert.equal((await readCutoffData(key, false)).data.cutoffs.at(-1).ep, 260);
    assert.equal(calls, 2);
});

test('latest deduplicates concurrent reads, including empty results, and refreshes after 300 seconds', async () => {
    const key = { ...active, mainServer: 0 };
    const start = fetchCount;
    const realNow = Date.now;
    Date.now = () => now;
    try {
        upstream = async () => {
            await new Promise(resolve => setTimeout(resolve, 20));
            return { result: true, cutoffs: [] };
        };
        const replies = await Promise.all([request('latest', key), request('latest', key)]);
        for (const reply of replies) assert.deepEqual(reply.body, { status: 'success', data: null });
        Date.now = () => now + 299999;
        assert.equal((await request('latest', key)).body.data, null);
        assert.equal(fetchCount, start + 1);
        Date.now = () => now + 300000;
        upstream = () => ({ result: true, cutoffs: [recorded] });
        assert.deepEqual((await request('latest', key)).body.data, { time: recorded.time, pt: recorded.ep });
        assert.equal(fetchCount, start + 2);
    } finally {
        Date.now = realNow;
    }
});

test('warm list repairs concatenated legacy IDs, skips ended events and serializes replacements', async t => {
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const file = path.resolve('subscript-cache-list.txt');
    let saved = 'S3E101T1500D60S3E101T1500D60\nS3E100T1000D60S3E100T1000D60';
    let pending;
    t.mock.method(fs, 'readFile', async name => {
        assert.equal(name, file);
        return saved;
    });
    t.mock.method(fs, 'writeFile', async (name, data) => {
        assert.equal(pending, undefined);
        assert.notEqual(name, file);
        pending = { name, data };
        await new Promise(resolve => setImmediate(resolve));
    });
    t.mock.method(fs, 'rename', async (name, destination) => {
        assert.equal(name, pending.name);
        assert.equal(destination, file);
        saved = pending.data;
        pending = undefined;
    });
    upstream = () => ({ result: true, cutoffs: [recorded] });
    await loadSubscriptCacheList();
    assert.deepEqual(readSubscriptCacheStatusTotal().map(row => row.id), ['S3E100T1000D300']);
    assert.equal(saved, 'S3E100T1000D300');
    await Promise.all([saveSubscriptCacheList(), saveSubscriptCacheList()]);
    assert.equal(saved, 'S3E100T1000D300');
    saved = 'malformed';
    await assert.rejects(loadSubscriptCacheList(), /无效/);
});
