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
import { searchEventVoiceRouter } from '@/routers/searchEventVoice';
import { searchGachaRouter } from '@/routers/searchGacha';
import { searchPlayerRouter } from '@/routers/searchPlayer';
import { searchSongRouter } from '@/routers/searchSong';
import { songDiffRouter } from '@/routers/songDiff';
import { songMetaRouter } from '@/routers/songMeta';
import { cutoffDetailRouter } from '@/routers/cutoffDetail';
import { cutoffListOfRecentEventRouter } from '@/routers/cutoffListOfEvent';
import { cutoffAllRouter } from '@/routers/cutoffAll';
import { cutoffSongRouter } from '@/routers/cutoffSong';
import { cutoffCacheRouter } from '@/routers/cutoffCache';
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
import { botErrorPageMiddleware } from '@/routers/errorPageMiddleware';
import { Canvas } from 'skia-canvas';
import { isMainThread } from 'worker_threads';
import { startRemoteConfigSync } from '@/api/configSync';
import { reloadLocalConfigFiles } from '@/types/_Main';



export var LagTimes:number
dotenv.config();


const app = express();

app.use(botErrorPageMiddleware);
app.use(express.json());

app.use('/gachaSimulate', gachaSimulateRouter);
app.use('/getCardIllustration', cardIllustrationRouter);
app.use('/roomList', roomListRouter);
app.use('/searchCard', searchCardRouter);
app.use('/searchCharacter', searchCharacterRouter);
app.use('/searchEvent', searchEventRouter);
app.use('/eventCalendar', eventCalendarRouter);
app.use('/searchEventVoice', searchEventVoiceRouter);
app.use('/searchGacha', searchGachaRouter);
app.use('/searchPlayer', searchPlayerRouter);
app.use('/searchSong', searchSongRouter);
app.use('/songDiff', songDiffRouter);
app.use('/songMeta', songMetaRouter);
app.use('/songChart', songChartRouter);
app.use('/cutoffDetail', cutoffDetailRouter);
app.use('/cutoffListOfRecentEvent', cutoffListOfRecentEventRouter);
app.use('/cutoffAll', cutoffAllRouter);
app.use('/cutoffSong', cutoffSongRouter)
app.use('/cutoffCache', cutoffCacheRouter)
app.use('/eventStage', eventStageRouter)
app.use('/eventSettlement', createEventSettlementRouter());
app.use('/songRandom', songRandomRouter);
app.use('/fuzzySearch', fuzzySearchRouter);
app.use('/calcLoseFire', calcLoseFireRouter);
app.use('/calcFireBonus', calcFireBonusRouter);
app.use('/controlScore', controlScoreRouter);
app.use('/topRateDetail', topRateDetailRouter);
app.use('/searchComposition', searchCompositionRouter)
app.use('/searchMonthlyRanking', searchMonthlyRankingRouter);
app.use('/monthlyRankingCutoffDetail', monthlyRankingCutoffDetailRouter);
app.use('/monthlyRankingCutoffListOfRecent', monthlyRankingCutoffListOfRecentRouter);
app.use('/monthlyRankingCutoffAll', monthlyRankingCutoffAllRouter);
app.use('/monthlyRankingTopRateDetail', monthlyRankingTopRateDetailRouter);
app.use('/monthlyRankingTopRateRanking', monthlyRankingTopRateRankingRouter);
app.use('/monthlyRankingTopTenMinuteSpeed', monthlyRankingTopTenMinuteSpeedRouter);
app.use('/monthlyRankingTopSleepStat', monthlyRankingTopSleepStatRouter);
app.use('/monthlyRankingTopRunningStatus', monthlyRankingTopRunningStatusRouter);
app.use('/monthlyRankingTop10', monthlyRankingTop10Router);
app.use('/songTop10', songTop10Router);
app.use('/teamBuildDetail', teamBuildDetailRouter);
app.use('/calcResult', calcResultRouter);


if (process.env.LOCAL_DB == 'true') {
    app.use('/user', userRouter);
    app.use('/station', stationRouter);
}
else {
    app.use('/user', (req, res) => {
        res.status(404).send({
            status: 'fail',
            data: '错误: 服务器未启用数据库'
        });
    });
    app.use('/station', (req, res) => {
        res.status(404).send({
            status: 'fail',
            data: '错误: 服务器未启用数据库'
        });
    });
}
if (process.env.ARTICLE == 'true') {
    app.use('/eventPreview', eventPreviewRouter);
    app.use('/eventReport', eventReportRouter);
}

const port: number = parseInt(process.env.BACKEND_PORT || '30000');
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

//404
app.use((req, res) => {
    res.status(404).send('404 Not Found');
});

app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger('expressMainThread', err);
    if (res.headersSent) return;
    const status = typeof err?.status === 'number' && err.status >= 400 ? err.status : 500;
    const message = status >= 500 ? '内部错误' : (err?.message || '参数错误');
    res.status(status).json({ status: 'failed', data: message });
});

createServer({ keepAliveTimeout }, app).listen(port, () => {
    logger(`expressMainThread`, `listening on port ${port}`);
});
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
    startRemoteConfigSync({
      onUpdated: () => reloadLocalConfigFiles(true),
    });
  }
