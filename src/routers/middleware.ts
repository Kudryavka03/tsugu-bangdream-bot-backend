import type { IncomingMessage } from 'node:http';
import express, { Request, Response, NextFunction, RequestHandler } from 'express';
import { validationResult } from 'express-validator';
import { formatLogTime, logger } from '@/logger';

// Express 4 can populate req.body with {} even when the request is empty.
const requestsWithJsonBody = new WeakSet<IncomingMessage>();

// Team requests can contain binding details, card inventories and shareable calculation IDs.
function isTeamRequest(req: Request) {
    return /^\/(?:calcResult|teamBuildDetail)(?:\/|$)/i.test(req.baseUrl + req.path);
}

// The high-frequency cutoff feed is mounted on both HTTP listeners.
export function isCutoffAppendRequest(req: Request) {
    return req.method === 'POST' && /^\/cutoffCache\/append\/?$/i.test(req.baseUrl + req.path);
}

export const jsonRequestBodyMiddleware: RequestHandler[] = [
    express.json({
        verify(req, _res, body) {
            if (body.length > 0) requestsWithJsonBody.add(req);
        },
    }),
    (req, _res, next) => {
        if (requestsWithJsonBody.delete(req) && !isTeamRequest(req) && !isCutoffAppendRequest(req)) {
            let body: string;
            try {
                body = JSON.stringify(req.body, (key, value) =>
                    key === 'bandoriStationToken' || key === 'bindingId' || key === 'binding' ? '[REDACTED]' : value);
            } catch {
                body = '[Unserializable JSON]';
            }
            logger('Request Body', `${req.method} ${JSON.stringify(req.path)} body=${body}`);
        }
        next();
    },
];

export const middleware = (req: Request, res: Response, next: NextFunction) => {
    const quiet = isCutoffAppendRequest(req);
    const requestTime = Date.now();
    if (!quiet) console.log(`[${formatLogTime(requestTime)}] [Request] ${req.ip} ${req.baseUrl}${req.path}`);

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        const details = errors.array();
        console.log(`[${formatLogTime()}] [Validation Failed] ${req.ip} ${req.baseUrl}${req.path}`,
            isTeamRequest(req) ? `${details.length} error(s)` : details);
        return res.status(400).send({ status: 'failed', data: `参数错误`, error: details });
    }
    if (quiet) return next();

    // 保存原始的 send 方法
    const originalSend = res.send;

    let isLogged = false;// 用于记录是否已经发送响应

    // 重写 send 方法
    res.send = function (body?: any) {
        if (!isLogged) {
            isLogged = true;
            const responseTime = Date.now();
            const responseTimeString = formatLogTime(responseTime);
            const duration = responseTime - requestTime;
            //size of response MB
            //const size = Buffer.byteLength(JSON.stringify(body)) / 1024 / 1024;
            const size = getBodyByteLength(body)/ 1024 / 1024
            console.log(`[${responseTimeString}] [Response] ${req.ip} ${req.baseUrl}${req.path} ${size.toFixed(2)}MB ${duration}ms`);
        }
        //res.setHeader('Content-Type', 'application/msgpack');
        // 调用原始的 send 方法，确保响应正常发送
        return originalSend.call(this, body);
    };

    next();
};
function getBodyByteLength(body: any): number {
    if (body == null) {
        return 0;
    }

    if (Buffer.isBuffer(body)) {
        return body.length;
    }

    if (body instanceof Uint8Array) {
        return body.byteLength;
    }

    if (typeof body === 'string') {
        return Buffer.byteLength(body);
    }

    return Buffer.byteLength(JSON.stringify(body));
}
