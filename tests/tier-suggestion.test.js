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
    eventType: 'versus', characters: [{ characterId: 1 }], attributes: [],
    startAt: [100, null, null, null, null], endAt: [200, null, null, null, null],
    musics: [[{ musicId: 801 }], null, null, null, null],
};
const activeEvent = {
    eventType: 'story', characters: [{ characterId: 1 }], attributes: [],
    startAt: [100, null, null, 100, null], endAt: [200, null, null, 200, null],
};
const defaultEvent = {
    eventType: 'story', characters: [{ characterId: 1 }], attributes: [],
    startAt: [150, null, null, 150, null], endAt: [250, null, null, 250, null],
};
const songs = [
    { id: 757, title: 'マツケンサンバII' },
    { id: 255, title: 'Daylight -デイライト-' },
    { id: 238, title: '花ハ踊レヤいろはにほ' },
];
function songEvent(ids, eventType = 'challenge') {
    const tracks = ids.map(musicId => ({ musicId }));
    return { ...event, eventType, startAt: [100, null, null, 100], endAt: [200, null, null, 200],
        musics: [tracks, null, null, tracks] };
}
stub('@/types/_Main', { __esModule: true, default: {
    events: {
        10: activeEvent, 100: activeEvent, 202: songEvent([317, 76, 231]), 287: songEvent([232, 86, 669], 'medley'),
        300: defaultEvent, 309: activeEvent,
        317: songEvent(songs.map(song => song.id)), 332: event, 333: { ...event, eventType: 'story' },
    },
    songs: Object.fromEntries(songs.map(({ id, title }) => [id, { musicTitle: [title] }])),
    meta: {},
    characters: { 1: { bandId: 1 } },
} });
stub('@/WorkerPool', { piscina: null });
const noData = async () => ['错误: 活动或档线不存在'];
const success = async () => [Buffer.from('result')];
const cutoffCalls = [];
stub('@/view/cutoffDetail', {
    drawCutoffDetail: async (eventId, tier, server) => {
        cutoffCalls.push({ fn: 'detail', eventId, tier, server });
        return eventId === 332 ? noData() : [Buffer.from(`result:${eventId}:${tier}`)];
    },
    drawCutoffDetailWithCompare: async (eventId, tier, server, _compress, compare) => {
        cutoffCalls.push({ fn: 'compare', eventId, tier, server, compare });
        return success();
    },
});
stub('@/view/cutoffEventTop', {
    drawCutoffEventTop: async (eventId, server, _compress, options) => {
        cutoffCalls.push({ fn: 'top', eventId, server, options });
        return success();
    },
});
const songCalls = [];
stub('@/view/cutoffSong', {
    drawCutoffSongsDetail: async (eventId, tier, server, _compress, songId) => {
        songCalls.push({ fn: 'detail', eventId, tier, server, songId });
        return success();
    },
});
stub('@/view/cutoffSongAll', {
    drawCutoffSongAll: async (event, server, _compress, songId) => {
        songCalls.push({ fn: 'all', eventId: event.eventId, server, songId });
        return event.eventId === 202 ? ['国服没有该活动的歌榜档线数据'] : success();
    },
});
stub('@/view/songTop10', {
    drawSongTop10: async (event, server, _compress, songId) => {
        songCalls.push({ fn: 'top10', eventId: event.eventId, server, songId });
        return success();
    },
});
stub('@/view/monthlyRankingCutoffDetail', { drawMonthlyRankingCutoffDetail: async () => ['错误: 日服 月榜或档线不存在'] });
stub('@/view/monthlyRankingCutoffAll', { drawMonthlyRankingCutoffAll: async () => ['错误: 日服 月榜暂无档线数据'] });
stub('@/view/monthlyRankingTop10', { drawMonthlyRankingTop10: async () => ['错误: 日服 月榜不存在或数据不足'] });

const { tierListOfServer } = require('@/config');
const { cutoffDetailRouter } = require('@/routers/cutoffDetail');
const { cutoffSongRouter } = require('@/routers/cutoffSong');
const { songTop10Router } = require('@/routers/songTop10');
const { monthlyRankingCutoffDetailRouter } = require('@/routers/monthlyRankingCutoffDetail');
const { monthlyRankingCutoffAllRouter } = require('@/routers/monthlyRankingCutoffAll');
const { monthlyRankingTop10Router } = require('@/routers/monthlyRankingTop10');
const { createBotErrorPageMiddleware } = require('@/routers/errorPageMiddleware');
const { createLegacyTsuguApp } = require('@/routers/legacyTsugu');
const { MONTHLY_TIER_LIST } = require('@/types/monthlyRankingPeriod');
const { Event } = require('@/types/Event');

async function setup(t, legacy = false) {
    const routes = {
        '/cutoffSong': cutoffSongRouter, '/songTop10': songTop10Router,
        '/monthlyRankingCutoffDetail': monthlyRankingCutoffDetailRouter,
        '/monthlyRankingCutoffAll': monthlyRankingCutoffAllRouter, '/monthlyRankingTop10': monthlyRankingTop10Router,
    };
    const app = legacy ? createLegacyTsuguApp({ '/cutoffDetail': cutoffDetailRouter }, routes) : express();
    if (!legacy) {
        app.use(express.json(), createBotErrorPageMiddleware({ renderErrorPage: async () => Buffer.from('error') }));
        app.use('/cutoffDetail', cutoffDetailRouter);
        for (const [path, router] of Object.entries(routes)) app.use(path, router);
    }
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    return async (path, body) => {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mainServer: 0, suggestTier: true, ...body }),
        });
        assert.equal(res.status, 200);
        if (legacy) assert.match(res.headers.get('content-type'), /^application\/json/);
        const items = legacy ? await res.json() : unpack(Buffer.from(await res.arrayBuffer()));
        assert.equal(items.length, 1);
        return items[0];
    };
}

test('activity tiers use the fallback server, except for comparisons, and include the T10 route', async t => {
    const post = await setup(t);
    const params = { mainServer: 2, eventId: 332, tier: 0 };
    const normal = await post('cutoffDetail', params);
    assert.equal(normal.type, 'text');
    assert.match(normal.text, /日服.*0 档线/);
    assert.deepEqual(normal.validTiers, [10, ...tierListOfServer.jp]);
    const compared = await post('cutoffDetail', { ...params, tier: 120, compare: '333' });
    assert.deepEqual(compared.validTiers, tierListOfServer.tw);
    const top = await post('cutoffDetail', { ...params, tier: 10 });
    assert.equal(top.data.toString(), 'result');
});

test('monthly and song suggestions use their respective detail tiers without fetching song data', async t => {
    const post = await setup(t);
    const monthly = await post('monthlyRankingCutoffDetail', { monthlyRankingId: '2026.09', tier: 400 });
    assert.deepEqual(monthly.validTiers, MONTHLY_TIER_LIST);
    const init = t.mock.method(Event.prototype, 'initFull', async () => {});
    const args = { eventId: 332, songId: 801, tier: 13000 };
    const song = await post('cutoffSong', args);
    assert.equal(song.type, 'text');
    assert.ok(song.validTiers.includes(1) && song.validTiers.includes(10) && song.validTiers.includes(20000));
    assert.equal(init.mock.callCount(), 0);
    for (const tier of [10, 'all', 20000]) {
        assert.equal((await post('cutoffSong', { ...args, tier })).data.toString(), 'result');
    }
});

test('legacy clients, other invalid inputs and missing data still get regular error pages', async t => {
    const post = await setup(t);
    for (const [path, params] of [
        ['cutoffDetail', { tier: 999, eventId: 332, suggestTier: undefined }],
        ['cutoffSong', { tier: 999, eventId: 332, suggestTier: 'true' }],
        ['monthlyRankingCutoffDetail', { tier: 999, monthlyRankingId: 19, suggestTier: false }],
        ['cutoffDetail', { tier: 999, eventId: 999 }],
        ['cutoffDetail', { tier: 100, eventId: 332 }],
        ['cutoffDetail', { tier: 999, eventId: 332, memorial: true }],
        ['cutoffSong', { tier: 999, eventId: 333 }],
        ['cutoffSong', { tier: 999, eventId: 332, songId: 123 }],
        ['monthlyRankingCutoffDetail', { tier: 999, monthlyRankingId: '2026.13' }],
        ['monthlyRankingCutoffDetail', { tier: 999, monthlyRankingId: 19, mainServer: 4 }],
        ['monthlyRankingCutoffDetail', { tier: 100, monthlyRankingId: 19 }],
    ]) {
        const reply = await post(path, params);
        assert.equal(reply.type, 'image', JSON.stringify(params));
        assert.equal(reply.data.toString(), 'error');
    }
});

test('a failed song 317 lookup can suggest event 317 even when the song really belongs to event 202', async t => {
    t.mock.method(Event.prototype, 'initFull', async () => {});
    const post = await setup(t);
    const query = { mainServer: 3, tier: 'all', songId: 317, suggestActions: true };
    assert.deepEqual(await post('cutoffSong', query), {
        type: 'text', text: '国服没有该活动的歌榜档线数据',
        rankingHint: { kind: 'song-event', eventId: 317, matchedEventId: 202 },
    });
    const unmatched = await post('cutoffSong', { ...query, songId: 332 });
    assert.equal(unmatched.text, '国服没有已开始的活动提供歌曲 332 的单曲歌榜');
    assert.equal(unmatched.rankingHint.kind, 'song-event');
    assert.equal(unmatched.rankingHint.eventId, 332);
    assert.equal(unmatched.rankingHint.matchedEventId, undefined);
    for (const suggestActions of [undefined, false, 'true']) {
        assert.equal((await post('cutoffSong', { ...query, suggestActions })).type, 'image');
    }
    const explicit = await post('cutoffSong', { ...query, eventId: 202 });
    assert.equal(explicit.type, 'image');
    assert.equal(explicit.rankingHint, undefined);
    assert.equal((await post('cutoffSong', { ...query, songId: 333 })).rankingHint, undefined);
    const success = await post('cutoffSong', { ...query, tier: 100 });
    assert.equal(success.data.toString(), 'result');
    assert.equal(success.rankingHint, undefined);
});

test('song options follow event track order on overview, detail, T10 and wrong-song replies', async t => {
    t.mock.method(Event.prototype, 'initFull', async () => {});
    const post = await setup(t);
    const event = { mainServer: 3, eventId: 317, suggestActions: true };
    const expected = { kind: 'song-choices', eventId: 317, songs };
    for (const [path, tier] of [['cutoffSong', 'all'], ['cutoffSong', 100], ['songTop10', 10]]) {
        const query = path === 'songTop10' ? event : { ...event, tier };
        const choices = await post(path, query);
        assert.equal(choices.type, 'text');
        assert.deepEqual(choices.rankingHint, expected);
        assert.ok(choices.text.includes(`输入示例：gb ${tier} 757 317 cn`));
        const wrong = await post(path, { ...query, songId: 999 });
        assert.equal(wrong.text, '错误: 活动中不存在歌曲 999');
        assert.deepEqual(wrong.rankingHint, expected);
        const selected = await post(path, { ...query, songId: 757 });
        assert.equal(selected.data.toString(), 'result');
        assert.equal(selected.rankingHint, undefined);
        const medley = await post(path, { ...query, eventId: 287, songId: 232 });
        assert.deepEqual(medley.rankingHint, { kind: 'medley', eventId: 287 });
        assert.match(medley.text, /只提供整组歌榜/);
    }
});

test('monthly data gaps are distinct from unsupported tiers and invalid input', async t => {
    const post = await setup(t);
    const query = { monthlyRankingId: 19, suggestActions: true };
    for (const [path, params] of [
        ['monthlyRankingCutoffAll', query], ['monthlyRankingCutoffDetail', { ...query, tier: 100 }],
        ['monthlyRankingTop10', query],
    ]) {
        const empty = await post(path, params);
        assert.equal(empty.type, 'text');
        assert.deepEqual(empty.rankingHint, { kind: 'monthly-empty' });
        assert.equal(empty.validTiers, undefined);
        assert.equal((await post(path, { ...params, suggestActions: undefined })).type, 'image');
        assert.equal((await post(path, { ...params, monthlyRankingId: '2026.13' })).type, 'image');
    }
    const invalid = await post('monthlyRankingCutoffDetail', { ...query, tier: 400 });
    assert.deepEqual(invalid.validTiers, MONTHLY_TIER_LIST);
    assert.equal(invalid.rankingHint, undefined);
});

test('legacy port preserves its original JSON text, examples and base64 charts regardless of suggestActions', async t => {
    t.mock.method(Event.prototype, 'initFull', async () => {});
    const post = await setup(t, true);
    const expected = [
        '第 317 期活动有多首歌曲，请选择一首查询。',
        ...songs.map(({ id, title }) => `${id} ${title}`),
        '输入示例：gb all 757 317 cn', '也可输入：ycxmusic all 757 317 cn',
    ].join('\n');
    for (const suggestActions of [undefined, true]) {
        const params = { mainServer: 3, suggestTier: undefined, suggestActions };
        assert.deepEqual(await post('cutoffSong', { ...params, tier: 'all', eventId: 317 }), { type: 'string', string: expected });
        assert.deepEqual(await post('cutoffSong', { ...params, tier: 'all', songId: 317 }),
            { type: 'string', string: '国服没有该活动的歌榜档线数据' });
        assert.deepEqual(await post('songTop10', { ...params, eventId: 317, songId: 757 }),
            { type: 'base64', string: Buffer.from('result').toString('base64') });
        assert.deepEqual(await post('monthlyRankingTop10', { ...params, mainServer: 0, monthlyRankingId: 19 }),
            { type: 'string', string: '错误: 日服 月榜不存在或数据不足' });
    }
});

test('cutoffDetail recovers swapped eventId and tier only when both are explicitly given and swapped renders an image', async t => {
    const post = await setup(t);
    const legacyPost = await setup(t, true);

    cutoffCalls.length = 0;
    const basic = await post('cutoffDetail', { mainServer: 3, tier: 309, eventId: 1000 });
    assert.equal(basic.type, 'image');
    assert.equal(basic.data.toString(), 'result:309:1000');
    assert.deepEqual(cutoffCalls.at(-1), { fn: 'detail', eventId: 309, tier: 1000, server: 3 });

    const noSuggest = await post('cutoffDetail', { mainServer: 3, tier: 309, eventId: 1000, suggestTier: undefined });
    assert.equal(noSuggest.type, 'image');
    assert.equal(noSuggest.data.toString(), 'result:309:1000');

    const legacySwapped = await legacyPost('cutoffDetail', { mainServer: 'cn', tier: 309, eventId: 1000, suggestTier: undefined });
    assert.deepEqual(legacySwapped, { type: 'base64', string: Buffer.from('result:309:1000').toString('base64') });

    const validTierMissingEvent = await post('cutoffDetail', { mainServer: 3, tier: 300, eventId: 1000 });
    assert.equal(validTierMissingEvent.type, 'image');
    assert.equal(validTierMissingEvent.data.toString(), 'result:300:1000');

    const existingEventInvalidTier = await post('cutoffDetail', { mainServer: 3, tier: 309, eventId: 100 });
    assert.equal(existingEventInvalidTier.type, 'image');
    assert.equal(existingEventInvalidTier.data.toString(), 'result:309:100');

    cutoffCalls.length = 0;
    const topSwapped = await post('cutoffDetail', { mainServer: 3, tier: 309, eventId: 10 });
    assert.equal(topSwapped.type, 'image');
    assert.equal(topSwapped.data.toString(), 'result');
    assert.equal(cutoffCalls.at(-1).fn, 'top');
    assert.equal(cutoffCalls.at(-1).eventId, 309);

    cutoffCalls.length = 0;
    const topMemorial = await post('cutoffDetail', { mainServer: 3, tier: 309, eventId: 10, memorial: true });
    assert.equal(topMemorial.type, 'image');
    assert.equal(topMemorial.data.toString(), 'result');
    assert.equal(cutoffCalls.at(-1).fn, 'top');
    assert.equal(cutoffCalls.at(-1).eventId, 309);
    assert.equal(cutoffCalls.at(-1).options.memorial, true);

    const tenAsEvent = await post('cutoffDetail', { mainServer: 3, tier: 10, eventId: 1000 });
    assert.equal(tenAsEvent.type, 'image');
    assert.equal(tenAsEvent.data.toString(), 'result:10:1000');

    cutoffCalls.length = 0;
    const compared = await post('cutoffDetail', { mainServer: 3, tier: 309, eventId: 1000, compare: '332' });
    assert.equal(compared.type, 'image');
    assert.equal(compared.data.toString(), 'result');
    assert.deepEqual(cutoffCalls.at(-1), { fn: 'compare', eventId: 309, tier: 1000, server: 3, compare: '332' });

    const swappedNoImage = await post('cutoffDetail', { mainServer: 0, tier: 332, eventId: 1000 });
    assert.equal(swappedNoImage.type, 'image');
    assert.equal(swappedNoImage.data.toString(), 'error');

    const swappedNoImageSuggest = await post('cutoffDetail', { mainServer: 0, tier: 332, eventId: 100 });
    assert.equal(swappedNoImageSuggest.type, 'text');
    assert.match(swappedNoImageSuggest.text, /332 档线/);

    cutoffCalls.length = 0;
    const omittedEvent = await post('cutoffDetail', { mainServer: 3, tier: 309 });
    assert.equal(omittedEvent.type, 'text');
    assert.match(omittedEvent.text, /309 档线/);
    assert.deepEqual(omittedEvent.validTiers, [10, ...tierListOfServer.cn]);
    assert.equal(cutoffCalls.length, 0);
});

test('cutoffSong and songTop10 recover valid swapped parameters while preserving song-event hints', async t => {
    t.mock.method(Event.prototype, 'initFull', async () => {});
    const post = await setup(t);
    const legacyPost = await setup(t, true);

    songCalls.length = 0;
    const swappedEventSong = await post('cutoffSong', { mainServer: 3, tier: 1000, songId: 317, eventId: 757 });
    assert.equal(swappedEventSong.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'detail', eventId: 317, tier: 1000, server: 3, songId: 757 });

    songCalls.length = 0;
    const swappedAll = await post('cutoffSong', { mainServer: 3, tier: 'all', songId: 317, eventId: 757 });
    assert.equal(swappedAll.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'all', eventId: 317, server: 3, songId: 757 });

    songCalls.length = 0;
    const swappedTop10 = await post('songTop10', { mainServer: 3, songId: 317, eventId: 757 });
    assert.equal(swappedTop10.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'top10', eventId: 317, server: 3, songId: 757 });

    songCalls.length = 0;
    const threeWayA = await post('cutoffSong', { mainServer: 3, tier: 317, songId: 757, eventId: 1000 });
    assert.equal(threeWayA.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'detail', eventId: 317, tier: 1000, server: 3, songId: 757 });

    songCalls.length = 0;
    const threeWayB = await post('cutoffSong', { mainServer: 3, tier: 757, songId: 317, eventId: 1000 });
    assert.equal(threeWayB.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'detail', eventId: 317, tier: 1000, server: 3, songId: 757 });

    songCalls.length = 0;
    const songThenTier = await post('cutoffSong', { mainServer: 3, tier: 757, songId: 1000 });
    assert.equal(songThenTier.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'detail', eventId: 317, tier: 1000, server: 3, songId: 757 });

    songCalls.length = 0;
    const medleyEventThenTier = await post('cutoffSong', { mainServer: 3, tier: 287, songId: 1000 });
    assert.equal(medleyEventThenTier.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'detail', eventId: 287, tier: 1000, server: 3, songId: undefined });

    songCalls.length = 0;
    const singleVersusEventThenTier = await post('cutoffSong', { mainServer: 0, tier: 332, songId: 1000 });
    assert.equal(singleVersusEventThenTier.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'detail', eventId: 332, tier: 1000, server: 0, songId: 801 });

    songCalls.length = 0;
    const top10SongInEventSlot = await post('songTop10', { mainServer: 3, eventId: 757 });
    assert.equal(top10SongInEventSlot.type, 'image');
    assert.deepEqual(songCalls.at(-1), { fn: 'top10', eventId: 317, server: 3, songId: 757 });

    songCalls.length = 0;
    const preserveHint = await post('cutoffSong', { mainServer: 3, tier: 100, songId: 332, suggestActions: true });
    assert.equal(preserveHint.type, 'text');
    assert.deepEqual(preserveHint.rankingHint, { kind: 'song-event', eventId: 332, matchedEventId: undefined });
    assert.equal(songCalls.length, 0);

    const swappedNoImage = await post('cutoffSong', { mainServer: 3, tier: 'all', songId: 202, eventId: 76 });
    assert.equal(swappedNoImage.type, 'image');
    assert.equal(swappedNoImage.data.toString(), 'error');

    const legacySwapped = await legacyPost('cutoffSong', { mainServer: 3, tier: 1000, songId: 317, eventId: 757 });
    assert.deepEqual(legacySwapped, { type: 'base64', string: Buffer.from('result').toString('base64') });
});
