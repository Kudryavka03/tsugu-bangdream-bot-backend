const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const http = require('node:http')
const { App, Argv } = require('koishi')
const { pack } = require('msgpackr')
const { apply, Config } = require('../lib')
const { readReplyPanel } = require('../lib/api/replyPanel')

const prompt = {
    type: 'panel', version: 1, code: 404, title: '未找到结果', description: '活动不存在',
    rows: [
        [{ label: '当前活动', command: '查活动 now' }, { label: '活动日历', command: '活动日历' }],
        [{ label: '重新输入', command: '查活动 ', prefillOnly: true }],
    ],
    fallback: '错误: 活动不存在',
}

async function setup(t, options = {}) {
    let count = 0
    const server = http.createServer(async (req, res) => {
        count++
        let raw = ''
        for await (const chunk of req) raw += chunk
        const { text } = JSON.parse(raw)
        if (text === '326') {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
            return res.end(pack([{ type: 'image', data: Buffer.from('GIF89a') }, { type: 'text', text: '后附文字' }]))
        }
        const panel = text === '123' ? { ...prompt, rows: [], description: '纯文字' } : prompt
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(panel))
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const app = new App()
    t.after(async () => { server.close(); server.closeAllConnections(); await app.stop() })
    apply(app, Config({ backendUrl: 'http://127.0.0.1:' + server.address().port, httpKeepWarm: false,
        plateListenerHost: '127.0.0.1', plateListenerPort: 0, ...options }))
    async function run(line, extra = {}) {
        const keys = [], sent = []
        const record = async (target, data) => { keys.push({ target, data }); return { id: 'ok' } }
        const session = {
            platform: 'qq', channelId: 'group', userId: 'user', messageId: 'm', stripped: { prefix: '/' },
            resolve: x => x, bot: { internal: { sendMessage: record, sendPrivateMessage: record } },
            async observeUser() { return { tsugu: { mainServer: 3, displayedServerList: ['3', '0'] } } },
            async send(text) { sent.push(text); return ['ok'] },
            ...extra,
        }
        const argv = Argv.parse(line)
        argv.session = session
        const command = app.$commander.resolveCommand(argv)
        const reply = await command.execute({ ...argv, session })
        return { reply, keys, sent }
    }
    return { run, count: () => count }
}

test('panel-v1 keeps server layout, session prefix and prefill policy across concurrent commands', async t => {
    const { run, count } = await setup(t)
    const [group, direct] = await Promise.all([
        run('查活动 999'),
        run('查活动 998', { isDirect: true, channelId: 'private:friend', userId: 'friend', stripped: { prefix: '!' } }),
    ])
    assert.equal(count(), 2)
    for (const [output, target, prefix, auto] of [[group, 'group', '/', false], [direct, 'friend', '!', true]]) {
        assert.deepEqual(output.reply, [])
        assert.deepEqual(output.sent, [])
        assert.equal(output.keys.length, 1)
        assert.equal(output.keys[0].target, target)
        const { keyboard, markdown } = output.keys[0].data
        assert.equal(markdown.content, '**未找到结果**\n活动不存在')
        const rows = keyboard.content.rows.map(row => row.buttons.map(b => [b.action.data, b.action.enter]))
        assert.deepEqual(rows, [[[prefix + '查活动 now', auto], [prefix + '活动日历', auto]], [[prefix + '查活动 ', false]]])
    }
    const stamp = await run('查表情 test')
    assert.equal(stamp.keys.length, 1)
    assert.deepEqual(stamp.sent, [])
})

test('plain text, MessagePack and unavailable keyboards keep single replies', async t => {
    const { run } = await setup(t)
    assert.deepEqual((await run('查活动 123')).reply, ['纯文字'])
    const mixed = await run('查活动 326')
    assert.equal(mixed.reply[0].type, 'img')
    assert.equal(mixed.reply[1], '后附文字')
    for (const extra of [{ platform: 'onebot' }, { bot: { internal: { sendMessage: async () => { throw Error() } } } }]) {
        assert.deepEqual((await run('查活动 999', extra)).reply, [prompt.fallback])
    }
    const disabled = await setup(t, { qqButtons: 'off' })
    assert.deepEqual((await disabled.run('查活动 999')).reply, [prompt.fallback])
    assert.deepEqual(await readReplyPanel(Buffer.from(JSON.stringify({ ...prompt, version: 2 }))), [prompt.fallback])
    assert.match((await readReplyPanel(Buffer.from('{')))[0], /格式无效/)
})
