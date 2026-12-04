const path = require('path');
if (!__dirname.toLowerCase().includes(`${path.sep}dist`)) {
  require('ts-node').register({ transpileOnly: true });
  require('tsconfig-paths/register');
}
const { drawEventList,initForWorker } = require('@/view/eventList');
//import { card } from '@/components/card';

module.exports = async function (task) {
  return await drawEventList(
    task.matches,
    task.displayedServerList,
    task.compress,
    task.mainAPI,
    task.mainServer,
    task.feverSkill
  );
};

module.exports.initWorker = async function () {
  await initForWorker();
};
