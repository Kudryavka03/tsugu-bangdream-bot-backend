require('ts-node/register');
require('tsconfig-paths/register');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Canvas } = require('skia-canvas');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

stub('@/types/_Main', { __esModule: true, default: { events: {} } });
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
const { Cutoff } = require('@/types/Cutoff');
const list = require('@/components/list');
const timeline = require('@/components/chart_Timeline');

test('a live song overview shows observed scores, updates and T1 ratios without calling predictors', async t => {
    const now = Date.now();
    const event = {
        eventId: 317, eventType: 'medley', isExist: true, getSongIds: () => [1, 2, 3],
        startAt: [now - 2 * 86400000], endAt: [now + 86400000],
    };
    const predict = t.mock.method(Cutoff.prototype, 'predict', () => 0);
    const fetchForecast = t.mock.method(require('@/api/cutoffForecast'), 'fetchCutoffForecast', async () => undefined);
    const rows = t.mock.method(list, 'drawList');
    const chart = t.mock.method(timeline, 'drawTierChart', async () => new Canvas(1, 1));
    const [image] = await drawCutoffSongAll(event, 0, true);
    assert.ok(Buffer.isBuffer(image));
    assert.equal(predict.mock.callCount(), 0);
    assert.equal(fetchForecast.mock.callCount(), 0);
    const tiers = rows.mock.calls.map(call => call.arguments[0]).filter(row => /^T\d+$/.test(row.key));
    assert.equal(tiers.length, 13);
    for (const row of tiers) {
        assert.match(row.text, /最新分数线 \d+\n更新时间 /);
        assert.doesNotMatch(row.text, /预测/);
    }
    assert.match(tiers.find(row => row.key === 'T1000').text, /占比T1 99\.001%/);
    const { datasets } = chart.mock.calls[0].arguments[0].data;
    assert.deepEqual(datasets.map(series => series.label), ['占比T1']);
    assert.deepEqual(datasets[0].data[0], { x: 1, y: 100 });
});
