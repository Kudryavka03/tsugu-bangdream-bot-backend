require('ts-node/register');
require('tsconfig-paths/register');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { unpack } = require('msgpackr');

function stub(name, exports) {
    const id = require.resolve(name);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

const event = {
    eventType: 'challenge', characters: [{ characterId: 1 }], attributes: [],
    startAt: [100, null, null, null, null], endAt: [200, null, null, null, null],
};
const activeEvent = {
    eventType: 'challenge', characters: [{ characterId: 1 }], attributes: [],
    startAt: [100, null, null, 100, null], endAt: [200, null, null, 200, null],
};
stub('@/types/_Main', { __esModule: true, default: {
    events: { 309: activeEvent, 317: event, 318: { ...event, endAt: [null, null, null, null, null] } },
    characters: { 1: { bandId: 1 } },
} });
stub('@/WorkerPool', { piscina: null });
// Simulate the same plain error for invalid requests and supported tiers with missing data.
const noData = async () => ['错误: 档线不存在'];
stub('@/view/cutoffListOfRecentEvent', {
    drawCutoffListOfRecentEvent: async (eventId, tier) =>
        eventId === 309 && tier === 1000 ? [Buffer.from('history:309:1000')] : noData(),
});
stub('@/view/monthlyRankingCutoffListOfRecentEvent', {
    drawMonthlyRankingCutoffListOfRecentEvent: async (id, tier) =>
        tier === 10 ? ['错误: 日服 月榜暂无历史档线数据'] : noData(),
});

const { tierListOfServer } = require('@/config');
const { MONTHLY_TIER_LIST } = require('@/types/monthlyRankingPeriod');
const { cutoffListOfRecentEventRouter } = require('@/routers/cutoffListOfEvent');
const { monthlyRankingCutoffListOfRecentRouter } = require('@/routers/monthlyRankingCutoffListOfRecent');
const { createBotErrorPageMiddleware } = require('@/routers/errorPageMiddleware');
const { createLegacyTsuguApp } = require('@/routers/legacyTsugu');

const activity = '/cutoffListOfRecentEvent';
const monthly = '/monthlyRankingCutoffListOfRecent';

async function setup(t, legacy = false) {
    const app = legacy
        ? createLegacyTsuguApp({ [activity]: cutoffListOfRecentEventRouter }, { [monthly]: monthlyRankingCutoffListOfRecentRouter })
        : express().use(express.json()).use(createBotErrorPageMiddleware({ renderErrorPage: async () => Buffer.from('error') }))
            .use(activity, cutoffListOfRecentEventRouter).use(monthly, monthlyRankingCutoffListOfRecentRouter);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    return async (path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mainServer: 0, suggestActions: true, suggestTier: true, ...body }),
        });
        assert.equal(res.status, 200);
        if (legacy) return res.json();
        const [item] = unpack(Buffer.from(await res.arrayBuffer()));
        return item;
    };
}

test('historical suggestions use fallback activity tiers without T10, and the monthly tier list including T10', async t => {
    const post = await setup(t);
    const reply = await post(activity, { mainServer: 2, eventId: 317, tier: 10 });
    assert.equal(reply.type, 'text');
    assert.match(reply.text, /日服/);
    assert.deepEqual(reply.validTiers, tierListOfServer.jp);
    assert.ok(!reply.validTiers.includes(10));
    const month = await post(monthly, { mainServer: 3, monthlyRankingId: '2026.09', tier: 400 });
    assert.equal(month.type, 'text');
    assert.deepEqual(month.validTiers, MONTHLY_TIER_LIST);
    assert.ok(month.validTiers.includes(10));
});

test('historical suggestions require both opt-ins and skip invalid dates, missing events and unrelated errors', async t => {
    const post = await setup(t);
    for (const [path, params] of [
        [activity, { eventId: 317, tier: 10, suggestActions: undefined }],
        [activity, { eventId: 317, tier: 10, suggestTier: false }],
        [activity, { eventId: 317, tier: 10, suggestActions: 'true' }],
        [activity, { eventId: 317, tier: 100 }],
        [activity, { eventId: 318, tier: 10 }],
        [activity, { eventId: 999, tier: 10 }],
        [monthly, { monthlyRankingId: 19, tier: 400, suggestActions: false }],
        [monthly, { monthlyRankingId: 19, tier: 10, suggestActions: false }],
        [monthly, { monthlyRankingId: '2026.13', tier: 400 }],
        [monthly, { monthlyRankingId: 19, tier: 400, mainServer: 4 }],
    ]) {
        assert.equal((await post(path, params)).type, 'image', JSON.stringify(params));
    }
});

test('a missing monthly history has a distinct hint and no tier suggestion', async t => {
    const post = await setup(t);
    const item = await post(monthly, { monthlyRankingId: 19, tier: 10 });
    assert.deepEqual(item, {
        type: 'text', text: '错误: 日服 月榜暂无历史档线数据', rankingHint: { kind: 'monthly-empty' },
    });
});

test('legacy history routes retain the original JSON even when both suggestion flags are present', async t => {
    const post = await setup(t, true);
    const original = [{ type: 'string', string: '错误: 档线不存在' }];
    assert.deepEqual(await post(activity, { mainServer: 'jp', tier: 10, eventId: 317 }), original);
    assert.deepEqual(await post(monthly, { tier: 400, monthlyRankingId: 19 }), original);
    assert.deepEqual(await post(monthly, { tier: 10, monthlyRankingId: 19 }),
        [{ type: 'string', string: '错误: 日服 月榜暂无历史档线数据' }]);
});

test('historical activity route recovers swapped eventId and tier except T10', async t => {
    const post = await setup(t);
    const swapped = await post(activity, { mainServer: 3, tier: 309, eventId: 1000 });
    assert.equal(swapped.type, 'image');
    assert.equal(swapped.data.toString(), 'history:309:1000');

    const topNotSwapped = await post(activity, { mainServer: 3, tier: 309, eventId: 10 });
    assert.equal(topNotSwapped.type, 'image');
    assert.equal(topNotSwapped.data.toString(), 'error');
});
