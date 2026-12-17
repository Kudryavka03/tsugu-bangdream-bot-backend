require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const jp331Start = Date.UTC(2026, 4, 21, 6, 0, 0);
const jp331End = Date.UTC(2026, 4, 29, 11, 59, 59);
const jp332Start = Date.UTC(2026, 4, 31, 6, 0, 0);
const jp332End = Date.UTC(2026, 5, 8, 11, 59, 59);
const jp333Start = Date.UTC(2026, 5, 10, 6, 0, 0);
const jp333End = Date.UTC(2026, 5, 19, 11, 59, 59);

const cn330Start = Date.UTC(2026, 10, 24, 5, 0, 0);
const cn330End = Date.UTC(2026, 11, 2, 14, 59, 59);
const cn331Start = Date.UTC(2026, 11, 4, 5, 0, 0);
const cn331End = Date.UTC(2026, 11, 12, 14, 59, 59);

function buildMockEvents() {
    return {
        329: {
            eventType: 'versus',
            eventName: ['JP 329', null, null, '国服 329', null],
            startAt: [String(Date.UTC(2026, 3, 29, 6)), null, null, String(Date.UTC(2026, 10, 13, 5)), null],
            endAt: [String(Date.UTC(2026, 4, 8, 11, 59, 59)), null, null, String(Date.UTC(2026, 10, 22, 14, 59, 59)), null],
            attributes: [{ attribute: 'cool', percent: 10 }],
            characters: [{ characterId: 1, percent: 20 }],
            musics: [[{ musicId: 790 }], null, null, [{ musicId: 790 }], null],
        },
        330: {
            eventType: 'story',
            eventName: ['JP 330', null, null, '国服 330', null],
            startAt: [String(Date.UTC(2026, 4, 10, 6)), null, null, String(cn330Start), null],
            endAt: [String(Date.UTC(2026, 4, 19, 11, 59, 59)), null, null, String(cn330End), null],
            attributes: [{ attribute: 'pure', percent: 10 }],
            characters: [{ characterId: 1, percent: 20 }],
        },
        331: {
            eventType: 'story',
            eventName: ['JP 331', null, null, '国服 331', null],
            startAt: [String(jp331Start), null, null, String(cn331Start), null],
            endAt: [String(jp331End), null, null, String(cn331End), null],
            attributes: [{ attribute: 'happy', percent: 10 }],
            characters: [{ characterId: 1, percent: 20 }],
        },
        332: {
            eventType: 'versus',
            eventName: ['これからも迎える朝は', null, null, null, null],
            startAt: [String(jp332Start), null, null, null, null],
            endAt: [String(jp332End), null, null, null, null],
            attributes: [{ attribute: 'cool', percent: 10 }],
            characters: [{ characterId: 1, percent: 20 }],
            musics: [[{ musicId: 801 }], null, null, null, null],
        },
        333: {
            eventType: 'live_try',
            eventName: ['JP 333', null, null, null, null],
            startAt: [String(jp333Start), null, null, null, null],
            endAt: [String(jp333End), null, null, null, null],
            attributes: [{ attribute: 'powerful', percent: 10 }],
            characters: [{ characterId: 1, percent: 20 }],
        },
        325: {
            eventType: 'story',
            eventName: ['JP Only Skipped', null, null, null, null],
            startAt: [String(Date.UTC(2026, 2, 1, 6)), null, null, null, null],
            endAt: [String(Date.UTC(2026, 2, 8, 11, 59, 59)), null, null, null, null],
            attributes: [{ attribute: 'pure', percent: 10 }],
            characters: [{ characterId: 1, percent: 20 }],
        },
        5001: {
            eventType: 'story',
            eventName: [null, null, '繁中限定活动', null, null],
            startAt: [null, null, String(Date.UTC(2026, 6, 1, 6)), null, null],
            endAt: [null, null, String(Date.UTC(2026, 6, 8, 11, 59, 59)), null, null],
            attributes: [{ attribute: 'pure', percent: 10 }],
            characters: [{ characterId: 1, percent: 20 }],
        },
    };
}

const main = {
    events: buildMockEvents(),
    characters: { 1: { bandId: 1 } },
    rates: [],
};

stub('@/types/_Main', { __esModule: true, default: main });
stub('@/WorkerPool', { piscina: null });

const {
    Event: GameEvent,
    getDefaultCutoffEvent,
    getDefaultCutoffEventId,
    getLatestSongRankingEventId,
    getPresentEvent,
    getRecentEventListByEventAndServer,
    getResolvedEventTimeWindow,
} = require('@/types/Event');
const {
    Cutoff,
    checkCutoffEventIfNeedFallbackToUpperServer,
} = require('@/types/Cutoff');
const { CutoffEventTop } = require('@/types/CutoffEventTop');
const { Server } = require('@/types/Server');
const config = require('@/config');
const { GetProbablyTimeDifference } = require('@/components/list/time');

const originalDateNow = Date.now;
const predictedActivationDefault = config.enablePredictedEventActivation;
afterEach(() => {
    Date.now = originalDateNow;
    main.events = buildMockEvents();
    config.enablePredictedEventActivation = predictedActivationDefault;
});

test('predicted dates remain available without activating events by default', () => {
    assert.equal(config.enablePredictedEventActivation, false);
    const estimatedStart = GetProbablyTimeDifference(332, new GameEvent(331), Server.cn);
    assert.ok(Number.isFinite(estimatedStart));
    Date.now = () => estimatedStart + HOUR;

    assert.equal(getResolvedEventTimeWindow(332, Server.cn), null);
    assert.equal(getDefaultCutoffEventId(Server.cn), 331);
    assert.equal(getLatestSongRankingEventId(Server.cn), 329);
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(332, Server.cn), Server.jp);
    assert.equal(new Cutoff(332, Server.cn, 1000).status, 'not_start');
    assert.equal(new CutoffEventTop(332, Server.cn).status, 'not_start');
});

test('checkCutoffEventIfNeedFallbackToUpperServer falls back before predicted start and stays on server after predicted start', () => {
    config.enablePredictedEventActivation = true;
    const window332 = getResolvedEventTimeWindow(332, Server.cn);
    assert.ok(window332 && window332.isPredicted);
    const pred332Start = window332.startAt;

    // Event 332 unscheduled on CN: falls back to JP before predicted start
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(332, Server.cn, undefined, pred332Start - 1), Server.jp);
    // At and after predicted start: stays on CN
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(332, Server.cn, undefined, pred332Start), Server.cn);
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(332, Server.cn, undefined, pred332Start + DAY), Server.cn);

    // Event 333 is still before its predicted start when 332 starts -> falls back to JP
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(333, Server.cn, undefined, pred332Start + DAY), Server.jp);

    // Official CN event 331 -> always stays CN
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(331, Server.cn, undefined, pred332Start - 1), Server.cn);

    // TW-exclusive 5001 -> falls back to TW
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(5001, Server.cn, undefined, pred332Start + DAY), Server.tw);

    // Skipped past event (< anchor) without CN startAt -> falls back to JP
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(325, Server.cn, undefined, pred332Start + DAY), Server.jp);

    // Unknown event ID -> returns original server without throwing
    assert.equal(checkCutoffEventIfNeedFallbackToUpperServer(999999, Server.cn, undefined, pred332Start + DAY), Server.cn);
});

test('getDefaultCutoffEvent transitions to predicted event at its predicted start time without breaking getPresentEvent', () => {
    config.enablePredictedEventActivation = true;
    const window332 = getResolvedEventTimeWindow(332, Server.cn);
    const window333 = getResolvedEventTimeWindow(333, Server.cn);
    assert.ok(window332 && window333);

    // During official 331 -> 331
    assert.equal(getDefaultCutoffEventId(Server.cn, cn331Start + HOUR), 331);
    // In gap after 331 ended and 1ms before predicted 332 start -> still 331 (no 24h early switch)
    assert.equal(getDefaultCutoffEventId(Server.cn, cn331End + HOUR), 331);
    assert.equal(getDefaultCutoffEventId(Server.cn, window332.startAt - 1), 331);

    // At & after predicted 332 start -> switches to 332
    assert.equal(getDefaultCutoffEventId(Server.cn, window332.startAt), 332);
    assert.equal(getDefaultCutoffEventId(Server.cn, window332.startAt + 2 * DAY), 332);
    assert.equal(getDefaultCutoffEvent(Server.cn, window332.startAt)?.eventId, 332);

    // After predicted 333 start -> switches to 333
    assert.equal(getDefaultCutoffEventId(Server.cn, window333.startAt), 333);

    // getPresentEvent remains strictly official (returns 331 during 332 predicted window)
    assert.equal(getPresentEvent(Server.cn, window332.startAt + DAY)?.eventId, 331);

    // When official 332 is scheduled in the future (e.g. delayed by 2 days), do not switch early or mispredict 333
    const delayed332Start = window332.startAt + 2 * DAY;
    const delayed332End = window332.endAt + 2 * DAY;
    main.events[332].startAt[Server.cn] = String(delayed332Start);
    main.events[332].endAt[Server.cn] = String(delayed332End);
    assert.equal(getDefaultCutoffEventId(Server.cn, window332.startAt + HOUR), 331);
    assert.equal(getDefaultCutoffEventId(Server.cn, delayed332Start), 332);
});

test('Cutoff and CutoffEventTop resolve predicted window and compute predictions for active unscheduled event', async () => {
    config.enablePredictedEventActivation = true;
    const window332 = getResolvedEventTimeWindow(332, Server.cn);
    assert.ok(window332);
    const now = window332.startAt + 30 * HOUR;
    Date.now = () => now;

    const cutoff = new Cutoff(332, Server.cn, 1000);
    assert.equal(cutoff.isExist, true);
    assert.equal(cutoff.startAt, window332.startAt);
    assert.equal(cutoff.endAt, window332.endAt);
    assert.equal(cutoff.status, 'in_progress');

    // Provide >= 7 points after startAt + 12h at :15/:45 marks so predict() & getPredictionHistory() succeed
    const points = [];
    for (let h = 14; h <= 26; h += 2) {
        const ts = window332.startAt + h * HOUR + 15 * 60 * 1000;
        points.push({ time: ts, ep: 100000 + (h - 14) * 25000 });
    }
    await cutoff.initFull({ cutoffs: points });
    const predicted = cutoff.predict();
    assert.ok(Number.isFinite(predicted) && predicted > points.at(-1).ep);
    const history = cutoff.getPredictionHistory();
    assert.ok(history.length > 0);

    const top = new CutoffEventTop(332, Server.cn);
    assert.equal(top.isExist, true);
    assert.equal(top.startAt, window332.startAt);
    assert.equal(top.endAt, window332.endAt);
    assert.equal(top.status, 'in_progress');
});

test('getRecentEventListByEventAndServer and getLatestSongRankingEventId handle predicted event 332', () => {
    config.enablePredictedEventActivation = true;
    const window332 = getResolvedEventTimeWindow(332, Server.cn);
    assert.ok(window332);

    const recentVersus = getRecentEventListByEventAndServer(new GameEvent(332), Server.cn, 5, true);
    assert.deepEqual(recentVersus.map(e => e.eventId), [329, 332]);

    assert.equal(getLatestSongRankingEventId(Server.cn, undefined, window332.startAt - 1), 329);
    assert.equal(getLatestSongRankingEventId(Server.cn, undefined, window332.startAt), 332);
    assert.equal(getLatestSongRankingEventId(Server.cn, 801, window332.startAt), 332);
});

test('cutoff and topRate routers resolve omitted eventId to predicted active event 332', async () => {
    config.enablePredictedEventActivation = true;
    const window332 = getResolvedEventTimeWindow(332, Server.cn);
    Date.now = () => window332.startAt + HOUR;

    const calls = [];
    stub('@/view/cutoffDetail', {
        drawCutoffDetail: async (eventId, tier, mainServer) => { calls.push(['detail', eventId, tier, mainServer]); return ['ok']; },
        drawCutoffDetailWithCompare: async () => ['ok'],
    });
    stub('@/view/cutoffAll', {
        drawCutoffAll: async (eventId, mainServer) => { calls.push(['all', eventId, mainServer]); return ['ok']; },
    });
    stub('@/view/cutoffListOfRecentEvent', {
        drawCutoffListOfRecentEvent: async (eventId, tier, mainServer) => { calls.push(['recent', eventId, tier, mainServer]); return ['ok']; },
    });
    stub('@/view/cutoffEventTop', {
        drawTopRateDetail: async (eventId) => { calls.push(['topRate', eventId]); return ['ok']; },
        drawTopRateSpeedRank: async (eventId) => { calls.push(['topSpeed', eventId]); return ['ok']; },
        drawTopRateScatter: async (eventId) => { calls.push(['scatter', eventId]); return ['ok']; },
        drawTopRateSleep: async () => ['ok'],
        drawTopRateChanged: async () => ['ok'],
        drawCutoffEventTop: async (eventId) => { calls.push(['top10', eventId]); return ['ok']; },
    });
    stub('@/view/eventTopMinuteSpeed', {
        drawEventTopMinuteSpeed: async (eventId) => { calls.push(['minuteSpeed', eventId]); return ['ok']; },
    });

    const { commandCutoffDetail } = require('@/routers/cutoffDetail');
    const { commandCutoffAll } = require('@/routers/cutoffAll');
    const { commandcCutoffListOfRecentEvent } = require('@/routers/cutoffListOfEvent');
    const { commandTopRateDetail } = require('@/routers/topRateDetail');

    await commandCutoffDetail(Server.cn, 1000, false);
    await commandCutoffDetail(Server.cn, 10, false);
    await commandCutoffAll(Server.cn, false);
    await commandcCutoffListOfRecentEvent(Server.cn, 1000, false);
    await commandTopRateDetail(Server.cn, undefined, 1, false);
    await commandTopRateDetail(Server.cn, undefined, undefined, false, undefined, 1);
    await commandTopRateDetail(Server.cn, undefined, 1, false, undefined, 4);
    await commandTopRateDetail(Server.cn, undefined, undefined, false, undefined, 5);

    assert.deepEqual(calls, [
        ['detail', 332, 1000, Server.cn],
        ['top10', 332],
        ['all', 332, Server.cn],
        ['recent', 332, 1000, Server.cn],
        ['topRate', 332],
        ['topSpeed', 332],
        ['scatter', 332],
        ['minuteSpeed', 332],
    ]);
});
