require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const express = require('express');
const { unpack } = require('msgpackr');
const { Canvas } = require('skia-canvas');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

test('refresh uses the supplemental CN schedule for 查活动, ycx 1000 and gb 1000 without Bestdori CN data', { timeout: 30_000 }, async t => {
    const now = Date.now();
    const hour = 3_600_000;
    const cn = 3;
    const jp = 0;
    const eventId = 930;
    const sourceOnlyId = 931;
    const songId = 890;
    const sourceOnlySongId = 891;
    const cnStart = now - hour;
    const cnEnd = now + 48 * hour;
    const cnName = '国服新活动';
    const regional = (jp, cn) => [jp, null, null, cn, null];
    const bestdoriSummary = {
        eventType: 'versus',
        assetBundleName: 'event_930',
        eventName: regional('JP event', null),
        startAt: regional(String(now - 4800 * hour), null),
        endAt: regional(String(now - 4600 * hour), null),
        characters: [],
        attributes: [],
        rewardCards: [],
    };
    const bestdoriDetail = {
        ...bestdoriSummary,
        musics: regional([{ musicId: songId, musicRankingRewards: [] }], null),
        rankingRewards: regional([], null),
        pointRewards: regional([], null),
        publicStartAt: bestdoriSummary.startAt,
        publicEndAt: bestdoriSummary.endAt,
        members: [],
        limitBreaks: [],
        eventAttributeAndCharacterBonus: {},
        eventCharacterParameterBonus: {},
    };
    const supplement = {
        eventType: 'versus',
        assetBundleName: 'event_930',
        eventName: regional('JP mirror event', cnName),
        startAt: regional(String(now - 4700 * hour), String(cnStart)),
        endAt: regional(String(now - 4500 * hour), String(cnEnd)),
    };
    let sourceEvents = {};
    let sourceUnavailable = false;
    let sourceOnlyTrackerAvailable = false;
    const eventTrackerRequests = [];
    const songTrackerRequests = [];
    const songCharts = [];
    const detailRequests = [];
    const feedRequests = [];
    const trackerPoints = [{ time: now - 300_000, ep: 100_000 }, { time: now - 60_000, ep: 110_000 }];
    const canvas = () => new Canvas(16, 16);
    const png = await canvas().png;

    const { BestdoriapiPath, Bestdoriurl, StarFx_Url } = require('@/config');
    const masterPaths = new Set(Object.values(BestdoriapiPath).map(path => Bestdoriurl + path));
    const trackerCacheDir = await mkdtemp(join(tmpdir(), 'tsugu-event-source-'));
    t.after(() => rm(trackerCacheDir, { recursive: true, force: true }));
    const utils = require('@/api/utils');
    const resolveCachePath = utils.resolveCachePath;
    t.mock.method(utils, 'resolveCachePath', url => {
        const target = new URL(url);
        const trackedEvent = Number(target.searchParams.get('event'));
        if (!target.pathname.endsWith('/topdata') || ![eventId, sourceOnlyId].includes(trackedEvent)) {
            return resolveCachePath(url);
        }
        const fileName = `topdata-${trackedEvent}-${target.searchParams.get('song')}.json`;
        return { dir: trackerCacheDir, fileName, fullPath: join(trackerCacheDir, fileName) };
    });

    stub('@/WorkerPool', { piscina: null, updateWorkerSyncState() {} });
    stub('@/api/downloadFileCache', {
        checkCache: () => null,
        downloadFileCache: async url => {
            assert.ok(!url.includes('undefined'), url);
            if (url.includes('event_931/images_rip/banner.png')) throw new Error('Event banner is missing');
            return png;
        },
        downloadFileCacheWithoutError: async () => {},
    });
    stub('@/types/CutoffCacheSystem', { runSubscriptCache: async () => {}, hasSubscriptCache: () => false });
    stub('@/types/CutoffPoints', {
        readCutoffData: async ({ eventId, server, tier }) => {
            eventTrackerRequests.push({ eventId, server, tier });
            return { sourceName: 'Test', data: { cutoffs: trackerPoints, result: true } };
        },
        mergeCutoffPoints: (_cutoff, points) => points,
    });
    stub('@/api/getApi', {
        callAPIAndCacheResponse: async url => {
            if (url === StarFx_Url + '/api/events') {
                feedRequests.push(url);
                if (sourceUnavailable) throw new Error('StarFX is temporarily unavailable');
                return structuredClone(sourceEvents);
            }
            if (url === Bestdoriurl + BestdoriapiPath.events) return { [eventId]: structuredClone(bestdoriSummary) };
            if (url === Bestdoriurl + BestdoriapiPath.rates) return [];
            if (url === Bestdoriurl + BestdoriapiPath.songs) {
                return Object.fromEntries([songId, sourceOnlySongId].map(id => [id, {
                    tag: 'normal', bandId: 1, jacketImage: [String(id)], musicTitle: regional(`JP song ${id}`, null),
                    publishedAt: regional(bestdoriSummary.startAt[jp], null), closedAt: regional(null, null),
                    difficulty: {}, length: 100, notes: {}, bpm: {},
                }]));
            }
            if (masterPaths.has(url)) return {};
            const target = new URL(url);
            const detailId = Number(target.pathname.match(/^\/api\/events\/(\d+)\.json$/)?.[1]);
            if (detailId) {
                detailRequests.push(detailId);
                if (detailId === eventId) return structuredClone(bestdoriDetail);
                throw Object.assign(new Error('Bestdori detail is missing'), { response: { status: 404 } });
            }
            if (target.searchParams.get('type') === 'song') {
                const trackedEventId = Number(target.searchParams.get('event'));
                if (target.pathname.endsWith('/topdata')) {
                    const trackedSong = Number(target.searchParams.get('song'));
                    songTrackerRequests.push({
                        eventId: trackedEventId, server: Number(target.searchParams.get('server')), song: trackedSong,
                    });
                    return {
                        users: [{ uid: 10000 + trackedEventId, rank: 250 }],
                        points: trackerPoints.map(({ time, ep }) => ({ time, uid: 10000 + trackedEventId, value: ep })),
                    };
                }
                songTrackerRequests.push({
                    eventId: trackedEventId,
                    server: Number(target.searchParams.get('server')),
                    tier: Number(target.searchParams.get('tier')),
                });
                if (trackedEventId === sourceOnlyId) {
                    return sourceOnlyTrackerAvailable
                        ? { result: true, cutoffs: { [sourceOnlySongId]: trackerPoints } }
                        : { result: false };
                }
                return { result: true, cutoffs: trackerPoints };
            }
            assert.fail(`Unexpected upstream request ${url}`);
        },
    });
    stub('@/components/chart/cutoffChart', { drawCutoffChart: async () => canvas() });
    stub('@/components/chart/cutoffSongChart', {
        drawCutoffSongChart: async (entries, tier, startAt, endAt, server) => {
            songCharts.push({ songIds: entries.map(({ song }) => song.songId), tier, startAt, endAt, server });
            return canvas();
        },
    });
    stub('@/components/list/song', {
        drawSongListInListWithMoreDetail: async () => canvas(),
        drawSongListInListWithMoreDetailKey: async () => canvas(),
    });
    stub('@/image/output', { outputFinalBuffer: async () => png });

    let resolveBoot;
    const boot = new Promise(resolve => { resolveBoot = resolve; });
    let bootLoads = 0;
    t.mock.method(require('@/logger'), 'logger', (name, message) => {
        if (name === 'mainAPI' && message === 'mainAPI loaded' && ++bootLoads === 2) resolveBoot();
    });
    const scheduleInterval = setInterval;
    const interval = t.mock.method(global, 'setInterval', (...args) => scheduleInterval(...args).unref());
    const { default: mainAPI, loadMainAPINow } = require('@/types/_Main');
    interval.mock.restore();

    const { cutoffDetailRouter } = require('@/routers/cutoffDetail');
    const { cutoffSongRouter } = require('@/routers/cutoffSong');
    const { currentEventsRouter } = require('@/routers/currentEvents');
    const { searchEventRouter } = require('@/routers/searchEvent');
    const { Event } = require('@/types/Event');
    const app = express().use(express.json())
        .use('/searchEvent', searchEventRouter)
        .use('/currentEvents', currentEventsRouter)
        .use('/cutoffDetail', cutoffDetailRouter)
        .use('/cutoffSong', cutoffSongRouter);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.close(); server.closeAllConnections(); });
    await once(server, 'listening');
    const root = 'http://127.0.0.1:' + server.address().port;

    async function post(path, body) {
        const response = await fetch(root + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mainServer: cn, ...body }),
        });
        assert.equal(response.status, 200, path);
        return unpack(Buffer.from(await response.arrayBuffer()));
    }

    async function currentCnEvent() {
        const result = await (await fetch(root + '/currentEvents')).json();
        return result.data[cn].current;
    }

    function assertImage(reply) {
        assert.equal(reply.length, 1);
        assert.equal(reply[0].type, 'image', reply[0].text);
        assert.equal(reply[0].mime, 'image/png');
    }

    await boot;
    assert.equal(await currentCnEvent(), null);
    const existingRequestCount = feedRequests.length;
    sourceEvents = { [eventId]: supplement };
    assert.equal(await loadMainAPINow(), 'Local cache is up-to-date with upstream.');
    assert.equal(feedRequests.length, existingRequestCount + 1);
    assert.deepEqual(await currentCnEvent(), { eventId, startAt: cnStart, endAt: cnEnd });
    assert.equal(mainAPI.events[eventId].startAt[jp], bestdoriSummary.startAt[jp]);
    assert.equal(mainAPI.events[eventId].eventName[jp], bestdoriSummary.eventName[jp]);

    sourceUnavailable = true;
    await loadMainAPINow();
    assert.deepEqual(await currentCnEvent(), { eventId, startAt: cnStart, endAt: cnEnd });
    sourceUnavailable = false;

    const merged = new Event(eventId);
    await merged.initFull();
    assert.equal(merged.eventName[cn], cnName);
    assert.equal(merged.startAt[cn], cnStart);
    assert.equal(merged.endAt[cn], cnEnd);
    assert.deepEqual(merged.getSongIds(cn), []);
    assert.deepEqual(merged.getSongIds(jp), [songId]);

    assertImage(await post('/searchEvent', { displayedServerList: [cn], useEasyBG: true }));
    assertImage(await post('/searchEvent', { displayedServerList: [cn], text: 'now', useEasyBG: true }));
    assertImage(await post('/cutoffDetail', { tier: 1000, suggestTier: true }));
    assertImage(await post('/cutoffSong', { tier: 1000, suggestTier: true }));
    assert.deepEqual(eventTrackerRequests, [{ eventId, server: cn, tier: 1000 }]);
    assert.deepEqual(songTrackerRequests.sort((a, b) => (a.tier ?? 0) - (b.tier ?? 0)), [
        { eventId, server: cn, song: songId },
        { eventId, server: cn, tier: 500 },
        { eventId, server: cn, tier: 1000 },
    ]);

    sourceEvents = { [sourceOnlyId]: {
        ...supplement,
        assetBundleName: 'event_931',
        eventName: regional(null, '补充源独有活动'),
        startAt: regional(null, String(cnStart)),
        endAt: regional(null, String(cnEnd)),
    } };
    await loadMainAPINow();
    assert.deepEqual(await currentCnEvent(), { eventId: sourceOnlyId, startAt: cnStart, endAt: cnEnd });
    assertImage(await post('/searchEvent', { displayedServerList: [cn], useEasyBG: true }));
    assertImage(await post('/cutoffDetail', { tier: 1000, suggestTier: true }));
    assert.deepEqual(eventTrackerRequests.at(-1), { eventId: sourceOnlyId, server: cn, tier: 1000 });
    assert.equal(detailRequests.includes(sourceOnlyId), true);
    songTrackerRequests.length = 0;
    assert.deepEqual(await post('/cutoffSong', { tier: 1000, suggestTier: true }), [
        { type: 'text', text: `错误: 第 ${sourceOnlyId} 期活动没有歌曲数据` },
    ]);
    assert.deepEqual(songTrackerRequests, [
        { eventId: sourceOnlyId, server: cn, tier: 1000 },
        { eventId: sourceOnlyId, server: cn, tier: 1000 },
    ]); // CutoffManager -> HHWX fallback when { result: false }

    sourceOnlyTrackerAvailable = true;
    songTrackerRequests.length = 0;
    assertImage(await post('/cutoffSong', { tier: 1000, suggestTier: true }));
    assert.deepEqual(songTrackerRequests.sort((a, b) => (a.tier ?? 0) - (b.tier ?? 0)), [
        { eventId: sourceOnlyId, server: cn, song: sourceOnlySongId },
        { eventId: sourceOnlyId, server: cn, tier: 500 },
        { eventId: sourceOnlyId, server: cn, tier: 1000 },
    ]);
    assert.deepEqual(songCharts.at(-1), {
        songIds: [sourceOnlySongId], tier: 1000, startAt: cnStart, endAt: cnEnd, server: cn,
    });
});
