require('ts-node/register');
require('tsconfig-paths/register');

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');

function stub(name, exports) {
    const filename = require.resolve(name);
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
}

let lookup;
const writes = [];
stub('@/api/getApi', { callAPIAndCacheResponse: url => lookup(url) });
stub('@/types/_Main', { __esModule: true, default: {} });
stub('@/types/AreaItem', { AreaItem: class {} });
stub('@/types/Event', { Event: class {} });
stub('@/types/Song', { difficultyNameList: [] });
stub('@/types/Card', { Card: class {} });
stub('@/types/CharacterBonuses', {});
stub('@/types/CharacterBonusReference', {});
stub('@/database/userDB', {
    isPartialTsuguUser: () => true,
    UserDB: class {
        async updateUserPlayerList(...args) {
            writes.push(args);
            return { status: 'success' };
        }
    },
});

const previousDB = process.env.LOCAL_DB;
process.env.LOCAL_DB = 'true';
const { userRouter } = require('@/routers/user');
if (previousDB === undefined) delete process.env.LOCAL_DB;
else process.env.LOCAL_DB = previousDB;

const tenMinutes = 600000;
const profile = (introduction, deckName = '332') => ({
    result: true,
    data: { profile: {
        introduction, mainUserDeck: { deckName }, publishTotalDeckPowerFlg: false,
        mainDeckUserSituations: { entries: [] }, userProfileSituation: { viewProfileSituationStatus: 'normal' },
    } },
});

async function setup(t) {
    writes.length = 0;
    const app = express().use('/user', userRouter);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const post = async (path, body) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + '/user/' + path, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: 'qq', userId: 'test', ...body }),
        });
        return { http: res.status, ...await res.json() };
    };
    return {
        start: async (params = { bindingAction: 'bind' }) => (await post('bindPlayerRequest', params)).data,
        verify: (bindingId, extra) => post('bindPlayerVerification', {
            server: 3, playerId: 123, bindingAction: 'bind', bindingId, ...extra,
        }),
        cancel: (bindingId, extra) => post('cancelPlayerBinding', { bindingId, ...extra }),
    };
}

test('missing player, changed server or ID and wrong code can retry the same binding', async t => {
    const { start, verify } = await setup(t);
    const { bindingId, verifyCode } = await start();
    lookup = () => ({ success: false, error: { code: 'BANDORI_PLAYER_NOT_FOUND' } });
    const missing = await verify(bindingId);
    assert.equal(missing.http, 422);
    assert.equal(missing.reason, 'PLAYER_NOT_FOUND');
    assert.match(missing.data, /国服.*不存在.*123/);
    lookup = () => { throw Object.assign(new Error('not found'), { response: { status: 422, data: { result: false } } }); };
    assert.equal((await verify(bindingId)).reason, 'PLAYER_NOT_FOUND');
    lookup = () => { throw new Error('timeout'); };
    assert.equal((await verify(bindingId)).reason, 'LOOKUP_FAILED');
    lookup = () => profile('Holiday!!');
    const mismatch = await verify(bindingId, { server: 0 });
    assert.equal(mismatch.http, 422);
    assert.equal(mismatch.reason, 'CODE_MISMATCH');
    assert.match(mismatch.data, /Holiday!![\s\S]*332[\s\S]*都与验证码不匹配/);
    assert.deepEqual(writes, []);
    lookup = () => profile('Holiday!!', String(verifyCode));
    assert.equal((await verify(bindingId, { playerId: '456', server: 0 })).status, 'success');
    assert.equal((await verify(bindingId)).reason, 'EXPIRED');
    assert.deepEqual(writes, [['qq', 'test', 'bind', { playerId: 456, server: 0 }, true]]);
});

test('the initial ID deadline and the fixed retry window are each ten minutes', async t => {
    const { start, verify } = await setup(t);
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const waiting = await start();
    assert.equal(waiting.expiresAt, now + tenMinutes);
    now += tenMinutes;
    assert.equal((await verify(waiting.bindingId)).reason, 'EXPIRED');

    const { bindingId, verifyCode } = await start();
    now += tenMinutes - 1;
    lookup = () => profile('Holiday!!');
    assert.equal((await verify(bindingId)).reason, 'CODE_MISMATCH');
    now += tenMinutes - 1;
    assert.equal((await verify(bindingId, { server: 0, playerId: 456 })).reason, 'CODE_MISMATCH');
    now++;
    lookup = () => profile(String(verifyCode));
    assert.equal((await verify(bindingId, { server: 0, playerId: 456 })).reason, 'EXPIRED');
    assert.deepEqual(writes, []);
});

test('binding cancellation is scoped, cannot unbind and superseded attempts cannot consume new codes', async t => {
    const { start, verify, cancel } = await setup(t);
    const first = await start();
    const second = await start();
    lookup = () => profile(String(second.verifyCode));
    assert.equal((await verify(first.bindingId)).reason, 'EXPIRED');
    assert.equal((await cancel(first.bindingId)).reason, 'EXPIRED');
    assert.equal((await cancel(second.bindingId, { userId: 'other' })).reason, 'EXPIRED');
    assert.equal((await verify(undefined)).reason, 'EXPIRED');
    assert.equal((await verify(second.bindingId, { bindingAction: 'unbind' })).reason, 'EXPIRED');
    assert.equal((await cancel(second.bindingId)).status, 'success');
    assert.equal((await verify(second.bindingId)).reason, 'EXPIRED');
    assert.deepEqual(writes, []);

    const legacy = await start({});
    lookup = () => profile(String(legacy.verifyCode));
    assert.equal((await verify(undefined, { bindingAction: 'unbind' })).status, 'success');
    assert.deepEqual(writes, [['qq', 'test', 'unbind', { playerId: 123, server: 3 }, true]]);
});

test('expiry, cancellation and replacement during a player lookup prevent stale database writes', async t => {
    const { start, verify, cancel } = await setup(t);
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    for (const invalidate of ['expire', 'cancel', 'replace']) {
        const { bindingId, verifyCode } = await start();
        const entered = Promise.withResolvers();
        const pending = Promise.withResolvers();
        lookup = () => {
            entered.resolve();
            return pending.promise;
        };
        const request = verify(bindingId);
        await entered.promise;
        assert.equal((await verify(bindingId)).http, 409);
        if (invalidate === 'cancel') await cancel(bindingId);
        if (invalidate === 'expire') now += tenMinutes;
        if (invalidate === 'replace') await start();
        pending.resolve(profile(String(verifyCode)));
        assert.equal((await request).reason, 'EXPIRED');
    }
    assert.deepEqual(writes, []);
});
