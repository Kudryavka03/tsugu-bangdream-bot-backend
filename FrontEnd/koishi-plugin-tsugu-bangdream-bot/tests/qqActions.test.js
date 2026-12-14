const test = require('node:test')
const assert = require('node:assert/strict')
const { controlScorePanel, compositionPanel } = require('../lib/commands/qqActions')
const { parseControlScoreInput } = require('../lib/commands/controlScore')

const image = Buffer.from('fixture')
const hint = page => `替代加成倍率共 14 种，当前为第 ${page}/3 页。可在指令末尾添加“第2页”查看。`
const commands = panel => panel.rows.flat().map(button => button.command)

test('QQ control-score pagination round-trips the filters and uses the actual server and rendered page', () => {
    for (const text of ['500 活动300 120.5% 支援282000 失败 完整 自由 jp 第2页', '0 加成0 支援0 清CP 胜利 精简']) {
        const parsed = parseControlScoreInput(text)
        assert.ok(parsed.ok)
        const panel = controlScorePanel(parsed.value, 0, [image, hint(2)])
        assert.deepEqual(panel.rows[0].map(b => b.label), ['上一页', '下一页'])
        for (const [i, cmd] of commands(panel).entries()) {
            assert.ok(cmd.startsWith('控分 '))
            const next = parseControlScoreInput(cmd.slice(3))
            assert.ok(next.ok)
            assert.deepEqual(next.value, { ...parsed.value, alternativePage: i ? 3 : 1, serverName: 'jp' })
        }
    }
    const input = { targetPt: 80, alternativePage: 9 }
    assert.deepEqual(commands(controlScorePanel(input, 3, [image, hint(3)])), ['控分 80 cn 第2页'])
    assert.deepEqual(commands(controlScorePanel(input, 1, [image, hint(1)])), ['控分 80 en 第2页'])
})

test('QQ composition paging preserves the event and uses --plan for the current event', () => {
    assert.deepEqual(commands(compositionPanel(287, 3, ['方案（2/3）', image])),
        ['查组队 287 1 --server cn', '查组队 287 3 --server cn'])
    assert.deepEqual(commands(compositionPanel(undefined, 0, ['方案（1/2）', image])),
        ['查组队 --plan 2 --server jp'])
    assert.deepEqual(commands(compositionPanel(332, 4, ['方案（3/3）', image])),
        ['查组队 332 2 --server kr'])
})

test('QQ pager panels ignore errors, single pages and malformed input', () => {
    for (const data of [[], [image], ['方案（1/2）'], ['方案（1/1）', image], ['方案（10/3）', image],
        ['方案（0/3）', image], ['方案（1/3） 删除卡牌 all', image]]) {
        assert.equal(compositionPanel(287, 3, data), undefined)
    }
    assert.equal(compositionPanel(0, 3, ['方案（1/2）', image]), undefined)
    assert.equal(compositionPanel(287, 5, ['方案（1/2）', image]), undefined)
    for (const data of [[], [image], [hint(1)], [hint(0), image], [hint(4), image], ['错误', image]]) {
        assert.equal(controlScorePanel({ targetPt: 80 }, 3, data), undefined)
    }
    assert.equal(controlScorePanel({ targetPt: 80, eventId: '1 --force' }, 3, [hint(1), image]), undefined)
    assert.equal(controlScorePanel({ targetPt: 80, bonusRate: 500 }, 3, [hint(1), image]), undefined)
})
