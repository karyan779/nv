/**
 * Client-side TypeScript bridge to the TTAK Android APK's on-device Media3 Transformer engine
 * (`window.AndroidOnDeviceRender`). Returns false on regular browsers so web users continue
 * using server-side FFmpeg seamlessly with zero disruption.
 */

export interface AndroidOnDeviceRenderResult {
  outputVideoUrl: string;
  savedFileName: string;
  width: number;
  height: number;
  durationSec: number;
  workersUsed?: number;
}

export interface AndroidOnDeviceRenderParams {
  videoUrl: string;
  thumbnailDataUrl?: string | null;
  introDurationSec?: number;
  aspectRatio?: string;
  fitMode?: 'pad' | 'crop';
  outputHD?: boolean;
  mirrorFlip?: boolean;
  zoom?: number;
  workerCount?: number;
  outputBaseName?: string;
}

export interface AndroidOnDeviceMergeParams {
  videoUrls: string[];
  aspectRatio?: string;
  fitMode?: 'pad' | 'crop';
  outputHD?: boolean;
  mirrorFlip?: boolean;
  workerCount?: number;
  outputBaseName?: string;
}

interface NativeBridgeApi {
  isAvailable?: () => boolean;
  getEngineInfo?: () => string;
  openPhoneCpuStudio?: (initialTab: string) => void;
  setBackgroundKeepAlive?: (
    active: boolean,
    title: string,
    detail: string,
    progress: number
  ) => void;
  cancelJob?: () => void;
  renderVideoAsync?: (jobId: string, payloadJson: string) => void;
  mergePartsAsync?: (jobId: string, payloadJson: string) => void;
}

interface NativeEventPayload {
  jobId?: string;
  type?: 'progress' | 'complete' | 'error';
  progress?: number;
  message?: string;
  outputVideoUrl?: string;
  savedFileName?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  workersUsed?: number;
  error?: string;
}

declare global {
  interface Window {
    AndroidOnDeviceRender?: NativeBridgeApi;
    __onAndroidOnDeviceRenderEvent?: (event: NativeEventPayload) => void;
  }
}

type JobListener = {
  onProgress?: (percent: number, message: string) => void;
  resolve: (result: AndroidOnDeviceRenderResult) => void;
  reject: (err: Error) => void;
};

const activeListeners = new Map<string, JobListener>();

function ensureGlobalEventDispatcher(): void {
  if (typeof window === 'undefined') return;
  if (window.__onAndroidOnDeviceRenderEvent) return;
  window.__onAndroidOnDeviceRenderEvent = (event: NativeEventPayload) => {
    const jobId = String(event?.jobId || '');
    if (!jobId) return;
    const listener = activeListeners.get(jobId);
    if (!listener) return;

    if (event.type === 'progress') {
      listener.onProgress?.(
        typeof event.progress === 'number' ? event.progress : 0,
        String(event.message || 'ဖုန်း CPU ဖြင့် Render လုပ်နေပါသည်...')
      );
      return;
    }

    activeListeners.delete(jobId);

    if (event.type === 'complete' && event.outputVideoUrl) {
      listener.resolve({
        outputVideoUrl: String(event.outputVideoUrl),
        savedFileName: String(event.savedFileName || 'ttak_phone_render.mp4'),
        width: Number(event.width || 0),
        height: Number(event.height || 0),
        durationSec: Number(event.durationSec || 0),
        workersUsed: typeof event.workersUsed === 'number' ? event.workersUsed : undefined
      });
      return;
    }

    listener.reject(new Error(String(event.error || 'ဖုန်း CPU Render မအောင်မြင်ပါ။')));
  };
}

export function isAndroidOnDeviceRenderAvailable(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.AndroidOnDeviceRender?.isAvailable?.());
  } catch {
    return false;
  }
}

export function setAndroidBackgroundKeepAlive(
  active: boolean,
  title = 'TTAK Movie Recap Running',
  detail = 'Background တွင် ဆက်လက်လုပ်ဆောင်နေပါသည်...',
  progress = 0
): void {
  if (!isAndroidOnDeviceRenderAvailable()) return;
  try {
    window.AndroidOnDeviceRender?.setBackgroundKeepAlive?.(
      active,
      title,
      detail,
      Math.max(0, Math.min(100, Math.round(progress)))
    );
  } catch {
    // Ignore when bridge version predates background keep-alive
  }
}

export function openAndroidPhoneCpuStudio(initialTab: 'merge' | 'render' = 'merge'): boolean {
  if (!isAndroidOnDeviceRenderAvailable()) return false;
  try {
    window.AndroidOnDeviceRender?.openPhoneCpuStudio?.(initialTab);
    return true;
  } catch {
    return false;
  }
}

export function runAndroidOnDeviceRender(
  params: AndroidOnDeviceRenderParams,
  onProgress?: (percent: number, message: string) => void
): Promise<AndroidOnDeviceRenderResult> {
  if (!isAndroidOnDeviceRenderAvailable() || !window.AndroidOnDeviceRender?.renderVideoAsync) {
    return Promise.reject(new Error('Android on-device render engine unavailable'));
  }
  ensureGlobalEventDispatcher();
  const jobId = `od_render_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  return new Promise<AndroidOnDeviceRenderResult>((resolve, reject) => {
    activeListeners.set(jobId, { onProgress, resolve, reject });
    try {
      window.AndroidOnDeviceRender!.renderVideoAsync!(jobId, JSON.stringify(params));
    } catch (err) {
      activeListeners.delete(jobId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function runAndroidOnDeviceMergeParts(
  params: AndroidOnDeviceMergeParams,
  onProgress?: (percent: number, message: string) => void
): Promise<AndroidOnDeviceRenderResult> {
  if (!isAndroidOnDeviceRenderAvailable() || !window.AndroidOnDeviceRender?.mergePartsAsync) {
    return Promise.reject(new Error('Android on-device merge engine unavailable'));
  }
  ensureGlobalEventDispatcher();
  const jobId = `od_merge_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  return new Promise<AndroidOnDeviceRenderResult>((resolve, reject) => {
    activeListeners.set(jobId, { onProgress, resolve, reject });
    try {
      window.AndroidOnDeviceRender!.mergePartsAsync!(jobId, JSON.stringify(params));
    } catch (err) {
      activeListeners.delete(jobId);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}
