require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const { unpack } = require('msgpackr');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

const queries = [];
class Event {
    constructor(eventId) {
        this.eventId = eventId;
        this.isExist = eventId !== 999;
        this.startAt = eventId === 15 ? [1] : eventId === 16 ? [] : [1, null, null, 3];
        this.endAt = this.startAt.map(value => value && value + 1);
        if (eventId !== 330) this.rewardCards = [7, 8];
    }
    async initFull() {
        assert.equal(this.eventId, 330);
        this.rewardCards = [7, 8];
    }
}
stub('@/types/_Main', { __esModule: true, default: {} });
stub('@/types/Event', { Event, getCurrentEvent: () => new Event(330) });
stub('@/view/eventDetail', {
    async getEventGachaAndCardList(event, server) {
        queries.push([event.eventId, server, event.startAt[server], event.endAt[server]]);
        return { gachaCardList: [{ cardId: 6 }, { cardId: 7 }] };
    },
});
stub('@/view/cardList', {
    async drawCardList(input, servers, easy, compress, training) {
        return [JSON.stringify([input.cardId, servers, easy, compress, training])];
    },
});
stub('@/view/cardDetail', { drawCardDetail: async id => [`card ${id}`] });
require('@/config');
const { commandCard, searchCardRouter } = require('@/routers/searchCard');

test('event card lookup validates IDs, preserves the selected schedule and combines pickup and reward cards', async t => {
    const app = express().use(express.json()).use('/searchCard', searchCardRouter);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const post = eventId => fetch(`http://127.0.0.1:${server.address().port}/searchCard/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, mainServer: 3, displayedServerList: [3, 0], useEasyBG: true, compress: false }),
    });
    const query = async eventId => {
        const response = await post(eventId);
        assert.equal(response.status, 200);
        return unpack(Buffer.from(await response.arrayBuffer())).map(item => item.text);
    };
    for (const id of [undefined, 0, -1, 1.5, [15], '15a']) {
        const response = await post(id);
        assert.equal(response.status, 400);
        await response.arrayBuffer();
    }
    assert.match((await query(999))[0], /活动不存在/);
    assert.match((await query(16))[0], /暂无可用排期/);
    assert.deepEqual(queries, []);
    assert.deepEqual(JSON.parse((await query(14))[0]), [[6, 7, 8], [3, 0], true, false, true]);
    const fallback = await query(15);
    assert.match(fallback[0], /国服.*日服/);
    assert.deepEqual(JSON.parse(fallback[1]), [[6, 7, 8], [0, 3], true, false, true]);
    assert.deepEqual(queries, [[14, 3, 3, 4], [15, 0, 1, 2]]);
});

test('plain card lookups still use card IDs and default to the current event', async () => {
    assert.deepEqual(await commandCard([0], '15', false), ['card 15']);
    const result = await commandCard([0], '', false, true, false);
    assert.deepEqual(JSON.parse(result[0]), [[6, 7, 8], [0], false, true, false]);
    assert.deepEqual(queries.at(-1), [330, 0, 1, 2]);
});
