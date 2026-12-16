// Run beside the Tsugu backend with the prediction service online:
//   node predict/check-bot.cjs 1000
// Reads only the local observation archive. The model request, Cutoff object,
// dataset construction, Chart.js rendering and PNG encoding are real.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const axios = require('axios');
const root = path.resolve(__dirname, '..');
require('ts-node').register({ project: path.join(root, 'tsconfig.json'), transpileOnly: true });
require('tsconfig-paths').register({ baseUrl: root, paths: { '@/*': ['src/*'] } });

function stub(moduleName, exports) {
    const filename = require.resolve(moduleName);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

function observedPoints(event, tier) {
    for (const source of ['star', 'hhwx', 'best']) {
        const file = path.join(__dirname, 'data', 'raw', String(event.id), String(tier), source + '.json.gz');
        if (!fs.existsSync(file)) continue;
        const cutoffs = JSON.parse(gunzipSync(fs.readFileSync(file)).toString('utf8'))
            .filter(([time, ep, final]) => !final && ep > 0 && time >= event.start && time <= Date.now())
            .map(([time, ep]) => ({ time, ep }));
        if (cutoffs.length) return { sourceName: source, data: { result: true, cutoffs } };
    }
    throw Error('No live samples. Run python feed.py --forecast in predict first.');
}

async function main() {
    const server = 3;
    const tier = Number(process.argv[2] ?? 1000);
    const now = Date.now();
    const catalog = require('./events.json');
    const event = catalog.filter(e => e.start <= now && now < e.end).at(-1);
    assert.ok(event, 'No current CN event. An ended event must not request a prediction.');
    const upstream = observedPoints(event, tier);
    const eventId = event.id;
    const cn = value => [null, null, null, value, null];
    const previous = catalog.filter(e => e.end < now &&
        fs.existsSync(path.join(__dirname, 'data', 'raw', String(e.id), String(tier), 'star.json.gz'))).at(-1);
    const events = {}, characters = {};
    for (const e of [previous, event].filter(Boolean)) {
        events[e.id] = {
            eventName: cn(e.name), eventType: e.type, assetBundleName: e.asset,
            startAt: cn(e.start), endAt: cn(e.end),
            characters: e.members.map(characterId => ({ characterId })),
            attributes: [{ attribute: e.attr }],
        };
        e.members.forEach((id, i) => { characters[id] = { bandId: e.member_bands[i] }; });
    }
    stub('@/types/_Main', { __esModule: true, default: { events, characters } });
    stub('@/WorkerPool', { piscina: null });
    stub('@/api/cutoffDataSource', {
        getCutoffTrackerData: async key => {
            if (key.eventId === previous?.id) return observedPoints(previous, tier);
            assert.deepEqual([key.server, key.eventId, key.tier], [server, eventId, tier]);
            return upstream;
        },
    });
    // Observe the production client response without replacing or reissuing the request.
    const calls = [];
    const requested = [];
    axios.interceptors.request.use(request => {
        if (request.url.endsWith('/api/predict')) requested.push(request.params);
        return request;
    });
    axios.interceptors.response.use(response => {
        if (response.config.url.endsWith('/api/predict')) calls.push(response.data);
        return response;
    });

    require('@/config');
    const { Cutoff } = require('@/types/Cutoff');
    const timeline = require('@/components/chart_Timeline');
    const render = timeline.drawTimeLineChart;
    let datasets;
    timeline.drawTimeLineChart = (options, ...args) => {
        datasets = options.data.datasets;
        return render(options, ...args);
    };
    const { drawCutoffChart } = require('@/components/chart/cutoffChart');
    if (previous) {
        const ended = new Cutoff(previous.id, server, tier);
        await ended.initFull();
        assert.equal(ended.status, 'ended');
        assert.deepEqual(ended.getPredictChartData(), []);
        assert.equal(requested.length, 0, 'Finished events must not query a prediction.');
    }
    const cutoff = new Cutoff(eventId, server, tier);
    await cutoff.initFull();
    assert.equal(calls.length, 1, 'Expected a live /api/predict response. Check TSUGU_PREDICT_URL and the running service.');
    const payload = calls[0];
    assert.deepEqual([payload.result, payload.server, payload.id, payload.eventId, payload.tier],
                     [true, server, eventId, eventId, tier]);
    assert.equal(cutoff.predictEP2, payload.prediction);
    const last = upstream.data.cutoffs.at(-1);
    const anchor = { x: last.time, y: last.ep };
    const canvas = await drawCutoffChart([cutoff], false, server, false, true, true);
    const estimates = datasets.filter(ds => ds.label?.includes('预测终值变化'));
    assert.equal(estimates.length,1,'Missing history of closing-score estimates');
    assert.ok(payload.history?.length,'No historical estimates in forecast API');
    assert.deepEqual(estimates[0].data,payload.history.map(p=>({x:p.time,y:p.ep})));
    assert.ok(estimates[0].data.at(-1).x <= payload.asOf);
    assert.notEqual(estimates[0].borderColor,datasets[0].borderColor[0]);
    const future = datasets.filter(ds => ds.borderDash?.length);
    assert.equal(future.length, 1, 'Only one forecast line should be drawn.');
    const points = future[0].data;
    assert.ok(points.length > 1);
    assert.deepEqual(datasets[0].data.at(-1), anchor);
    assert.deepEqual(points[0], anchor);
    assert.deepEqual(points.at(-1), { x: event.end, y: payload.prediction });
    const fromHttp = new Map(payload.cutoffs.map(p => [p.time, p.ep]));
    for (let i = 1; i < points.length; ++i) {
        assert.ok(points[i].x > points[i-1].x && points[i].y >= anchor.y);
        assert.equal(points[i].y, fromHttp.get(points[i].x));
    }
    const relative = cutoff.getPredictChartData(true);
    assert.deepEqual(relative, points.map(({ x, y }) => ({ x: x - event.start, y })));
    // Simulate a newer tracker tail in memory; the saved chart uses only real data above.
    if (points.length > 2) {
        const newer = { time: points[1].x, ep: points[1].y };
        const copy = Object.assign(Object.create(Cutoff.prototype), cutoff, {
            latestCutoff: newer, cutoffs: [...cutoff.cutoffs, newer],
        });
        assert.deepEqual(copy.getPredictChartData(), points.slice(1));
    }
    const out = path.join(__dirname, 'outputs', 'tsugu-' + server + '-' + eventId + '-T' + tier + '.png');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    // CPU export avoids a GPU-driver crash at Node 24 shutdown on Windows.
    canvas.gpu = false;
    fs.writeFileSync(out, await canvas.toBuffer('png', { matte: 'white' }));
    console.log({ out, eventId, tier, last, futurePoints: points.length - 1, historyPoints: payload.history.length, prediction: payload.prediction });
}

main().catch(error => { console.error(error); process.exitCode = 1; });
