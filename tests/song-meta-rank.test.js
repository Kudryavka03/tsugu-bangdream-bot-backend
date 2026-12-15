require('ts-node/register');
require('tsconfig-paths/register');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Canvas } = require('skia-canvas');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

// One chart per song. The Fever board has ties at both ends of #50-#100.
const data = { songs: {}, meta: {} };
for (let id = 1; id <= 105; id++) {
    const difficulty = id === 53 ? 4 : 3;
    data.songs[id] = {
        musicTitle: [`Track ${id}`],
        bandId: id === 51 ? 2 : 1,
        publishedAt: [1, null, null, id === 1 ? null : 1],
        length: id === 55 ? 60 : 120,
        notes: { [difficulty]: 500 },
        difficulty: { [difficulty]: { playLevel: id === 54 ? 27 : 26 } },
    };
    // The two real score pairs for #100 differ only by floating-point error.
    const score = id === 100 ? [2.391, 2.4986] : id === 101 ? [2.4652, 2.4615]
        : [8.3882 - (id === 51 ? 50 : id) / 100, 0];
    // The no-Fever board runs in the opposite order, with songs 5 and 6 tied at #100.
    data.meta[id] = { [difficulty]: { 7: [id === 5 ? 6 : id, 0, ...score], 6.5: [0, 0, 0, id] } };
}

const rows = [];
const labels = [];
stub('@/types/_Main', { __esModule: true, default: data });
stub('@/WorkerPool', { piscina: null });
stub('@/components/list/song', {
    async drawSongInListInto(ctx, x, y, song, difficulty, text) {
        rows.push([song.songId, Number(text.match(/#(\d+)/)[1])]);
    },
});
stub('@/components/title', { drawTitle: async () => new Canvas(1, 1) });
stub('@/components/tips', { drawTips: async () => new Canvas(1, 1) });
stub('@/components/dataBlock', {
    async drawDatablock({ topLeftText }) {
        labels.push(topLeftText);
        return new Canvas(1, 1);
    },
});
stub('@/image/output', { outputFinalBuffer: async () => Buffer.from('image') });
require('@/config');
const { commandSongMeta } = require('@/routers/songMeta');

async function query(text, server = 0, skill) {
    rows.length = 0;
    labels.length = 0;
    const reply = await commandSongMeta([0, 3], server, true, text, skill);
    return { reply, rows: [...rows], labels: [...labels] };
}

test('both rank syntaxes return all matching Fever charts, including ties at both endpoints', async () => {
    const result = await query('#50-#100');
    assert.equal(result.rows.length, 52);
    assert.deepEqual(result.rows.slice(0, 3), [[50, 50], [51, 50], [52, 52]]);
    assert.deepEqual(result.rows.slice(-3), [[99, 99], [100, 100], [101, 100]]);
    assert.deepEqual((await query('#50-100')).rows, result.rows);
    assert.deepEqual((await query('#100')).rows, [[100, 100], [101, 100]]);
});

test('无Fever selects its own board and includes ties without applying Fever skill overrides', async () => {
    const result = await query('无Fever #50-100', 0, { scoreUp: 150, duration: 6.5 });
    assert.equal(result.rows.length, 52);
    assert.deepEqual(result.rows[0], [56, 50]);
    assert.deepEqual(result.rows.slice(-2), [[5, 100], [6, 100]]);
    assert.deepEqual(result.labels, ['无 Fever +100% 7 秒', '无 Fever +100% 7 秒']);
    assert.deepEqual((await query('#50-#100 无 Fever')).rows, result.rows);
    assert.deepEqual((await query('无fever#100')).rows, [[5, 100], [6, 100]]);
    assert.match((await query('无Fever #101')).reply[0], /无 Fever #101 没有符合条件/);
});

test('no-Fever queries work alone or with the existing song filters and efficiency sort', async () => {
    const result = await query('无Fever');
    assert.equal(result.rows.length, 50);
    assert.deepEqual(result.rows[0], [105, 1]);
    assert.deepEqual(result.labels, ['无 Fever +100% 7 秒']);
    assert.deepEqual((await query('Popipa 无 Fever lv26 ex #50-55 效率')).rows, [[55, 51], [56, 50], [52, 54]]);
    assert.deepEqual((await query('无Fever 52-53')).rows, [[53, 53], [52, 54]]);
    assert.equal((await query('无Fever #1-105')).rows.length, 105);
});

test('song, band, chart and level filters keep global score ranks even in efficiency order', async () => {
    assert.deepEqual((await query('Popipa #50-55 lv26 ex')).rows, [[50, 50], [52, 52], [55, 55]]);
    assert.deepEqual((await query('效率 红谱 Popipa lv26 #50-#55')).rows, [[55, 55], [50, 50], [52, 52]]);
    assert.deepEqual((await query('Track 51 #50')).rows, [[51, 50]]);
    assert.deepEqual((await query('#50-55 52-53')).rows, [[52, 52], [53, 53]]);
});

test('server and Fever skill define the ranking, while bare ID ranges retain both boards', async () => {
    assert.deepEqual((await query('#1', 3)).rows, [[2, 1]]);
    assert.deepEqual((await query('#1', 0, { scoreUp: 150, duration: 6.5 })).rows, [[105, 1]]);
    assert.deepEqual((await query('52-53')).rows, [[52, 52], [53, 53], [53, 53], [52, 54]]);
    assert.equal((await query('')).rows.length, 100);
});

test('a tie exceeding the page size is still returned and missing or invalid ranks give feedback', async () => {
    const result = await query('#1-100');
    assert.equal(result.reply.length, 2);
    assert.equal(result.rows.length, 101);
    assert.deepEqual(result.rows.slice(-2), [[100, 100], [101, 100]]);
    for (const input of ['#51', '#999', '#50-55 hd']) {
        assert.match((await query(input)).reply[0], /没有符合条件/);
    }
    for (const input of ['#0', '#100-50', '#1 #2', '#50-']) {
        assert.match((await query(input)).reply[0], /有效的出分名次/);
    }
});
