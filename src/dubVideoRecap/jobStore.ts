/**
 * Persistent Job & Checkpoint Store for `Dub Video — RECAP LONG` (DUB_VIDEO_RECAP).
 *
 * Database / Schema migration:
 * - Isolated file `.data/dub_video_recap_db.json` with `schemaVersion: 1`
 * - Preserves all existing database files/tables without touching them
 * - Atomic write-rename persistence
 * - Survives server/app restart: automatically transitions interrupted `RUNNING`/`QUEUED`
 *   jobs into `PAUSED` so the user can resume from the last incomplete stage without
 *   losing completed transcript, script, cached TTS clips, or verified render parts.
 */

import fs from 'fs';
import path from 'path';
import type { DubJobStatus, DubVideoRecapJobRecord } from './types';

export const DUB_DB_SCHEMA_VERSION = 1;

export interface DubVideoRecapDatabaseFile {
  schemaVersion: number;
  migratedAt: number;
  jobs: Record<string, DubVideoRecapJobRecord>;
}

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), '.data');
const DEFAULT_DB_FILE = path.join(DEFAULT_DATA_DIR, 'dub_video_recap_db.json');
export const DUB_JOBS_WORK_ROOT = path.join(DEFAULT_DATA_DIR, 'dub_video_recap_jobs');

export class DubVideoRecapJobStore {
  private readonly dbFilePath: string;
  private readonly workRoot: string;
  private db: DubVideoRecapDatabaseFile;

  constructor(dbFilePath = DEFAULT_DB_FILE, workRoot = DUB_JOBS_WORK_ROOT) {
    this.dbFilePath = dbFilePath;
    this.workRoot = workRoot;
    this.db = this.loadAndMigrate();
  }

  getWorkRoot(): string {
    if (!fs.existsSync(this.workRoot)) {
      fs.mkdirSync(this.workRoot, { recursive: true });
    }
    return this.workRoot;
  }

  getJobWorkDir(jobId: string): string {
    const safeId = String(jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) throw new Error('Invalid jobId');
    const dir = path.resolve(this.getWorkRoot(), safeId);
    const rootResolved = path.resolve(this.getWorkRoot());
    if (!dir.startsWith(rootResolved + path.sep)) {
      throw new Error('Job directory path traversal rejected');
    }
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  }

  private loadAndMigrate(): DubVideoRecapDatabaseFile {
    const dir = path.dirname(this.dbFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (!fs.existsSync(this.dbFilePath)) {
      const fresh: DubVideoRecapDatabaseFile = {
        schemaVersion: DUB_DB_SCHEMA_VERSION,
        migratedAt: Date.now(),
        jobs: {}
      };
      this.writeDbAtomic(fresh);
      return fresh;
    }

    try {
      const raw = fs.readFileSync(this.dbFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DubVideoRecapDatabaseFile>;
      const jobs: Record<string, DubVideoRecapJobRecord> =
        parsed && parsed.jobs && typeof parsed.jobs === 'object' ? parsed.jobs : {};

      // Crash/restart recovery: move any in-flight RUNNING/QUEUED job to PAUSED so user can resume cleanly
      let recoveredAny = false;
      const now = Date.now();
      for (const job of Object.values(jobs)) {
        if (job.status === 'RUNNING' || job.status === 'QUEUED' || job.status === 'RETRYING') {
          job.status = 'PAUSED';
          if (job.transcriptStatus === 'RUNNING') job.transcriptStatus = 'PAUSED';
          if (job.scriptStatus === 'RUNNING') job.scriptStatus = 'PAUSED';
          if (job.voiceStatus === 'RUNNING') job.voiceStatus = 'PAUSED';
          if (job.renderStatus === 'RUNNING') job.renderStatus = 'PAUSED';
          if (Array.isArray(job.partPlan)) {
            for (const part of job.partPlan) {
              if (part.status === 'RUNNING') part.status = 'PAUSED';
            }
          }
          job.logs = [
            ...(job.logs || []).slice(-120),
            `[${new Date(now).toISOString()}] Recovered after restart — ready to resume from stage "${job.currentStage}".`
          ];
          job.updatedAt = now;
          recoveredAny = true;
        }
      }

      const migrated: DubVideoRecapDatabaseFile = {
        schemaVersion: DUB_DB_SCHEMA_VERSION,
        migratedAt: parsed.migratedAt || now,
        jobs
      };
      if (recoveredAny || parsed.schemaVersion !== DUB_DB_SCHEMA_VERSION) {
        this.writeDbAtomic(migrated);
      }
      return migrated;
    } catch {
      return {
        schemaVersion: DUB_DB_SCHEMA_VERSION,
        migratedAt: Date.now(),
        jobs: {}
      };
    }
  }

  private writeDbAtomic(data: DubVideoRecapDatabaseFile): void {
    const dir = path.dirname(this.dbFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.dbFilePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, this.dbFilePath);
  }

  saveJob(job: DubVideoRecapJobRecord): DubVideoRecapJobRecord {
    job.updatedAt = Date.now();
    this.db.jobs[job.jobId] = job;
    this.writeDbAtomic(this.db);
    return job;
  }

  getJob(jobId: string): DubVideoRecapJobRecord | undefined {
    const safeId = String(jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return this.db.jobs[safeId];
  }

  getJobForUser(jobId: string, userId: string): DubVideoRecapJobRecord | undefined {
    const job = this.getJob(jobId);
    if (!job) return undefined;
    if (job.userId !== userId) return undefined;
    return job;
  }

  listJobsForUser(userId: string): DubVideoRecapJobRecord[] {
    return Object.values(this.db.jobs)
      .filter((j) => j.userId === userId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  appendLog(jobId: string, message: string): void {
    const job = this.getJob(jobId);
    if (!job) return;
    job.logs = [...(job.logs || []).slice(-149), `[${new Date().toISOString()}] ${message}`];
    this.saveJob(job);
  }

  setStatus(jobId: string, status: DubJobStatus, errorMessage?: string): void {
    const job = this.getJob(jobId);
    if (!job) return;
    job.status = status;
    if (errorMessage !== undefined) {
      job.errorMessage = errorMessage;
    }
    this.saveJob(job);
  }

  deleteJob(jobId: string, userId: string): boolean {
    const job = this.getJobForUser(jobId, userId);
    if (!job) return false;
    delete this.db.jobs[job.jobId];
    this.writeDbAtomic(this.db);
    try {
      const workDir = this.getJobWorkDir(job.jobId);
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {}
    return true;
  }
}

export const defaultDubJobStore = new DubVideoRecapJobStore();
