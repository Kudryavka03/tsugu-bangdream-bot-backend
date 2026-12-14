import { randomUUID } from 'node:crypto';
import express, { Request, Response } from 'express';
import { body } from 'express-validator';
import bodyParser from 'body-parser';
import { UserDB, isPartialTsuguUser, tsuguUser } from '@/database/userDB';
import { Player } from '@/types/Player';
import * as dotenv from 'dotenv';
import { generateVerifyCode } from '@/routers/utils'
import { isServer } from '@/types/Server';
import { middleware } from '@/routers/middleware';
import { logger } from '@/logger';
import { bindingPlayerPromptWaitingTime as bindingWindowMs, serverNameFullList } from '@/config';

dotenv.config();

const router = express.Router();
let userDB: UserDB
if (process.env.LOCAL_DB == 'true') {
    userDB = new UserDB(process.env.MONGODB_URI, process.env.MONGODB_DATABASE_NAME);
    logger('userDB', '已启用用户数据库');
}

router.use(bodyParser.json());

// 查询或创建用户
router.post('/getUserData',
    [
        body('platform').isString(),
        body('userId').isString(),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { platform, userId } = req.body;

        //检查参数
        try {
            let user = await userDB.getUser(platform, userId);
            if (user == null) {
                user = await userDB.createUser(platform, userId);
            }
            res.json({
                status: 'success',
                data: user
            });
        }
        catch (error) {
            res.status(500).json({ status: 'failed', data: `错误: ${error.message}` });
        }
    }
);

// 修改用户数据
router.post('/changeUserData',
    [
        body('platform').isString(),
        body('userId').isString(),
        body('update').custom(isPartialTsuguUser),
    ],
    middleware,
    async (req: Request, res: Response) => {
        const { platform, userId, update } = req.body;
        //检查参数
        try {
            const updateData = update as Partial<tsuguUser>;
            await userDB.updateUser(platform, userId, updateData);
            res.json({ status: 'success' });
        } catch (error) {
            res.status(500).json({ status: 'failed', data: `错误: ${error.message}` });
        }
    }
);

interface PendingBinding {
    bindingId: string;
    action?: 'bind' | 'unbind';
    verifyCode: number;
    expiresAt: number;
    receivedId: boolean;
    verifying: boolean;
    timer: NodeJS.Timeout;
}

const bindings = new Map<string, PendingBinding>();
const bindingKey = (platform: string, userId: string) => JSON.stringify([platform, userId]);

function clearBinding(key: string) {
    const binding = bindings.get(key);
    if (binding) clearTimeout(binding.timer);
    bindings.delete(key);
}

function activeBinding(key: string) {
    const binding = bindings.get(key);
    if (binding && Date.now() >= binding.expiresAt) {
        clearBinding(key);
        return undefined;
    }
    return binding;
}

function expired(res: Response) {
    return res.status(409).json({ status: 'failed', reason: 'EXPIRED', data: '错误: 请先请求验证码' });
}

router.post('/bindPlayerRequest',
    [
        body('platform').isString(),
        body('userId').isString(),
        body('bindingAction').optional().isString().isIn(['bind', 'unbind']),
    ],
    middleware,
    (req, res) => {
        const { platform, userId, bindingAction } = req.body;
        const key = bindingKey(platform, userId);
        clearBinding(key);
        const bindingId = randomUUID();
        const verifyCode = generateVerifyCode();
        const expiresAt = Date.now() + bindingWindowMs;
        const timer = setTimeout(() => bindings.delete(key), bindingWindowMs).unref();
        bindings.set(key, {
            bindingId, action: bindingAction, verifyCode, expiresAt, timer,
            receivedId: false, verifying: false,
        });
        res.json({ status: 'success', data: { verifyCode, bindingId, expiresAt } });
    }
);

router.post('/cancelPlayerBinding',
    [
        body('platform').isString(),
        body('userId').isString(),
        body('bindingId').isString().notEmpty(),
    ],
    middleware,
    (req, res) => {
        const { platform, userId, bindingId } = req.body;
        const key = bindingKey(platform, userId);
        const binding = activeBinding(key);
        if (!binding || binding.bindingId !== bindingId || binding.action === 'unbind') return expired(res);
        clearBinding(key);
        res.json({ status: 'success', data: '已取消本次绑定' });
    }
);

router.post('/bindPlayerVerification',
    [
        body('platform').isString(),
        body('userId').isString(),
        body('server').custom(isServer),
        body('playerId').custom(value =>
            (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
            Number.isSafeInteger(Number(value)) && Number(value) > 0),
        body('bindingAction').isString().isIn(['bind', 'unbind']),
        body('bindingId').optional().isString().notEmpty(),
    ],
    middleware,
    async (req, res) => {
        const { platform, userId, server, bindingAction, bindingId } = req.body;
        const playerId = Number(req.body.playerId);
        const key = bindingKey(platform, userId);
        const binding = activeBinding(key);
        // 旧版发码时未传操作类型，可以继续不传 bindingId。新版须匹配同一次请求及操作。
        if (!binding || (binding.action && binding.action !== bindingAction) ||
            ((binding.action || bindingId !== undefined) && bindingId !== binding.bindingId)) return expired(res);
        if (binding.verifying) return res.status(409).json({ status: 'failed', data: '正在验证玩家信息，请稍后重试' });

        // 首次提交 ID 后固定保留十分钟。重输、切服、重新验证均不续期。
        if (bindingAction === 'bind' && !binding.receivedId) {
            binding.receivedId = true;
            binding.expiresAt = Date.now() + bindingWindowMs;
            binding.timer.refresh();
        }
        binding.verifying = true;
        const player = new Player(playerId, server);
        try {
            await player.initFull(false, 3);
        } catch {
            player.initError = true;
        } finally {
            binding.verifying = false;
        }
        // 获取游戏资料期间可能已取消、过期或重新发码。
        if (activeBinding(key) !== binding) return expired(res);
        if (!player.isExist && (!player.initError || player.notFound)) {
            return res.status(422).json({
                status: 'failed', reason: 'PLAYER_NOT_FOUND',
                data: `错误: 该服务器 (${serverNameFullList[server]}) 不存在该玩家ID: ${playerId}`,
            });
        }
        if (player.initError || !player.profile) {
            return res.status(422).json({
                status: 'failed', reason: 'LOOKUP_FAILED', data: `错误: 查询玩家时发生错误: ${playerId}`,
            });
        }
        const name = player.profile.mainUserDeck?.deckName ?? '';
        const introduction = player.profile.introduction ?? '';
        const code = String(binding.verifyCode);
        if (name !== code && introduction !== code) {
            const text = `错误: \n评论为: "${introduction}", \n卡组名为: "${name}", \n都与验证码不匹配`;
            return res.status(422).json({ status: 'failed', reason: 'CODE_MISMATCH', data: text });
        }

        // 先消费本次验证码，避免重复请求写入两次或写入完成时误删后续验证码。
        clearBinding(key);
        try {
            const result = await userDB.updateUserPlayerList(platform, userId, bindingAction, { playerId, server }, true);
            if (result.status === 'failed') return res.status(422).json({ status: 'failed', data: `错误: ${result.data}` });
            res.json(result);
        } catch (error) {
            res.status(500).json({ status: 'failed', data: `错误: ${error.message}` });
        }
    }
);

export { router as userRouter }
