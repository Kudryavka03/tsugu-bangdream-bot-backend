require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const { pack, unpack } = require('msgpackr');
const { botReplyMiddleware } = require('@/routers/errorPageMiddleware');
const { requestRankingHints } = require('@/routers/replyPanel');
const { listToBase64 } = require('@/routers/utils');

async function serve(t, configure) {
    const app = express();
    app.use(botReplyMiddleware, express.json(), requestRankingHints);
    configure(app);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const post = (path, body, headers) => fetch('http://127.0.0.1:' + server.address().port + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}),
    });
    const panel = async (path, data) => {
        const res = await post(path, data);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /^application\/json/);
        const result = await res.json();
        assert.equal(result.type, 'panel');
        assert.equal(result.version, 1);
        assert.ok(result.title && result.description && result.fallback);
        return result;
    };
    return { panel, post };
}

test('text, errors and button layout use a versioned JSON response', async t => {
    const long = '活动名'.repeat(2048);
    const { panel, post } = await serve(t, app => {
        app.post('/searchEvent', (_, res) => res.send(listToBase64(['错误: 活动不存在'])));
        app.post('/searchSong', (_, res) => res.send(listToBase64(['没有搜索到符合条件的歌曲'])));
        app.post('/long', (_, res) => res.send(listToBase64([long, '第二段'])));
        app.post('/name', (_, res) => {
            res.locals.skipErrorPage = true;
            res.send(listToBase64(['歌名中有“不存在”']));
        });
        app.post('/invalid', (_, res) => res.status(422).json({ status: 'failed', data: '不能同时指定' }));
        app.post('/fail', (_, res) => res.status(500).send({ data: 'private server error' }));
        app.post('/article', (_, res) => res.send([{ type: 'string', string: '内部错误' }]));
        app.post('/empty', (_, res) => res.send(listToBase64([])));
    });
    const result = await panel('/SearchEvent/?x=1');
    assert.equal(result.code, 404);
    assert.equal(result.description, '活动不存在');
    assert.equal(result.fallback, '错误: 活动不存在');
    assert.deepEqual(result.rows, [
        [{ label: '当前活动', command: '查活动 now' }, { label: '活动日历', command: '活动日历' }],
        [{ label: '重新输入', command: '查活动 ', prefillOnly: true }],
    ]);
    const song = await panel('/searchSong');
    assert.deepEqual(song.rows, [[{ label: '重新输入', command: '查曲 ', prefillOnly: true }]]);
    const plain = await panel('/long');
    assert.equal(plain.description, long + '\n第二段');
    assert.deepEqual(plain.rows, []);
    assert.equal((await panel('/name')).code, 200);
    assert.equal((await panel('/invalid')).code, 422);
    const failure = await panel('/fail');
    assert.equal(failure.code, 500);
    assert.doesNotMatch(JSON.stringify(failure), /private/);
    assert.equal((await panel('/article')).code, 500);
    assert.equal((await panel('/empty')).code, 404);
    const old = await post('/searchEvent', {}, { 'X-Tsugu-Reply-Format': 'msgpack' });
    assert.equal(unpack(Buffer.from(await old.arrayBuffer()))[0].type, 'image');
});

test('images, mixed media, files, audio, authentication and data endpoints keep their wire format', async t => {
    const bytes = Buffer.alloc(50000, 0x7a);
    const packets = [[bytes], ['错误: 测试', bytes], [{ type: 'audio', data: bytes }],
        [{ type: 'file', filename: 'song.mp3', data: bytes }]].map(listToBase64);
    const { post } = await serve(t, app => {
        app.post('/media', (req, res) => res.send(packets[req.body.index]));
        app.post('/auth', (_, res) => res.status(401).send(listToBase64(['认证失败'])));
        app.post('/data', (_, res) => res.json({ status: 'ok' }));
        app.post('*', (_, res) => res.status(400).json({ data: '参数错误' }));
    });
    for (const [index, packet] of packets.entries()) {
        const result = await post('/media', { index });
        assert.equal(result.headers.get('content-type'), 'application/octet-stream');
        assert.ok(Buffer.from(await result.arrayBuffer()).equals(packet));
    }
    assert.equal((await post('/auth')).status, 401);
    assert.deepEqual(await (await post('/data')).json(), { status: 'ok' });
    for (const path of ['/User/abc', '/cutoffCache/Latest', '/currentEvents', '/searchComposition', '/teamBuildDetail', '/fuzzySearch']) {
        const response = await post(path);
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { data: '参数错误' });
    }
});

test('ranking hints become ordered commands with validated IDs and stable tier selection', async t => {
    const { panel } = await serve(t, app => {
        app.post('*', (req, res) => {
            if (!req.body.suggestTier || !req.body.suggestActions) return res.status(400).end();
            res.locals.skipErrorPage = true;
            res.send(pack([{ type: 'text', text: '错误: 查询提示', ...req.body.fixture }]));
        });
    });
    const query = { mainServer: 3, eventId: 317, tier: 'all' };
    const songs = [{ id: 757, title: 'A' }, { id: 255, title: 'B' }];
    const fixture = { rankingHint: { kind: 'song-choices', eventId: 317, songs } };
    const choices = await panel('/cutoffSong', { ...query, fixture });
    assert.equal(choices.code, 200);
    assert.deepEqual(choices.rows.map(r => r.map(b => b.command)), [['gball 757 317 cn'], ['gball 255 317 cn']]);
    const top = await panel('/songTop10', { mainServer: 0, songId: 999, fixture });
    assert.equal(top.rows[0][0].command, 'gb 10 757 317 jp');
    assert.equal(top.code, 404);
    const medley = await panel('/cutoffSong', { ...query, fixture: { rankingHint: { kind: 'medley', eventId: 317 } } });
    assert.equal(medley.rows[0][0].command, 'gball cn -e 317');
    const retry = { ...query, tier: 150, fixture: { validTiers: [200, 100] } };
    const nearest = await panel('/cutoffDetail', { ...retry, compare: '310t100 311' });
    assert.equal(nearest.rows[0][0].command, 'ycx 100 317 cn -c 310t100 311');
    for (const unsafe of [{ compare: '300\n其他命令' }, { eventId: '1 -c 222' }, { tier: [150] }]) {
        const result = await panel('/cutoffDetail', { ...retry, ...unsafe });
        assert.equal(result.code, 400);
        assert.deepEqual(result.rows, []);
    }
    const month = await panel('/monthlyRankingCutoffDetail', {
        mainServer: 3, tier: 100, monthlyRankingId: 19, fixture: { rankingHint: { kind: 'monthly-empty' } },
    });
    assert.deepEqual(month.rows[0].map(b => b.command), ['mycxall 19 cn', 'mycx 100 cn']);
});
