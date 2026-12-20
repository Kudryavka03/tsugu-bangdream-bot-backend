require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, utimes, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const main = require.resolve('@/types/_Main');
require.cache[main] = { id: main, filename: main, loaded: true, exports: { __esModule: true, default: { events: {} } } };

const { SongCutoffCache } = require('@/api/songCutoffCache');
const { SongCutoffSchedule, expectedSongCutoffSlot } = require('@/api/songCutoffSchedule');
const { createSongTopCache } = require('@/api/trackerTopData');
const { getSongCutoffPoints } = require('@/api/songCutoffData');
const minute = 60_000;
const at = time => Date.parse(`2026-12-17T${time}Z`);
const point = (time, ep) => ({ time, ep });
const flat = (...points) => ({ result: true, cutoffs: points });
const keyed = cutoffs => ({ result: true, cutoffs });
const event = { server: 3, eventId: 332, startAt: at('05:00:00'), endAt: at('14:59:59') };

async function cacheDirectory(t, fetch, now = () => at('12:15:30')) {
    const directory = await mkdtemp(path.join(tmpdir(), 'song-cutoff-'));
    t.after(async () => rm(directory, { recursive: true, force: true }));
    const fileFor = key => path.join(directory, encodeURIComponent(key) + '.json');
    return { file: fileFor('tier'), cache: new SongCutoffCache(fetch, now, fileFor) };
}

test('scheduled and foreground misses share a request and later reads use the snapshot', async t => {
    let calls = 0;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const { cache } = await cacheDirectory(t, () => { calls++; return pending; });
    const time = at('12:15:00');
    const a = cache.get('same', true);
    const b = cache.refresh('same');
    const c = cache.get('same', true);
    release(flat(point(time, 90000)));
    assert.deepEqual((await a).cutoffs, [point(time, 90000)]);
    assert.deepEqual((await b).data, await c);
    assert.deepEqual(await cache.get('same', true), await a);
    assert.equal(calls, 1);
});

test('flat medley/versus and grouped challenge/versus keep their source shape', async t => {
    const time = at('12:15:00');
    let upstream = flat(point(time, 1000));
    const { cache } = await cacheDirectory(t, async () => upstream);
    const medley = (await cache.refresh('medley')).data;
    assert.deepEqual(getSongCutoffPoints(medley, true), [point(time, 1000)]);
    assert.deepEqual(getSongCutoffPoints(medley, false, 99, true), [point(time, 1000)]);
    upstream = keyed({ 99: [point(time, 2000)] });
    const versus = (await cache.refresh('versus')).data;
    assert.deepEqual(getSongCutoffPoints(versus, false, 99), [point(time, 2000)]);
    upstream = keyed({ 98: [point(time, 3000)], 99: [point(time, 2000)] });
    const challenge = (await cache.refresh('challenge')).data;
    assert.deepEqual(getSongCutoffPoints(challenge, false, 98), [point(time, 3000)]);
    assert.deepEqual(getSongCutoffPoints(challenge, false, 99), [point(time, 2000)]);
});

test('partial, stale, empty and failed responses retain validated histories across restart', async t => {
    const older = at('12:15:00');
    const fresh = at('12:45:00');
    const sample = keyed({ 98: [point(older, 6000)], 99: [point(older, 9000)] });
    let upstream = sample;
    const { file, cache } = await cacheDirectory(t, async () => {
        if (upstream instanceof Error) throw upstream;
        return upstream;
    }, () => at('12:46:00'));
    await writeFile(file, JSON.stringify(sample));
    assert.deepEqual(await cache.get('tier', true), sample);
    upstream = keyed({ 98: [point(fresh, 6000)] });
    await cache.refresh('tier');
    // A score can go down during the final reconciliation at the same timestamp.
    upstream = keyed({ 98: [point(fresh, 5900)], 99: [] });
    const valid = keyed({ 98: [point(older, 6000), point(fresh, 5900)], 99: [point(older, 9000)] });
    assert.deepEqual((await cache.refresh('tier')).data, valid);
    for (const bad of [keyed({ 98: [point(older, 100)] }), flat(), { result: false }, { cutoffs: [null] }]) {
        upstream = bad;
        assert.deepEqual((await cache.refresh('tier')).data, valid);
    }
    upstream = new Error('offline');
    await assert.rejects(cache.refresh('tier'), /offline/);
    await writeFile(file, JSON.stringify(flat()));
    const restored = new SongCutoffCache(async () => { throw new Error('unexpected fetch'); }, () => at('12:46:00'), () => file);
    assert.deepEqual(await restored.get('tier', true), valid);
    assert.deepEqual(JSON.parse(await readFile(file + '.song-good', 'utf8')).data, valid);
});

test('a newer raw file recovers a missed durable write without giving up the validated history', async t => {
    const older = at('11:45:00');
    const latest = at('12:15:00');
    const earlierSample = keyed({ 98: [point(older, 6000)], 99: [point(older, 9000)] });
    const { file, cache } = await cacheDirectory(t, async () => earlierSample);
    await cache.refresh('tier');
    await utimes(file + '.song-good', new Date(older), new Date(older));
    await writeFile(file, JSON.stringify(keyed({ 98: [point(latest / 1000, 6100)], 99: [point(latest + 3_600_000, 1)] })));
    await utimes(file, new Date(latest), new Date(latest));
    const restored = new SongCutoffCache(async () => { throw new Error('unexpected fetch'); }, () => at('12:16:00'), () => file);
    assert.deepEqual(await restored.get('tier', true), keyed({
        98: [point(older, 6000), point(latest, 6100)], 99: [point(older, 9000)],
    }));
});

test('switching between flat and keyed responses preserves the single song and its history', async t => {
    const previous = at('11:15:00');
    const last = at('11:45:00');
    const recent = at('12:15:00');
    let upstream = flat(point(previous, 1000));
    const { cache } = await cacheDirectory(t, async () => upstream);
    await cache.refresh('tier');
    upstream = keyed({ 98: [point(last, 2000)] });
    await cache.refresh('tier');
    upstream = flat(point(recent, 3000));
    assert.deepEqual((await cache.refresh('tier')).data,
        keyed({ 98: [point(previous, 1000), point(last, 2000), point(recent, 3000)] }));
});

test('a genuinely empty tier is cached briefly and is eligible after expiration', async t => {
    let now = at('12:15:30');
    let calls = 0;
    const { cache } = await cacheDirectory(t, async () => {
        calls++;
        return calls === 1 ? flat() : flat(point(now, 90000));
    }, () => now);
    assert.deepEqual(await cache.get('empty', true), { result: false });
    assert.deepEqual(await cache.peek('empty'), { result: false });
    assert.deepEqual(await cache.get('empty', true), { result: false });
    assert.equal(calls, 1);
    now += 5 * minute;
    assert.deepEqual(await cache.peek('empty'), undefined);
    assert.deepEqual(await cache.get('empty', true), flat(point(now, 90000)));
    assert.equal(calls, 2);
});

test('a phase starts at the half-minute and includes both closing snapshots', () => {
    assert.equal(expectedSongCutoffSlot(event, at('05:15:29')), undefined);
    assert.equal(expectedSongCutoffSlot(event, at('05:15:30')), at('05:15:00'));
    assert.equal(expectedSongCutoffSlot(event, at('12:45:30')), at('12:45:00'));
    assert.equal(expectedSongCutoffSlot(event, at('15:00:29')), at('14:45:00'));
    assert.equal(expectedSongCutoffSlot(event, at('15:00:30')), at('15:00:00'));
    assert.equal(expectedSongCutoffSlot(event, at('15:15:30')), at('15:15:00'));
    assert.equal(expectedSongCutoffSlot(event, at('15:30:30')), undefined);
});

const topSample = (time, firstUid = 1, count = 10) => ({
    points: Array.from({ length: count }, (_, i) => ({ time, uid: firstUid + i, value: 1000 - i })),
    users: [],
});

test('topdata cache shares downloads and replaces a revised complete snapshot as a unit', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'song-topdata-'));
    t.after(async () => rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'topdata.json');
    const when = at('12:15:00');
    let upstream = topSample(when);
    let calls = 0;
    const cache = createSongTopCache(async () => { calls++; return upstream; }, () => when + 30000, () => file);
    await Promise.all([cache.get('song', true), cache.refresh('song')]);
    assert.equal(calls, 1);
    upstream = topSample(when, 2, 9);
    await cache.refresh('song');
    assert.equal((await cache.get('song', true)).points[0].uid, 1);
    upstream = topSample(when, 2);
    await cache.refresh('song');
    assert.deepEqual((await cache.get('song', true)).points, upstream.points);
    assert.equal(calls, 3);
    const restored = createSongTopCache(async () => assert.fail('unexpected network request'), () => when + 30000, () => file);
    assert.deepEqual((await restored.get('song', true)).points, upstream.points);
});

function createSchedule(songs, tiers = [20, 200, 500, 20000]) {
    const calls = [];
    const topCached = new Map();
    const tierCached = new Map();
    const topIncoming = new Map();
    const tierIncoming = new Map();
    const schedule = new SongCutoffSchedule(
        async (_server, _event, tier) => tierCached.get(tier),
        async (_server, _event, tier) => {
            calls.push('T' + tier);
            const data = tierIncoming.get(tier);
            if (data?.cutoffs?.length || (data?.cutoffs && !Array.isArray(data.cutoffs))) tierCached.set(tier, data);
            return { data: tierCached.get(tier), empty: !data || data?.cutoffs?.length === 0 };
        },
        tiers,
        {
            peekSongTopData: async (_server, _event, song) => topCached.get(song),
            refreshSongTopData: async (_server, _event, song) => {
                calls.push(song === undefined ? 'medley' : 'song' + song);
                const data = await topIncoming.get(song);
                if (data) topCached.set(song, data);
                return { data: topCached.get(song), empty: !data };
            },
        },
    );
    return { tick: now => schedule.tick([songs], now), calls: () => calls.splice(0), topCached, tierCached, topIncoming, tierIncoming };
}

test('only topdata is polled until a complete new sample, then only lagging tiers retry', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topIncoming, tierIncoming } = createSchedule({ ...event, flatTop: true });
    tierIncoming.set(20, flat(point(slot, 4500)));
    await tick(slot + 30000);
    await tick(slot + 31000);
    assert.deepEqual(calls(), ['medley']);
    topIncoming.set(undefined, topSample(slot - 30 * minute));
    await tick(slot + 90000);
    assert.deepEqual(calls(), ['medley']);
    topIncoming.set(undefined, topSample(slot, 1, 9));
    await tick(slot + 150000);
    assert.deepEqual(calls(), ['medley']);
    topIncoming.set(undefined, topSample(slot));
    tierIncoming.set(500, flat(point(slot - 30 * minute, 2000)));
    await tick(slot + 210000);
    assert.deepEqual(calls(), ['medley', 'T20', 'T200', 'T500', 'T20000']);
    tierIncoming.set(500, flat(point(slot, 2000)));
    await tick(slot + 270000);
    assert.deepEqual(calls(), ['T500']);
    await tick(slot + 330000);
    assert.deepEqual(calls(), []);
});

test('a fresh T20 upstream cannot start or open the tier batch while topdata is in flight', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topIncoming, tierIncoming } = createSchedule({ ...event, flatTop: true }, [20, 200]);
    let publish;
    topIncoming.set(undefined, new Promise(resolve => { publish = resolve; }));
    tierIncoming.set(20, flat(point(slot, 5000)));
    const round = tick(slot + 30000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls(), ['medley']);
    publish(topSample(slot));
    await round;
    assert.deepEqual(calls(), ['T20', 'T200']);
});

test('a multi-song event requests one probe before starting the other songs and tiers', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topIncoming } = createSchedule({ ...event, songIds: [98, 99, 100] }, [20, 200]);
    let publishProbe;
    let publishSecond;
    topIncoming.set(98, new Promise(resolve => { publishProbe = resolve; }));
    topIncoming.set(99, new Promise(resolve => { publishSecond = resolve; }));
    topIncoming.set(100, topSample(slot));
    const round = tick(slot + 30000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls(), ['song98']);
    publishProbe(topSample(slot));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls(), ['song99', 'song100', 'T20', 'T200']);
    publishSecond(topSample(slot));
    await round;
});

test('a stale probe retries alone and rotates after two missed attempts', async () => {
    const slot = at('15:15:00');
    const { tick, calls, topIncoming } = createSchedule({ ...event, songIds: [98, 99, 100] }, [20]);
    topIncoming.set(98, topSample(slot - 15 * minute));
    topIncoming.set(99, topSample(slot));
    topIncoming.set(100, topSample(slot));
    await tick(slot + 30000);
    assert.deepEqual(calls(), ['song98']);
    await tick(slot + 31000);
    assert.deepEqual(calls(), []);
    await tick(slot + 90000);
    assert.deepEqual(calls(), ['song98']);
    await tick(slot + 150000);
    assert.deepEqual(calls(), ['song99', 'song98', 'song100', 'T20']);
});

test('closing rechecks topdata first and only rechecks tiers when rankings actually change', async () => {
    const final = at('15:15:00');
    for (const changed of [false, true]) {
        const { tick, calls, topIncoming, tierIncoming } = createSchedule({ ...event, flatTop: true });
        topIncoming.set(undefined, topSample(final));
        for (const tier of [20, 200, 500]) tierIncoming.set(tier, flat(point(final, 4000)));
        await tick(final + 30000);
        assert.deepEqual(calls(), ['medley', 'T20', 'T200', 'T500', 'T20000']);
        topIncoming.set(undefined, changed ? topSample(final, 2) : { ...topSample(final), users: [{ uid: 1, rank: 250 }] });
        await tick(final + 5 * minute + 30000);
        assert.deepEqual(calls(), changed ? ['medley', 'T20', 'T200', 'T500'] : ['medley']);
        await tick(final + 6 * minute + 30000);
        assert.deepEqual(calls(), []);
    }
});

test('a late or incomplete song snapshot does not block other songs and completed tiers', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topIncoming, tierIncoming } = createSchedule({ ...event, songIds: [98, 99] }, [20, 200]);
    const both = keyed({ 98: [point(slot, 5000)], 99: [point(slot, 4000)] });
    tierIncoming.set(20, both);
    tierIncoming.set(200, both);
    topIncoming.set(98, topSample(slot));
    topIncoming.set(99, topSample(slot, 1, 9));
    await tick(slot + 30000);
    assert.deepEqual(calls(), ['song98', 'song99', 'T20', 'T200']);
    topIncoming.set(99, topSample(slot));
    await tick(slot + 90000);
    assert.deepEqual(calls(), ['song99']);
    await tick(slot + 150000);
    assert.deepEqual(calls(), []);
});

test('when song metadata is absent, the scheduler reads the cached keyed tier without downloading it first', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topIncoming, tierIncoming, tierCached } = createSchedule(event, [20, 200]);
    tierIncoming.set(20, keyed({ 98: [point(slot, 5000)] }));
    await tick(slot + 30000);
    assert.deepEqual(calls(), []);
    tierCached.set(20, keyed({ 98: [point(slot - 30 * minute, 4800)] }));
    topIncoming.set(98, topSample(slot));
    await tick(slot + 90000);
    assert.deepEqual(calls(), ['song98', 'T20', 'T200']);
    await tick(slot + 150000);
    assert.deepEqual(calls(), []);
});

test('a pending grouped tier waits for a missing song to publish its topdata', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topIncoming, tierIncoming } = createSchedule({ ...event, songIds: [98, 99] }, [20]);
    const firstOnly = keyed({ 98: [point(slot, 5000)] });
    tierIncoming.set(20, firstOnly);
    topIncoming.set(98, topSample(slot));
    await tick(slot + 30000);
    assert.deepEqual(calls(), ['song98', 'song99', 'T20']);
    await tick(slot + 90000);
    assert.deepEqual(calls(), ['song99', 'T20']);
    await tick(slot + 150000);
    assert.deepEqual(calls(), ['song99']);
    topIncoming.set(99, topSample(slot));
    tierIncoming.set(20, keyed({ ...firstOnly.cutoffs, 99: [point(slot, 4000)] }));
    await tick(slot + 210000);
    assert.deepEqual(calls(), ['song99', 'T20']);
});

test('a foreground topdata snapshot can unlock scheduled tiers without a duplicate topdata download', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topCached } = createSchedule({ ...event, songIds: [98] }, [20]);
    topCached.set(98, topSample(slot));
    await tick(slot + 30000);
    assert.deepEqual(calls(), ['T20']);
});

test('a current cache entry for a later song opens the round without spending a probe', async () => {
    const slot = at('12:15:00');
    const { tick, calls, topCached } = createSchedule({ ...event, songIds: [98, 99, 100] }, [20]);
    topCached.set(99, topSample(slot));
    await tick(slot + 30000);
    assert.deepEqual(calls(), ['song98', 'song100', 'T20']);
});

test('ended song cache returns settled snapshots without upstream fetches and refreshes incomplete snapshots past the post-end window', async t => {
    const endAt = at('14:59:59');
    const preEnd = at('14:45:00');
    const settled = at('15:15:00');
    let now = endAt + 16 * 60 * minute;
    let calls = 0;
    let upstream = flat(point(preEnd, 5000));
    const { cache } = await cacheDirectory(t, async () => {
        calls++;
        return upstream;
    }, () => now);

    // Seed pre-end snapshot
    assert.deepEqual((await cache.refresh('tier')).data, flat(point(preEnd, 5000)));
    assert.equal(calls, 1);

    // Past 15h post-end with pre-end snapshot -> refreshes synchronously to fetch settled final point
    upstream = flat(point(preEnd, 5000), point(settled, 5500));
    const refreshed = await cache.get('tier', false, endAt);
    assert.equal(calls, 2);
    assert.deepEqual(refreshed, upstream);

    // Now that snapshot is settled (>= endAt), subsequent reads never hit upstream even after 24h
    now += 24 * 60 * minute;
    assert.deepEqual(await cache.get('tier', false, endAt), upstream);
    assert.equal(calls, 2);
});
