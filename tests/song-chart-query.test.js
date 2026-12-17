require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { test } = require('node:test');

function song(songId, bandId, levels, notes = {}) {
    return {
        bandId, notes,
        musicTitle: [`曲目 ${songId}`],
        difficulty: Object.fromEntries(Object.entries(levels).map(([id, playLevel]) => [id, { playLevel }]))
    };
}

const mainApi = require.resolve('@/types/_Main');
require.cache[mainApi] = {
    id: mainApi, filename: mainApi, loaded: true,
    exports: { __esModule: true, default: {
        meta: {},
        songs: {
            21: song(21, 2, { 0: 8, 3: 27, 4: 26 }, { 3: 560, 4: 500 }),
            22: song(22, 2, { 0: 7, 3: 26, 4: 27 }, { 3: 560, 4: 510 }),
            23: song(23, 2, { 3: 27 }),
            27: song(27, 1, { 0: 8, 3: 27, 4: 27 }, { 4: 560 })
        }
    } }
};

const { fuzzySearch } = require('@/fuzzySearch');
const { drawSongList, matchSongList } = require('@/view/songList');
const { Server } = require('@/types/Server');

const servers = [Server.cn, Server.jp];
const parse = text => fuzzySearch(text, 'song');

test('song filters accept dotted levels and spaced levels or note expressions without turning them into IDs', () => {
    for (const level of ['Lv.28', 'Lv 28', 'lv.   28', 'LV\t28']) {
        assert.deepEqual(parse(level), parse('lv28'));
        assert.deepEqual(parse(`ag ${level} ex note 560`), parse('ag lv28 ex note560'));
    }
    assert.deepEqual(parse('note 560').notes, [560]);
    assert.deepEqual(parse('NOTE 500 + 60'), parse('note500 + 60'));
    assert.deepEqual(parse('nt 500+60').notes, [560]);
    assert.equal(parse('note 560 +').notes, undefined);
    assert.equal(parse('"note 560"').notes, undefined);
    assert.equal(parse('"Lv" 28').songLevels, undefined);
    assert.deepEqual(parse('28')._number, [28]);
    assert.deepEqual(fuzzySearch('note 560')._number, [560]);
});

test('recognizes adjacent band level shorthand only for song searches and the supported range', () => {
    assert.deepEqual(parse('AG 27'), parse('ag lv27'));
    assert.deepEqual(parse('ag 3').songLevels, [3]);
    assert.deepEqual(parse('ag 30').songLevels, [30]);
    assert.deepEqual(parse('ag 2')._number, [2]);
    assert.deepEqual(parse('ag 31')._number, [31]);
    assert.deepEqual(parse('27')._number, [27]);
    assert.deepEqual(fuzzySearch('ag 27')._number, [27]);
    assert.deepEqual(parse('poppin party 27'), parse('"poppin party" lv27'));
    assert.equal(parse('"EX"').difficulty, undefined);
});

test('uses the exact chart level and band for one selected difficulty, including EZ', () => {
    const matches = text => {
        const query = parse(text);
        return matchSongList(query, servers, query.difficulty?.[0]).map(item => item.songId);
    };
    assert.deepEqual(matches('ag 27'), [21, 22, 23]);
    assert.deepEqual(matches('ag lv27 ex'), [21, 23]);
    assert.deepEqual(matches('ag Lv.27 ex'), [21, 23]);
    assert.deepEqual(matches('ag Lv 27 sp'), [22]);
    assert.deepEqual(matches('ag 27 sp'), [22]);
    assert.deepEqual(matches('ag 8 ez'), [21]);
    assert.deepEqual(matches('ag 27 ez'), []);
    assert.deepEqual(matches('note 560'), [21, 22, 27]);
    assert.deepEqual(matches('ag note 560'), [21, 22]);
    assert.deepEqual(matches('ag Lv.27 note 560'), [21]);
    assert.deepEqual(matches('Lv 27 note 500 + 60 sp'), [27]);
    assert.deepEqual(matches('ag note560 sp'), []);
});

test('rejects a song search selecting different difficulties', async () => {
    const reply = await drawSongList(parse('ag 27 ex sp'), servers, false);
    assert.match(reply[0], /只能指定一种难度/);
});
