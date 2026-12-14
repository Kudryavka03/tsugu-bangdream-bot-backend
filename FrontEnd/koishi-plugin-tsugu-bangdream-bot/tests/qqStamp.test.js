const { test } = require('node:test')
const assert = require('node:assert/strict')
const backend = require('../lib/api/getReplyFromBackend')
const { commandSearchStamp, commandSearchEventStamp } = require('../lib/commands/searchStamp')

const image = Buffer.from('GIF89a')
const audio = { type: 'audio', mime: 'audio/mpeg', data: Buffer.from('ID3') }
const hint = '提示: 编号 15 同时对应活动「星空」，如需查询活动奖励表情请使用：查活动表情 15'
const untitled = '提示: 编号 15 同时对应 15 号活动，如需查询活动奖励表情请使用：查活动表情 15'
const config = { backendUrl: 'http://backend.test', compress: true }

function session(platform = 'qq') {
    const sent = [], api = []
    return {
        platform, channelId: 'group', messageId: 'source', sent, api,
        async send(elements) { sent.push(elements); return ['ok'] },
        bot: { internal: { async sendMessage(_, payload) { api.push(payload); return { id: 'ok' } } } },
    }
}

test('an overlapping stamp ID gets a single QQ keyboard and keeps image, voice and server selection', async t => {
    let reply = [image, hint, audio]
    t.mock.method(backend, 'getTypedReplyFromBackend', async () => reply)
    for (const [query, explicit, target] of [
        ['15', undefined, '15'], ['15', 0, '15 -s jp'], ['15（国服）', undefined, '15 -s cn'],
        ['TW 15', undefined, '15 -s tw'], ['15 日服', undefined, '15 -s jp'],
    ]) {
        const s = session()
        await commandSearchStamp(config, s, query, 3, [3, 0], explicit)
        assert.equal(s.sent.length, 2)
        assert.equal(s.sent[0].length, 1)
        assert.equal(s.sent[0][0].type, 'img')
        assert.equal(s.sent[1].type, 'audio')
        assert.equal(s.api.length, 1)
        assert.equal(s.api[0].msg_seq, 3)
        assert.match(s.api[0].markdown.content, /15/)
        assert.match(s.api[0].markdown.content, /星空/)
        assert.deepEqual(s.api[0].keyboard.content.rows[0].buttons.map(b => b.action.data),
            [`查活动表情 ${target}`, `查活动卡牌 ${target}`])
    }
    reply = [image, untitled]
    const s = session()
    s.seq = 2
    await commandSearchStamp(config, s, '15', 3)
    assert.equal(s.api[0].msg_seq, 4)
    assert.equal(s.sent.length, 1)
})

test('stamp keyboards require a matching overlap hint, an image and an enabled QQ query', async t => {
    let reply
    t.mock.method(backend, 'getTypedReplyFromBackend', async () => reply)
    for (const [list, text, platform, qqButtons, command = commandSearchStamp] of [
        [[image], '15'], [[image, audio], '15'], [[hint], '15'],
        [[image, hint], '#15'], [[image, hint], '16'], [[image, hint], '15', 'onebot'],
        [[image, hint], '15', 'qq', 'off'], [[image, hint], '15', 'qq', 'team'],
        [[image, hint], '15', 'qq', 'all', commandSearchEventStamp],
    ]) {
        reply = list
        const s = session(platform)
        await command({ ...config, qqButtons }, s, text, 3)
        assert.equal(s.api.length, 0)
        if (list.includes(hint)) assert.ok(s.sent.flat().includes(hint))
    }
})

test('a refused stamp keyboard restores the original hint without repeating any media', async t => {
    t.mock.method(backend, 'getTypedReplyFromBackend', async () => [image, hint, audio])
    const s = session()
    s.bot.internal.sendMessage = async () => { throw new Error('permission denied') }
    await commandSearchStamp(config, s, '15', 3)
    assert.deepEqual(s.sent.flat().map(item => item.type || item), ['img', 'audio', hint])
})
