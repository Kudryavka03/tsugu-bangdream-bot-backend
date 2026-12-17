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

test('only T1 is polled until a new sample, then only lagging tiers retry', async () => {
    const previous = at('11:45:00');
    const slot = at('12:15:00');
    const responses = new Map([[1, flat(point(previous, 5000))], [200, flat(point(previous, 3000))]]);
    const upstream = new Map(responses);
    upstream.set(500, flat(point(slot, 2000)));
    upstream.set(20000, flat());
    const calls = [];
    const schedule = new SongCutoffSchedule(
        async (_server, _event, tier) => responses.get(tier),
        async (_server, _event, tier) => {
            calls.push(tier);
            const data = upstream.get(tier);
            const empty = !data?.cutoffs?.length;
            if (!empty) responses.set(tier, data);
            return { data: responses.get(tier), empty };
        },
        [1, 200, 500, 20000],
    );
    await schedule.tick([event], slot + 30_000);
    await schedule.tick([event], slot + 31_000);
    assert.deepEqual(calls.splice(0), [1]);
    upstream.set(1, flat(point(slot, 5000)));
    await schedule.tick([event], slot + 90_000);
    assert.deepEqual(calls.splice(0), [1, 200, 500, 20000]);
    upstream.set(200, flat(point(slot, 3000)));
    await schedule.tick([event], slot + 150_000);
    await schedule.tick([event], slot + 210_000);
    assert.deepEqual(calls.splice(0), [200]);
    const nextSlot = slot + 30 * minute;
    upstream.set(1, flat(point(nextSlot, 5000)));
    upstream.set(200, flat(point(nextSlot, 3000)));
    upstream.set(500, flat(point(nextSlot, 2000)));
    await schedule.tick([event], nextSlot + 30_000);
    assert.deepEqual(calls.splice(0), [1, 200, 500, 20000]);

    const closing = at('15:00:00');
    upstream.set(1, flat(point(closing, 4900)));
    upstream.set(200, flat(point(closing, 3000)));
    upstream.set(500, flat(point(closing, 2000)));
    await schedule.tick([event], closing + 30_000);
    assert.deepEqual(calls.splice(0), [1, 200, 500, 20000]);
    const final = at('15:15:00');
    upstream.set(1, flat(point(final, 4900)));
    upstream.set(200, flat(point(final, 3000)));
    upstream.set(500, flat(point(final, 2000)));
    await schedule.tick([event], final + 30_000);
    assert.deepEqual(calls.splice(0), [1, 200, 500, 20000]);
    upstream.set(1, flat(point(final, 4800)));
    await schedule.tick([event], final + 5 * minute + 30_000);
    assert.deepEqual(calls.splice(0), [1, 200, 500]);
    assert.equal(responses.get(1).cutoffs[0].ep, 4800);
    await schedule.tick([event], final + 6 * minute + 30_000);
    assert.deepEqual(calls, []);
});

test('partial keyed T1 releases the batch but retries until each known song is current', async () => {
    const last = at('11:45:00');
    const slot = at('12:15:00');
    const knownEvent = { ...event, songIds: [98, 99] };
    const firstSong = [point(slot, 5000)];
    const bothSongs = keyed({ 98: firstSong, 99: [point(slot, 4000)] });
    const responses = new Map([[1, keyed({ 98: [point(last, 5000)] })]]);
    const upstream = new Map([[1, keyed({ 98: firstSong })], [200, keyed({ 98: firstSong })], [500, bothSongs]]);
    const calls = [];
    const schedule = new SongCutoffSchedule(
        async (_server, _event, tier) => responses.get(tier),
        async (_server, _event, tier) => {
            calls.push(tier);
            const data = upstream.get(tier);
            responses.set(tier, data);
            return { data, empty: false };
        },
        [1, 200, 500],
    );
    await schedule.tick([knownEvent], slot + 30_000);
    assert.deepEqual(calls.splice(0), [1, 200, 500]);
    await schedule.tick([knownEvent], slot + 90_000);
    assert.deepEqual(calls.splice(0).sort((a, b) => a - b), [1, 200]);
    upstream.set(1, bothSongs);
    await schedule.tick([knownEvent], slot + 150_000);
    assert.deepEqual(calls.splice(0), [1]);
    await schedule.tick([knownEvent], slot + 210_000);
    assert.deepEqual(calls, []);
});
