import * as XLSX from 'xlsx';
import * as fs from 'fs';
import * as path from 'path';
import { logger } from '@/logger';

interface ExcelCacheEntry {
    signature: string;
    mtimeMs: number;
    size: number;
    rows: any[];
}

const excelFileCache = new Map<string, ExcelCacheEntry>();

function normalizeExcelCacheKey(filePath: string): string {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function parseExcelBuffer(buffer: Buffer): { sheetNames: string[]; rows: any[] } {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
        throw new Error('Invalid xlsx buffer: missing OOXML ZIP signature');
    }
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
        throw new Error('Invalid xlsx buffer: no worksheets found');
    }
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) {
        throw new Error(`Invalid xlsx buffer: worksheet "${sheetName}" is missing`);
    }
    const rows = XLSX.utils.sheet_to_json(worksheet);
    return { sheetNames: workbook.SheetNames, rows };
}

export function clearExcelFileCache(filePath?: string): void {
    if (filePath === undefined) {
        excelFileCache.clear();
        return;
    }
    excelFileCache.delete(normalizeExcelCacheKey(filePath));
}
export async function readJSON(filepath: string): Promise<object> {//读取json文件子程序，返回json数据  
    var promise: object = new Promise(function (resolve, reject) {
        var rawdata = fs.readFileSync(filepath);
        var rawstring = rawdata.toString();
        var data: object = JSON.parse(rawstring);
        resolve(data);
    })
    return promise
}
export async function readJSONFromBuffer(buffer: Buffer): Promise<object> {//读取json文件子程序，返回json数据
    var rawstring = buffer.toString();
    var data: object = JSON.parse(rawstring);
    return data;
}

export async function writeJSON(filepath: string, data: object) {//写入json文件子程序
    var rawdata = JSON.stringify(data);
    fs.writeFileSync(filepath, rawdata);
}

export async function readExcelFile(filePath: string): Promise<any[] | null> {
    const cacheKey = normalizeExcelCacheKey(filePath);
    const stat = await fs.promises.stat(filePath);
    const signature = `${stat.mtimeMs}:${stat.size}`;
    const cached = excelFileCache.get(cacheKey);
    if (cached && cached.signature === signature) {
        return null;
    }

    const buffer = await fs.promises.readFile(filePath);
    const { rows } = parseExcelBuffer(buffer);
    logger(
        'readExcelFile',
        `${path.basename(filePath)} Need to Update. CacheTime：${cached?.mtimeMs ?? null} File Time:${stat.mtimeMs}`
    );
    excelFileCache.set(cacheKey, {
        signature,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        rows,
    });
    return rows;
}

export async function readExcelFileForOther(filePath: string): Promise<any[] | null> {
    return readExcelFile(filePath);
}

export async function readExcelFileLatest(filePath: string): Promise<any[]> {
    const updated = await readExcelFile(filePath);
    if (updated !== null) {
        return updated;
    }
    return excelFileCache.get(normalizeExcelCacheKey(filePath))?.rows ?? [];
}



//将string[]转变为number[]
export function stringToNumberArray(stringArray: Array<string | number | null | undefined>): Array<number | null> {
    let numberArray: Array<number | null> = []
    for (let i = 0; i < stringArray.length; i++) {
        const value = stringArray[i]
        if (value == null || (typeof value === 'string' && value.trim() === '')) {
            numberArray.push(null)
        }
        else {
            const num = Number(value)
            numberArray.push(Number.isFinite(num) ? num : null)
        }
    }
    return numberArray
}

export function formatNumber(num: number, length: number): string {
    // 将数字转换为字符串
    const str = num.toString();

    // 如果字符串长度小于3，前面补0直到长度为3
    if (str.length < length) {
        return str.padStart(length, '0');
    }

    return str;
}

//栈函数
export class Stack<T> {
    stack: T[];
    private maxLength: number;

    constructor(maxLength: number) {
        this.stack = [];
        this.maxLength = maxLength;
    }

    push(item: T): void {
        this.stack.unshift(item); // 将新元素插入到堆栈的最前面

        if (this.stack.length > this.maxLength) {
            this.stack.pop(); // 如果堆栈长度超过指定的最大长度，自动弹出最后一个元素
        }
    }

    pop(): T | undefined {
        return this.stack.shift(); // 弹出并返回最前面的元素
    }

    isEmpty(): boolean {
        return this.stack.length === 0;
    }

    size(): number {
        return this.stack.length;
    }

    clear(): void {
        this.stack = [];
    }
}