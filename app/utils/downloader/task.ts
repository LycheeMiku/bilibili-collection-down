import { HTTPError } from "~/utils/downloader/error";
import { type ChunkStorage, createChunkStorage } from "~/utils/downloader/cacheStorage";
import { createApiResponseError } from "~/utils/apiError";

export type DownloadTaskOptions = {
    maxThreads: number;
    chunkSize: number;
    onProgress?: (loaded: number, total: number) => void;
    maxRetries?: number;
}

export interface ZipEntryWriter {
    addBlob(fileDirectory: string, blob: Blob): Promise<void>;
    addStream(fileDirectory: string, stream: ReadableStream<Uint8Array>): Promise<void>;
}

class RangeUnsupportedError extends Error {
    constructor() {
        super('Range requests are not supported for this resource');
        this.name = 'RangeUnsupportedError';
    }
}

function getRetryDelayMs(attempt: number): number {
    return Math.min(2500, 300 * (2 ** attempt));
}

function sleepWithAbort(delayMs: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
        return Promise.reject(new Error('Task Cancelled'));
    }
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, delayMs);
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error('Task Cancelled'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

export class DownloadTask {
    private readonly signal = new AbortController();
    private storage: ChunkStorage | null = null;
    private taskId = `task_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    public constructor(
        private entryWriter: ZipEntryWriter,
        private FileFullDirectory: string,
        private URL: string,
        private options: DownloadTaskOptions,
    ) {}

    public shutdown() {
        this.signal.abort('Task Cancelled');
    }

    // Only support same-origin due to security
    private async getFileSize(): Promise<number> {
        let response: Response | null = null;
        try {
            response = await fetch(this.URL, {
                method: 'GET',
                signal: this.signal.signal,
                cache: 'no-store',
                headers: {
                    'Range': 'bytes=0-0'
                }
            });
            if (response.status === 206) {
                const contentRange = response.headers.get('content-range');
                if (contentRange) {
                    // Content-Range pattern: bytes 0-0/123456
                    const match = contentRange.match(/\/(\d+)$/);
                    if (match && match[1]) {
                        return parseInt(match[1], 10);
                    }
                }

                const backupLength = response.headers.get('X-Length-Backup');
                if (backupLength) {
                    const parsed = parseInt(backupLength, 10);
                    if (Number.isFinite(parsed) && parsed > 0) {
                        return parsed;
                    }
                }
            }
            return -1;
        } catch {
            return -1;
        } finally {
            try {
                await response?.body?.cancel();
            } catch {
                // Ignore stream cancel errors
            }
        }
    }

    /*
     * @throw HTTPError
     */
    public async download(): Promise<void> {
        if (this.signal.signal.aborted) {
            throw new Error('Task Cancelled');
        }

        const maxThreads = Math.max(1, Math.floor(this.options.maxThreads || 1));
        const chunkSize = Math.max(64 * 1024, Math.floor(this.options.chunkSize || 1024 * 1024));

        if (maxThreads <= 1) {
            await this.downloadSingleStream();
            return;
        }

        const size = await this.getFileSize();
        if (this.signal.signal.aborted) {
            throw new Error('Task Cancelled');
        }

        if (size <= 0 || size <= chunkSize) {
            await this.downloadSingleStream(size > 0 ? size : undefined);
            return;
        }

        try {
            await this.downloadChunked(size, chunkSize, maxThreads);
        } catch (error) {
            if (error instanceof RangeUnsupportedError && !this.signal.signal.aborted) {
                await this.downloadSingleStream(size);
                return;
            }
            throw error;
        }
    }

    private async downloadSingleStream(knownSize?: number): Promise<void> {
        const maxRetries = this.options.maxRetries ?? 3;
        let lastError: unknown;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (this.signal.signal.aborted) {
                throw new Error('Task Cancelled');
            }
            if (attempt > 0) {
                await sleepWithAbort(getRetryDelayMs(attempt - 1), this.signal.signal);
            }

            let resp: Response;
            try {
                resp = await fetch(this.URL, {
                    signal: this.signal.signal,
                    cache: 'no-store',
                });
            } catch (error) {
                if (this.signal.signal.aborted) throw error;
                lastError = error;
                continue;
            }

            if (!resp.ok) {
                const apiError = await createApiResponseError(resp, '下载资源');
                try {
                    await resp.body?.cancel();
                } catch {
                    // Ignore cancel error
                }
                if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429) {
                    throw apiError;
                }
                lastError = apiError;
                continue;
            }

            try {
                const headerLength = parseInt(resp.headers.get('Content-Length') ?? '', 10);
                const total = Number.isFinite(headerLength) && headerLength > 0
                    ? headerLength
                    : (knownSize && knownSize > 0 ? knownSize : 0);

                let blob: Blob;
                if (resp.body) {
                    const reader = resp.body.getReader();
                    const chunks: Uint8Array<ArrayBuffer>[] = [];
                    let loaded = 0;
                    try {
                        while (true) {
                            if (this.signal.signal.aborted) {
                                await reader.cancel();
                                throw new Error('Task Cancelled');
                            }
                            const { done, value } = await reader.read();
                            if (done) break;
                            if (value && value.byteLength > 0) {
                                // Copy into a clean ArrayBuffer-backed Uint8Array for strict BlobPart compatibility
                                chunks.push(new Uint8Array(value));
                                loaded += value.byteLength;
                                if (total > 0) {
                                    this.options.onProgress?.(Math.min(loaded, Math.max(1, total - 1)), total);
                                } else {
                                    this.options.onProgress?.(50, 100);
                                }
                            }
                        }
                    } finally {
                        reader.releaseLock();
                    }
                    blob = new Blob(chunks);
                    chunks.length = 0;
                } else {
                    blob = await resp.blob();
                    this.options.onProgress?.(95, 100);
                }

                if (this.signal.signal.aborted) {
                    throw new Error('Task Cancelled');
                }
                await this.entryWriter.addBlob(this.FileFullDirectory, blob);
                return;
            } catch (error) {
                if (this.signal.signal.aborted) throw error;
                lastError = error;
            }
        }

        throw lastError instanceof Error
            ? lastError
            : new HTTPError(500, typeof lastError === 'string' && lastError ? lastError : '下载资源失败');
    }

    private async downloadChunked(size: number, chunkSize: number, maxThreads: number): Promise<void> {
        const chunksCount = Math.ceil(size / chunkSize);
        this.storage = await createChunkStorage(this.taskId);

        const chunkAbort = new AbortController();
        const abortFromParent = () => chunkAbort.abort(this.signal.signal.reason ?? 'Task Cancelled');
        this.signal.signal.addEventListener('abort', abortFromParent, { once: true });

        let loadedBytes = 0;
        let currentIndex = 1;
        let firstError: unknown;

        const runWorker = async () => {
            while (!chunkAbort.signal.aborted) {
                const chunkIndex = currentIndex++;
                if (chunkIndex > chunksCount) {
                    return;
                }
                try {
                    const downloadedSize = await this.downloadSubTask(
                        chunkSize,
                        size,
                        chunkIndex,
                        chunkIndex === chunksCount,
                        chunkAbort.signal,
                    );
                    loadedBytes += downloadedSize;
                    this.options.onProgress?.(Math.min(loadedBytes, Math.max(1, size - 1)), size);
                } catch (error) {
                    if (firstError === undefined) {
                        firstError = error;
                    }
                    chunkAbort.abort(error);
                    return;
                }
            }
        };

        try {
            const workerCount = Math.min(maxThreads, chunksCount);
            const workers = Array.from({ length: workerCount }, () => runWorker());
            await Promise.allSettled(workers);

            if (firstError !== undefined) {
                throw firstError;
            }
            if (this.signal.signal.aborted) {
                throw new Error('Task Cancelled');
            }

            let readIndex = 1;
            const storage = this.storage;
            const stream = new ReadableStream<Uint8Array>({
                async pull(controller) {
                    if (readIndex > chunksCount) {
                        controller.close();
                        return;
                    }
                    try {
                        const data = await storage.getChunk(readIndex++);
                        controller.enqueue(data);
                    } catch (error) {
                        controller.error(error);
                    }
                }
            });

            await this.entryWriter.addStream(this.FileFullDirectory, stream);
        } finally {
            this.signal.signal.removeEventListener('abort', abortFromParent);
            if (this.storage) {
                try {
                    await this.storage.clear();
                } catch (clearError) {
                    console.warn(`Failed to clear chunk storage for ${this.taskId}:`, clearError);
                }
                this.storage = null;
            }
        }
    }

    private async downloadSubTask(
        chunkSize: number,
        fileSize: number,
        index: number,
        isLastChunk: boolean,
        signal: AbortSignal,
    ): Promise<number> {
        const start = (index - 1) * chunkSize;
        const end = isLastChunk ? fileSize - 1 : index * chunkSize - 1;
        const maxRetries = this.options.maxRetries ?? 3;
        let lastError: unknown;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (signal.aborted) {
                throw new Error('Task Cancelled');
            }
            if (attempt > 0) {
                await sleepWithAbort(getRetryDelayMs(attempt - 1), signal);
            }

            let resp: Response;
            try {
                resp = await fetch(this.URL, {
                    signal,
                    cache: 'no-store',
                    headers: {
                        'Range': `bytes=${start}-${end}`
                    }
                });
            } catch (error) {
                if (signal.aborted) throw error;
                lastError = error;
                continue;
            }

            if (resp.status === 200) {
                try {
                    await resp.body?.cancel();
                } catch {
                    // Ignore cancel error
                }
                throw new RangeUnsupportedError();
            }

            if (!resp.ok) {
                const apiError = await createApiResponseError(resp, `下载分片 ${index}`);
                try {
                    await resp.body?.cancel();
                } catch {
                    // Ignore cancel error
                }
                if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429) {
                    throw apiError;
                }
                lastError = apiError;
                continue;
            }

            try {
                const buf = await resp.arrayBuffer();
                if (buf.byteLength === 0) {
                    lastError = new Error(`分片 ${index} 返回空内容`);
                    continue;
                }
                if (signal.aborted) {
                    throw new Error('Task Cancelled');
                }
                if (this.storage) {
                    await this.storage.writeChunk(index, new Uint8Array(buf));
                }
                return buf.byteLength;
            } catch (error) {
                if (signal.aborted) throw error;
                lastError = error;
            }
        }

        throw lastError instanceof Error
            ? lastError
            : new Error(typeof lastError === 'string' && lastError ? lastError : `下载分片 ${index} 失败`);
    }
}
