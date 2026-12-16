import { DownloadTask, type DownloadTaskOptions, type ZipEntryWriter } from "./task";
import type { DownloadItem } from "./types";
import { ZipWriter, BlobWriter, BlobReader } from "@zip.js/zip.js";

/**
 * 下载器配置：控制并发数与单任务分片配置。
 */
export type DownloaderOptions = {
    /** 最大并发下载数 */
    maxConcurrentDownloads: number;
    /** 传递给 DownloadTask 的配置 */
    taskOptions: DownloadTaskOptions;
}

export const DEFAULT_DOWNLOADER_OPTIONS: DownloaderOptions = {
    maxConcurrentDownloads: 3,
    taskOptions: {
        maxThreads: 3,
        chunkSize: 1024 * 1024 * 2 // 2MB per chunk
    },
}

/**
 * 新版下载分块队列管理管理器：
 * - 维护任务队列，包含打入 Zip 的动作
 * - 按并发限制启动下载，串行写入 Zip 以控制内存占用
 * - 支持全局统一取消与幂等导出
 */
export class Downloader {
    /** 等待下载的任务队列 */
    private queue: DownloadItem[] = [];
    /** 正在执行的任务实例列表 */
    private downloadInstances: DownloadTask[] = [];
    private isRunning: boolean = false;
    private blobWriter: BlobWriter | null = new BlobWriter("application/zip");
    private zipWriter: ZipWriter<Blob> | null;
    private zipWriteChain: Promise<void> = Promise.resolve();
    private archiveBlob: Blob | null = null;
    private finalizePromise: Promise<Blob | null> | null = null;
    private finish: boolean = false;
    private cancelled: boolean = false;

    private readonly entryWriter: ZipEntryWriter = {
        addBlob: async (fileDirectory: string, blob: Blob) => {
            await this.enqueueZipWrite(async (zipWriter) => {
                await zipWriter.add(fileDirectory, new BlobReader(blob), { level: 0 });
            });
        },
        addStream: async (fileDirectory: string, stream: ReadableStream<Uint8Array>) => {
            await this.enqueueZipWrite(async (zipWriter) => {
                await zipWriter.add(fileDirectory, stream, { level: 0 });
            });
        },
    };

    constructor(private readonly options: DownloaderOptions = DEFAULT_DOWNLOADER_OPTIONS) {
        // Bilibili media assets (PNG/WebP/GIF/MP4) are already compressed; STORE (level 0)
        // avoids heavy DEFLATE CPU/RAM buffers and zip.js Web Worker overhead on iOS Safari.
        this.zipWriter = new ZipWriter<Blob>(this.blobWriter!, {
            level: 0,
            useWebWorkers: false,
            bufferedWrite: false,
        });
    }

    private enqueueZipWrite(task: (zipWriter: ZipWriter<Blob>) => Promise<void>): Promise<void> {
        const next = this.zipWriteChain.then(async () => {
            if (this.cancelled) {
                throw new Error("Task Cancelled");
            }
            if (!this.zipWriter) {
                throw new Error("ZipWriter is already closed or not initialized.");
            }
            await task(this.zipWriter);
        });
        this.zipWriteChain = next.catch(() => {});
        return next;
    }

    /** 添加单个下载任务到队列 */
    public addDownload(item: DownloadItem) {
        this.queue.push(item);
    }

    /** 批量添加下载任务 */
    public addDownloads(items: DownloadItem[]) {
        items.forEach(item => this.addDownload(item));
    }

    /** 直接混入本地原始数据到最终的 Zip 中 */
    public async addRawData(fileDirectory: string, blob: Blob) {
        await this.entryWriter.addBlob(fileDirectory, blob);
    }

    /**
     * 启动下载流程
     */
    public async startDownloads() {
        if (this.isRunning) {
            return;
        }

        this.isRunning = true;

        const o = this.options;
        const concurrency = Math.max(1, Math.floor(o.maxConcurrentDownloads || 1));
        const workerCount = Math.min(concurrency, this.queue.length);

        try {
            const workers = Array.from({ length: workerCount }, () => this.startNextDownload());
            await Promise.all(workers);
            await this.zipWriteChain;
        } finally {
            this.isRunning = false;
            this.finish = true;
        }
    }

    /**
     * 将下载的内容保存为 Zip Blob，并彻底关闭 writer（幂等，可重复获取缓存的 Blob）。
     */
    public async save(): Promise<Blob | null> {
        if (this.archiveBlob) {
            return this.archiveBlob;
        }
        if (this.finalizePromise) {
            return this.finalizePromise;
        }
        if (!this.finish || this.cancelled || !this.zipWriter || !this.blobWriter) {
            return null;
        }

        const zipWriter = this.zipWriter;
        const blobWriter = this.blobWriter;

        this.finalizePromise = (async () => {
            await this.zipWriteChain;
            if (this.cancelled) {
                return null;
            }
            await zipWriter.close();
            const blob = await blobWriter.getData();
            this.archiveBlob = blob;
            this.blobWriter = null;
            this.zipWriter = null;
            return blob;
        })().finally(() => {
            this.finalizePromise = null;
        });

        return this.finalizePromise;
    }

    /**
     * 检查是否所有下载任务都已完成（无论成功或失败）。
     */
    public isFinish(): boolean {
        return this.finish;
    }

    /**
     * 取消全部下载：
     * - 关闭所有活跃任务
     * - 清空剩余队列
     */
    public cancelAllDownloads() {
        this.cancelled = true;
        this.downloadInstances.forEach(instance => instance.shutdown());
        this.queue = [];
    }

    /**
     * 释放所有内部引用，便于回收大体积 Blob 内存
     */
    public dispose() {
        this.cancelAllDownloads();
        this.archiveBlob = null;
        this.zipWriter = null;
        this.blobWriter = null;
    }

    /**
     * worker 主循环：持续从队列中取任务并下载流打入 zip
     */
    private async startNextDownload() {
        const o = this.options;
        while (this.queue.length > 0 && !this.cancelled) {
            const taskItem = this.queue.shift()!;

            if (!this.zipWriter) {
                throw new Error("ZipWriter is already closed or not initialized.");
            }

            const taskOpts = {
                ...o.taskOptions,
                onProgress: taskItem.OnProgress
            };

            const task = new DownloadTask(
                this.entryWriter,
                taskItem.FileFullDirectory,
                taskItem.Url,
                taskOpts
            );

            this.downloadInstances.push(task);

            try {
                await task.download();
                taskItem.OnSuccess?.();
            } catch (error) {
                taskItem.OnFailed?.(error);
            } finally {
                const idx = this.downloadInstances.indexOf(task);
                if (idx !== -1) {
                    this.downloadInstances.splice(idx, 1);
                }
            }
        }
    }
}
