import {
  chooseUploadStrategy,
  computeMultipartPlan,
  getMediaContentType,
  stripSrtTimestampsToText,
  formatUploadMbProgress,
  shouldAbortStalledUpload,
  R2_MAX_UPLOAD_BYTES
} from './r2Direct';

export type UploadSignEndpointMode = 'recap' | 'movie-recap';

export interface DirectVideoUploadResult {
  strategy: 'r2_presigned_put' | 'r2_multipart' | 'local_direct_stream';
  r2ObjectKey?: string;
  r2Ulid?: string;
  r2PublicUrl?: string;
  localUploadId?: string;
  fileSizeBytes: number;
}

export interface DirectSrtUploadResult {
  strategy: 'r2_presigned_put' | 'local_text';
  r2SrtKey?: string;
  r2SrtUlid?: string;
  srtText: string;
}

export interface R2PublicStatus {
  configured: boolean;
  mode: 'r2_direct' | 'local_stream';
  maxUploadBytes: number;
  multipartThresholdBytes: number;
}

const XHR_DIRECT_TIMEOUT_MS = 7200000; // 2 hours (matches StreamWave timeout: 72e5)
const FORBIDDEN_XHR_HEADERS = new Set(['host', 'content-length', 'origin', 'user-agent']);

function parseJsonTextSafe<T>(rawText: string, fallback: T): T {
  const trimmed = (rawText || '').trim();
  if (!trimmed || trimmed.startsWith('<')) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return fallback;
  }
}

export async function fetchR2PublicStatus(): Promise<R2PublicStatus> {
  try {
    const res = await fetch('/api/r2/status');
    if (res.ok) {
      const text = await res.text();
      const parsed = parseJsonTextSafe<R2PublicStatus | null>(text, null);
      if (parsed && typeof parsed.configured === 'boolean') {
        return parsed;
      }
    }
  } catch {}
  return {
    configured: false,
    mode: 'local_stream',
    maxUploadBytes: R2_MAX_UPLOAD_BYTES,
    multipartThresholdBytes: 50 * 1024 * 1024
  };
}

const R2_STALL_TIMEOUT_MS = 20000; // Abort R2 direct PUT if zero bytes transfer for 20s and fall back cleanly

function xhrUploadBinary(
  url: string,
  method: 'PUT' | 'POST',
  body: Blob | File,
  headers: Record<string, string>,
  onLoadedBytes?: (loaded: number) => void,
  stallTimeoutMs = 0
): Promise<{ status: number; responseText: string; etag?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    xhr.timeout = XHR_DIRECT_TIMEOUT_MS;
    for (const [k, v] of Object.entries(headers)) {
      if (!FORBIDDEN_XHR_HEADERS.has(k.toLowerCase()) && v) {
        xhr.setRequestHeader(k, v);
      }
    }

    let lastLoaded = 0;
    let lastProgressAt = Date.now();
    let settled = false;
    let stallTimer: ReturnType<typeof setInterval> | null = null;
    if (stallTimeoutMs > 0) {
      stallTimer = setInterval(() => {
        if (!settled && shouldAbortStalledUpload(Date.now() - lastProgressAt, stallTimeoutMs)) {
          settled = true;
          if (stallTimer) clearInterval(stallTimer);
          xhr.abort();
          reject(new Error('Direct cloud upload stalled — switching to direct stream'));
        }
      }, 3000);
    }

    const cleanup = () => {
      settled = true;
      if (stallTimer) clearInterval(stallTimer);
    };

    xhr.upload.onprogress = (ev) => {
      if (ev.loaded > lastLoaded) {
        lastLoaded = ev.loaded;
        lastProgressAt = Date.now();
      }
      if (ev.lengthComputable && onLoadedBytes) {
        onLoadedBytes(ev.loaded);
      }
    };
    xhr.onload = () => {
      cleanup();
      const etag = xhr.getResponseHeader('ETag') || xhr.getResponseHeader('etag') || undefined;
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ status: xhr.status, responseText: xhr.responseText || '', etag });
      } else {
        reject(new Error(`Upload failed (${xhr.status}): ${xhr.responseText?.slice(0, 140) || xhr.statusText}`));
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error('Network error during direct upload (check R2 CORS)'));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new Error('Direct upload timed out'));
    };
    xhr.onabort = () => {
      if (!settled) {
        cleanup();
        reject(new Error('Upload aborted'));
      }
    };
    xhr.send(body);
  });
}

const LOCAL_STREAM_SINGLE_MAX_BYTES = 16 * 1024 * 1024; // <=16MB uploads in 1 direct request with zero chunk overhead
const LOCAL_STREAM_CHUNK_BYTES = 8 * 1024 * 1024; // 8MB per chunk
const LOCAL_STREAM_CONCURRENCY = 3; // 3x parallel connections for dramatically faster mobile/fiber upload

async function uploadToLocalDirectStream(
  file: File,
  onProgress?: (pct: number, detail: string) => void
): Promise<DirectVideoUploadResult> {
  const totalBytes = file.size;
  if (totalBytes <= LOCAL_STREAM_SINGLE_MAX_BYTES) {
    const resp = await xhrUploadBinary(
      `/api/upload/local-direct?filename=${encodeURIComponent(file.name)}&offset=0&totalBytes=${totalBytes}`,
      'POST',
      file,
      { 'Content-Type': 'application/octet-stream' },
      (loaded) => {
        if (onProgress && totalBytes > 0) {
          const pct = Math.min(100, Math.round((loaded / totalBytes) * 100));
          onProgress(pct, `Uploading video ${pct}% (${formatUploadMbProgress(loaded, totalBytes)})…`);
        }
      }
    );
    const parsed = parseJsonTextSafe<{ ok?: boolean; localUploadId?: string; error?: string }>(
      resp.responseText,
      {}
    );
    if (!parsed.ok || !parsed.localUploadId) {
      throw new Error(parsed.error || 'Local direct stream upload failed');
    }
    return {
      strategy: 'local_direct_stream',
      localUploadId: parsed.localUploadId,
      fileSizeBytes: totalBytes
    };
  }

  // Step 1: Upload Chunk 0 to initialize file & receive localUploadId
  const chunks: Array<{ index: number; start: number; end: number }> = [];
  for (let start = 0, idx = 0; start < totalBytes; idx++) {
    const end = Math.min(totalBytes, start + LOCAL_STREAM_CHUNK_BYTES);
    chunks.push({ index: idx, start, end });
    start = end;
  }
  const totalChunks = chunks.length;
  const chunkLoaded = new Array<number>(totalChunks).fill(0);
  const startedAt = Date.now();

  const reportAggregateProgress = () => {
    if (!onProgress || totalBytes <= 0) return;
    let sent = 0;
    for (const v of chunkLoaded) sent += v;
    sent = Math.min(totalBytes, sent);
    const pct = Math.min(99, Math.round((sent / totalBytes) * 100));
    const elapsedSec = Math.max(0.5, (Date.now() - startedAt) / 1000);
    const mbps = (sent / (1024 * 1024)) / elapsedSec;
    onProgress(
      pct,
      `Uploading (${pct}% · ${formatUploadMbProgress(sent, totalBytes)} · ${mbps.toFixed(1)} MB/s)…`
    );
  };

  let localUploadId = '';
  const uploadSingleChunk = async (
    c: { index: number; start: number; end: number },
    isParallel: boolean
  ): Promise<string> => {
    const slice = file.slice(c.start, c.end);
    let lastChunkErr: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const query =
        c.index === 0
          ? `filename=${encodeURIComponent(file.name)}&offset=0&totalBytes=${totalBytes}`
          : `uploadId=${encodeURIComponent(localUploadId)}&append=1&parallel=${isParallel ? '1' : '0'}&offset=${c.start}&totalBytes=${totalBytes}&chunkIndex=${c.index}&filename=${encodeURIComponent(file.name)}`;
      try {
        const resp = await xhrUploadBinary(
          `/api/upload/local-direct?${query}`,
          'POST',
          slice,
          { 'Content-Type': 'application/octet-stream' },
          (loaded) => {
            chunkLoaded[c.index] = Math.min(c.end - c.start, loaded);
            reportAggregateProgress();
          }
        );
        const parsed = parseJsonTextSafe<{ ok?: boolean; localUploadId?: string; error?: string }>(
          resp.responseText,
          {}
        );
        if (!parsed.ok || !parsed.localUploadId) {
          throw new Error(parsed.error || `Chunk ${c.index + 1} upload failed`);
        }
        chunkLoaded[c.index] = c.end - c.start;
        reportAggregateProgress();
        return parsed.localUploadId;
      } catch (chunkErr) {
        chunkLoaded[c.index] = 0;
        lastChunkErr = chunkErr instanceof Error ? chunkErr : new Error('Chunk upload failed');
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
        }
      }
    }
    throw lastChunkErr || new Error(`Chunk ${c.index + 1} upload failed`);
  };

  // Upload Chunk 0 first so the file exists on disk
  localUploadId = await uploadSingleChunk(chunks[0], false);

  // Step 2: Upload remaining chunks with 3x parallel workers
  let nextIdx = 1;
  const workerCount = Math.min(LOCAL_STREAM_CONCURRENCY, chunks.length - 1);
  if (workerCount > 0) {
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIdx < chunks.length) {
        const i = nextIdx++;
        await uploadSingleChunk(chunks[i], true);
      }
    });
    await Promise.all(workers);
  }

  onProgress?.(100, `✓ Uploaded (${formatUploadMbProgress(totalBytes, totalBytes)})`);

  return {
    strategy: 'local_direct_stream',
    localUploadId,
    fileSizeBytes: totalBytes
  };
}

/**
 * Uploads a video file directly to Cloudflare R2 via StreamWave-compatible presign routes
 * (`/api/upload/sign` or `/api/movie-recap/upload/sign`) for <=50MB, or presigned
 * R2 Multipart Upload for >50MB up to 2GB. Falls back gracefully to `/api/upload/local-direct`
 * when R2 credentials are not configured yet or CORS rejects browser PUT.
 */
export async function uploadVideoDirect(
  file: File,
  onProgress?: (pct: number, detail: string) => void,
  endpointMode: UploadSignEndpointMode = 'recap',
  useR2Direct = true
): Promise<DirectVideoUploadResult> {
  if (file.size > R2_MAX_UPLOAD_BYTES) {
    throw new Error('Video exceeds maximum 2GB upload limit');
  }

  if (!useR2Direct) {
    return await uploadToLocalDirectStream(file, onProgress);
  }

  const status = await fetchR2PublicStatus();
  const strategy = chooseUploadStrategy(file.size, status.configured);

  if (strategy === 'local_direct_stream') {
    return await uploadToLocalDirectStream(file, onProgress);
  }

  const contentType = getMediaContentType(file.name, file.type || 'video/mp4');

  if (strategy === 'r2_presigned_put') {
    try {
      onProgress?.(2, 'Preparing High-Speed Cloud Upload…');
      const signUrl =
        endpointMode === 'movie-recap' ? '/api/movie-recap/upload/sign' : '/api/upload/sign';
      const presignRes = await fetch(signUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          content_type: contentType,
          size: file.size,
          ...(endpointMode === 'movie-recap' ? { upload_type: 'video' } : {})
        })
      });
      const presignData = (await presignRes.json()) as {
        ok?: boolean;
        ulid?: string;
        key?: string;
        url?: string;
        headers?: Record<string, string>;
        publicUrl?: string;
        error?: string;
      };
      if (!presignRes.ok || !presignData.ok || !presignData.url || !presignData.key) {
        throw new Error(presignData.error || 'Failed to generate R2 presigned URL');
      }

      const uploadHeaders =
        presignData.headers && Object.keys(presignData.headers).length > 0
          ? presignData.headers
          : { 'Content-Type': contentType };

      await xhrUploadBinary(
        presignData.url,
        'PUT',
        file,
        uploadHeaders,
        (loaded) => {
          if (onProgress && file.size > 0) {
            const pct = Math.min(100, Math.round((loaded / file.size) * 100));
            onProgress(
              pct,
              `Uploading to High-Speed Cloud (${pct}% · ${formatUploadMbProgress(loaded, file.size)})…`
            );
          }
        },
        R2_STALL_TIMEOUT_MS
      );

      onProgress?.(100, '✓ Uploaded to High-Speed Cloud!');
      return {
        strategy: 'r2_presigned_put',
        r2ObjectKey: presignData.key,
        r2Ulid: presignData.ulid,
        r2PublicUrl: presignData.publicUrl,
        fileSizeBytes: file.size
      };
    } catch (r2Err) {
      console.warn('[R2 Direct] Falling back to local stream upload:', r2Err);
      return await uploadToLocalDirectStream(file, onProgress);
    }
  }

  // R2 Multipart (> 50MB up to 2GB)
  let activeUploadId = '';
  let activeObjectKey = '';
  try {
    onProgress?.(2, 'Initializing High-Speed Cloud Upload…');
    const createRes = await fetch('/api/r2/multipart/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        contentType,
        sizeBytes: file.size
      })
    });
    const createData = (await createRes.json()) as {
      ok?: boolean;
      uploadId?: string;
      objectKey?: string;
      partSizeBytes?: number;
      error?: string;
    };
    if (!createRes.ok || !createData.ok || !createData.uploadId || !createData.objectKey) {
      throw new Error(createData.error || 'Failed to initialize R2 multipart upload');
    }

    activeUploadId = createData.uploadId;
    activeObjectKey = createData.objectKey;
    const plan = computeMultipartPlan(file.size, createData.partSizeBytes);
    const completedParts: Array<{ PartNumber: number; ETag: string }> = [];
    const partLoadedBytes = new Array<number>(plan.totalParts).fill(0);
    let completedCount = 0;
    let nextPartIdx = 0;

    const emitMultipartProgress = () => {
      const totalLoaded = partLoadedBytes.reduce((sum, n) => sum + n, 0);
      const pct = Math.min(99, Math.round((totalLoaded / Math.max(1, file.size)) * 100));
      onProgress?.(
        pct,
        `Uploading to Cloudflare R2 (${Math.min(plan.totalParts, completedCount + 1)}/${plan.totalParts}) · ${pct}% (${formatUploadMbProgress(totalLoaded, file.size)})…`
      );
    };

    const concurrency = Math.min(3, plan.totalParts);
    const workers = Array.from({ length: concurrency }, async () => {
      while (nextPartIdx < plan.parts.length) {
        const idx = nextPartIdx++;
        const part = plan.parts[idx];
        const signRes = await fetch('/api/r2/multipart/sign-part', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            objectKey: activeObjectKey,
            uploadId: activeUploadId,
            partNumber: part.partNumber
          })
        });
        const signData = (await signRes.json()) as { ok?: boolean; uploadUrl?: string; error?: string };
        if (!signRes.ok || !signData.ok || !signData.uploadUrl) {
          throw new Error(signData.error || `Failed to sign part ${part.partNumber}`);
        }

        const chunkBlob = file.slice(part.startByte, part.endByte);
        const putResult = await xhrUploadBinary(
          signData.uploadUrl,
          'PUT',
          chunkBlob,
          {},
          (loaded) => {
            partLoadedBytes[idx] = Math.min(part.sizeBytes, loaded);
            emitMultipartProgress();
          },
          R2_STALL_TIMEOUT_MS
        );

        partLoadedBytes[idx] = part.sizeBytes;
        completedCount += 1;
        emitMultipartProgress();
        const cleanEtag = (putResult.etag || `"part-${part.partNumber}"`).replace(/^"+|"+$/g, '');
        completedParts.push({
          PartNumber: part.partNumber,
          ETag: `"${cleanEtag}"`
        });
      }
    });
    await Promise.all(workers);

    completedParts.sort((a, b) => a.PartNumber - b.PartNumber);

    const completeRes = await fetch('/api/r2/multipart/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objectKey: activeObjectKey,
        uploadId: activeUploadId,
        parts: completedParts
      })
    });
    const completeData = (await completeRes.json()) as {
      ok?: boolean;
      objectKey?: string;
      publicUrl?: string;
      error?: string;
    };
    if (!completeRes.ok || !completeData.ok) {
      throw new Error(completeData.error || 'Failed to complete R2 multipart upload');
    }

    onProgress?.(100, '✓ Uploaded to High-Speed Cloud!');
    return {
      strategy: 'r2_multipart',
      r2ObjectKey: activeObjectKey,
      r2PublicUrl: completeData.publicUrl,
      fileSizeBytes: file.size
    };
  } catch (multipartErr) {
    if (activeUploadId && activeObjectKey) {
      try {
        await fetch('/api/r2/multipart/abort', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ objectKey: activeObjectKey, uploadId: activeUploadId })
        });
      } catch {}
    }
    console.warn('[R2 Multipart] Falling back to local stream upload:', multipartErr);
    return await uploadToLocalDirectStream(file, onProgress);
  }
}

/**
 * Uploads an .SRT / .VTT subtitle file directly to cloud storage using
 * `/api/movie-recap/upload/sign` (`upload_type: 'srt'`), matching StreamWave's Long-Form studio.
 * Always extracts clean transcript text locally too as fallback/context.
 */
export async function uploadSrtToR2Direct(
  file: File,
  onProgress?: (pct: number, detail: string) => void
): Promise<DirectSrtUploadResult> {
  const rawText = await file.text();
  const srtText = stripSrtTimestampsToText(rawText);

  const status = await fetchR2PublicStatus();
  if (!status.configured) {
    onProgress?.(100, '✓ .SRT Subtitle Parsed');
    return { strategy: 'local_text', srtText };
  }

  try {
    const contentType = getMediaContentType(file.name, 'application/x-subrip');
    onProgress?.(10, 'Preparing .SRT Cloud Upload…');
    const signRes = await fetch('/api/movie-recap/upload/sign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        content_type: contentType,
        size: file.size,
        upload_type: 'srt'
      })
    });
    const signData = (await signRes.json()) as {
      ok?: boolean;
      ulid?: string;
      key?: string;
      url?: string;
      headers?: Record<string, string>;
      error?: string;
    };
    if (!signRes.ok || !signData.ok || !signData.url || !signData.key) {
      throw new Error(signData.error || 'Failed to sign SRT upload');
    }

    await xhrUploadBinary(
      signData.url,
      'PUT',
      file,
      signData.headers && Object.keys(signData.headers).length > 0
        ? signData.headers
        : { 'Content-Type': contentType },
      (loaded) => {
        if (onProgress && file.size > 0) {
          const pct = Math.min(100, Math.round((loaded / file.size) * 100));
          onProgress(pct, `Uploading .SRT (${pct}%)…`);
        }
      }
    );

    onProgress?.(100, '✓ .SRT Uploaded to High-Speed Cloud');
    return {
      strategy: 'r2_presigned_put',
      r2SrtKey: signData.key,
      r2SrtUlid: signData.ulid,
      srtText
    };
  } catch (err) {
    console.warn('[R2 Direct .SRT] Using local parsed subtitle fallback:', err);
    onProgress?.(100, '✓ .SRT Parsed Locally');
    return { strategy: 'local_text', srtText };
  }
}
