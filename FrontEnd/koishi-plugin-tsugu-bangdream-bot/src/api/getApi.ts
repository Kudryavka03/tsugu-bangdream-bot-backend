// @ts-nocheck
import axios from "axios";
import { requestWithTiming } from './requestWithTiming';
export async function callAPIAndCacheResponse(url, cacheTime = 0) {
    const response = await requestWithTiming('GET', url, () => axios.get(url));
    return response.data;
}
