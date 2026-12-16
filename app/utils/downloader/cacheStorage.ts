export interface ChunkStorage {
    writeChunk(index: number, data: Uint8Array): Promise<void>;
    getChunk(index: number): Promise<Uint8Array>;
    clear(): Promise<void>;
}

let opfsWritableSupportPromise: Promise<boolean> | null = null;

export function isOPFSWritableSupported(): Promise<boolean> {
    if (!opfsWritableSupportPromise) {
        opfsWritableSupportPromise = (async () => {
            if (
                typeof navigator === 'undefined'
                || typeof navigator.storage?.getDirectory !== 'function'
                || typeof FileSystemFileHandle === 'undefined'
                || typeof FileSystemFileHandle.prototype?.createWritable !== 'function'
            ) {
                return false;
            }
            try {
                const root = await navigator.storage.getDirectory();
                return Boolean(root);
            } catch {
                return false;
            }
        })();
    }
    return opfsWritableSupportPromise;
}

export class OPFSChunkStorage implements ChunkStorage {
    private dirPromise: Promise<FileSystemDirectoryHandle> | null = null;
    private hasCreatedDir = false;

    constructor(private dirPattern: string) {}

    private getDir() {
        if (!this.dirPromise) {
            this.dirPromise = navigator.storage.getDirectory()
                .then(async (root) => {
                    const dir = await root.getDirectoryHandle(this.dirPattern, { create: true });
                    this.hasCreatedDir = true;
                    return dir;
                });
        }
        return this.dirPromise;
    }

    async writeChunk(index: number, data: Uint8Array) {
        const dir = await this.getDir();
        const fileHandle = await dir.getFileHandle(`chunk_${index}`, { create: true });
        if (typeof fileHandle.createWritable !== 'function') {
            throw new Error('OPFS FileSystemFileHandle.createWritable is not supported in this browser');
        }
        const writable = await fileHandle.createWritable();
        try {
            await writable.write(new Uint8Array(data)); // Force clean Uint8Array wrapper to avoid SharedArrayBuffer issues
            await writable.close();
        } catch (error) {
            try {
                await writable.abort();
            } catch {
                // Ignore abort errors after write failure
            }
            throw error;
        }
    }

    async getChunk(index: number) {
        const dir = await this.getDir();
        const fileHandle = await dir.getFileHandle(`chunk_${index}`);
        const file = await fileHandle.getFile();
        return new Uint8Array(await file.arrayBuffer());
    }

    async clear() {
        if (!this.hasCreatedDir && !this.dirPromise) {
            return;
        }
        this.dirPromise = null;
        this.hasCreatedDir = false;
        try {
            const root = await navigator.storage.getDirectory();
            await root.removeEntry(this.dirPattern, { recursive: true });
        } catch (error) {
            if (error instanceof DOMException && error.name === 'NotFoundError') {
                return;
            }
            throw error;
        }
    }
}

const SHARED_IDB_NAME = 'collection-down-chunk-cache';
const SHARED_IDB_STORE = 'chunks';
let sharedDbPromise: Promise<IDBDatabase> | null = null;

function openSharedChunkDB(): Promise<IDBDatabase> {
    if (sharedDbPromise) return sharedDbPromise;
    if (typeof indexedDB === 'undefined') {
        return Promise.reject(new Error('IndexedDB is not available'));
    }

    sharedDbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(SHARED_IDB_NAME, 1);
        req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(SHARED_IDB_STORE)) {
                req.result.createObjectStore(SHARED_IDB_STORE);
            }
        };
        req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => {
                db.close();
                sharedDbPromise = null;
            };
            db.onclose = () => {
                sharedDbPromise = null;
            };
            resolve(db);
        };
        req.onerror = () => {
            sharedDbPromise = null;
            reject(req.error ?? new Error('Failed to open IndexedDB chunk cache'));
        };
    });
    return sharedDbPromise;
}

export class IDBChunkStorage implements ChunkStorage {
    constructor(private taskPrefix: string) {}

    private getChunkKey(index: number): string {
        return `${this.taskPrefix}:${String(index).padStart(8, '0')}`;
    }

    async writeChunk(index: number, data: Uint8Array) {
        const db = await openSharedChunkDB();
        return new Promise<void>((resolve, reject) => {
            const tx = db.transaction(SHARED_IDB_STORE, 'readwrite');
            tx.objectStore(SHARED_IDB_STORE).put(data, this.getChunkKey(index));
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error('Failed to write chunk to IndexedDB'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write transaction aborted'));
        });
    }

    async getChunk(index: number) {
        const db = await openSharedChunkDB();
        return new Promise<Uint8Array>((resolve, reject) => {
            const tx = db.transaction(SHARED_IDB_STORE, 'readonly');
            const req = tx.objectStore(SHARED_IDB_STORE).get(this.getChunkKey(index));
            req.onsuccess = () => {
                const value = req.result;
                if (value instanceof Uint8Array) {
                    resolve(value);
                } else if (value instanceof ArrayBuffer) {
                    resolve(new Uint8Array(value));
                } else {
                    reject(new Error(`Missing chunk ${index} in IndexedDB cache`));
                }
            };
            req.onerror = () => reject(req.error ?? new Error('Failed to read chunk from IndexedDB'));
        });
    }

    async clear() {
        let db: IDBDatabase;
        try {
            db = await openSharedChunkDB();
        } catch {
            return;
        }
        const range = IDBKeyRange.bound(`${this.taskPrefix}:`, `${this.taskPrefix}:\uffff`);
        return new Promise<void>((resolve, reject) => {
            const tx = db.transaction(SHARED_IDB_STORE, 'readwrite');
            tx.objectStore(SHARED_IDB_STORE).delete(range);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error('Failed to clear chunks from IndexedDB'));
            tx.onabort = () => reject(tx.error ?? new Error('IndexedDB clear transaction aborted'));
        });
    }
}

export class MemoryChunkStorage implements ChunkStorage {
    private chunks = new Map<number, Uint8Array>();

    async writeChunk(index: number, data: Uint8Array) {
        this.chunks.set(index, data);
    }

    async getChunk(index: number) {
        const chunk = this.chunks.get(index);
        if (!chunk) {
            throw new Error(`Missing chunk ${index} in memory cache`);
        }
        return chunk;
    }

    async clear() {
        this.chunks.clear();
    }
}

export async function createChunkStorage(taskId: string): Promise<ChunkStorage> {
    if (await isOPFSWritableSupported()) {
        return new OPFSChunkStorage(taskId);
    }
    try {
        await openSharedChunkDB();
        return new IDBChunkStorage(taskId);
    } catch {
        return new MemoryChunkStorage();
    }
}
