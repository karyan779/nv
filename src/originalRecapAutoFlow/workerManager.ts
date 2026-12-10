export type WorkerTaskPriority = 'high' | 'normal' | 'low';

export type WorkerTaskStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'RETRYING'
  | 'CANCELLED'
  | 'SKIPPED';

export type WorkerStageName =
  | 'SCENE_OBSERVER'
  | 'MASTER_STORY'
  | 'SCRIPTWRITER'
  | 'SENTENCE_EDITOR'
  | 'EDITOR'
  | 'SCENE_MATCH'
  | 'TTS'
  | 'VIDEO_RENDER'
  | 'RENDER'
  | (string & {});

export interface WorkerConfig {
  analysisWorkers: number;
  aiWorkers: number;
  sentenceEditorWorkers: number;
  sceneMatchWorkers: number;
  edgeTtsWorkers: number;
  geminiTtsWorkers: number;
  renderWorkers: number;
  maxRetries: number;
  requestTimeoutMs: number;
  retryDelayMs: number;
  preserveOrder: boolean;
  stopOnFatalError: boolean;
}

export const EDGE_TTS_MAX_WORKERS = 30;

export const DEFAULT_WORKER_CONFIG: WorkerConfig = {
  analysisWorkers: 3,
  aiWorkers: 3,
  sentenceEditorWorkers: 5,
  sceneMatchWorkers: 3,
  edgeTtsWorkers: 25,
  geminiTtsWorkers: 5,
  renderWorkers: 2,
  maxRetries: 2,
  requestTimeoutMs: 120000,
  retryDelayMs: 1500,
  preserveOrder: true,
  stopOnFatalError: false
};

export interface AdjustableWorkerPoolConfig {
  analysisWorkers: number;
  sentenceEditorWorkers: number;
  sceneMatchWorkers: number;
  edgeTtsWorkers: number;
  geminiTtsWorkers: number;
  renderWorkers: number;
}

export type WorkerSpeedPresetId = 'vps_safe' | 'balanced' | 'turbo';

export const WORKER_CONTROL_BOUNDS: Record<
  keyof AdjustableWorkerPoolConfig,
  { min: number; max: number; defaultVal: number }
> = {
  analysisWorkers: { min: 1, max: 16, defaultVal: DEFAULT_WORKER_CONFIG.analysisWorkers },
  sentenceEditorWorkers: {
    min: 1,
    max: 25,
    defaultVal: DEFAULT_WORKER_CONFIG.sentenceEditorWorkers
  },
  sceneMatchWorkers: { min: 1, max: 16, defaultVal: DEFAULT_WORKER_CONFIG.sceneMatchWorkers },
  edgeTtsWorkers: {
    min: 1,
    max: EDGE_TTS_MAX_WORKERS,
    defaultVal: DEFAULT_WORKER_CONFIG.edgeTtsWorkers
  },
  geminiTtsWorkers: { min: 1, max: 16, defaultVal: DEFAULT_WORKER_CONFIG.geminiTtsWorkers },
  renderWorkers: { min: 1, max: 16, defaultVal: DEFAULT_WORKER_CONFIG.renderWorkers }
};

export const WORKER_SPEED_PRESETS: Record<
  WorkerSpeedPresetId,
  {
    id: WorkerSpeedPresetId;
    labelEn: string;
    labelMy: string;
    hintEn: string;
    hintMy: string;
    config: AdjustableWorkerPoolConfig;
  }
> = {
  vps_safe: {
    id: 'vps_safe',
    labelEn: 'Eco / VPS Safe',
    labelMy: 'စက်ပေါ့ (VPS Safe)',
    hintEn: 'Low CPU/RAM & gentle API quota',
    hintMy: 'CPU/RAM နဲ့ API Quota သက်သာစေမည်',
    config: {
      analysisWorkers: 2,
      sentenceEditorWorkers: 3,
      sceneMatchWorkers: 2,
      edgeTtsWorkers: 12,
      geminiTtsWorkers: 3,
      renderWorkers: 1
    }
  },
  balanced: {
    id: 'balanced',
    labelEn: 'Balanced (Default)',
    labelMy: 'ပုံမှန် (Default)',
    hintEn: 'Recommended defaults for speed & stability',
    hintMy: 'မြန်နှုန်းနှင့် တည်ငြိမ်မှု အသင့်တော်ဆုံး',
    config: {
      analysisWorkers: DEFAULT_WORKER_CONFIG.analysisWorkers,
      sentenceEditorWorkers: DEFAULT_WORKER_CONFIG.sentenceEditorWorkers,
      sceneMatchWorkers: DEFAULT_WORKER_CONFIG.sceneMatchWorkers,
      edgeTtsWorkers: DEFAULT_WORKER_CONFIG.edgeTtsWorkers,
      geminiTtsWorkers: DEFAULT_WORKER_CONFIG.geminiTtsWorkers,
      renderWorkers: DEFAULT_WORKER_CONFIG.renderWorkers
    }
  },
  turbo: {
    id: 'turbo',
    labelEn: 'Turbo Speed',
    labelMy: 'အမြန်ဆုံး (Turbo)',
    hintEn: 'Max parallel throughput (needs multi-key / higher CPU)',
    hintMy: 'အမြန်ဆုံးထုတ်လုပ်ရန် (Key များ / CPU ကောင်းရန်လို)',
    config: {
      analysisWorkers: 6,
      sentenceEditorWorkers: 10,
      sceneMatchWorkers: 6,
      edgeTtsWorkers: EDGE_TTS_MAX_WORKERS,
      geminiTtsWorkers: 8,
      renderWorkers: 4
    }
  }
};

export function sanitizeWorkerUiOverrides(
  raw: Partial<AdjustableWorkerPoolConfig> | Record<string, unknown> | null | undefined
): AdjustableWorkerPoolConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const clampField = (key: keyof AdjustableWorkerPoolConfig): number => {
    const bounds = WORKER_CONTROL_BOUNDS[key];
    const num = Number(input[key]);
    if (!Number.isFinite(num)) return bounds.defaultVal;
    return Math.max(bounds.min, Math.min(bounds.max, Math.floor(num)));
  };
  return {
    analysisWorkers: clampField('analysisWorkers'),
    sentenceEditorWorkers: clampField('sentenceEditorWorkers'),
    sceneMatchWorkers: clampField('sceneMatchWorkers'),
    edgeTtsWorkers: clampField('edgeTtsWorkers'),
    geminiTtsWorkers: clampField('geminiTtsWorkers'),
    renderWorkers: clampField('renderWorkers')
  };
}

export function detectWorkerSpeedPreset(
  cfg: AdjustableWorkerPoolConfig
): WorkerSpeedPresetId | 'custom' {
  for (const presetId of ['vps_safe', 'balanced', 'turbo'] as const) {
    const p = WORKER_SPEED_PRESETS[presetId].config;
    if (
      p.analysisWorkers === cfg.analysisWorkers &&
      p.sentenceEditorWorkers === cfg.sentenceEditorWorkers &&
      p.sceneMatchWorkers === cfg.sceneMatchWorkers &&
      p.edgeTtsWorkers === cfg.edgeTtsWorkers &&
      p.geminiTtsWorkers === cfg.geminiTtsWorkers &&
      p.renderWorkers === cfg.renderWorkers
    ) {
      return presetId;
    }
  }
  return 'custom';
}

export interface ProviderDeviceLimits {
  autoRenderWorkers?: number;
  maxAnalysisWorkers?: number;
  maxAiWorkers?: number;
  maxSentenceEditorWorkers?: number;
  maxSceneMatchWorkers?: number;
  maxEdgeTtsWorkers?: number;
  maxGeminiTtsWorkers?: number;
  maxRenderWorkers?: number;
  deviceMaxWorkers?: number;
}

function clampPositiveInt(value: unknown, fallback: number, min = 1, max = 100): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

function clampWithLowerLimit(value: number, ...limits: Array<unknown>): number {
  let out = value;
  for (const lim of limits) {
    const num = Number(lim);
    if (Number.isFinite(num) && num >= 1) {
      out = Math.min(out, Math.floor(num));
    }
  }
  return Math.max(1, out);
}

/**
 * Resolves worker concurrency limits while respecting provider caps (Edge <= 30),
 * existing `autoRenderWorkers`, and any lower device or API quota limits.
 */
export function resolveWorkerConfig(
  overrides: Partial<WorkerConfig> = {},
  projectLimits: ProviderDeviceLimits = {}
): WorkerConfig {
  const envAutoRender =
    typeof process !== 'undefined' && process.env?.AUTO_RENDER_WORKERS
      ? Number(process.env.AUTO_RENDER_WORKERS)
      : undefined;

  const autoRender =
    typeof projectLimits.autoRenderWorkers === 'number' && projectLimits.autoRenderWorkers >= 1
      ? projectLimits.autoRenderWorkers
      : Number.isFinite(envAutoRender) && (envAutoRender as number) >= 1
        ? envAutoRender
        : undefined;

  const rawEdge = clampPositiveInt(
    overrides.edgeTtsWorkers,
    DEFAULT_WORKER_CONFIG.edgeTtsWorkers,
    1,
    EDGE_TTS_MAX_WORKERS
  );

  const renderBase = clampPositiveInt(
    overrides.renderWorkers ?? autoRender,
    autoRender ? Math.floor(autoRender) : DEFAULT_WORKER_CONFIG.renderWorkers,
    1,
    16
  );

  return {
    analysisWorkers: clampWithLowerLimit(
      clampPositiveInt(overrides.analysisWorkers, DEFAULT_WORKER_CONFIG.analysisWorkers, 1, 16),
      projectLimits.maxAnalysisWorkers,
      projectLimits.deviceMaxWorkers
    ),
    aiWorkers: clampWithLowerLimit(
      clampPositiveInt(overrides.aiWorkers, DEFAULT_WORKER_CONFIG.aiWorkers, 1, 16),
      projectLimits.maxAiWorkers,
      projectLimits.deviceMaxWorkers
    ),
    sentenceEditorWorkers: clampWithLowerLimit(
      clampPositiveInt(
        overrides.sentenceEditorWorkers,
        DEFAULT_WORKER_CONFIG.sentenceEditorWorkers,
        1,
        25
      ),
      projectLimits.maxSentenceEditorWorkers,
      projectLimits.deviceMaxWorkers
    ),
    sceneMatchWorkers: clampWithLowerLimit(
      clampPositiveInt(overrides.sceneMatchWorkers, DEFAULT_WORKER_CONFIG.sceneMatchWorkers, 1, 16),
      projectLimits.maxSceneMatchWorkers,
      projectLimits.deviceMaxWorkers
    ),
    edgeTtsWorkers: clampWithLowerLimit(
      rawEdge,
      EDGE_TTS_MAX_WORKERS,
      projectLimits.maxEdgeTtsWorkers,
      projectLimits.deviceMaxWorkers
    ),
    geminiTtsWorkers: clampWithLowerLimit(
      clampPositiveInt(overrides.geminiTtsWorkers, DEFAULT_WORKER_CONFIG.geminiTtsWorkers, 1, 16),
      projectLimits.maxGeminiTtsWorkers,
      projectLimits.deviceMaxWorkers
    ),
    renderWorkers: clampWithLowerLimit(
      renderBase,
      projectLimits.maxRenderWorkers,
      projectLimits.deviceMaxWorkers
    ),
    maxRetries:
      typeof overrides.maxRetries === 'number' && Number.isFinite(overrides.maxRetries)
        ? Math.max(0, Math.min(5, Math.floor(overrides.maxRetries)))
        : DEFAULT_WORKER_CONFIG.maxRetries,
    requestTimeoutMs: clampPositiveInt(
      overrides.requestTimeoutMs,
      DEFAULT_WORKER_CONFIG.requestTimeoutMs,
      1000,
      600000
    ),
    retryDelayMs: clampPositiveInt(
      overrides.retryDelayMs,
      DEFAULT_WORKER_CONFIG.retryDelayMs,
      10,
      60000
    ),
    preserveOrder:
      typeof overrides.preserveOrder === 'boolean'
        ? overrides.preserveOrder
        : DEFAULT_WORKER_CONFIG.preserveOrder,
    stopOnFatalError:
      typeof overrides.stopOnFatalError === 'boolean'
        ? overrides.stopOnFatalError
        : DEFAULT_WORKER_CONFIG.stopOnFatalError
  };
}

export interface WorkerTaskExecutionContext {
  signal: AbortSignal;
  attempt: number;
  task: WorkerTask;
}

export interface WorkerTask<TPayload = Record<string, unknown>, TResult = unknown> {
  taskId: string;
  stage: WorkerStageName;
  index: number;
  priority: WorkerTaskPriority;
  payload: TPayload;
  status: WorkerTaskStatus;
  attempt: number;
  createdAt: number;
  startedAt: number;
  completedAt: number;
  result: TResult | null;
  error: string | null;
}

export interface SubmitWorkerTaskInput<TPayload = Record<string, unknown>, TResult = unknown> {
  taskId: string;
  stage: WorkerStageName;
  index: number;
  priority?: WorkerTaskPriority;
  payload: TPayload;
  dedupeKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  onCleanup?: () => Promise<void> | void;
  execute: (ctx: WorkerTaskExecutionContext) => Promise<TResult>;
}

export type WorkerProgressStageLabel =
  | 'SCENE_OBSERVER'
  | 'MASTER_STORY'
  | 'SCRIPTWRITER'
  | 'EDITOR'
  | 'SCENE_MATCH'
  | 'TTS'
  | 'RENDER';

export interface WorkerProgressSnapshot {
  stage: WorkerProgressStageLabel;
  queued: number;
  running: number;
  completed: number;
  failed: number;
  total: number;
  percent: number;
  message: string;
}

export interface WorkerStageStats {
  stage: string;
  concurrencyLimit: number;
  peakActiveWorkers: number;
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
  skipped: number;
  retries: number;
  totalDurationMs: number;
}

export type NonRetryableErrorCode =
  | 'INVALID_API_KEY'
  | 'UNSUPPORTED_VOICE'
  | 'INVALID_SCHEMA'
  | 'MISSING_TEXT'
  | 'INVALID_TIMESTAMP'
  | 'PERMISSION_DENIED'
  | 'INVALID_JSON'
  | 'CANCELLED'
  | 'FATAL';

export class WorkerNonRetryableError extends Error {
  readonly code: NonRetryableErrorCode;
  readonly retryable = false;

  constructor(code: NonRetryableErrorCode, message: string) {
    super(message);
    this.name = 'WorkerNonRetryableError';
    this.code = code;
  }
}

export function isRetryableWorkerError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof WorkerNonRetryableError || (err as { retryable?: boolean })?.retryable === false) {
    return false;
  }
  const name = err instanceof Error ? err.name : '';
  if (name === 'AbortError') return false;

  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();

  // Never auto-retry permanent / validation / schema / voice / credential / JSON failures
  const nonRetryablePatterns = [
    'invalid api key',
    'api_key_invalid',
    'api key not valid',
    'unauthorized',
    '401',
    'unsupported voice',
    'invalid voice',
    'unknown voice',
    'voice id from another engine',
    'invalid request schema',
    'invalid schema',
    '400 bad request',
    'missing required text',
    'empty text',
    'text is required',
    'invalid timestamp',
    'negative duration',
    'permanent permission',
    'permission denied',
    'eacces',
    'forbidden',
    '403',
    'invalid json',
    'unexpected token',
    'json parse',
    'cancelled',
    'aborted'
  ];
  if (nonRetryablePatterns.some((p) => msg.includes(p))) {
    return false;
  }

  // Transient network / rate-limit / server / temporary media corruption errors
  const transientPatterns = [
    'timeout',
    'timed out',
    'etimedout',
    'econnreset',
    'econnrefused',
    'eai_again',
    'enotfound',
    'epipe',
    'fetch failed',
    'network',
    'socket hang up',
    'rate limit',
    'too many requests',
    '429',
    'resource_exhausted',
    'quota',
    '500',
    '502',
    '503',
    '504',
    'temporary',
    'temporarily',
    'unavailable',
    'overloaded',
    'corrupt',
    'moov atom not found',
    'invalid data found',
    'unexpected eof'
  ];
  if (transientPatterns.some((p) => msg.includes(p))) {
    return true;
  }

  // Default to transient only if error explicitly marks retryable=true
  return (err as { retryable?: boolean })?.retryable === true;
}

export function computeRetryDelayMs(
  retryNumber: number,
  baseDelayMs: number,
  exponentialBackoff = true
): number {
  const safeBase = Math.max(10, Math.floor(baseDelayMs || 1500));
  if (!exponentialBackoff) return safeBase;
  const exp = Math.max(0, Math.floor(retryNumber) - 1);
  return Math.min(60_000, safeBase * Math.pow(2, exp));
}

function normalizeProgressStage(stage: string): WorkerProgressStageLabel {
  const upper = String(stage || '').toUpperCase();
  if (upper === 'SCENE_OBSERVER') return 'SCENE_OBSERVER';
  if (upper === 'MASTER_STORY') return 'MASTER_STORY';
  if (upper === 'SCRIPTWRITER') return 'SCRIPTWRITER';
  if (upper === 'SENTENCE_EDITOR' || upper === 'EDITOR') return 'EDITOR';
  if (upper === 'SCENE_MATCH') return 'SCENE_MATCH';
  if (upper === 'TTS') return 'TTS';
  return 'RENDER';
}

function formatProgressStageMessage(
  stage: WorkerProgressStageLabel,
  completed: number,
  total: number
): string {
  switch (stage) {
    case 'SCENE_OBSERVER':
      return `Scene Observer: ${completed}/${total} windows complete`;
    case 'MASTER_STORY':
      return `Master Story: ${completed}/${total} blueprint complete`;
    case 'SCRIPTWRITER':
      return `Scriptwriter: ${completed}/${total} script complete`;
    case 'EDITOR':
      return `Script Editor: ${completed}/${total} sentences complete`;
    case 'SCENE_MATCH':
      return `Scene Match: ${completed}/${total} scenes complete`;
    case 'TTS':
      return `TTS: ${completed}/${total} sentences complete`;
    case 'RENDER':
      return `Render: ${completed}/${total} segments complete`;
  }
}

interface InternalTaskEntry<TPayload = Record<string, unknown>, TResult = unknown> {
  task: WorkerTask<TPayload, TResult>;
  input: SubmitWorkerTaskInput<TPayload, TResult>;
  abortController: AbortController | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  waiters: Array<(task: WorkerTask<TPayload, TResult>) => void>;
  dedupeKey: string;
}

export interface WorkerManagerOptions {
  concurrencyLimit: number;
  stage?: WorkerStageName;
  maxRetries?: number;
  retryDelayMs?: number;
  requestTimeoutMs?: number;
  exponentialBackoff?: boolean;
  stopOnFatalError?: boolean;
  maxQueueSize?: number;
  onProgress?: (snapshot: WorkerProgressSnapshot) => void;
}

const PRIORITY_RANK: Record<WorkerTaskPriority, number> = {
  high: 0,
  normal: 1,
  low: 2
};

/**
 * Isolated bounded worker pool with concurrency limits, duplicate guards,
 * pause/resume, cancellation, exponential backoff retry, and non-blocking progress reporting.
 */
export class WorkerManager {
  private readonly concurrencyLimit: number;
  private readonly defaultStage: WorkerStageName;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly requestTimeoutMs: number;
  private readonly exponentialBackoff: boolean;
  private readonly stopOnFatalError: boolean;
  private readonly maxQueueSize: number;
  private readonly onProgress?: (snapshot: WorkerProgressSnapshot) => void;

  private readonly entries = new Map<string, InternalTaskEntry>();
  private readonly dedupeIndex = new Map<string, string>();
  private readonly queue: string[] = [];
  private readonly activeTaskIds = new Set<string>();

  private paused = false;
  private cancelled = false;
  private isShutDown = false;
  private drainScheduled = false;
  private peakActiveWorkers = 0;
  private totalRetries = 0;
  private totalDurationMs = 0;

  constructor(options: WorkerManagerOptions) {
    this.concurrencyLimit = Math.max(1, Math.floor(options.concurrencyLimit || 1));
    this.defaultStage = options.stage || 'SCENE_OBSERVER';
    this.maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 2));
    this.retryDelayMs = Math.max(10, Math.floor(options.retryDelayMs ?? 1500));
    this.requestTimeoutMs = Math.max(50, Math.floor(options.requestTimeoutMs ?? 120000));
    this.exponentialBackoff = options.exponentialBackoff !== false;
    this.stopOnFatalError = Boolean(options.stopOnFatalError);
    this.maxQueueSize = Math.max(10, Math.floor(options.maxQueueSize ?? 2000));
    this.onProgress = options.onProgress;
  }

  submit<TPayload = Record<string, unknown>, TResult = unknown>(
    taskInput: SubmitWorkerTaskInput<TPayload, TResult>
  ): Promise<WorkerTask<TPayload, TResult>> {
    if (this.isShutDown) {
      return Promise.reject(new WorkerNonRetryableError('CANCELLED', 'WorkerManager has been shut down.'));
    }

    const existingId = this.entries.has(taskInput.taskId)
      ? taskInput.taskId
      : taskInput.dedupeKey
        ? this.dedupeIndex.get(`${taskInput.stage}:${taskInput.dedupeKey}`)
        : undefined;

    if (existingId) {
      const existing = this.entries.get(existingId) as InternalTaskEntry<TPayload, TResult> | undefined;
      if (
        existing &&
        (existing.task.status === 'QUEUED' ||
          existing.task.status === 'RUNNING' ||
          existing.task.status === 'RETRYING' ||
          existing.task.status === 'SUCCESS')
      ) {
        if (existing.task.status === 'SUCCESS') {
          return Promise.resolve({ ...existing.task });
        }
        return new Promise((resolve) => {
          existing.waiters.push(resolve);
        });
      }
    }

    if (this.cancelled) {
      const now = Date.now();
      const cancelledTask: WorkerTask<TPayload, TResult> = {
        taskId: taskInput.taskId,
        stage: taskInput.stage,
        index: taskInput.index,
        priority: taskInput.priority || 'normal',
        payload: taskInput.payload,
        status: 'CANCELLED',
        attempt: 0,
        createdAt: now,
        startedAt: 0,
        completedAt: now,
        result: null,
        error: 'Worker pool cancelled'
      };
      return Promise.resolve(cancelledTask);
    }

    if (this.queue.length >= this.maxQueueSize) {
      return Promise.reject(
        new WorkerNonRetryableError(
          'FATAL',
          `Worker queue bound (${this.maxQueueSize}) exceeded for stage ${taskInput.stage}.`
        )
      );
    }

    const task: WorkerTask<TPayload, TResult> = {
      taskId: taskInput.taskId,
      stage: taskInput.stage,
      index: taskInput.index,
      priority: taskInput.priority || 'normal',
      payload: taskInput.payload,
      status: 'QUEUED',
      attempt: 0,
      createdAt: Date.now(),
      startedAt: 0,
      completedAt: 0,
      result: null,
      error: null
    };

    const dedupeKey = taskInput.dedupeKey ? `${taskInput.stage}:${taskInput.dedupeKey}` : '';
    const entry: InternalTaskEntry<TPayload, TResult> = {
      task,
      input: taskInput,
      abortController: null,
      retryTimer: null,
      waiters: [],
      dedupeKey
    };

    this.entries.set(task.taskId, entry as unknown as InternalTaskEntry);
    if (dedupeKey) {
      this.dedupeIndex.set(dedupeKey, task.taskId);
    }
    this.enqueueTaskId(task.taskId);
    this.emitProgressSafe();
    this.scheduleDrain();

    return new Promise((resolve) => {
      entry.waiters.push(resolve);
    });
  }

  submitAll<TPayload = Record<string, unknown>, TResult = unknown>(
    tasks: Array<SubmitWorkerTaskInput<TPayload, TResult>>
  ): Promise<Array<WorkerTask<TPayload, TResult>>> {
    if (!Array.isArray(tasks) || tasks.length === 0) {
      return Promise.resolve([]);
    }
    const promises = tasks.map((t) => this.submit(t));
    return Promise.all(promises);
  }

  pause(): void {
    this.paused = true;
    this.emitProgressSafe();
  }

  resume(): void {
    if (this.isShutDown || this.cancelled) return;
    this.paused = false;
    this.emitProgressSafe();
    this.scheduleDrain();
  }

  cancel(): void {
    this.cancelled = true;
    this.paused = false;

    while (this.queue.length > 0) {
      const taskId = this.queue.shift();
      if (!taskId) continue;
      const entry = this.entries.get(taskId);
      if (entry && (entry.task.status === 'QUEUED' || entry.task.status === 'RETRYING')) {
        entry.task.status = 'CANCELLED';
        entry.task.completedAt = Date.now();
        entry.task.error = 'Cancelled';
        this.resolveWaiters(entry);
      }
    }

    for (const entry of this.entries.values()) {
      if (entry.retryTimer) {
        clearTimeout(entry.retryTimer);
        entry.retryTimer = null;
        if (entry.task.status === 'RETRYING' || entry.task.status === 'QUEUED') {
          entry.task.status = 'CANCELLED';
          entry.task.completedAt = Date.now();
          entry.task.error = 'Cancelled';
          this.resolveWaiters(entry);
        }
      }
      if (entry.task.status === 'RUNNING' && entry.abortController) {
        entry.abortController.abort(new Error('Cancelled by user'));
      }
    }

    this.emitProgressSafe();
  }

  cancelTask(taskId: string): boolean {
    const entry = this.entries.get(taskId);
    if (!entry) return false;

    const queueIdx = this.queue.indexOf(taskId);
    if (queueIdx >= 0) {
      this.queue.splice(queueIdx, 1);
    }

    if (entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }

    if (entry.task.status === 'QUEUED' || entry.task.status === 'RETRYING') {
      entry.task.status = 'CANCELLED';
      entry.task.completedAt = Date.now();
      entry.task.error = 'Task cancelled';
      this.resolveWaiters(entry);
      this.emitProgressSafe();
      return true;
    }

    if (entry.task.status === 'RUNNING' && entry.abortController) {
      entry.abortController.abort(new Error(`Task ${taskId} cancelled`));
      this.emitProgressSafe();
      return true;
    }

    return false;
  }

  retry(taskId: string): Promise<WorkerTask> {
    if (this.isShutDown) {
      return Promise.reject(new WorkerNonRetryableError('CANCELLED', 'WorkerManager has been shut down.'));
    }
    const entry = this.entries.get(taskId);
    if (!entry) {
      return Promise.reject(new Error(`Unknown worker taskId: ${taskId}`));
    }
    if (entry.task.status === 'RUNNING' || entry.task.status === 'QUEUED') {
      return new Promise((resolve) => {
        entry.waiters.push(resolve);
      });
    }

    this.cancelled = false;
    entry.task.status = 'QUEUED';
    entry.task.error = null;
    entry.task.startedAt = 0;
    entry.task.completedAt = 0;
    this.enqueueTaskId(taskId);
    this.emitProgressSafe();
    this.scheduleDrain();

    return new Promise((resolve) => {
      entry.waiters.push(resolve);
    });
  }

  getActiveWorkerCount(): number {
    return this.activeTaskIds.size;
  }

  getQueueSize(): number {
    return this.queue.length;
  }

  getCompletedCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.task.status === 'SUCCESS') count++;
    }
    return count;
  }

  getFailedCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.task.status === 'FAILED') count++;
    }
    return count;
  }

  getTask(taskId: string): WorkerTask | undefined {
    const entry = this.entries.get(taskId);
    return entry ? { ...entry.task } : undefined;
  }

  getAllTasks(): WorkerTask[] {
    return Array.from(this.entries.values()).map((e) => ({ ...e.task }));
  }

  getProgress(): WorkerProgressSnapshot {
    const total = this.entries.size;
    let queued = 0;
    let running = 0;
    let completed = 0;
    let failed = 0;
    let retrying = 0;

    for (const entry of this.entries.values()) {
      switch (entry.task.status) {
        case 'QUEUED':
          queued++;
          break;
        case 'RUNNING':
          running++;
          break;
        case 'RETRYING':
          retrying++;
          break;
        case 'SUCCESS':
          completed++;
          break;
        case 'FAILED':
          failed++;
          break;
      }
    }

    const stage = normalizeProgressStage(this.defaultStage);
    const done = completed + failed;
    const percent =
      total === 0 ? 0 : Math.min(100, Number((((done + running * 0.35) / total) * 100).toFixed(1)));

    return {
      stage,
      queued: queued + retrying,
      running,
      completed,
      failed,
      total,
      percent,
      message: formatProgressStageMessage(stage, completed, total)
    };
  }

  getStageStats(): WorkerStageStats {
    let completed = 0;
    let failed = 0;
    let cancelled = 0;
    let skipped = 0;
    for (const entry of this.entries.values()) {
      switch (entry.task.status) {
        case 'SUCCESS':
          completed++;
          break;
        case 'FAILED':
          failed++;
          break;
        case 'CANCELLED':
          cancelled++;
          break;
        case 'SKIPPED':
          skipped++;
          break;
      }
    }
    return {
      stage: this.defaultStage,
      concurrencyLimit: this.concurrencyLimit,
      peakActiveWorkers: this.peakActiveWorkers,
      total: this.entries.size,
      completed,
      failed,
      cancelled,
      skipped,
      retries: this.totalRetries,
      totalDurationMs: this.totalDurationMs
    };
  }

  async shutdown(): Promise<void> {
    this.isShutDown = true;
    this.cancel();
    // Wait briefly for any active task cleanups to settle without blocking forever
    const deadline = Date.now() + 2000;
    while (this.activeTaskIds.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  private enqueueTaskId(taskId: string): void {
    if (this.queue.includes(taskId)) return;
    this.queue.push(taskId);
    this.queue.sort((idA, idB) => {
      const a = this.entries.get(idA)?.task;
      const b = this.entries.get(idB)?.task;
      if (!a || !b) return 0;
      const prioDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (prioDiff !== 0) return prioDiff;
      if (a.index !== b.index) return a.index - b.index;
      return a.createdAt - b.createdAt;
    });
  }

  private scheduleDrain(): void {
    if (this.drainScheduled) return;
    this.drainScheduled = true;
    queueMicrotask(() => {
      this.drainScheduled = false;
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    if (this.paused || this.cancelled || this.isShutDown) return;

    while (this.activeTaskIds.size < this.concurrencyLimit && this.queue.length > 0) {
      const nextId = this.queue.shift();
      if (!nextId) break;
      const entry = this.entries.get(nextId);
      if (!entry || entry.task.status !== 'QUEUED') continue;
      void this.runEntry(entry);
    }
  }

  private async runEntry(entry: InternalTaskEntry): Promise<void> {
    if (this.cancelled || this.isShutDown || this.paused) {
      if (this.paused && !this.cancelled && !this.isShutDown) {
        this.enqueueTaskId(entry.task.taskId);
      }
      return;
    }

    const abortController = new AbortController();
    entry.abortController = abortController;
    entry.task.status = 'RUNNING';
    entry.task.attempt += 1;
    if (entry.task.startedAt === 0) {
      entry.task.startedAt = Date.now();
    }

    this.activeTaskIds.add(entry.task.taskId);
    if (this.activeTaskIds.size > this.peakActiveWorkers) {
      this.peakActiveWorkers = this.activeTaskIds.size;
    }
    this.emitProgressSafe();

    const timeoutMs = entry.input.timeoutMs ?? this.requestTimeoutMs;
    const taskMaxRetries = entry.input.maxRetries ?? this.maxRetries;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const attemptStart = Date.now();

    try {
      const execPromise = entry.input.execute({
        signal: abortController.signal,
        attempt: entry.task.attempt,
        task: { ...entry.task }
      });

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          const timeoutErr = new Error(
            `Worker timeout after ${timeoutMs}ms on ${entry.task.taskId}`
          );
          abortController.abort(timeoutErr);
          reject(timeoutErr);
        }, timeoutMs);
      });

      const abortPromise = new Promise<never>((_resolve, reject) => {
        if (abortController.signal.aborted) {
          reject(
            abortController.signal.reason instanceof Error
              ? abortController.signal.reason
              : new WorkerNonRetryableError('CANCELLED', 'Task aborted')
          );
          return;
        }
        abortController.signal.addEventListener(
          'abort',
          () => {
            reject(
              abortController.signal.reason instanceof Error
                ? abortController.signal.reason
                : new WorkerNonRetryableError('CANCELLED', 'Task aborted')
            );
          },
          { once: true }
        );
      });

      const result = await Promise.race([execPromise, timeoutPromise, abortPromise]);

      if (this.cancelled || abortController.signal.aborted) {
        entry.task.status = 'CANCELLED';
        entry.task.completedAt = Date.now();
        entry.task.error = 'Cancelled';
        await this.safeTaskCleanup(entry);
        this.resolveWaiters(entry);
      } else {
        entry.task.status = 'SUCCESS';
        entry.task.result = result;
        entry.task.error = null;
        entry.task.completedAt = Date.now();
        this.totalDurationMs += Math.max(0, Date.now() - attemptStart);
        this.resolveWaiters(entry);
      }
    } catch (err) {
      this.totalDurationMs += Math.max(0, Date.now() - attemptStart);
      const errMsg = err instanceof Error ? err.message : String(err);

      if (this.cancelled || abortController.signal.aborted) {
        const wasTimeout = errMsg.toLowerCase().includes('timeout');
        if (!wasTimeout || this.cancelled) {
          entry.task.status = 'CANCELLED';
          entry.task.completedAt = Date.now();
          entry.task.error = errMsg || 'Cancelled';
          await this.safeTaskCleanup(entry);
          this.resolveWaiters(entry);
          return;
        }
      }

      const retryable = isRetryableWorkerError(err);
      const retriesUsed = entry.task.attempt - 1;
      if (retryable && retriesUsed < taskMaxRetries && !this.cancelled && !this.isShutDown) {
        this.totalRetries += 1;
        entry.task.status = 'RETRYING';
        entry.task.error = errMsg;
        const delayMs = computeRetryDelayMs(
          entry.task.attempt,
          this.retryDelayMs,
          this.exponentialBackoff
        );
        this.emitProgressSafe();

        entry.retryTimer = setTimeout(() => {
          entry.retryTimer = null;
          if (this.cancelled || this.isShutDown) {
            entry.task.status = 'CANCELLED';
            entry.task.completedAt = Date.now();
            this.resolveWaiters(entry);
            return;
          }
          entry.task.status = 'QUEUED';
          this.enqueueTaskId(entry.task.taskId);
          this.emitProgressSafe();
          this.drainQueue();
        }, delayMs);
      } else {
        entry.task.status = 'FAILED';
        entry.task.error = errMsg;
        entry.task.completedAt = Date.now();
        await this.safeTaskCleanup(entry);
        this.resolveWaiters(entry);

        if (this.stopOnFatalError && !retryable) {
          this.cancel();
        }
      }
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      entry.abortController = null;
      this.activeTaskIds.delete(entry.task.taskId);
      this.emitProgressSafe();
      if (!this.paused && !this.cancelled && !this.isShutDown) {
        this.scheduleDrain();
      }
    }
  }

  private async safeTaskCleanup(entry: InternalTaskEntry): Promise<void> {
    if (typeof entry.input.onCleanup === 'function') {
      try {
        await entry.input.onCleanup();
      } catch {
        // Never crash worker release on cleanup failure
      }
    }
  }

  private resolveWaiters(entry: InternalTaskEntry): void {
    const waiters = entry.waiters.splice(0, entry.waiters.length);
    const snapshot = { ...entry.task };
    for (const resolve of waiters) {
      try {
        resolve(snapshot);
      } catch {
        // Ignore waiter errors
      }
    }
  }

  private emitProgressSafe(): void {
    if (!this.onProgress) return;
    try {
      const snap = this.getProgress();
      this.onProgress(snap);
    } catch {
      // Never block or crash callers on progress listener errors
    }
  }
}
