import { NextFunction, Request, Response } from 'express';
import { unpack } from 'msgpackr';
import { logger } from '@/logger';
import { listToBase64 } from '@/routers/utils';
import { classifyErrorMessage, drawErrorPage, ErrorPageCode } from '@/view/errorPage';
import { buildReplyPanel, panelPath, type TextReply } from './replyPanel';

export const DEFAULT_EXCLUDED_PREFIXES = [
    '/fuzzySearch',
    '/user',
    '/station',
    '/teamBuildDetail',
    '/calcResult',
    '/currentEvents',
    '/cutoffCache/append',
    '/cutoffCache/latest',
];

const MAX_INSPECT_MSGPACK_BYTES = 4096;

export interface BotErrorPageMiddlewareOptions {
    excludedPrefixes?: string[];
    renderErrorPage?: typeof drawErrorPage;
}

function isExcludedPath(requestPath: string, excludedPrefixes: string[]): boolean {
    const cleanPath = (requestPath || '/').split('?')[0].toLowerCase();
    return excludedPrefixes.some(prefix => cleanPath === prefix.toLowerCase() || cleanPath.startsWith(prefix.toLowerCase() + '/'));
}

function normalizeHttpErrorMessage(raw: string, statusCode: number): string {
    const trimmed = raw.trim();
    if (!trimmed || /^(服务器)?内部错误$/.test(trimmed)) {
        if (statusCode >= 500) return '服务器内部错误，请稍后重试';
        if (statusCode === 404) return '请求的接口不存在';
        if (statusCode === 403) return '无权访问该接口';
        return '请求参数错误，请检查输入格式';
    }
    if (trimmed === '参数错误') {
        return '请求参数错误，请检查输入格式';
    }
    if (trimmed === '404 Not Found') {
        return '请求的接口不存在';
    }
    const classified = classifyErrorMessage(trimmed);
    return classified.displayMessage || trimmed;
}

function extractMessageFromErrorBody(body: unknown): string {
    if (body == null) return '';

    if (Buffer.isBuffer(body)) {
        if (body.length <= MAX_INSPECT_MSGPACK_BYTES) {
            try {
                const decoded = unpack(body);
                if (Array.isArray(decoded) && decoded.length === 1 && decoded[0]?.type === 'text' && typeof decoded[0].text === 'string') {
                    return decoded[0].text;
                }
            } catch {
                // Not a msgpack reply; fall back to UTF-8 text below.
            }
        }
        return body.toString('utf8');
    }

    if (typeof body === 'string') {
        const trimmed = body.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && typeof parsed.data === 'string') {
                    return parsed.data;
                }
            } catch {
                // Plain text string.
            }
        }
        return trimmed;
    }

    if (typeof body === 'object') {
        const record = body as Record<string, unknown>;
        if (typeof record.data === 'string') return record.data;
        if (typeof record.message === 'string') return record.message;
        if (typeof record.error === 'string') return record.error;
    }

    return String(body);
}

function mapStatusToErrorCode(statusCode: number): ErrorPageCode {
    if (statusCode >= 500) return 500;
    if (statusCode === 404) return 404;
    if (statusCode === 403) return 403;
    return 400;
}

function tryInspectMsgpackSingleText(body: Buffer): string | undefined {
    if (body.length === 0 || body.length > MAX_INSPECT_MSGPACK_BYTES) {
        return undefined;
    }
    try {
        const decoded = unpack(body);
        if (
            Array.isArray(decoded) &&
            decoded.length === 1 &&
            decoded[0] &&
            typeof decoded[0] === 'object' &&
            decoded[0].type === 'text' &&
            typeof decoded[0].text === 'string'
        ) {
            return decoded[0].text;
        }
    } catch {
        return undefined;
    }
    return undefined;
}

export function createBotErrorPageMiddleware(options: BotErrorPageMiddlewareOptions = {}) {
    const excludedPrefixes = options.excludedPrefixes ?? DEFAULT_EXCLUDED_PREFIXES;
    const renderErrorPage = options.renderErrorPage ?? drawErrorPage;

    return function botErrorPageMiddleware(req: Request, res: Response, next: NextFunction) {
        if (req.method !== 'POST') {
            return next();
        }
        const requestPath = req.originalUrl || `${req.baseUrl}${req.path}`;
        if (isExcludedPath(requestPath, excludedPrefixes)) {
            return next();
        }

        const rawSend = res.send.bind(res);
        let handled = false;

        res.send = function (body?: any): Response {
            if (handled || res.locals?.skipErrorPage) {
                return rawSend(body);
            }

            const compress = !(req.body && typeof req.body === 'object' && req.body.compress === false);

            // Path 1: HTTP error status (>= 400, excluding 401 auth errors)
            if (res.statusCode >= 400 && res.statusCode !== 401) {
                handled = true;
                const originalStatus = res.statusCode;
                const code = mapStatusToErrorCode(originalStatus);
                const message = normalizeHttpErrorMessage(extractMessageFromErrorBody(body), originalStatus);

                void renderErrorPage({ message, code, compress })
                    .then(imageBuffer => {
                        if (res.headersSent) return;
                        res.status(200);
                        res.type('application/octet-stream');
                        rawSend(listToBase64([imageBuffer]));
                    })
                    .catch(err => {
                        logger('errorPageMiddleware', err);
                        if (!res.headersSent) {
                            res.status(originalStatus);
                            rawSend(body);
                        }
                    });
                return res;
            }

            // Path 2: HTTP 200 msgpack single-text error reply
            if (res.statusCode === 200 && Buffer.isBuffer(body)) {
                const text = tryInspectMsgpackSingleText(body);
                if (text !== undefined) {
                    const classified = classifyErrorMessage(text);
                    if (classified.isError) {
                        handled = true;
                        void renderErrorPage({
                            message: classified.displayMessage,
                            code: classified.code,
                            compress,
                        })
                            .then(imageBuffer => {
                                if (res.headersSent) return;
                                res.type('application/octet-stream');
                                rawSend(listToBase64([imageBuffer]));
                            })
                            .catch(err => {
                                logger('errorPageMiddleware', err);
                                if (!res.headersSent) {
                                    rawSend(body);
                                }
                            });
                        return res;
                    }
                }
            }

            return rawSend(body);
        };

        next();
    };
}

export const botErrorPageMiddleware = createBotErrorPageMiddleware();

/** Only bot replies participate. The legacy listener and JSON data APIs have their own contracts. */
export function botReplyMiddleware(req: Request, res: Response, next: NextFunction) {
    const path = panelPath(req.path);
    if (req.method !== 'POST' || req.app.locals.legacyTsugu || path === '/searchcomposition' ||
        isExcludedPath(path, DEFAULT_EXCLUDED_PREFIXES)) return next();
    if (req.get('X-Tsugu-Reply-Format') === 'msgpack') return botErrorPageMiddleware(req, res, next);

    res.locals.replyPanelPath = path;
    const send = res.send.bind(res);
    res.send = function (body): Response {
        const status = res.statusCode;
        if (status === 401 || (status !== 200 && status < 400)) return send(body);

        let items: TextReply[];
        if (Buffer.isBuffer(body)) {
            // msgpackr reads binary fields as subarray views. Pass the original
            // packet through byte-for-byte if it contains any media.
            let packet: unknown;
            try {
                packet = unpack(body.subarray());
            } catch {
                return send(body);
            }
            if (!Array.isArray(packet) || !packet.every(item => item?.type === 'text' && typeof item.text === 'string')) {
                return send(body);
            }
            items = packet;
        } else if (Array.isArray(body) && body.every(item => item?.type === 'string' && typeof item.string === 'string')) {
            items = body.map(item => ({ type: 'text', text: item.string }));
        } else if (status >= 400) {
            // Express may pass the body of res.json() as an already-encoded string.
            const message = status >= 500 || req.body === undefined ? '' : extractMessageFromErrorBody(body);
            items = [{ type: 'text', text: normalizeHttpErrorMessage(message, status) }];
        } else {
            return send(body);
        }

        const panel = buildReplyPanel(path, req.body ?? {}, items, status, res.locals.skipErrorPage);
        res.status(200).type('application/json');
        return send(JSON.stringify(panel));
    };
    next();
}
