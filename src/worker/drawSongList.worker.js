const path = require('path');
if (!__dirname.toLowerCase().includes(`${path.sep}dist`)) {
  require('ts-node').register({ transpileOnly: true });
  require('tsconfig-paths/register');
}

const { drawSongList, initForWorker } = require('@/view/songList');
const { drawEventList } = require('@/view/eventList');
const { drawCardList } = require('@/view/cardList');
const { drawRandomGacha } = require('@/view/gachaSimulate');
const { setMainAPI, setOtherFix } = require('@/types/_Main');


module.exports = async function (task) {
  return await drawSongList(
    task.matches,
    task.displayedServerList,
    task.compress,
    task.message,
    task.mainServer,
    task.feverSkill
  );
};

module.exports.initWorker = async function () {
  await initForWorker();
};

module.exports.drawEventList = async function (task) {
  return await drawEventList(
    task.matches,
    task.displayedServerList,
    task.compress,
    task.mainAPI,
    task.mainServer,
    task.feverSkill
  );
};

module.exports.drawCardList = async function (task) {
  return await drawCardList(
    task.matches,
    task.displayedServerList,
    task.useEasyBG,
    task.compress,
    task.after_training,
    task.mainAPI
  );
};
module.exports.drawRandomGacha = async function (task) {
  return await drawRandomGacha(
    task.gacha,
    task.times,
    task.compress,
    task.apiData,
  );
};
module.exports.setMainApiToWorker = async function (task) {
  return await setMainAPI(
    task.data
  );
};
module.exports.setOtherFixToWorker = async function (task) {
  return await setOtherFix(
    task.data
  );
};
module.exports.dataPrepare = async function (task) {
  const { workerDataInit } = require('@/teamBuilder/dataPrepare');
  return await workerDataInit(
    task.playerId,
    task.mainServer,
    task.eventId,
    task.save,
    task.desc
  );
};
module.exports.warmup  = (t) => { return true; };
