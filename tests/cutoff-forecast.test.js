require('ts-node/register');
require('tsconfig-paths/register');

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const axios = require('axios').default;
const { Canvas } = require('skia-canvas');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const minute = 60000;
const now = Date.now();
const start = now - 40 * 60 * minute;
const end = now + 2 * 60 * minute;
const active = 332;
const cn = 3;
function event(startAt, endAt) {
    return {
        eventType: 'versus', eventName: ['JP', null, null, 'CN'],
        startAt: [String(startAt), null, null, String(startAt)],
        endAt: [String(endAt), null, null, String(endAt)],
        attributes: [], characters: [{ characterId: 1, percent: 10 }],
    };
}

const events = {
    330: event(start - 1, end), // overlapping old schedule
    331: event(start - 86400000, now - 10000),
    332: event(start, end),
    333: event(end + 1000, end + 86400000),
};
const main = { events, characters: { 1: { bandId: 1 } }, rates: [] };
stub('@/types/_Main', { __esModule: true, default: main });
stub('@/WorkerPool', { piscina: null });

const tracker = [{ time: now - 40 * minute, ep: 400 }, { time: now - 6 * minute, ep: 550 }];
const realtime = [];
stub('@/types/CutoffPoints', {
    readCutoffData: async () => ({ sourceName:'Test',data:{result:true,cutoffs:structuredClone(tracker)} }),
    mergeCutoffPoints: (_key, points) => [...points,...realtime],
});
let chart;
stub('@/components/chart_Timeline', {
    drawTimeLineChart: async ({data}) => { chart = data.datasets; return new Canvas(32, 32); },
});

const { parseForecast, forecastMaxAge } = require('@/api/cutoffForecast');
const { Cutoff } = require('@/types/Cutoff');
const { tierListOfServer } = require('@/config');
const { drawCutoffChart } = require('@/components/chart/cutoffChart');
const { formatCutoffPredictions } = require('@/view/cutoffDetail');
const originalBase = process.env.TSUGU_PREDICT_URL;

test('CN fallback borrows JP calendar length, then yields to a confirmed CN end', () => {
    const { getResolvedEventTimeWindow } = require('@/types/Event');
    const cnStart = Date.parse('2026-12-14T13:00:00+08:00');
    const cnEnd = Date.parse('2026-12-22T22:59:59+08:00');
    const item = { isExist:true, startAt:[Date.parse('2026-05-31T15:00:00+09:00'),null,null,cnStart],
        endAt:[Date.parse('2026-06-08T20:59:59+09:00'),null,null,null] };
    const base = { endAt: [null,null,null,Date.parse('2026-12-12T22:59:59+08:00')] };
    assert.equal(getResolvedEventTimeWindow(item, cn, base).endAt, cnEnd);
    item.endAt[cn] = cnEnd - 86400000;
    assert.equal(getResolvedEventTimeWindow(item, cn, base).endAt, cnEnd - 86400000);
});

afterEach(() => {
    if (originalBase == null) delete process.env.TSUGU_PREDICT_URL;
    else process.env.TSUGU_PREDICT_URL = originalBase;
    realtime.length = 0;
});

function response(tier=1000) {
    return {
        result:true,server:cn,id:active,eventId:active,tier,
        startAt:start,endAt:end,asOf:now-34*minute,observedUntil:now-35*minute,
        prediction:990,
        history:[
            { time:now-124*minute,ep:980,replay:true },
            { time:now-94*minute,ep:1035,replay:true },
            { time:now-64*minute,ep:970 },
            { time:now-34*minute,ep:990 },
        ],
        cutoffs:[
            { time:now-5*minute,ep:530 },
            { time:now+25*minute,ep:710 },
            { time:now+55*minute,ep:850 },
            { time:end,ep:990 },
        ],
    };
}

test('service uses CN server, event id and tier; model joins only the unobserved tail', async t => {
    const seen = [];
    const server = createServer((req,res) => {
        seen.push(req.url);
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify(response()));
    });
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    t.after(() => { server.close(); server.closeAllConnections?.(); });
    process.env.TSUGU_PREDICT_URL = 'http://127.0.0.1:' + server.address().port + '/';
    const c = new Cutoff(active,cn,1000);
    await c.initFull();
    assert.deepEqual(seen,['/api/predict?server=3&id=332&tier=1000']);
    assert.equal(c.predictEP,0); // old regression needs more samples
    assert.equal(c.predictEP2,990);
    assert.match(formatCutoffPredictions(c),/模型预测: 990/);
    assert.deepEqual(c.cutoffs,tracker);
    const data = c.getPredictChartData();
    assert.deepEqual(data,[{x:now-6*minute,y:550},{x:now+25*minute,y:710},{x:now+55*minute,y:850},{x:end,y:990}]);
    assert.deepEqual(c.getPredictChartData(true),data.map(({x,y}) => ({x:x-start,y})));
    c.predictEP = 1234;
    const drawLegend = t.mock.method(require('@/components/list'),'drawList');
    await drawCutoffChart([c],true,cn,true);
    assert.deepEqual(drawLegend.mock.calls.map(call=>call.arguments[0].content[1]),[
        '[332] CN T1000（虚线为模型预测）', '预测终值变化（本次上调 20 PT）',
    ]);
    const dashed = chart.filter(ds => ds.borderDash);
    assert.equal(dashed.length,1);
    assert.match(dashed[0].label,/模型预测/);
    assert.deepEqual(dashed[0].data[0],chart[0].data.at(-1));
    assert.deepEqual(dashed[0].data.at(-1),{x:end-start,y:990});
    const reference = () => chart.find(ds=>ds.label.endsWith('预测终值参考线'));
    assert.deepEqual(reference().data,[{x:0,y:990},{x:end-start,y:990}]);
    assert.equal(reference().pointRadius,0);
    const trend = chart.find(ds=>ds.label.includes('预测终值变化'));
    assert.equal(trend.label,'预测终值变化');
    assert.deepEqual(trend.data,response().history.map(p=>({x:p.time-start,y:p.ep})));
    assert.equal(trend.data.at(-1).x,response().asOf-start);
    assert.notEqual(trend.borderColor,chart[0].borderColor[0]);
    await drawCutoffChart([c],false,cn);
    assert.deepEqual(reference().data,[{x:start,y:990},{x:end,y:990}]);
    assert.deepEqual(chart.find(ds=>ds.label.includes('预测终值变化')).data,
        response().history.map(p=>({x:p.time,y:p.ep})));
    await drawCutoffChart([c],false,cn,false,false);
    assert.equal(reference(),undefined);
    assert.ok(!chart.some(ds=>ds.label.includes('预测终值变化')));
    assert.equal(chart.filter(ds=>ds.borderDash).length,1);

    // An upstream update covers a previous forecast point and overtakes a subsequent one.
    realtime.push({time:now+25*minute,ep:880});
    c.applyCachedPoints();
    assert.deepEqual(c.getPredictChartData(),[{x:now+25*minute,y:880},{x:end,y:990}]);
    realtime.push({time:now+40*minute,ep:1000});
    c.applyCachedPoints();
    assert.equal(c.predictEP2,0);
    assert.deepEqual(c.getPredictChartData(),[]);
    assert.equal(c.getForecastHistory().length,4);
    await drawCutoffChart([c],false,cn);
    assert.equal(chart.filter(ds=>ds.label.includes('预测终值变化')).length,1);
    assert.equal(reference(),undefined);
    assert.ok(!chart.some(ds=>ds.borderDash));

    // An overtaken forecast still has history, but must not hide a usable regression.
    c.predictEP = 1100;
    await drawCutoffChart([c],false,cn);
    assert.deepEqual(chart.filter(ds=>ds.borderDash).map(ds=>ds.data),[
        [{x:c.latestCutoff.time,y:1000},{x:end,y:1100}],
    ]);
    assert.equal(reference(),undefined);
    assert.equal(formatCutoffPredictions(c),'当前预测线: 1100\n');
});

test('the final PT guide spans the longest comparison without extending the projection', async t => {
    t.mock.method(axios,'get',async () => ({data:response()}));
    const current = new Cutoff(active,cn,1000);
    const past = new Cutoff(331,cn,1000);
    await Promise.all([current.initFull(),past.initFull()]);
    await drawCutoffChart([current,past],true,cn,true);
    const guides = chart.filter(ds=>ds.label.endsWith('预测终值参考线'));
    assert.equal(guides.length,1);
    assert.deepEqual(guides[0].data,[{x:0,y:990},{x:past.endAt-past.startAt,y:990}]);
    assert.deepEqual(chart.find(ds=>ds.label.endsWith('模型预测')).data.at(-1),{x:end-start,y:990});
});

test('ycx keeps live scores and speed on day one, then unlocks both forecasts on the same cutoff', async t => {
    const first = start+24*60*minute;
    let clock = first-1;
    t.mock.method(Date,'now',()=>clock);
    const points = Array.from({length:24},(_,i)=>({time:start+(i+1)*60*minute-minute,ep:10*(i+1)}));
    t.mock.method(require('@/types/CutoffPoints'),'readCutoffData',async ()=>({sourceName:'Test',data:{result:true,cutoffs:points}}));
    const data = {...response(500),asOf:first,observedUntil:points.at(-1).time,
        history:[{time:first-1,ep:850,replay:true},{time:first,ep:990}]};
    const get = t.mock.method(axios,'get',async ()=>({data}));
    const c = new Cutoff(active,cn,500);
    const predict = t.mock.method(c,'predict');
    await c.initFull();
    assert.equal(c.status,'in_progress');
    assert.deepEqual(c.latestCutoff,points.at(-1));
    assert.equal(c.getAnyCutoffSpeedByTime(),10);
    assert.equal(predict.mock.calls.length,0);
    assert.equal(get.mock.calls.length,0);
    assert.equal(c.predictEP,0);
    assert.equal(c.predictEP2,0);
    assert.deepEqual(c.getPredictionHistory(),[]);
    assert.deepEqual(c.getForecastHistory(),[]);
    assert.equal(formatCutoffPredictions(c),'');
    await drawCutoffChart([c],false,cn,false,true,true);
    assert.deepEqual(chart[0].data.at(-1),{x:points.at(-1).time,y:240});
    assert.ok(chart.some(ds=>ds.label.includes('每小时增速')));
    assert.ok(!chart.some(ds=>ds.borderDash || ds.label.includes('预测')));

    clock=first;
    await c.initFull();
    assert.equal(get.mock.calls.length,1);
    assert.equal(predict.mock.calls.length,1);
    assert.ok(c.predictEP>0);
    assert.equal(c.predictEP2,990);
    assert.deepEqual(c.getForecastHistory(),[{time:first,ep:990,replay:false}]);
    assert.match(formatCutoffPredictions(c),/模型预测: 990/);
    await drawCutoffChart([c],false,cn);
    assert.equal(chart.filter(ds=>ds.borderDash).length,1);
    assert.equal(chart.find(ds=>ds.label==='预测终值变化').data[0].x,first);
    const key = {server:cn,eventId:active,tier:500,startAt:start,endAt:end,estimated:false};
    assert.equal(parseForecast(key,{...data,asOf:first-1},clock),undefined);
});

test('legacy forecast history keeps day-one samples as inputs only', async t => {
    const c = new Cutoff(active,cn,5000);
    const cutoffs = Array.from({length:30},(_,i)=>({time:start+(i+1)*60*minute,ep:10*(i+1)}));
    await c.initFull({cutoffs});
    t.mock.method(c,'checkCanBeReduce',()=>true);
    const history = c.getPredictionHistory();
    assert.equal(history[0].time,start+24*60*minute);
    assert.equal(history.at(-1).time,cutoffs.at(-1).time);
});

test('forecast legends keep parentheses and omit thousands separators in PT changes', async t => {
    const data = response(500);
    data.prediction = data.cutoffs.at(-1).ep = data.history.at(-1).ep = 8737;
    t.mock.method(axios,'get',async () => ({data}));
    const c = new Cutoff(active,cn,500);
    await c.initFull();
    const drawLegend = t.mock.method(require('@/components/list'),'drawList');
    await drawCutoffChart([c],false,cn);
    assert.deepEqual(drawLegend.mock.calls.map(call=>call.arguments[0].content[1]),[
        'T500（虚线为模型预测）', '预测终值变化（本次上调 7767 PT）',
    ]);
});

test('discard invalid or future history without losing a usable projection; legacy fallback stops at last issue', async t => {
    const key = {server:cn,eventId:active,tier:1000,startAt:start,endAt:end,estimated:false};
    const data = response();
    const [first,second] = data.history;
    const malformed = [null,{time:start-1,ep:5},first,first,{time:first.time+1,ep:0},
        second,{time:second.time+1,ep:900,replay:'yes'},{time:data.asOf+1,ep:1000}];
    assert.deepEqual(parseForecast(key,{...data,history:malformed},now).history,[first,second]);
    delete data.history;
    assert.deepEqual(parseForecast(key,data,now).history,[]);
    t.mock.method(axios,'get',async () => ({data}));
    const c = new Cutoff(active,cn,1000);
    await c.initFull();
    t.mock.method(c,'getPredictionHistory',()=>[first,second]);
    await drawCutoffChart([c],false,cn);
    const oldHistory=chart.find(ds=>ds.label.includes('预测终值变化'));
    assert.match(oldHistory.label,/预测线1/);
    assert.equal(oldHistory.data.at(-1).x,second.time);
    assert.equal(chart.filter(ds=>ds.borderDash).length,1);
});

test('every configured tier of the current CN event can use the service', async t => {
    const get = t.mock.method(axios,'get',async (_url,{params}) => ({data:response(params.tier)}));
    const tiers = tierListOfServer.cn;
    await Promise.all(tiers.map(async tier => {
        const c = new Cutoff(active,cn,tier);
        await c.initFull();
        assert.equal(c.predictEP2,990);
        assert.equal(c.getPredictChartData().at(-1).y,990);
        assert.equal(c.getForecastHistory().at(-1).ep,990);
    }));
    for (const [id,server,tier,requested=server] of [
        [330,cn,500],[331,cn,500],[333,cn,500],[active,0,500],
        [active,cn,10],[active,cn,999],[active,cn,500,0],
    ]) {
        const c = new Cutoff(id,server,tier);
        await c.initFull(undefined,requested);
        assert.equal(c.predictEP2,0);
        assert.deepEqual(c.getPredictChartData(),[]);
        assert.deepEqual(c.getForecastHistory(),[]);
    }
    const manual = new Cutoff(active,cn,500,{eventType:'monthly',startAt:start,endAt:end});
    await manual.initFull({cutoffs:tracker});
    assert.deepEqual(get.mock.calls.map(c=>c.arguments[1].params.tier),tiers);
    const ended = new Cutoff(331,cn,1000);
    await ended.initFull();
    await drawCutoffChart([ended],true,cn,true);
    assert.equal(chart.filter(ds=>ds.borderDash).length,0);
    assert.equal(chart.length,1);
});

test('ycxall chooses one prediction per tier, falling back independently for unavailable or stale tiers', async t => {
    const points = Array.from({length:36},(_,i)=>({time:start+(i+1)*60*minute,ep:10*(i+1)}));
    t.mock.method(require('@/types/CutoffPoints'),'readCutoffData',async ()=>({sourceName:'Test',data:{result:true,cutoffs:points}}));
    t.mock.method(axios,'get',async (_url,{params:{tier}}) => {
        if (tier===40000) return {data:{result:false}};
        if (tier===50000) throw new Error('no observations');
        if (tier===5000) return {data:{...response(tier),asOf:now-forecastMaxAge-1,observedUntil:now-forecastMaxAge-2}};
        return {data:response(tier)};
    });
    const cutoffs = [30,5000,40000,50000].map(tier=>new Cutoff(active,cn,tier));
    await Promise.all(cutoffs.map(c=>c.initFull()));
    const [model,...fallback] = cutoffs;
    assert.ok(model.predictEP>0);
    assert.equal(formatCutoffPredictions(model),'模型预测: 990\n');
    const drawLegend = t.mock.method(require('@/components/list'),'drawList');
    await drawCutoffChart(cutoffs,false,cn,false,'current');
    assert.deepEqual(drawLegend.mock.calls.map(call=>call.arguments[0].content[1]),[
        'T30（虚线为模型预测）',...fallback.map(c=>`T${c.tier}（虚线为回归预测）`),
    ]);
    assert.equal(chart.filter(ds=>ds.borderDash).length,cutoffs.length);
    assert.deepEqual(chart.find(ds=>ds.label==='T30 模型预测').data,model.getPredictChartData());
    for (const c of fallback) {
        assert.equal(c.predictEP2,0);
        assert.ok(c.predictEP>0);
        assert.equal(formatCutoffPredictions(c),`当前预测线: ${c.predictEP}\n`);
        assert.deepEqual(chart.find(ds=>ds.label===`T${c.tier} 预测线`).data,[
            {x:c.latestCutoff.time,y:c.latestCutoff.ep},{x:end,y:c.predictEP},
        ]);
    }
    assert.ok(!chart.some(ds=>ds.label.includes('预测终值')));
});

test('unavailable model leaves real data and original prediction intact; cached model expires', async t => {
    const get = t.mock.method(axios,'get',async () => ({data:response()}));
    const c = new Cutoff(active,cn,1000);
    await c.initFull();
    assert.equal(c.predictEP2,990);
    const clock = t.mock.method(Date,'now',()=>now+60*minute);
    assert.equal(c.predictEP2,0);
    assert.deepEqual(c.getForecastHistory(),[]);
    clock.mock.restore();
    get.mock.mockImplementation(async () => { throw new Error('timeout'); });
    await c.initFull();
    assert.equal(c.predictEP2,0);
    assert.deepEqual(c.getForecastHistory(),[]);
    assert.deepEqual(c.cutoffs,tracker);
    c.predictEP = 800;
    await drawCutoffChart([c],false,cn);
    assert.equal(chart.filter(ds=>ds.borderDash).length,1);
    assert.equal(chart.find(ds=>ds.borderDash).data.at(-1).y,800);
    assert.doesNotMatch(formatCutoffPredictions(c),/模型预测/);
});

test('reject stale, mismatched or malformed forecast payloads and allow only estimated schedule corrections', () => {
    const key = {server:cn,eventId:active,tier:1000,startAt:start,endAt:end,estimated:false};
    const data = response();
    for (const wrong of [
        {id:331},{eventId:331},{server:0},{tier:500},{result:false},{asOf:now-forecastMaxAge-1,observedUntil:now-forecastMaxAge-2},
        {asOf:now+1},{prediction:918},{endAt:end-1},{startAt:start-1},{cutoffs:[]},
        {cutoffs:[{},...data.cutoffs]},{cutoffs:[...data.cutoffs].reverse()},
        {cutoffs:[{time:now,ep:1001},{time:end,ep:990}]},
    ]) {
        assert.equal(parseForecast(key,{...data,...wrong},now),undefined);
    }
    assert.equal(parseForecast(key,data,end),undefined);
    assert.equal(parseForecast({...key,estimated:true,startAt:start-1},data,now).prediction,990);
});
