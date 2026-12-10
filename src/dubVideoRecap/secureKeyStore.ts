/**
 * Encrypted server-side API key store for `Dub Video — RECAP LONG` (DUB_VIDEO_RECAP).
 *
 * Security guarantees:
 * - Keys are encrypted at rest with AES-256-GCM before touching disk (never plaintext in DB/JSON).
 * - Raw API keys are NEVER returned in public/UI responses or logged in errors.
 * - Supports one AssemblyAI key + up to 10 Gemini Pool keys per user.
 * - Strictly excludes Groq (Groq remains untouched for existing project features only).
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { AssemblyAiKeyStatusPublic, GeminiPoolKeyPublic } from './types';

export const MAX_GEMINI_POOL_KEYS = 10;

interface StoredAssemblyAiKey {
  apiKey: string;
  status: 'untested' | 'connected' | 'invalid' | 'error';
  lastCheckedAt: number | null;
  lastError: string | null;
  speechModel: string;
}

export interface StoredGeminiPoolKey {
  id: string;
  label: string;
  apiKey: string;
  isPrimary: boolean;
  status: 'untested' | 'usable' | 'invalid' | 'cooldown' | 'quota_exhausted';
  retryAfterAt: number | null;
  dailyResetAt: number | null;
  lastCheckedAt: number | null;
  lastError: string | null;
}

interface UserVaultData {
  assemblyAi?: StoredAssemblyAiKey;
  geminiPool: StoredGeminiPoolKey[];
}

interface FullVaultFile {
  schemaVersion: number;
  users: Record<string, UserVaultData>;
}

const DEFAULT_VAULT_DIR = path.resolve(process.cwd(), '.data');
const DEFAULT_VAULT_FILE = path.join(DEFAULT_VAULT_DIR, 'dub_video_recap_vault.enc');
const DEFAULT_SECRET_FILE = path.join(DEFAULT_VAULT_DIR, '.dub_vault_secret');

export function maskSecretKey(rawKey: string): string {
  const clean = String(rawKey || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••`;
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function sanitizePastedApiKey(raw: string): string {
  return String(raw || '')
    .replace(/[\r\n\t\s'"]+/g, '')
    .trim();
}

function getVaultEncryptionKey(vaultDir = DEFAULT_VAULT_DIR): Buffer {
  const envSecret = (process.env.DUB_KEY_VAULT_SECRET || '').trim();
  if (envSecret.length >= 16) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  const secretPath = path.join(vaultDir, '.dub_vault_secret');
  try {
    if (!fs.existsSync(vaultDir)) {
      fs.mkdirSync(vaultDir, { recursive: true });
    }
    if (fs.existsSync(secretPath)) {
      const hex = fs.readFileSync(secretPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(secretPath, generated.toString('hex'), { mode: 0o600 });
    return generated;
  } catch {
    return crypto.createHash('sha256').update(process.cwd()).digest();
  }
}

function encryptJsonPayload(payload: FullVaultFile, vaultDir = DEFAULT_VAULT_DIR): string {
  const key = getVaultEncryptionKey(vaultDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64')
  });
}

function decryptJsonPayload(rawText: string, vaultDir = DEFAULT_VAULT_DIR): FullVaultFile {
  const envelope = JSON.parse(rawText) as {
    v?: number;
    iv?: string;
    tag?: string;
    data?: string;
  };
  if (!envelope || !envelope.iv || !envelope.tag || !envelope.data) {
    throw new Error('Malformed vault envelope');
  }
  const key = getVaultEncryptionKey(vaultDir);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(envelope.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(envelope.data, 'base64')),
    decipher.final()
  ]);
  const parsed = JSON.parse(decrypted.toString('utf8')) as FullVaultFile;
  if (!parsed || typeof parsed !== 'object' || !parsed.users) {
    return { schemaVersion: 1, users: {} };
  }
  return parsed;
}

export class DubSecureKeyStore {
  private readonly vaultFilePath: string;
  private readonly vaultDir: string;

  constructor(vaultFilePath = DEFAULT_VAULT_FILE) {
    this.vaultFilePath = vaultFilePath;
    this.vaultDir = path.dirname(vaultFilePath);
  }

  private loadAll(): FullVaultFile {
    try {
      if (!fs.existsSync(this.vaultFilePath)) {
        return { schemaVersion: 1, users: {} };
      }
      const raw = fs.readFileSync(this.vaultFilePath, 'utf8');
      return decryptJsonPayload(raw, this.vaultDir);
    } catch {
      return { schemaVersion: 1, users: {} };
    }
  }

  private saveAll(vault: FullVaultFile): void {
    if (!fs.existsSync(this.vaultDir)) {
      fs.mkdirSync(this.vaultDir, { recursive: true });
    }
    const encrypted = encryptJsonPayload(vault, this.vaultDir);
    const tmpPath = `${this.vaultFilePath}.tmp`;
    fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 });
    fs.renameSync(tmpPath, this.vaultFilePath);
  }

  private normalizeUserId(userId: string): string {
    const clean = String(userId || '').trim().toLowerCase();
    return clean || 'default_user';
  }

  private getUserVault(vault: FullVaultFile, userId: string): UserVaultData {
    const key = this.normalizeUserId(userId);
    if (!vault.users[key]) {
      vault.users[key] = { geminiPool: [] };
    }
    if (!Array.isArray(vault.users[key].geminiPool)) {
      vault.users[key].geminiPool = [];
    }
    return vault.users[key];
  }

  // ---- AssemblyAI Key ----

  private normalizeAssemblyAiModel(model?: string): string {
    const raw = (model || process.env.ASSEMBLYAI_SPEECH_MODEL || 'universal-2').trim();
    if (!raw || raw.toLowerCase() === 'universal') return 'universal-2';
    return raw;
  }

  getAssemblyAiSecret(userId: string): { apiKey: string; speechModel: string } | null {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    if (!u.assemblyAi || !u.assemblyAi.apiKey) return null;
    return {
      apiKey: u.assemblyAi.apiKey,
      speechModel: this.normalizeAssemblyAiModel(u.assemblyAi.speechModel)
    };
  }

  getAssemblyAiPublicStatus(userId: string): AssemblyAiKeyStatusPublic {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    const defaultModel = this.normalizeAssemblyAiModel(process.env.ASSEMBLYAI_SPEECH_MODEL);
    if (!u.assemblyAi || !u.assemblyAi.apiKey) {
      return {
        hasKey: false,
        maskedKey: '',
        status: 'untested',
        lastCheckedAt: null,
        lastError: null,
        speechModel: defaultModel
      };
    }
    return {
      hasKey: true,
      maskedKey: maskSecretKey(u.assemblyAi.apiKey),
      status: u.assemblyAi.status,
      lastCheckedAt: u.assemblyAi.lastCheckedAt,
      lastError: u.assemblyAi.lastError,
      speechModel: this.normalizeAssemblyAiModel(u.assemblyAi.speechModel)
    };
  }

  setAssemblyAiKey(
    userId: string,
    rawKey: string,
    speechModel?: string
  ): AssemblyAiKeyStatusPublic {
    const cleaned = sanitizePastedApiKey(rawKey);
    if (!cleaned || cleaned.length < 10) {
      throw new Error('AssemblyAI API key is empty or too short.');
    }
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    u.assemblyAi = {
      apiKey: cleaned,
      status: 'untested',
      lastCheckedAt: null,
      lastError: null,
      speechModel: this.normalizeAssemblyAiModel(speechModel || u.assemblyAi?.speechModel)
    };
    this.saveAll(vault);
    return this.getAssemblyAiPublicStatus(userId);
  }

  updateAssemblyAiTestResult(
    userId: string,
    result: { status: 'connected' | 'invalid' | 'error'; lastError: string | null }
  ): AssemblyAiKeyStatusPublic {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    if (u.assemblyAi) {
      u.assemblyAi.status = result.status;
      u.assemblyAi.lastCheckedAt = Date.now();
      u.assemblyAi.lastError = result.lastError;
      this.saveAll(vault);
    }
    return this.getAssemblyAiPublicStatus(userId);
  }

  removeAssemblyAiKey(userId: string): AssemblyAiKeyStatusPublic {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    delete u.assemblyAi;
    this.saveAll(vault);
    return this.getAssemblyAiPublicStatus(userId);
  }

  // ---- Gemini Key Pool (Primary + up to 9 additional = Max 10) ----

  getGeminiPoolPublic(userId: string, nowMs = Date.now()): GeminiPoolKeyPublic[] {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    return u.geminiPool.map((k) => {
      let effectiveStatus = k.status;
      if (k.status === 'cooldown' && k.retryAfterAt && k.retryAfterAt <= nowMs) {
        effectiveStatus = 'usable';
      }
      if (k.status === 'quota_exhausted' && k.dailyResetAt && k.dailyResetAt <= nowMs) {
        effectiveStatus = 'usable';
      }
      return {
        id: k.id,
        label: k.label,
        maskedKey: maskSecretKey(k.apiKey),
        isPrimary: k.isPrimary,
        status: effectiveStatus,
        retryAfterAt: k.retryAfterAt,
        dailyResetAt: k.dailyResetAt,
        lastCheckedAt: k.lastCheckedAt,
        lastError: k.lastError
      };
    });
  }

  getGeminiPoolSecrets(userId: string): StoredGeminiPoolKey[] {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    return u.geminiPool.map((k) => ({ ...k }));
  }

  addGeminiPoolKey(
    userId: string,
    rawKey: string,
    options?: { label?: string; isPrimary?: boolean }
  ): GeminiPoolKeyPublic {
    const cleaned = sanitizePastedApiKey(rawKey);
    if (!cleaned || cleaned.length < 12) {
      throw new Error('Gemini API key is empty or invalid.');
    }
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    if (u.geminiPool.length >= MAX_GEMINI_POOL_KEYS) {
      throw new Error(`Maximum of ${MAX_GEMINI_POOL_KEYS} Gemini keys allowed in pool.`);
    }
    if (u.geminiPool.some((k) => k.apiKey === cleaned)) {
      throw new Error('Duplicate Gemini API key rejected.');
    }
    const isPrimary = Boolean(options?.isPrimary || u.geminiPool.length === 0);
    if (isPrimary) {
      u.geminiPool.forEach((k) => {
        k.isPrimary = false;
      });
    }
    const id = `gem_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const rec: StoredGeminiPoolKey = {
      id,
      label: (options?.label || (isPrimary ? 'Primary Gemini Key' : `Gemini Key #${u.geminiPool.length + 1}`)).trim(),
      apiKey: cleaned,
      isPrimary,
      status: 'untested',
      retryAfterAt: null,
      dailyResetAt: null,
      lastCheckedAt: null,
      lastError: null
    };
    u.geminiPool.push(rec);
    this.saveAll(vault);
    return {
      id: rec.id,
      label: rec.label,
      maskedKey: maskSecretKey(rec.apiKey),
      isPrimary: rec.isPrimary,
      status: rec.status,
      retryAfterAt: rec.retryAfterAt,
      dailyResetAt: rec.dailyResetAt,
      lastCheckedAt: rec.lastCheckedAt,
      lastError: rec.lastError
    };
  }

  removeGeminiPoolKey(userId: string, keyId: string): GeminiPoolKeyPublic[] {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    u.geminiPool = u.geminiPool.filter((k) => k.id !== keyId);
    if (u.geminiPool.length > 0 && !u.geminiPool.some((k) => k.isPrimary)) {
      u.geminiPool[0].isPrimary = true;
    }
    this.saveAll(vault);
    return this.getGeminiPoolPublic(userId);
  }

  setGeminiPrimaryKey(userId: string, keyId: string): GeminiPoolKeyPublic[] {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    if (!u.geminiPool.some((k) => k.id === keyId)) {
      throw new Error('Gemini key not found');
    }
    u.geminiPool.forEach((k) => {
      k.isPrimary = k.id === keyId;
    });
    this.saveAll(vault);
    return this.getGeminiPoolPublic(userId);
  }

  updateGeminiKeyStatus(
    userId: string,
    keyId: string,
    patch: Partial<
      Pick<
        StoredGeminiPoolKey,
        'status' | 'retryAfterAt' | 'dailyResetAt' | 'lastCheckedAt' | 'lastError'
      >
    >
  ): void {
    const vault = this.loadAll();
    const u = this.getUserVault(vault, userId);
    const target = u.geminiPool.find((k) => k.id === keyId);
    if (!target) return;
    if (patch.status !== undefined) target.status = patch.status;
    if (patch.retryAfterAt !== undefined) target.retryAfterAt = patch.retryAfterAt;
    if (patch.dailyResetAt !== undefined) target.dailyResetAt = patch.dailyResetAt;
    if (patch.lastCheckedAt !== undefined) target.lastCheckedAt = patch.lastCheckedAt;
    if (patch.lastError !== undefined) target.lastError = patch.lastError;
    this.saveAll(vault);
  }
}

export const defaultDubKeyStore = new DubSecureKeyStore();
