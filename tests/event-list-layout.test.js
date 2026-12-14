require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Canvas } = require('skia-canvas');

function solid(width, height, color) {
    const canvas = new Canvas(width, height);
    canvas.gpu = false;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    return canvas;
}

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
stub('@/types/_Main', { __esModule: true, default: {} });
stub('@/WorkerPool', { piscina: null });
stub('@/components/card', {
    drawCardIcon: async (_, width) => solid(width, width * 7 / 6, 'blue'),
});

const { appendEventListRewardStamps, eventCardGrid, eventColumnMinWidth } = require('@/view/eventListVisual');
const { drawCardListInList } = require('@/components/list/cardIconList');
const { Event } = require('@/types/Event');
const { Server } = require('@/types/Server');

async function renderRewards(cardCount) {
    const cards = await drawCardListInList({
        ...eventCardGrid,
        cardList: Array.from({ length: cardCount }, (_, cardId) => ({ cardId, rarity: 4 })),
        trainingStatus: false,
    });
    const stamps = [solid(160, 160, 'red'), solid(160, 160, 'lime')];
    const row = appendEventListRewardStamps(cards, stamps, eventCardGrid.lineHeight, { ...eventCardGrid, cardCount });
    row.gpu = false;
    return row;
}

function pixel(canvas, x, y) {
    return Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
}

test('events 326 and 329 fit seven cards and two stamps in one column-width row', async () => {
    const row = await renderRewards(7);
    assert.equal(row.height, 156);
    assert.equal(row.width, eventColumnMinWidth);
    assert.deepEqual(pixel(row, 970, 68), [255, 0, 0, 255]);
    assert.deepEqual(pixel(row, 1100, 68), [0, 255, 0, 255]);
});

test('the ninth card stays on the first row and stamps follow the last card after wrapping', async () => {
    const row = await renderRewards(10);
    assert.equal(row.height, 312);
    assert.equal(row.width, eventColumnMinWidth);
    assert.deepEqual(pixel(row, 1100, 68), [0, 0, 255, 255]);
    assert.deepEqual(pixel(row, 60, 224), [0, 0, 255, 255]);
    assert.deepEqual(pixel(row, 190, 224), [255, 0, 0, 255]);
    assert.deepEqual(pixel(row, 320, 224), [0, 255, 0, 255]);
});

test('page planning counts distinct stamp rewards for the selected server with JP fallback', () => {
    const event = new Event(326);
    const stamp = { rewardType: 'stamp', rewardId: 566 };
    const voice = { rewardType: 'voice_stamp', rewardId: 10164 };
    event.pointRewards = [[stamp], null, null, [stamp, voice]];
    event.rankingRewards = [[stamp], null, null, [voice, { rewardType: 'item', rewardId: 1 }]];
    assert.deepEqual(event.getRewardStampIds(Server.cn), [566, 10164]);
    assert.deepEqual(event.getRewardStampIds(Server.en), [566]);
});
