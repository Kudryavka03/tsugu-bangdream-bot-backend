require('ts-node/register');
require('tsconfig-paths/register');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Canvas } = require('skia-canvas');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

stub('@/types/_Main', { __esModule: true, default: {
    events: {}, songs: { 1: { musicTitle: ['测试歌曲'] }, 2: { musicTitle: ['另一首歌'] } }, meta: {},
} });
stub('@/WorkerPool', { piscina: null });
stub('@/api/getApi', {
    callAPIAndCacheResponse: async url => {
        const tier = Number(new URL(url).searchParams.get('tier'));
        return { cutoffs: [{ time: Date.now() - 60000, ep: 100001 - tier }] };
    },
});
stub('@/components/dataBlock/event', { drawEventDatablock: async () => new Canvas(1, 1) });
stub('@/components/title', { drawTitle: async () => new Canvas(1, 1) });
stub('@/image/output', { outputFinalBuffer: async () => Buffer.from('chart') });

const { drawCutoffSongAll } = require('@/view/cutoffSongAll');
const { drawCutoffSongsDetail } = require('@/view/cutoffSong');
const { Cutoff } = require('@/types/Cutoff');
const api = require('@/api/getApi');
const { songCutoffTiers } = require('@/api/songCutoffData');
const list = require('@/components/list');
const timeline = require('@/components/chart_Timeline');

function liveEvent(eventType = 'medley') {
    const now = Date.now();
    return {
        eventId: 317, eventType, isExist: true, getSongIds: () => [1, 2],
        initFull: async () => {}, eventName: ['测试活动'],
        startAt: [now - 2 * 86400000], endAt: [now + 86400000],
    };
}

function trackerCalls(fetch) {
    return fetch.mock.calls.map(({ arguments: [url] }) => new URL(url).searchParams.get('tier')).filter(Boolean).map(Number).sort((a, b) => a - b);
}

function topSnapshot(time = Date.now() - 60000, scores = Array.from({ length: 10 }, (_, i) => 100000 - i)) {
    return {
        points: scores.map((value, i) => ({ time, uid: i + 1, value })),
        users: scores.map((_, i) => ({ uid: i + 1, rank: 250 })),
    };
}

function mockTop(t, data = topSnapshot()) {
    return t.mock.method(require('@/api/trackerTopData'), 'getTrackerTopData', async () => data);
}

function comparisonRows(t) {
    const cells = new Map();
    const rows = t.mock.method(list, 'drawList', options => {
        const canvas = new Canvas(1, 1);
        cells.set(canvas, options);
        return canvas;
    });
    const merge = t.mock.method(list, 'drawListMerge', () => new Canvas(1, 1));
    return {
        rows,
        comparisons: () => merge.mock.calls
            .map(({ arguments: [canvases] }) => canvases.map(canvas => cells.get(canvas)))
            .filter(row => row[0]?.key === '占比T1')
            .map(row => row.map(({ key, text }) => [key, text])),
    };
}

function detailRows(t) {
    t.mock.method(require('@/components/list/song'), 'drawSongListInListWithMoreDetailKey', async () => new Canvas(1, 1));
    t.mock.method(require('@/components/chart/cutoffSongChart'), 'drawCutoffSongChart', async () => new Canvas(1, 1));
    return comparisonRows(t);
}

test('a live overview adds adjacent tier comparisons without extra tracker requests or predictions', async t => {
    const event = liveEvent();
    const top = mockTop(t);
    const predict = t.mock.method(Cutoff.prototype, 'predict', () => 0);
    const fetchForecast = t.mock.method(require('@/api/cutoffForecast'), 'fetchCutoffForecast', async () => undefined);
    const fetch = t.mock.method(api, 'callAPIAndCacheResponse');
    const { rows, comparisons } = comparisonRows(t);
    const chart = t.mock.method(timeline, 'drawTierChart', async () => new Canvas(1, 1));
    const [image] = await drawCutoffSongAll(event, 0, true);
    assert.ok(Buffer.isBuffer(image));
    assert.equal(predict.mock.callCount(), 0);
    assert.equal(fetchForecast.mock.callCount(), 0);
    assert.deepEqual(trackerCalls(fetch), songCutoffTiers.filter(tier => tier > 10 && tier <= 2000));
    assert.equal(top.mock.callCount(), 1);
    const tiers = rows.mock.calls.map(call => call.arguments[0]).filter(row => /^T\d+$/.test(row.key));
    assert.equal(tiers.length, 13);
    for (const row of tiers) {
        assert.match(row.text, /最新分数线 \d+\n更新时间 /);
        assert.doesNotMatch(row.text, /预测/);
        assert.doesNotMatch(row.text, /占比/);
    }
    const columns = comparisons();
    assert.equal(columns.length, 12);
    assert.deepEqual(columns.find(row => row.at(-1)[0] === '较T1分差'), [
        ['占比T1', '99.991%'], ['较T1分差', '9 Pt'],
    ]);
    assert.deepEqual(columns.find(row => row.at(-1)[0] === '较T200分差'), [
        ['占比T1', '99.701%'], ['占比T200', '99.900%'], ['较T200分差', '100 Pt'],
    ]);
    const t1000 = columns.find(row => row.at(-1)[0] === '较T500分差');
    assert.deepEqual(t1000[0], ['占比T1', '99.001%']);
    const { datasets } = chart.mock.calls[0].arguments[0].data;
    assert.deepEqual(datasets.map(series => series.label), ['占比T1']);
    assert.deepEqual(datasets[0].data[0], { x: 1, y: 100 });
});

test('the overview reuses a T20 discovery response and leaves an absent adjacent tier unavailable', async t => {
    const fetch = t.mock.method(api, 'callAPIAndCacheResponse', async url => {
        const tier = Number(new URL(url).searchParams.get('tier'));
        if (tier === 200) throw new Error('tracker unavailable');
        return { cutoffs: [{ time: Date.now() - 60000, ep: 100001 - tier }] };
    });
    const { comparisons } = comparisonRows(t);
    t.mock.method(timeline, 'drawTierChart', async () => new Canvas(1, 1));
    mockTop(t);
    const lookup = { tier: 20, data: { cutoffs: [{ time: Date.now() - 60000, ep: 99981 }] } };
    const [image] = await drawCutoffSongAll(liveEvent(), 0, false, undefined, lookup);
    assert.ok(Buffer.isBuffer(image));
    assert.deepEqual(trackerCalls(fetch), songCutoffTiers.filter(tier => tier > 20 && tier <= 2000));
    assert.deepEqual(comparisons().find(row => row.at(-1)[0] === '较T200分差'), [
        ['占比T1', '99.701%'], ['占比T200', 'N/A'], ['较T200分差', 'N/A'],
    ]);
});

test('a single tier loads the preceding tier once to compare and chart each song with its own points', async t => {
    const scores = { 200: [90000, 76000], 300: [80000, 75000] };
    const fetch = t.mock.method(api, 'callAPIAndCacheResponse', async url => {
        const tier = Number(new URL(url).searchParams.get('tier'));
        const time = Date.now() - 60000;
        const [first, second] = scores[tier];
        return { cutoffs: { 1: [{ time, ep: first }], 2: [{ time, ep: second }] } };
    });
    t.mock.method(require('@/components/list/song'), 'drawSongListInListWithMoreDetailKey', async () => new Canvas(1, 1));
    const { comparisons } = comparisonRows(t);
    const chart = t.mock.method(timeline, 'drawTimeLineChart', async () => new Canvas(1, 1));
    const top = mockTop(t);
    const event = liveEvent('challenge');
    const [image] = await drawCutoffSongsDetail(317, 300, 0, false, undefined, event);
    assert.ok(Buffer.isBuffer(image));
    assert.deepEqual(trackerCalls(fetch), [200, 300]);
    assert.deepEqual(comparisons(), [
        [['占比T1', '80.000%'], ['占比T200', '88.889%'], ['较T200分差', '10,000 Pt']],
        [['占比T1', '75.000%'], ['占比T200', '98.684%'], ['较T200分差', '1,000 Pt']],
    ]);
    const { datasets } = chart.mock.calls[0].arguments[0].data;
    assert.deepEqual(top.mock.calls.map(call => call.arguments[0].songId), [1, 2]);
    const references = datasets.filter(series => series.label.includes('T200 参考线'));
    assert.deepEqual(references.map(series => series.data.map(point => [point.x.getTime(), point.y])), [
        [[event.startAt[0], 90000], [event.endAt[0], 90000]],
        [[event.startAt[0], 76000], [event.endAt[0], 76000]],
    ]);
    assert.ok(references.every(series => series.borderDash.length > 0));
});

test('a single tier still displays the requested comparison and chart when T1 is unavailable', async t => {
    const fetch = t.mock.method(api, 'callAPIAndCacheResponse', async url => {
        const tier = Number(new URL(url).searchParams.get('tier'));
        return { cutoffs: [{ time: Date.now() - 60000, ep: tier === 200 ? 90000 : 80000 }] };
    });
    t.mock.method(require('@/components/list/song'), 'drawSongListInListWithMoreDetailKey', async () => new Canvas(1, 1));
    const { comparisons } = comparisonRows(t);
    const chart = t.mock.method(timeline, 'drawTimeLineChart', async () => new Canvas(1, 1));
    mockTop(t, null);
    const [image] = await drawCutoffSongsDetail(317, 300, 0, false, undefined, liveEvent());
    assert.ok(Buffer.isBuffer(image));
    assert.deepEqual(trackerCalls(fetch), [200, 300]);
    assert.deepEqual(comparisons(), [
        [['占比T1', 'N/A'], ['占比T200', '88.889%'], ['较T200分差', '10,000 Pt']],
    ]);
    const { datasets } = chart.mock.calls[0].arguments[0].data;
    assert.ok(datasets.some(series => series.label === 'T300'));
    assert.ok(datasets.every(series => !series.label.startsWith('T1 ')));
    assert.deepEqual(datasets.find(series => series.label.startsWith('T200 参考线')).data.map(point => point.y), [90000, 90000]);
});

test('coincident T1 and previous tiers share a reference line', async t => {
    const { drawCutoffSongChart } = require('@/components/chart/cutoffSongChart');
    const chart = t.mock.method(timeline, 'drawTimeLineChart', async () => new Canvas(1, 1));
    const event = liveEvent();
    const time = Date.now() - 60000;
    await drawCutoffSongChart([{
        song: { songId: 1, musicTitle: ['测试歌曲'] },
        t1List: [{ time, ep: 100000 }],
        tierList: [{ time, ep: 95000 }],
        previousScore: 100000,
    }], 300, event.startAt[0], event.endAt[0], 0, 200);
    const { datasets } = chart.mock.calls[0].arguments[0].data;
    const references = datasets.filter(series => series.label.includes('参考线'));
    assert.equal(references.length, 1);
    assert.match(references[0].label, /T1 \/ T200/);
    assert.deepEqual(references[0].data.map(point => point.y), [100000, 100000]);
});

test('T20 gets its T1 percentage and preceding T10 from one topdata response', async t => {
    const fetch = t.mock.method(api, 'callAPIAndCacheResponse');
    const top = mockTop(t);
    const { comparisons } = detailRows(t);
    const event = liveEvent();
    const missing = await drawCutoffSongsDetail(317, 300, 0, false, undefined, event, { cutoffs: [] });
    assert.deepEqual(missing, ['错误: 歌曲信息加载失败']);
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(top.mock.callCount(), 0);

    const lookup = { cutoffs: [{ time: Date.now() - 60000, ep: 99981 }] };
    const [image] = await drawCutoffSongsDetail(317, 20, 0, false, undefined, event, lookup);
    assert.ok(Buffer.isBuffer(image));
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal(top.mock.callCount(), 1);
    assert.deepEqual(comparisons(), [
        [['占比T1', '99.981%'], ['占比T10', '99.990%'], ['较T10分差', '10 Pt']],
    ]);
});

test('the target, topdata and its predecessor start together for a known song', { timeout: 3000 }, async t => {
    const requested = [];
    let releaseTarget;
    let allStarted;
    const target = new Promise(resolve => { releaseTarget = resolve; });
    const started = new Promise(resolve => { allStarted = resolve; });
    const record = key => {
        requested.push(key);
        if (requested.length === 3) allStarted();
    };
    t.mock.method(require('@/api/trackerTopData'), 'getTrackerTopData', async () => {
        record('topdata');
        return topSnapshot();
    });
    t.mock.method(api, 'callAPIAndCacheResponse', async url => {
        const tier = Number(new URL(url).searchParams.get('tier'));
        record(String(tier));
        if (tier === 1000) await target;
        return { cutoffs: { 1: [{ time: Date.now() - 60000, ep: 100001 - tier }] } };
    });
    detailRows(t);
    const result = drawCutoffSongsDetail(317, 1000, 0, false, 1, liveEvent('challenge'));
    await started;
    assert.deepEqual(requested.sort(), ['1000', '500', 'topdata']);
    releaseTarget();
    assert.ok(Buffer.isBuffer((await result)[0]));
});

test('topdata keeps the actual leader for ratios and requires a complete T10 snapshot', t => {
    const event = liveEvent();
    const now = Date.now();
    t.mock.method(require('@/types/Event'), 'getDefaultCutoffEventId', () => event.eventId);
    const { buildSongTopHistory } = require('@/api/songTopScoreData');
    const ready = topSnapshot(now - 60_000, [220000, 100008, 100007, 100006, 100005, 100004, 100003, 100002, 100001, 100000]);
    const raw = buildSongTopHistory(event, 0, ready, now);
    assert.equal(raw.rawT1Score, 220000);
    assert.equal(raw.t1.at(-1).ep, 100008);
    assert.equal(raw.cutoffs.at(-1).ep, 100000);
    const partial = topSnapshot(now, [230000, 120000]);
    const later = buildSongTopHistory(event, 0, { ...ready, points: [...ready.points, ...partial.points] }, now);
    assert.equal(later.rawT1Score, 230000);
    assert.equal(later.cutoffs.at(-1).time, now - 60_000);
});

function mockSongTopChart(t, snapshots) {
    const points = snapshots.flatMap(([time, scores]) => scores.map((value, i) => ({ time, uid: i + 1, value })));
    const users = Array.from({ length: 10 }, (_, i) => ({ uid: i + 1, name: `Player ${i + 1}` }));
    const fetchTop = t.mock.method(require('@/api/trackerTopData'), 'getTrackerTopData', async () => ({ points, users }));
    const fetchCutoff = t.mock.method(api, 'callAPIAndCacheResponse');
    t.mock.method(require('@/components/list/playerRanking'), 'drawPlayerRankingInList', async () => new Canvas(1, 1));
    const chart = t.mock.method(timeline, 'drawTimeLineChart', async () => new Canvas(20, 20));
    return { chart, fetchTop, fetchCutoff };
}

test('the T10 chart uses raw player scores and pads the latest complete T10 to corrected T1 range', async t => {
    const { drawSongTop10 } = require('@/view/songTop10');
    const event = liveEvent();
    const now = Date.now();
    const latest = now - 120000;
    const earlier = now - 180000;
    const incomplete = now - 60000;
    const { chart, fetchTop, fetchCutoff } = mockSongTopChart(t, [
        [latest, [220000, 100008, 100007, 100006, 100005, 100004, 100003, 100002, 100001, 100000]],
        [earlier, [210000, 100002, 99992, 99991, 99990, 99989, 99988, 99987, 99986, 99985]],
        [incomplete, Array(9).fill(120000)],
    ]);
    t.mock.method(require('@/types/Event'), 'getDefaultCutoffEventId', () => event.eventId);

    const [image] = await drawSongTop10(event, 0, false);
    assert.ok(Buffer.isBuffer(image));
    assert.equal(chart.mock.callCount(), 1);
    assert.equal(fetchTop.mock.callCount(), 1);
    assert.equal(fetchCutoff.mock.callCount(), 0);
    const [{ leftYAxis, data }] = chart.mock.calls[0].arguments;
    assert.deepEqual(leftYAxis, { min: 99999, max: 100009 });
    assert.equal(data.datasets.some(series => series.label === 'Player 1'), false);
    const t1 = data.datasets.find(series => series.label === 'Player 2');
    assert.deepEqual(t1.data.filter(point => point.x <= latest), [{ x: earlier, y: 100002 }, { x: latest, y: 100008 }]);
    assert.ok(data.datasets.find(series => series.label === 'Player 10').data.some(point => point.y === 100000));
    assert.ok(data.datasets.every(series => series.data.every(point => point.y > 0)));
});

test('the T10 chart leaves one point of padding above and below tied scores', async t => {
    const { drawSongTop10 } = require('@/view/songTop10');
    const event = liveEvent();
    const latest = Date.now() - 60000;
    const { chart } = mockSongTopChart(t, [[latest, Array(10).fill(100000)]]);
    t.mock.method(require('@/types/Event'), 'getDefaultCutoffEventId', () => undefined);

    const [image] = await drawSongTop10(event, 0, false);
    assert.ok(Buffer.isBuffer(image));
    assert.equal(chart.mock.callCount(), 1);
    const [{ leftYAxis, data }] = chart.mock.calls[0].arguments;
    assert.deepEqual(leftYAxis, { min: 99999, max: 100001 });
    assert.equal(data.datasets.length, 10);
    assert.ok(data.datasets.every(series => series.data.length === 1 && series.data[0].y === 100000));
});
