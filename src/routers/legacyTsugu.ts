import express, { RequestHandler } from 'express';
import { fuzzySearch } from '@/fuzzySearch';
import { logger } from '@/logger';
import { getServerByName } from '@/types/Server';
import { isCutoffAppendRequest, jsonRequestBodyMiddleware } from './middleware';
import { isLegacyJsonBuffer, legacyReplyFromPacket, runWithLegacyReplyFormat } from './utils';

const logLegacyAccess: RequestHandler = (req, res, next) => {
    if (isCutoffAppendRequest(req) || (req.method === 'HEAD' && req.path === '/currentEvents')) {
        next();
        return;
    }
    const start = performance.now();
    const request = `${req.method} ${JSON.stringify(req.path)} ip=${req.ip}`;
    const log = (status: number | 'aborted') => {
        const duration = Math.round(performance.now() - start);
        logger('legacyTsugu', `${request} status=${status} durationMs=${duration}`);
    };

    res.once('finish', () => log(res.statusCode));
    res.once('close', () => {
        if (!res.writableFinished) log('aborted');
    });
    next();
};

function normalizeServer(value: unknown): unknown {
    if (typeof value !== 'string') return value;
    const server = getServerByName(value.trim().toLowerCase());
    return typeof server === 'number' ? server : value;
}

const normalizeLegacyRequest: RequestHandler = (req, _res, next) => {
    const body = req.body;
    if (req.method !== 'POST' || !body || Array.isArray(body)) return next();

    if (body.mainServer !== undefined) body.mainServer = normalizeServer(body.mainServer);
    if (body.server !== undefined) body.server = normalizeServer(body.server);
    if (Array.isArray(body.displayedServerList)) {
        body.displayedServerList = body.displayedServerList.map(normalizeServer);
    }
    if (body.eventId === null) delete body.eventId;
    if (body.gachaId === null) delete body.gachaId;

    const path = `${req.baseUrl}${req.path}`.toLowerCase().replace(/\/$/, '');
    switch (path) {
        case '/getcardillustration':
            if (Number.isSafeInteger(body.cardId)) body.cardId = String(body.cardId);
            break;
        case '/songchart':
            if (Number.isSafeInteger(body.songId)) body.songId = String(body.songId);
            if (body.difficultyId === undefined && typeof body.difficultyText === 'string') {
                body.difficultyId = fuzzySearch(body.difficultyText).difficulty?.[0] ?? body.difficultyText;
            }
            break;
        case '/roomlist':
            if (Array.isArray(body.roomList)) {
                for (const room of body.roomList) {
                    if (!room?.player || typeof room.player !== 'object') continue;
                    room.player.playerId ??= room.player.id;
                    room.player.server = normalizeServer(room.player.server ?? room.player.mainServer);
                }
            }
            break;
        case '/user/bindplayerverification':
            body.server ??= body.mainServer;
            if (body.bindingAction === undefined && typeof body.bindType === 'boolean') {
                body.bindingAction = body.bindType ? 'bind' : 'unbind';
            }
            break;
    }
    next();
};

const sendLegacyReply: RequestHandler = (req, res, next) => {
    const send = res.send;
    res.send = function (body) {
        if (isLegacyJsonBuffer(body)) {
            this.type('application/json');
            return send.call(this, body);
        }
        if (Buffer.isBuffer(body)) {
            try {
                body = legacyReplyFromPacket(body);
            } catch (error) {
                next(error);
                return this;
            }
            this.type('application/json');
        }
        return send.call(this, body);
    };
    if (req.app?.locals?.legacyTsugu === true) {
        runWithLegacyReplyFormat(true, () => next());
        return;
    }
    next();
};

export function createLegacyTsuguApp(
    originalRoutes: Record<string, RequestHandler>,
    extensionRoutes: Record<string, RequestHandler> = {},
): express.Express {
    const app = express();
    app.locals.legacyTsugu = true;
    app.use(logLegacyAccess, jsonRequestBodyMiddleware, sendLegacyReply);
    for (const [path, router] of Object.entries(originalRoutes)) app.use(path, normalizeLegacyRequest, router);
    for (const [path, router] of Object.entries(extensionRoutes)) app.use(path, router);
    return app;
}
