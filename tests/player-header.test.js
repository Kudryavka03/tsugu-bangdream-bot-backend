require('ts-node/register')
require('tsconfig-paths/register')

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { Canvas } = require('skia-canvas')

function stub(name, exports) {
    const filename = require.resolve(name)
    require.cache[filename] = { id: filename, filename, loaded: true, exports }
}

// Keep the real degree lookup and header composition. Only the test badges
// and profile artwork are synthetic, so this runs without network access.
const degree = {
    degreeName: [null, null, null, '测试称号'],
    degreeType: [null, null, null, 'normal'],
    baseImageName: [null, null, null, 'sample'],
}
stub('@/types/_Main', { __esModule: true, default: { degrees: { 1: degree, 2: degree, 3: degree } } })
stub('@/types/Server', { Server: { cn: 3, jp: 0 }, getIcon: async () => new Canvas(35, 35) })
stub('@/types/Card', { Card: class {
    async getCardTrimImage() { return new Canvas(1000, 1000) }
} })
stub('@/api/downloadFile', {})
stub('@/api/downloadFileCache', {})
stub('@/api/downloader', { fileExists: async () => true })

let rendered
const badges = new WeakMap()
stub('@/components/degree', { async drawDegree(item, server, _servers, height = 50) {
    rendered.push(item.degreeId)
    if (item.degreeId === 3) throw new Error('simulated missing badge artwork')
    const image = new Canvas(230, height)
    badges.set(image, item.degreeId)
    return image
} })

const list = require('@/components/list')
const center = list.drawImageListCenter
let badgeRows
list.drawImageListCenter = images => {
    assert.ok(images.length, 'no empty row when every badge was skipped')
    const ids = images.map(image => badges.get(image)).filter(Boolean)
    if (ids.length) {
        assert.equal(images.length, ids.length * 2 - 1, 'only adjacent badges need a separator')
        badgeRows.push(ids)
    }
    return center(images)
}
const { drawPlayerDetailBlockWithIllust } = require('@/components/dataBlock/playerDetail')
const { drawPlayerDegrees } = require('@/components/list/playerDegrees')

async function render(entries) {
    rendered = []
    badgeRows = []
    const profile = {
        userName: '测试', introduction: '测试简介', rank: 20, publishUserIdFlg: false,
        userIllust: { cardId: 1, trainingStatus: false },
    }
    if (entries !== undefined) profile.userProfileDegreeMap = { entries }
    const header = await drawPlayerDetailBlockWithIllust({ server: 3, profile })
    assert.ok(header instanceof Canvas && header.height > 1000)
    assert.equal(Number.isInteger(header.width), true)
    assert.equal(Number.isInteger(header.height), true)
    return header.height
}

const first = { degreeId: 1 }, second = { degreeId: 2 }, missing = { degreeId: 20134 }

test('both valid badges keep their profile order', async () => {
    await render({ first, second })
    assert.deepEqual(badgeRows, [[1, 2]])
})

test('an unknown degree is never rendered and either valid sibling survives', async () => {
    for (const entries of [{ first, second: missing }, { first: missing, second: first }]) {
        await render(entries)
        assert.deepEqual(rendered, [1])
        assert.deepEqual(badgeRows, [[1]])
    }
})

test('an absent degree map and an entirely unknown set omit the row and its spacing', async () => {
    const without = await render()
    assert.equal(await render({ first: missing, second: missing }), without)
    assert.deepEqual(rendered, [])
    assert.deepEqual(badgeRows, [])
    assert.equal(await render({}), without)
    const withBadge = await render({ first })
    assert.equal(withBadge - without, 50 + 25, 'one badge row and one inter-row gap')
})

test('a single artwork failure does not discard the other badge or the header', async () => {
    await render({ first: { degreeId: 3 }, second })
    assert.deepEqual(badgeRows, [[2]])
})

test('the shared badge helper ignores malformed slots and honors a custom height', async () => {
    rendered = []
    const entries = { first: null, second: {}, third: { degreeId: 0 }, fourth: { degreeId: '2' } }
    const badges = await drawPlayerDegrees({ server: 3, profile: { userProfileDegreeMap: { entries } } }, 32)
    assert.deepEqual(rendered, [2])
    assert.deepEqual(badges.map(badge => badge.height), [32])
})
