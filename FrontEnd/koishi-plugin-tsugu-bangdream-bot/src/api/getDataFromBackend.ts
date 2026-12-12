// @ts-nocheck
import * as koishi_1 from "koishi";
import { requestWithTiming } from './requestWithTiming';
export const getDataFromBackendLogger = new koishi_1.Logger('tsugu-getDataFromBackend');
export async function getDataFromBackend(url, data) {
    const result = await requestWithTiming('POST', url, (client) => client.post(url, data), getDataFromBackendLogger, data);
    if (result?.data?.status != 'success') {
        return {};
    }
    //console.log(result.data.data)
    return result.data.data;
}
