import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import { middleware } from '@/routers/middleware';
import { listToBase64, ReplyItem } from '@/routers/utils';
import { resolveResourceQuery } from '@/types/Resource';
import type { ResourceFetchDeps } from '@/types/ResourceExplorer';
import { isServer, isServerList, Server } from '@/types/Server';
import { drawResourceList } from '@/view/resourceList';

const router = express.Router();

export interface CommandSearchResourceOutcome {
    items: ReplyItem[];
    informational: boolean;
}

export async function commandSearchResourceWithMeta(
    text = '',
    mainServer?: Server,
    displayedServerList?: Server[],
    explicitServer?: Server,
    explicitPage?: number,
    compress = true,
    deps?: ResourceFetchDeps,
): Promise<CommandSearchResourceOutcome> {
    const resolved = await resolveResourceQuery(
        text ?? '',
        {
            mainServer,
            displayedServerList,
            explicitServer,
            explicitPage,
        },
        deps,
    );

    if (resolved.kind === 'guide' || resolved.kind === 'excluded' || resolved.kind === 'directory') {
        return { items: [resolved.text], informational: true };
    }
    if (resolved.kind === 'error') {
        return { items: [resolved.text], informational: false };
    }
    if (resolved.kind === 'images') {
        const items: ReplyItem[] = resolved.note
            ? [...resolved.buffers, resolved.note]
            : resolved.buffers;
        return { items, informational: false };
    }

    const listItems = await drawResourceList(resolved.entries, {
        page: resolved.page,
        subtitle: resolved.subtitle,
        tips: resolved.tips,
        compress,
        deps,
    });
    return { items: listItems, informational: false };
}

export async function commandSearchResource(
    text = '',
    mainServer?: Server,
    displayedServerList?: Server[],
    explicitServer?: Server,
    explicitPage?: number,
    compress = true,
    deps?: ResourceFetchDeps,
): Promise<ReplyItem[]> {
    const outcome = await commandSearchResourceWithMeta(
        text,
        mainServer,
        displayedServerList,
        explicitServer,
        explicitPage,
        compress,
        deps,
    );
    return outcome.items;
}

router.post(
    '/',
    [
        body('text').optional().isString(),
        body('mainServer').optional().custom(isServer),
        body('displayedServerList').optional().custom(isServerList),
        body('server').optional().custom(isServer),
        body('page').optional().isInt({ min: 1 }),
        body('compress').optional().isBoolean(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { text, mainServer, displayedServerList, server, page, compress } = req.body;
        try {
            const parsedPage = page !== undefined ? Number(page) : undefined;
            const outcome = await commandSearchResourceWithMeta(
                text ?? '',
                mainServer,
                displayedServerList,
                server,
                parsedPage,
                compress ?? true,
            );
            if (outcome.informational) {
                res.locals.skipErrorPage = true;
            }
            res.send(listToBase64(outcome.items));
        } catch (e) {
            console.log(e);
            res.status(500).json({ status: 'failed', data: '内部错误' });
        }
    },
);

export { router as searchResourceRouter };
