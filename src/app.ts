process.on('unhandledRejection', (reason, promise) => {
    console.error('[UNHANDLED REJECTION]', reason);
});

process.on('uncaughtException', (err) => {
    console.error('[UNCAUGHT EXCEPTION]', err);
});
import express from 'express';
import { createServer } from 'node:http';
import { gachaSimulateRouter } from '@/routers/gachaSimulate';
import { cardIllustrationRouter } from '@/routers/getCardIllustration';
import { roomListRouter } from '@/routers/roomList';
import { searchCardRouter } from '@/routers/searchCard';
import { searchCharacterRouter } from '@/routers/searchCharacter';
import { searchEventRouter } from '@/routers/searchEvent';
import { eventCalendarRouter } from '@/routers/eventCalendar';
import { searchEventStampRouter, searchStampRouter } from '@/routers/searchStamp';
import { searchResourceRouter } from '@/routers/searchResource';
import {
    searchCardNameRouter,
    searchCharacterNameRouter,
    searchEventNameRouter,
    searchSongNameRouter,
} from '@/routers/searchTextInfo';
import { songAudioRouter } from '@/routers/songAudio';
import { searchGachaRouter } from '@/routers/searchGacha';
import { searchPlayerRouter } from '@/routers/searchPlayer';
import { searchSongRouter } from '@/routers/searchSong';
import { songDiffRouter } from '@/routers/songDiff';
import { songMetaRouter } from '@/routers/songMeta';
import { cutoffDetailRouter } from '@/routers/cutoffDetail';
import { cutoffListOfRecentEventRouter } from '@/routers/cutoffListOfEvent';
import { cutoffAllRouter } from '@/routers/cutoffAll';
import { cutoffSongRouter } from '@/routers/cutoffSong';
import { cutoffBorderRouter } from '@/routers/cutoffBorder';
import { cutoffCacheRouter } from '@/routers/cutoffCache';
import { currentEventsRouter } from '@/routers/currentEvents';
import { songChartRouter } from '@/routers/songChart'; 1
import { userRouter } from '@/routers/user'
import { stationRouter } from '@/routers/station'
import { eventPreviewRouter } from '@/routers/article/eventPreview'
import { eventReportRouter } from '@/routers/article/eventReport'
import { eventStageRouter } from '@/routers/eventStage'
import { createEventSettlementRouter } from '@/routers/eventSettlement';
import { songRandomRouter } from '@/routers/songRandom'
import { calcLoseFireRouter } from '@/routers/calcLoseFire'
import { calcFireBonusRouter } from '@/routers/calcFireBonus'
import { controlScoreRouter } from '@/routers/controlScore'
import { fuzzySearchRouter } from '@/routers/fuzzySearch'
import { topRateDetailRouter } from './routers/topRateDetail';
import { logger } from '@/logger'
import * as dotenv from 'dotenv';
import { canvasPool } from './image/text';
import { teamBuildDetailRouter } from '@/routers/teamBuildDetail'
import { calcResultRouter } from './routers/calcResult';
import { searchCompositionRouter } from '@/routers/searchComposition';
import { searchMonthlyRankingRouter } from '@/routers/searchMonthlyRanking';
import { monthlyRankingCutoffDetailRouter } from '@/routers/monthlyRankingCutoffDetail';
import { monthlyRankingCutoffListOfRecentRouter } from '@/routers/monthlyRankingCutoffListOfRecent';
import { monthlyRankingCutoffAllRouter } from '@/routers/monthlyRankingCutoffAll';
import { monthlyRankingTopRateDetailRouter } from '@/monthlyRanking/routers/monthlyRankingTopRateDetail';
import { monthlyRankingTopRateRankingRouter } from '@/monthlyRanking/routers/monthlyRankingTopRateRanking';
import { monthlyRankingTopTenMinuteSpeedRouter } from '@/monthlyRanking/routers/monthlyRankingTopTenMinuteSpeed';
import { monthlyRankingTopSleepStatRouter } from '@/monthlyRanking/routers/monthlyRankingTopSleepStat';
import { monthlyRankingTopRunningStatusRouter } from '@/monthlyRanking/routers/monthlyRankingTopRunningStatus';
import { monthlyRankingTop10Router } from '@/routers/monthlyRankingTop10';
import { songTop10Router } from '@/routers/songTop10';
import { botReplyMiddleware } from '@/routers/errorPageMiddleware';
import { requestRankingHints } from '@/routers/replyPanel';
import { jsonRequestBodyMiddleware } from '@/routers/middleware';
import { Canvas } from 'skia-canvas';
import { isMainThread } from 'worker_threads';
import { startRemoteConfigSync } from '@/api/configSync';
import { reloadLocalConfigFiles } from '@/types/_Main';
import { warmStampEventIndex } from '@/types/Stamp';
import { warmSongChart } from '@/view/songChart';
import { createLegacyTsuguApp } from '@/routers/legacyTsugu';
import { startSongCutoffSchedule } from '@/api/songCutoffSchedule';
import { startCutoffManagerKeepAlive } from '@/api/cutoffManagerData';
import { startCnDailyCacheRefreshSchedule } from '@/api/cnDailyCacheRefresh';
import { startScoreRangeChartMetaSchedule } from '@/teamBuilder/scoreRangeCharts';



export var LagTimes:number
dotenv.config();


const app = express();

app.use(botReplyMiddleware, jsonRequestBodyMiddleware, requestRankingHints);

const databaseDisabled: express.RequestHandler = (_req, res) => {
    res.status(404).json({ status: 'fail', data: '错误: 服务器未启用数据库' });
};
const localDbEnabled = process.env.LOCAL_DB === 'true';

const originalRoutes = {
    '/gachaSimulate': gachaSimulateRouter,
    '/getCardIllustration': cardIllustrationRouter,
    '/roomList': roomListRouter,
    '/searchCard': searchCardRouter,
    '/searchCharacter': searchCharacterRouter,
    '/searchEvent': searchEventRouter,
    '/searchGacha': searchGachaRouter,
    '/searchPlayer': searchPlayerRouter,
    '/searchSong': searchSongRouter,
    '/songMeta': songMetaRouter,
    '/songChart': songChartRouter,
    '/cutoffDetail': cutoffDetailRouter,
    '/cutoffListOfRecentEvent': cutoffListOfRecentEventRouter,
    '/cutoffAll': cutoffAllRouter,
    '/eventStage': eventStageRouter,
    '/songRandom': songRandomRouter,
    '/fuzzySearch': fuzzySearchRouter,
    '/user': localDbEnabled ? userRouter : databaseDisabled,
    '/station': localDbEnabled ? stationRouter : databaseDisabled,
    ...(process.env.ARTICLE === 'true' && {
        '/eventPreview': eventPreviewRouter,
        '/eventReport': eventReportRouter,
    }),
};

const extensionRoutes = {
    '/eventCalendar': eventCalendarRouter,
    '/searchEventVoice': searchEventStampRouter,
    '/searchStamp': searchStampRouter,
    '/searchEventStamp': searchEventStampRouter,
    '/searchResource': searchResourceRouter,
    '/searchSongName': searchSongNameRouter,
    '/searchEventName': searchEventNameRouter,
    '/searchCardName': searchCardNameRouter,
    '/searchCharacterName': searchCharacterNameRouter,
    '/songAudio': songAudioRouter,
    '/songDiff': songDiffRouter,
    '/cutoffSong': cutoffSongRouter,
    '/cutoffBorder': cutoffBorderRouter,
    '/cutoffCache': cutoffCacheRouter,
    '/currentEvents': currentEventsRouter,
    '/eventSettlement': createEventSettlementRouter(),
    '/calcLoseFire': calcLoseFireRouter,
    '/calcFireBonus': calcFireBonusRouter,
    '/controlScore': controlScoreRouter,
    '/topRateDetail': topRateDetailRouter,
    '/searchComposition': searchCompositionRouter,
    '/searchMonthlyRanking': searchMonthlyRankingRouter,
    '/monthlyRankingCutoffDetail': monthlyRankingCutoffDetailRouter,
    '/monthlyRankingCutoffListOfRecent': monthlyRankingCutoffListOfRecentRouter,
    '/monthlyRankingCutoffAll': monthlyRankingCutoffAllRouter,
    '/monthlyRankingTopRateDetail': monthlyRankingTopRateDetailRouter,
    '/monthlyRankingTopRateRanking': monthlyRankingTopRateRankingRouter,
    '/monthlyRankingTopTenMinuteSpeed': monthlyRankingTopTenMinuteSpeedRouter,
    '/monthlyRankingTopSleepStat': monthlyRankingTopSleepStatRouter,
    '/monthlyRankingTopRunningStatus': monthlyRankingTopRunningStatusRouter,
    '/monthlyRankingTop10': monthlyRankingTop10Router,
    '/songTop10': songTop10Router,
    '/teamBuildDetail': teamBuildDetailRouter,
    '/calcResult': calcResultRouter,
};

for (const [path, router] of Object.entries({ ...originalRoutes, ...extensionRoutes })) app.use(path, router);

const port: number = parseInt(process.env.BACKEND_PORT || '30000');
const legacyPort = Number(process.env.TSUGU_LEGACY_PORT?.trim() || '3001');
const legacyHost = process.env.TSUGU_LEGACY_HOST?.trim() || '0.0.0.0';
const keepAliveTimeout = Number(process.env.TSUGU_HTTP_KEEP_ALIVE_TIMEOUT_MS?.trim() || 60_000);

if (isNaN(port)) {
    logger('expressMainThread', 'port is not a number');
    process.exit(1);
}

// Leave room for the 1-second idle timeout buffer on newer Node.js versions.
const maxKeepAliveTimeout = 2_147_483_647 - 1_000;
if (!Number.isInteger(keepAliveTimeout) || keepAliveTimeout < 0 || keepAliveTimeout > maxKeepAliveTimeout) {
    logger('expressMainThread', `TSUGU_HTTP_KEEP_ALIVE_TIMEOUT_MS must be an integer between 0 and ${maxKeepAliveTimeout}`);
    process.exit(1);
}

if (!Number.isInteger(legacyPort) || legacyPort < 1 || legacyPort > 65_535 || legacyPort === port) {
    logger('expressMainThread', 'TSUGU_LEGACY_PORT must be an integer between 1 and 65535 and differ from BACKEND_PORT');
    process.exit(1);
}

const handleHttpError: express.ErrorRequestHandler = (err, _req, res, _next) => {
    logger('expressMainThread', err);
    if (res.headersSent) return;
    const status = typeof err?.status === 'number' && err.status >= 400 ? err.status : 500;
    const message = status >= 500 ? '内部错误' : err?.type === 'entity.parse.failed' ? '参数错误' : (err?.message || '参数错误');
    res.status(status).json({ status: 'failed', data: message });
};

function finishRoutes(target: express.Express) {
    target.use((_req, res) => res.status(404).send('404 Not Found'));
    target.use(handleHttpError);
}

finishRoutes(app);
createServer({ keepAliveTimeout }, app).listen(port, () => {
    logger(`expressMainThread`, `listening on port ${port}`);
});

const legacyApp = createLegacyTsuguApp(originalRoutes, extensionRoutes);
finishRoutes(legacyApp);
createServer({ keepAliveTimeout }, legacyApp)
    .on('error', error => logger('legacyTsugu', `Failed to listen on ${legacyHost}:${legacyPort}: ${error.message}`))
    .listen(legacyPort, legacyHost, () => logger('legacyTsugu', `listening on ${legacyHost}:${legacyPort}`));
function measureLag(interval = 350) {
    
    let last = Date.now();
  
    setInterval(() => {
        //console.log('canvasPool池长度：' + canvasPool.length)
      const now = Date.now();
      const lag = now - last - interval;
      if (lag > 100) {
        LagTimes = lag
        logger('measureLag','High lag time detected! Current Lag time is:' + lag )
      }
      last = now;
    }, interval);
  }
  
  measureLag();
  if (isMainThread) {
    startSongCutoffSchedule();
    startCutoffManagerKeepAlive();
    startCnDailyCacheRefreshSchedule();
    startScoreRangeChartMetaSchedule();
    void warmSongChart().catch(error => logger('songChart', error));
    startRemoteConfigSync({
      onUpdated: () => reloadLocalConfigFiles(true),
    });
    const stampWarmTimer = setTimeout(() => {
      void warmStampEventIndex();
    }, 5000);
    stampWarmTimer.unref?.();
  }
