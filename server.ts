import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import https from 'https';
import crypto from 'crypto';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { pipeline } from 'stream/promises';
import { Readable } from 'stream';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type, Modality, ThinkingLevel } from '@google/genai';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  FREE_MAX_DURATION_SEC,
  calculateCreditCost,
  SCRIPT_STYLE_PROMPTS,
  VOICE_OPTIONS,
  SAVETIK_WEDDING_DRAMA_CUES,
  buildSyncedRecapCues,
  splitCuesIntoShortPhrases,
  getVoicePreviewSampleText,
  alignCuesWithAudioSync,
  computeAspectCanvasLayout,
  DEFAULT_DEEPRECAP_EDIT_CONFIG,
  hexToAssBgr,
  resolveBrandGridCoords,
  computeAssSubtitleFontSize,
  buildAssRoundedBoxPath,
  resolveBurmeseFontMeta,
  resolveSubtitleFontMeta,
  doesTextMatchSubtitleLanguage,
  needsSubtitleTranslation,
  parseTranslatedSubtitleChunkOutput,
  maskApiKeyString,
  parseBulkApiKeysInput,
  isApiKeyQuotaOrLimitError,
  selectNextHealthyPoolKey,
  recordPoolKeyOutcome,
  formatCooldownRemaining,
  getPoolDateKey,
  WORKERS_AI_WHISPER_MODEL,
  buildWorkersAiRunUrl,
  parseWorkersAiWhisperResult,
  parseWorkersAiWhisperTimedResult,
  formatTimedSttSegments,
  normalizeRecapTimelineCues,
  buildChronologicalSceneLockGuide,
  computeAudioScriptWindows,
  sliceTimedTranscriptForWindow,
  normalizeDialogueSubtitleCues,
  parseTimedSttTranscriptToCues,
  findUncoveredTranscriptSegments,
  mergeMissingDialogueCues,
  applyBurmeseDialogueExclamationRules,
  splitMultiSpeakerDialogueCues,
  buildCinematicTranslateSystemPrompt,
  groupCuesIntoTimedBlocks,
  resolveSttStrategyForMode,
  resolveMediaContentDisposition,
  shouldFailInsteadOfWeddingFallback,
  detectGeminiFailureMessage,
  isTransientModelOverloadError,
  resolveFallbackScriptModels,
  shouldAllowSameKeyModelFallbackOnQuota,
  computeGeminiBackoffDelayMs,
  compactMultimodalPartsForOverloadRetry,
  shouldSkipWorkersAiForPayloadSize,
  sanitizeMp4DownloadName,
  resolveEffectiveVideoDurationSec,
  extractCustomDomainHostname,
  resolveCustomAuthDomainInfo,
  isGoogleRedirectUriAuthorizedHtml,
  computeVisualKeyframePlan,
  parseFfmpegShowinfoPtsTimes,
  parseAndNormalizeVideoSourceUrl,
  buildSafeFetchedVideoFilename,
  extractRedNoteVideoInfoFromHtml,
  normalizeRedNoteCanonicalUrl,
  isGeminiApiKeyExplicitlyInvalid,
  classifyGeminiTestConnectionResult,
  buildEnhancedRecapSystemPrompt,
  resolveRecapNarrationToneDef,
  ORIGINAL_FLOW_SCRIPT_STYLE_GUIDELINES,
  isOwnerAdminEmail,
  normalizePlanIdToTier,
  getMaxGeminiApiKeysForTier,
  sanitizeGeminiApiKeyList,
  FREE_BURMESE_FONT_ID,
  FREE_DAILY_VIDEO_LIMIT,
  formatVoiceLineProgressLabel,
  isVoiceAllowedInMode,
  resolveAllowedBurmeseFontStyle,
  isSyntheticTestAccount,
  formatTelegramUserContactLine,
  type UserPlanTier,
  type AdminApiKeyRecord,
  type AntiCopyrightEffects,
  type ApiProviderType,
  type AspectCanvasLayout,
  type AspectRatioMode,
  type DeepRecapEditConfig,
  type ScriptStyleId,
  type RecapNarrationToneId,
  type TargetLanguageCode,
  type VoiceGender,
  type SubtitleCue,
  type BlurRegion,
  type SubtitleOverlayConfig,
  type ScriptAiModelId,
  type TtsEngineId,
  type SttEngineId,
  type SiteOnlineNotification
} from './src/utils/recapEngine.ts';
import {
  clampAssSubtitlePosY,
  countVisualSubtitleChars,
  wrapSubtitleTextForAss
} from './src/originalRecapAutoFlow/promptsAndRules.ts';
import {
  R2_MULTIPART_THRESHOLD_BYTES,
  R2_DEFAULT_PART_SIZE_BYTES,
  R2_MAX_UPLOAD_BYTES,
  isValidR2Config,
  maskR2Secret,
  buildR2Endpoint,
  buildR2ObjectKey,
  computeMultipartPlan,
  buildPublicR2ObjectUrl,
  createUploadUlid,
  getMediaContentType,
  stripSrtTimestampsToText,
  type R2KeyPrefix,
  type R2StoredConfig
} from './src/utils/r2Direct.ts';
import {
  extractLocalFallbackTitles,
  stripPartSuffixFromTitle,
  buildThumbnailImagePromptTemplate,
  buildCleanPosterArtworkPrompt,
  buildSceneTransformPosterPrompt,
  selectBestFramesByIndices,
  normalizeDirectorAnalysisResult,
  parseSafeLocalVideoFilename,
  clampThumbnailIntroDuration,
  resolveThumbnailPrependDimensions,
  buildThumbnailPrependFfmpegFilter,
  type ThumbnailDirectorAnalysis,
  type ThumbnailPrependFitMode
} from './src/utils/thumbnailStudio.ts';
import { createOriginalRecapRouter } from './src/originalRecapAutoFlow/originalRecapRouter.ts';
import { resolveOriginalRecapVoiceSpec } from './src/originalRecapAutoFlow/promptsAndRules.ts';
import { createDubVideoRecapRouter } from './src/dubVideoRecap/dubVideoRecapRouter.ts';

const require = createRequire(import.meta.url);
const WebSocketClient = require('ws');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const JOBS_TEMP_DIR = '/tmp/sw_recap_jobs';
if (!fs.existsSync(JOBS_TEMP_DIR)) {
  fs.mkdirSync(JOBS_TEMP_DIR, { recursive: true });
}
const FONTS_DIR = path.join(__dirname, 'public', 'fonts');
const R2_CONFIG_FILE = path.join(JOBS_TEMP_DIR, 'admin_r2_config.json');

function loadR2Config(): R2StoredConfig | null {
  try {
    if (fs.existsSync(R2_CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(R2_CONFIG_FILE, 'utf-8')) as Partial<R2StoredConfig>;
      if (isValidR2Config(raw)) {
        return {
          accountId: raw.accountId.trim(),
          accessKeyId: raw.accessKeyId.trim(),
          secretAccessKey: raw.secretAccessKey.trim(),
          bucketName: raw.bucketName.trim(),
          publicUrl: raw.publicUrl?.trim() || '',
          updatedAt: raw.updatedAt || Date.now()
        };
      }
    }
  } catch {}

  const envCfg: Partial<R2StoredConfig> = {
    accountId: process.env.R2_ACCOUNT_ID?.trim() || '',
    accessKeyId: process.env.R2_ACCESS_KEY_ID?.trim() || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY?.trim() || '',
    bucketName: process.env.R2_BUCKET_NAME?.trim() || '',
    publicUrl: process.env.R2_PUBLIC_URL?.trim() || ''
  };
  return isValidR2Config(envCfg) ? envCfg : null;
}

function saveR2Config(cfg: R2StoredConfig) {
  fs.writeFileSync(
    R2_CONFIG_FILE,
    JSON.stringify({ ...cfg, updatedAt: Date.now() }, null, 2),
    'utf-8'
  );
}

function clearSavedR2Config() {
  try {
    if (fs.existsSync(R2_CONFIG_FILE)) {
      fs.unlinkSync(R2_CONFIG_FILE);
    }
  } catch {}
}

function createR2S3Client(cfg: R2StoredConfig): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: buildR2Endpoint(cfg.accountId),
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey
    }
  });
}

async function downloadR2ObjectToFile(
  cfg: R2StoredConfig,
  objectKey: string,
  destPath: string
): Promise<boolean> {
  const client = createR2S3Client(cfg);
  const res = await client.send(
    new GetObjectCommand({
      Bucket: cfg.bucketName,
      Key: objectKey
    })
  );
  if (!res.Body) return false;
  const writeStream = fs.createWriteStream(destPath);
  const bodyStream =
    typeof (res.Body as any).pipe === 'function'
      ? (res.Body as NodeJS.ReadableStream)
      : Readable.fromWeb(res.Body as any);
  await pipeline(bodyStream, writeStream);
  return fs.existsSync(destPath) && fs.statSync(destPath).size > 0;
}

const r2UploadedExportKeyCache = new Map<string, { objectKey: string; sizeBytes: number; mtimeMs: number }>();

async function uploadLocalFileToR2(
  cfg: R2StoredConfig,
  localPath: string,
  objectKey: string,
  contentType: string,
  downloadFilename?: string
): Promise<{ objectKey: string; publicUrl?: string; signedGetUrl: string }> {
  const client = createR2S3Client(cfg);
  const fileStat = fs.statSync(localPath);
  const fileStream = fs.createReadStream(localPath);
  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucketName,
      Key: objectKey,
      Body: fileStream,
      ContentLength: fileStat.size,
      ContentType: contentType
    })
  );
  const signedGetUrl = await getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: cfg.bucketName,
      Key: objectKey,
      ResponseContentType: contentType,
      ...(downloadFilename
        ? { ResponseContentDisposition: `attachment; filename="${downloadFilename}"` }
        : {})
    }),
    { expiresIn: 3600 * 12 }
  );
  return {
    objectKey,
    publicUrl: buildPublicR2ObjectUrl(cfg.publicUrl, objectKey),
    signedGetUrl
  };
}

async function signExistingR2DownloadUrl(
  cfg: R2StoredConfig,
  objectKey: string,
  downloadFilename: string,
  contentType = 'video/mp4'
): Promise<string> {
  const client = createR2S3Client(cfg);
  return await getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: cfg.bucketName,
      Key: objectKey,
      ResponseContentType: contentType,
      ResponseContentDisposition: `attachment; filename="${downloadFilename}"`
    }),
    { expiresIn: 3600 * 12 }
  );
}

async function configureR2BucketCors(cfg: R2StoredConfig): Promise<void> {
  const client = createR2S3Client(cfg);
  await client.send(new HeadBucketCommand({ Bucket: cfg.bucketName }));
  await client.send(
    new PutBucketCorsCommand({
      Bucket: cfg.bucketName,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: ['*'],
            AllowedMethods: ['GET', 'PUT', 'POST', 'HEAD', 'DELETE'],
            AllowedHeaders: ['*'],
            ExposeHeaders: ['ETag', 'Content-Length', 'Content-Type'],
            MaxAgeSeconds: 86400
          }
        ]
      }
    })
  );
}

const execFilePromise = promisify(execFile);

async function execFileAsync(
  file: string,
  args: string[],
  options: { timeout?: number; maxBuffer?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFilePromise(file, args, {
    timeout: options.timeout ?? 900_000,
    maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024,
    encoding: 'utf8'
  });
  return {
    stdout: typeof res.stdout === 'string' ? res.stdout : String(res.stdout ?? ''),
    stderr: typeof res.stderr === 'string' ? res.stderr : String(res.stderr ?? '')
  };
}

const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_SEC_MS_GEC_VERSION = '2-143.0.3650.75';
let cachedEdgeGec: { token: string; muid: string; expiresAt: number } | null = null;

function getEdgeDrmTokens(): { token: string; muid: string } {
  const now = Date.now();
  if (cachedEdgeGec && cachedEdgeGec.expiresAt > now) {
    return { token: cachedEdgeGec.token, muid: cachedEdgeGec.muid };
  }
  const drmScript = path.join(__dirname, 'src', 'utils', 'edge_drm.py');
  const token = execFileSync('python3', [drmScript], {
    cwd: path.join(__dirname, 'src', 'utils')
  })
    .toString()
    .trim();
  const muid = crypto.randomBytes(16).toString('hex').toUpperCase();
  cachedEdgeGec = {
    token,
    muid,
    expiresAt: now + 240_000 // Cache for 4 minutes (Edge 5-minute window)
  };
  return { token, muid };
}

function getEdgeNeuralVoiceName(targetLanguage: TargetLanguageCode, voiceGender: VoiceGender): string {
  const voiceMeta = VOICE_OPTIONS.find((v) => v.id === voiceGender);
  const isFemale =
    voiceMeta?.genderLabel === 'Female' ||
    voiceGender === 'female' ||
    voiceGender === 'aoede' ||
    voiceGender === 'leda' ||
    voiceGender === 'zephyr';

  if (targetLanguage === 'my') {
    return isFemale ? 'my-MM-NilarNeural' : 'my-MM-ThihaNeural';
  }
  if (targetLanguage === 'th') {
    return isFemale ? 'th-TH-PremwadeeNeural' : 'th-TH-NiwatNeural';
  }
  if (targetLanguage === 'ja') {
    return isFemale ? 'ja-JP-NanamiNeural' : 'ja-JP-KeitaNeural';
  }
  if (targetLanguage === 'ko') {
    return isFemale ? 'ko-KR-SunHiNeural' : 'ko-KR-InJoonNeural';
  }
  if (targetLanguage === 'zh') {
    return isFemale ? 'zh-CN-XiaoxiaoNeural' : 'zh-CN-YunxiNeural';
  }
  return isFemale ? 'en-US-AriaNeural' : 'en-US-ChristopherNeural';
}

function escapeSsmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

interface VoiceCharacterProfile {
  pitch: string;
  rate: string;
  ffmpegFilter?: string;
}

const VOICE_CHARACTER_PROFILES: Record<VoiceGender, VoiceCharacterProfile> = {
  male: { pitch: '+0Hz', rate: '+7%' },
  female: { pitch: '+0Hz', rate: '+7%' },
  free_cinema_male: {
    pitch: '-12Hz',
    rate: '+5%',
    ffmpegFilter: 'asetrate=24000*0.92,aresample=24000,atempo=1.0870,bass=g=3.5:f=140'
  },
  free_action_male: {
    pitch: '-4Hz',
    rate: '+14%',
    ffmpegFilter: 'equalizer=f=200:t=q:w=1.2:g=2.5,equalizer=f=2800:t=q:w=1.4:g=2.5'
  },
  free_youth_male: {
    pitch: '+10Hz',
    rate: '+12%',
    ffmpegFilter: 'asetrate=24000*1.05,aresample=24000,atempo=0.9524,treble=g=2'
  },
  free_doc_male: {
    pitch: '-7Hz',
    rate: '+2%',
    ffmpegFilter: 'asetrate=24000*0.95,aresample=24000,atempo=1.0526,bass=g=2.5:f=160'
  },
  free_horror_male: {
    pitch: '-16Hz',
    rate: '-3%',
    ffmpegFilter: 'asetrate=24000*0.89,aresample=24000,atempo=1.1236,bass=g=4:f=120,lowpass=f=4800'
  },
  free_drama_female: {
    pitch: '-4Hz',
    rate: '+4%',
    ffmpegFilter: 'asetrate=24000*0.97,aresample=24000,atempo=1.0309,equalizer=f=320:t=q:w=1.3:g=2'
  },
  free_bright_female: {
    pitch: '+11Hz',
    rate: '+12%',
    ffmpegFilter: 'asetrate=24000*1.05,aresample=24000,atempo=0.9524,treble=g=2.5'
  },
  free_story_female: {
    pitch: '-8Hz',
    rate: '+2%',
    ffmpegFilter: 'asetrate=24000*0.94,aresample=24000,atempo=1.0638,bass=g=2:f=180'
  },
  free_anime_female: {
    pitch: '+16Hz',
    rate: '+11%',
    ffmpegFilter: 'asetrate=24000*1.08,aresample=24000,atempo=0.9259,equalizer=f=3000:t=q:w=1.4:g=2.5'
  },
  free_news_female: {
    pitch: '+3Hz',
    rate: '+14%',
    ffmpegFilter: 'equalizer=f=2600:t=q:w=1.3:g=2.5'
  },
  kore: {
    pitch: '-4Hz',
    rate: '+7%',
    ffmpegFilter: 'asetrate=24000*0.98,aresample=24000,atempo=1.0204,equalizer=f=220:t=q:w=1.2:g=2,equalizer=f=3200:t=q:w=1.5:g=2.5'
  },
  aoede: {
    pitch: '+6Hz',
    rate: '+8%',
    ffmpegFilter: 'asetrate=24000*1.03,aresample=24000,atempo=0.9709,treble=g=2.5'
  },
  charon: {
    pitch: '-12Hz',
    rate: '+6%',
    ffmpegFilter: 'asetrate=24000*0.92,aresample=24000,atempo=1.0870,bass=g=3.5:f=140'
  },
  leda: {
    pitch: '+10Hz',
    rate: '+8%',
    ffmpegFilter: 'asetrate=24000*1.05,aresample=24000,atempo=0.9524,equalizer=f=2800:t=q:w=1.4:g=2'
  },
  fenrir: {
    pitch: '-6Hz',
    rate: '+9%',
    ffmpegFilter: 'asetrate=24000*0.96,aresample=24000,atempo=1.0417,equalizer=f=180:t=q:w=1.2:g=3,equalizer=f=2600:t=q:w=1.4:g=3'
  },
  puck: {
    pitch: '+12Hz',
    rate: '+9%',
    ffmpegFilter: 'asetrate=24000*1.06,aresample=24000,atempo=0.9434,treble=g=2'
  },
  orus: {
    pitch: '-9Hz',
    rate: '+6%',
    ffmpegFilter: 'asetrate=24000*0.94,aresample=24000,atempo=1.0638,bass=g=3:f=160'
  },
  zephyr: {
    pitch: '-4Hz',
    rate: '+7%',
    ffmpegFilter: 'asetrate=24000*0.97,aresample=24000,atempo=1.0309,equalizer=f=320:t=q:w=1.3:g=2'
  }
};

/**
 * Synthesizes genuine Microsoft Edge Neural TTS MP3 (`my-MM-ThihaNeural` / `my-MM-NilarNeural`)
 * directly via Microsoft Edge ReadAloud WebSocket with Sec-MS-GEC v2 DRM authentication.
 */
async function synthesizeEdgeNeuralMp3Once(
  text: string,
  edgeVoiceName: string,
  rateStr = '+7%',
  pitchStr = '+0Hz'
): Promise<Buffer | null> {
  try {
    const { token: secMsGec, muid } = getEdgeDrmTokens();
    const connId = crypto.randomBytes(16).toString('hex');
    const reqId = crypto.randomBytes(16).toString('hex');
    const wsUrl = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}&ConnectionId=${connId}`;

    return await new Promise<Buffer | null>((resolve) => {
      const ws = new WebSocketClient(wsUrl, {
        headers: {
          Pragma: 'no-cache',
          Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'Cache-Control': 'no-cache',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
          Cookie: `muid=${muid};`
        }
      });

      const audioChunks: Buffer[] = [];
      let settled = false;
      const finish = (buf: Buffer | null) => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {}
        resolve(buf);
      };

      const timeout = setTimeout(() => {
        finish(audioChunks.length > 0 ? Buffer.concat(audioChunks) : null);
      }, 9500);

      ws.on('open', () => {
        const configMsg =
          `X-Timestamp:${new Date().toString()}\r\n` +
          `Content-Type:application/json; charset=utf-8\r\n` +
          `Path:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {
                    sentenceBoundaryEnabled: 'false',
                    wordBoundaryEnabled: 'true'
                  },
                  outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
                }
              }
            }
          });
        ws.send(configMsg);

        const langTag = edgeVoiceName.split('-').slice(0, 2).join('-') || 'my-MM';
        const ssml =
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${langTag}'>` +
          `<voice name='${edgeVoiceName}'>` +
          `<prosody pitch='${pitchStr}' rate='${rateStr}' volume='+0%'>${escapeSsmlText(text)}</prosody>` +
          `</voice></speak>`;

        const ssmlMsg =
          `X-RequestId:${reqId}\r\n` +
          `Content-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${new Date().toString()}Z\r\n` +
          `Path:ssml\r\n\r\n` +
          ssml;
        ws.send(ssmlMsg);
      });

      ws.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) {
          const headerLen = data.readUInt16BE(0);
          const audioPayload = data.subarray(2 + headerLen);
          if (audioPayload.length > 0) {
            audioChunks.push(audioPayload);
          }
        } else {
          const str = data.toString();
          if (str.includes('Path:turn.end')) {
            clearTimeout(timeout);
            const combined = Buffer.concat(audioChunks);
            finish(combined.length > 200 ? combined : null);
          }
        }
      });

      ws.on('error', () => {
        clearTimeout(timeout);
        finish(null);
      });

      ws.on('close', () => {
        clearTimeout(timeout);
        const combined = Buffer.concat(audioChunks);
        finish(combined.length > 200 ? combined : null);
      });
    });
  } catch (err) {
    console.warn('[Edge Neural TTS] Synthesis warning:', err);
    return null;
  }
}

async function synthesizeEdgeNeuralMp3(
  text: string,
  edgeVoiceName: string,
  rateStr = '+7%',
  pitchStr = '+0Hz'
): Promise<Buffer | null> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const buf = await synthesizeEdgeNeuralMp3Once(text, edgeVoiceName, rateStr, pitchStr);
    if (buf && buf.length > 200) {
      return buf;
    }
    if (attempt === 2) {
      // Refresh DRM token before final attempt in case Edge rotated or throttled the current MUID
      cachedEdgeGec = null;
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 240 * attempt + Math.floor(Math.random() * 120)));
    }
  }
  return null;
}

/**
 * Wraps raw 16-bit PCM mono 24kHz buffer in a valid RIFF WAV header so browsers can decode it natively
 */
function pcm16ToWavBuffer(pcmBuffer: Buffer, sampleRate = 24000, numChannels = 1): Buffer {
  const byteRate = sampleRate * numChannels * 2;
  const blockAlign = numChannels * 2;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

/**
 * Generates a speech-cadence synthesized WAV audio buffer as an offline last-resort fallback
 */
function synthesizeCadenceWavBuffer(
  cues: SubtitleCue[],
  durationSec: number,
  voiceGender: VoiceGender
): Buffer {
  const sampleRate = 24000;
  const totalSamples = Math.min(
    sampleRate * 300,
    Math.max(sampleRate * 4, Math.floor(durationSec * sampleRate))
  );
  const pcm = Buffer.alloc(totalSamples * 2);

  const baseFreq =
    voiceGender === 'female' || voiceGender === 'kore' || voiceGender === 'aoede' || voiceGender === 'leda' || voiceGender === 'zephyr'
      ? 205
      : voiceGender === 'puck'
        ? 165
        : 130;

  for (const cue of cues) {
    const startSample = Math.max(0, Math.floor((cue.start_ms / 1000) * sampleRate));
    const endSample = Math.min(totalSamples, Math.floor((cue.end_ms / 1000) * sampleRate));
    const cueLen = endSample - startSample;
    if (cueLen <= 0) continue;

    for (let i = 0; i < cueLen; i++) {
      const sampleIdx = startSample + i;
      const t = i / sampleRate;
      const syllableEnv = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4.5 * t);
      const fadeFrames = Math.min(1200, Math.floor(cueLen * 0.1));
      let edgeEnv = 1;
      if (i < fadeFrames) edgeEnv = i / fadeFrames;
      else if (i > cueLen - fadeFrames) edgeEnv = (cueLen - i) / fadeFrames;

      const f0 = baseFreq * (1 + 0.08 * Math.sin(2 * Math.PI * 1.7 * t) - 0.04 * (i / cueLen));
      const harmonic1 = Math.sin(2 * Math.PI * f0 * t);
      const harmonic2 = 0.45 * Math.sin(2 * Math.PI * f0 * 2 * t);
      const harmonic3 = 0.22 * Math.sin(2 * Math.PI * f0 * 3 * t);
      const signal = (harmonic1 + harmonic2 + harmonic3) * 0.35 * syllableEnv * edgeEnv;

      const intSample = Math.max(-32767, Math.min(32767, Math.floor(signal * 32767)));
      pcm.writeInt16LE(intSample, sampleIdx * 2);
    }
  }

  return pcm16ToWavBuffer(pcm, sampleRate, 1);
}

let geminiTtsCooldownUntil = 0;

/**
 * Synthesizes distinct Studio Pro voices via Gemini 2.5 Flash Preview TTS (`prebuiltVoiceConfig`)
 * and trims leading/trailing silence so previews and dubs start crisply.
 * Note: Quota/rate-limit errors are rethrown when `rethrowOnRotate` is true so the
 * Multi-API Key Pool can immediately auto-switch to the next Admin Gemini key.
 */
async function synthesizeGeminiProVoiceWavBuffer(
  ai: GoogleGenAI,
  text: string,
  geminiVoiceName: string,
  jobId: string,
  maxDurationSec?: number,
  rethrowOnRotate = false
): Promise<{ wavBuffer: Buffer; durationMs: number; modelUsed?: string } | null> {
  if (!rethrowOnRotate && Date.now() < geminiTtsCooldownUntil) {
    return null;
  }
  try {
    const cleanText = text.trim();
    if (!cleanText) return null;

    let inlinePart: { data?: string; mimeType?: string } | undefined;
    let modelUsed = '';
    let lastQuotaErr: unknown = null;
    let lastNonQuotaErr: unknown = null;
    const ttsCandidates = [
      'gemini-3.8-flash-lite-tts',
      'gemini-3.8-flash-tts',
      'gemini-2.5-flash-preview-tts',
      'gemini-2.5-pro-preview-tts'
    ];
    for (const ttsModel of ttsCandidates) {
      let advanceToNextModel = false;
      for (let ttsAttempt = 0; ttsAttempt < 2; ttsAttempt++) {
        try {
          const ttsResponse = await ai.models.generateContent({
            model: ttsModel,
            contents: [{ role: 'user', parts: [{ text: cleanText }] }],
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: geminiVoiceName }
                }
              }
            }
          });
          const parts = ttsResponse.candidates?.[0]?.content?.parts || [];
          const foundInline = parts.find((p) => Boolean(p?.inlineData?.data))?.inlineData;
          if (foundInline?.data) {
            inlinePart = foundInline;
            modelUsed = ttsModel;
            break;
          }
          // Model returned empty / non-audio response (e.g. finishReason=OTHER) — try next TTS candidate
          advanceToNextModel = true;
          lastNonQuotaErr = new Error(
            `TTS model ${ttsModel} returned no audio data (finishReason=${ttsResponse.candidates?.[0]?.finishReason || 'empty'}).`
          );
          break;
        } catch (ttsErr) {
          const msg = ttsErr instanceof Error ? ttsErr.message : String(ttsErr || '');
          const lower = msg.toLowerCase();
          const errInfo = isApiKeyQuotaOrLimitError(ttsErr);

          // Invalid API key — abort candidate loop immediately so key rotator can move to the next key
          if (isGeminiApiKeyExplicitlyInvalid(ttsErr)) {
            throw ttsErr;
          }

          // Per-model quota / 429 — try remaining TTS model buckets on this key before rotating key
          if (errInfo.shouldRotate || errInfo.isQuotaLimit) {
            lastQuotaErr = ttsErr;
            advanceToNextModel = true;
            break;
          }

          // Model unavailable / unsupported on this key or endpoint — fall through to next TTS candidate
          if (
            msg.includes('404') ||
            lower.includes('not found') ||
            msg.includes('400') ||
            lower.includes('invalid_argument') ||
            lower.includes('not supported') ||
            msg.includes('403') ||
            lower.includes('permission') ||
            lower.includes('not enabled')
          ) {
            lastNonQuotaErr = ttsErr;
            advanceToNextModel = true;
            break;
          }

          if (ttsAttempt === 0 && isTransientModelOverloadError(ttsErr)) {
            await new Promise((r) => setTimeout(r, 1100));
            continue;
          }
          if (isTransientModelOverloadError(ttsErr)) {
            lastNonQuotaErr = ttsErr;
            advanceToNextModel = true;
            break;
          }
          lastNonQuotaErr = ttsErr;
          advanceToNextModel = true;
          break;
        }
      }
      if (inlinePart?.data) break;
      if (!advanceToNextModel) break;
    }

    if (!inlinePart?.data) {
      if (lastQuotaErr) {
        throw lastQuotaErr;
      }
      if (lastNonQuotaErr) {
        const msg = lastNonQuotaErr instanceof Error ? lastNonQuotaErr.message : String(lastNonQuotaErr);
        console.warn(`[Gemini Pro TTS:${geminiVoiceName}] All TTS candidates failed: ${msg.slice(0, 220)}`);
      }
      return null;
    }

    const rawBuffer = Buffer.from(inlinePart.data, 'base64');
    const rawWav =
      rawBuffer.subarray(0, 4).toString('ascii') === 'RIFF'
        ? rawBuffer
        : pcm16ToWavBuffer(rawBuffer, 24000, 1);

    const inWav = path.join(JOBS_TEMP_DIR, `${jobId}_gem_in.wav`);
    const outWav = path.join(JOBS_TEMP_DIR, `${jobId}_gem_out.wav`);
    try {
      fs.writeFileSync(inWav, rawWav);
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        inWav,
        '-af',
        'silenceremove=start_periods=1:start_duration=0.04:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_duration=0.04:start_threshold=-45dB,areverse,volume=1.32',
        '-ar',
        '24000',
        '-ac',
        '1',
        '-c:a',
        'pcm_s16le',
        outWav
      ]);

      let finalWav = fs.existsSync(outWav) ? fs.readFileSync(outWav) : rawWav;
      let durationMs = Math.max(400, Math.round((Math.max(0, finalWav.length - 44) / (24000 * 2)) * 1000));

      if (maxDurationSec && durationMs > maxDurationSec * 1000 * 1.05) {
        const stretchFactor = Math.min(1.12, Number((durationMs / (maxDurationSec * 1000)).toFixed(3)));
        if (stretchFactor > 1.02) {
          const fitWav = path.join(JOBS_TEMP_DIR, `${jobId}_gem_fit.wav`);
          try {
            await execFileAsync('ffmpeg', [
              '-y',
              '-i',
              outWav,
              '-af',
              `atempo=${stretchFactor}`,
              '-ar',
              '24000',
              '-ac',
              '1',
              '-c:a',
              'pcm_s16le',
              fitWav
            ]);
            if (fs.existsSync(fitWav)) {
              finalWav = fs.readFileSync(fitWav);
              durationMs = Math.max(400, Math.round((Math.max(0, finalWav.length - 44) / (24000 * 2)) * 1000));
            }
          } finally {
            try {
              if (fs.existsSync(fitWav)) fs.unlinkSync(fitWav);
            } catch {}
          }
        }
      }

      return { wavBuffer: finalWav, durationMs, modelUsed };
    } finally {
      try {
        if (fs.existsSync(inWav)) fs.unlinkSync(inWav);
        if (fs.existsSync(outWav)) fs.unlinkSync(outWav);
      } catch {}
    }
  } catch (err: any) {
    const errInfo = isApiKeyQuotaOrLimitError(err);
    if (rethrowOnRotate && (errInfo.shouldRotate || isGeminiApiKeyExplicitlyInvalid(err))) {
      throw err;
    }
    const msg = String(err?.message || err || '');
    if (!rethrowOnRotate && errInfo.isQuotaLimit) {
      const retryMatch = msg.match(/"retryDelay"\s*:\s*"(\d+)s"/);
      const retrySec = retryMatch ? Number(retryMatch[1]) : 3600;
      const cooldownMs = Math.min(12 * 3600_000, Math.max(60_000, retrySec * 1000));
      const wasCoolingDown = Date.now() < geminiTtsCooldownUntil;
      geminiTtsCooldownUntil = Date.now() + cooldownMs;
      if (!wasCoolingDown) {
        console.info(
          `[Gemini TTS] Quota reached; switching voices to Neural Character TTS fallback for ${Math.round(cooldownMs / 60_000)}m.`
        );
      }
    } else {
      console.warn(`[Gemini Pro TTS:${geminiVoiceName}] Falling back to Neural Character TTS:`, msg.slice(0, 220));
    }
    return null;
  }
}

/**
 * Synthesizes Gemini Pro Studio Voices (~15s scene-locked blocks) so 3+ minute Credit Mode
 * videos stay tightly synced to visual scenes from start to finish instead of drifting.
 */
async function synthesizeGeminiProVoiceCuesWavBuffer(
  ai: GoogleGenAI,
  cues: SubtitleCue[],
  geminiVoiceName: string,
  jobId: string,
  totalDurationSec: number,
  rethrowOnRotate = false,
  onLineProgress?: (doneLines: number, totalLines: number) => void
): Promise<{ wavBuffer: Buffer; syncedCues: SubtitleCue[] } | null> {
  if (!cues.length) return null;
  if (cues.length <= 3) {
    onLineProgress?.(0, cues.length);
    const combined = cues.map((c) => c.text.trim()).filter(Boolean).join(' ');
    const single = await synthesizeGeminiProVoiceWavBuffer(
      ai,
      combined,
      geminiVoiceName,
      jobId,
      totalDurationSec,
      rethrowOnRotate
    );
    if (!single) return null;
    onLineProgress?.(cues.length, cues.length);
    return {
      wavBuffer: single.wavBuffer,
      syncedCues: alignCuesProportionallyToAudioDuration(cues, single.durationMs)
    };
  }

  const sampleRate = 24000;
  const blocks = groupCuesIntoTimedBlocks(cues, 25000);
  const blockAudio: Array<{ pcm: Buffer; durationMs: number } | null> = new Array(blocks.length).fill(null);
  let doneLines = 0;
  const totalLines = cues.length;
  onLineProgress?.(0, totalLines);

  // Sequential pacing (concurrency = 1 with 350ms gap) prevents Gemini Pro TTS RPM 429 bursts on a single API key
  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx++) {
    const block = blocks[blockIdx];
    const slotSec = Math.max(2, (block.endMs - block.startMs) / 1000);
    const res = await synthesizeGeminiProVoiceWavBuffer(
      ai,
      block.combinedText,
      geminiVoiceName,
      `${jobId}_blk${blockIdx}`,
      slotSec * 1.08,
      rethrowOnRotate
    );
    if (res && res.wavBuffer.length > 44) {
      blockAudio[blockIdx] = {
        pcm: res.wavBuffer.subarray(44),
        durationMs: res.durationMs
      };
    }
    doneLines += block.cues.length;
    onLineProgress?.(doneLines, totalLines);
    if (blockIdx + 1 < blocks.length) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  if (blockAudio.some((b) => !b)) {
    return null;
  }

  const totalTargetMs = Math.max(4000, Math.round(totalDurationSec * 1000));
  const blockSchedules = alignCuesWithAudioSync(
    blocks.map((blk, i) => ({
      id: `blk-${i}`,
      start_ms: blk.startMs,
      end_ms: blk.endMs,
      text: blk.combinedText
    })),
    blockAudio.map((a) => a?.durationMs || 4000),
    100,
    true,
    totalTargetMs,
    600
  );

  let maxEndMs = totalTargetMs;
  for (const s of blockSchedules) {
    maxEndMs = Math.max(maxEndMs, s.cue.end_ms + 120);
  }
  const masterSamples = Math.max(sampleRate * 2, Math.ceil((maxEndMs / 1000) * sampleRate));
  const masterPcm = Buffer.alloc(masterSamples * 2, 0);
  const syncedCues: SubtitleCue[] = [];
  let cueSeq = 1;

  for (let i = 0; i < blocks.length; i++) {
    const item = blockSchedules[i];
    const audio = blockAudio[i]!;
    let pcm = audio.pcm;

    if (item.tempoFactor > 1.02) {
      const clampedTempo = Math.max(1.0, Math.min(1.12, item.tempoFactor));
      const inRaw = path.join(JOBS_TEMP_DIR, `${jobId}_gblk_in_${i}.pcm`);
      const outStretch = path.join(JOBS_TEMP_DIR, `${jobId}_gblk_out_${i}.pcm`);
      try {
        fs.writeFileSync(inRaw, pcm);
        await execFileAsync('ffmpeg', [
          '-y',
          '-f',
          's16le',
          '-ar',
          String(sampleRate),
          '-ac',
          '1',
          '-i',
          inRaw,
          '-af',
          `atempo=${clampedTempo}`,
          '-f',
          's16le',
          '-acodec',
          'pcm_s16le',
          '-ar',
          String(sampleRate),
          '-ac',
          '1',
          outStretch
        ]);
        if (fs.existsSync(outStretch)) {
          pcm = fs.readFileSync(outStretch);
        }
      } catch {}
      try {
        if (fs.existsSync(inRaw)) fs.unlinkSync(inRaw);
        if (fs.existsSync(outStretch)) fs.unlinkSync(outStretch);
      } catch {}
    }

    const actualBlockMs = Math.max(400, Math.round((Math.floor(pcm.length / 2) / sampleRate) * 1000));
    const startSample = Math.max(0, Math.floor((item.cue.start_ms / 1000) * sampleRate));
    const targetByteOffset = startSample * 2;
    if (targetByteOffset < masterPcm.length) {
      const bytesToCopy = Math.min(pcm.length, masterPcm.length - targetByteOffset);
      pcm.copy(masterPcm, targetByteOffset, 0, bytesToCopy);
    }

    const subCues = blocks[i].cues;
    const weights = subCues.map((c) => Math.max(4, c.text.trim().length));
    const totalWeight = weights.reduce((a, b) => a + b, 0) || subCues.length;
    let subCursor = item.cue.start_ms;
    for (let j = 0; j < subCues.length; j++) {
      const isLast = j === subCues.length - 1;
      const share = isLast
        ? Math.max(320, item.cue.start_ms + actualBlockMs - subCursor)
        : Math.max(320, Math.round((weights[j] / totalWeight) * actualBlockMs));
      const cStart = subCursor;
      const cEnd = Math.max(cStart + 300, isLast ? item.cue.start_ms + actualBlockMs : cStart + share - 40);
      syncedCues.push({
        ...subCues[j],
        id: `cue-${cueSeq++}`,
        start_ms: cStart,
        end_ms: cEnd
      });
      subCursor = cStart + share;
    }
  }

  return {
    wavBuffer: pcm16ToWavBuffer(masterPcm, sampleRate, 1),
    syncedCues
  };
}

function alignCuesProportionallyToAudioDuration(
  cues: SubtitleCue[],
  totalAudioMs: number
): SubtitleCue[] {
  if (!cues.length || totalAudioMs <= 400) return cues;
  const startOffsetMs = 60;
  const usableMs = Math.max(400, totalAudioMs - startOffsetMs - 120);
  const weights = cues.map((c) => Math.max(4, c.text.trim().length));
  const totalWeight = weights.reduce((a, b) => a + b, 0) || cues.length;

  let cursorMs = startOffsetMs;
  return cues.map((c, idx) => {
    const shareMs =
      idx === cues.length - 1
        ? Math.max(350, startOffsetMs + usableMs - cursorMs)
        : Math.max(350, Math.round((weights[idx] / totalWeight) * usableMs));
    const start_ms = cursorMs;
    const end_ms = Math.min(totalAudioMs, start_ms + Math.max(320, shareMs - 60));
    cursorMs = start_ms + shareMs;
    return { ...c, start_ms, end_ms: Math.max(start_ms + 300, end_ms) };
  });
}

/**
 * Generates real spoken Microsoft Edge Neural TTS (`my-MM-ThihaNeural` & `my-MM-NilarNeural`)
 * AND synchronizes each subtitle cue's `start_ms` and `end_ms` using the 3-Method Audio & Video Sync:
 *   1. Timestamp-anchored Timeline (`cue.start_ms` & `cue.end_ms`)
 *   2. Exact Spoken Duration + 80ms–120ms Natural Breath Pause (`breathPauseMs`)
 *   3. Dynamic Tempo Fit (`atempo` when a phrase exceeds its scene window)
 */
async function synthesizeNeuralSpokenWavBuffer(
  cues: SubtitleCue[],
  targetLanguage: TargetLanguageCode,
  voiceGender: VoiceGender,
  jobId: string,
  _pitchShiftEffect = false,
  totalDurationSec?: number,
  breathPauseMs = 100,
  dynamicTempoFit = true,
  onLineProgress?: (doneLines: number, totalLines: number) => void
): Promise<{ wavBuffer: Buffer; syncedCues: SubtitleCue[]; voiceEngineUsed: string } | null> {
  try {
    const edgeVoiceName = getEdgeNeuralVoiceName(targetLanguage, voiceGender);
    const voiceProfile = VOICE_CHARACTER_PROFILES[voiceGender] || VOICE_CHARACTER_PROFILES.male;
    const tlMap: Record<TargetLanguageCode, string> = {
      my: 'my',
      th: 'th',
      ja: 'ja',
      ko: 'ko',
      zh: 'zh-CN',
      en: 'en'
    };
    const tl = tlMap[targetLanguage] || 'my';
    const sampleRate = 24000;

    // 1. Synthesize each sentence cue with genuine Microsoft Edge Neural TTS (`my-MM-ThihaNeural` / `my-MM-NilarNeural`)
    //    Use batchSize=2 to prevent Microsoft Edge WebSocket 503 throttling mid-video
    const cueMp3Buffers: Array<Buffer | null> = new Array(cues.length).fill(null);
    const totalLines = cues.length;
    let doneLines = 0;
    onLineProgress?.(0, totalLines);
    const batchSize = cues.length > 14 ? 6 : 2;
    for (let b = 0; b < cues.length; b += batchSize) {
      const slice = cues.slice(b, b + batchSize);
      await Promise.all(
        slice.map(async (cue, idx) => {
          try {
            const cleanText = cue.text.trim();
            if (!cleanText) return;

            // Primary: Microsoft Edge Neural TTS (`my-MM-ThihaNeural` / `my-MM-NilarNeural`) with voice-specific prosody
            const edgeBuf = await synthesizeEdgeNeuralMp3(
              cleanText,
              edgeVoiceName,
              voiceProfile.rate,
              voiceProfile.pitch
            );
            if (edgeBuf && edgeBuf.length > 200) {
              cueMp3Buffers[b + idx] = edgeBuf;
              return;
            }

            // Fallback only if Edge WebSocket fails after retries
            try {
              const ttsUrl = `https://translate.googleapis.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
                cleanText.slice(0, 175)
              )}&tl=${tl}&client=gtx`;
              const resp = await fetch(ttsUrl, {
                headers: {
                  'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
                }
              });
              if (resp.ok) {
                const arrBuf = await resp.arrayBuffer();
                if (arrBuf.byteLength > 200) {
                  cueMp3Buffers[b + idx] = Buffer.from(arrBuf);
                }
              }
            } catch {}
          } finally {
            doneLines += 1;
            onLineProgress?.(doneLines, totalLines);
          }
        })
      );
    }

    const validCount = cueMp3Buffers.filter(Boolean).length;
    if (validCount === 0) return null;

    // 2. Decode each cue's Edge Neural MP3 into 24kHz 16-bit mono PCM with gentle silence trimming (-50dB)
    const rawPcmSegments: Array<Buffer | null> = new Array(cues.length).fill(null);
    const rawDurationsMs: number[] = new Array(cues.length).fill(1400);
    const baseFilterChain =
      'silenceremove=start_periods=1:start_duration=0.03:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_duration=0.03:start_threshold=-50dB,areverse,volume=1.45';
    const fullAudioFilter = voiceProfile.ffmpegFilter
      ? `${baseFilterChain},${voiceProfile.ffmpegFilter}`
      : baseFilterChain;

    for (let i = 0; i < cues.length; i++) {
      const mp3Buf = cueMp3Buffers[i];
      if (!mp3Buf) continue;
      const inMp3 = path.join(JOBS_TEMP_DIR, `${jobId}_c${i}.mp3`);
      const outPcm = path.join(JOBS_TEMP_DIR, `${jobId}_c${i}.pcm`);
      try {
        fs.writeFileSync(inMp3, mp3Buf);
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          inMp3,
          '-af',
          fullAudioFilter,
          '-f',
          's16le',
          '-acodec',
          'pcm_s16le',
          '-ar',
          String(sampleRate),
          '-ac',
          '1',
          outPcm
        ]);
        if (fs.existsSync(outPcm)) {
          const pcm = fs.readFileSync(outPcm);
          rawPcmSegments[i] = pcm;
          const samples = Math.floor(pcm.length / 2);
          rawDurationsMs[i] = Math.max(320, Math.round((samples / sampleRate) * 1000));
        }
      } catch {}
      try {
        if (fs.existsSync(inMp3)) fs.unlinkSync(inMp3);
        if (fs.existsSync(outPcm)) fs.unlinkSync(outPcm);
      } catch {}
    }

    // 3. Apply the 3-Method Continuous Audio & Video Sync (`alignCuesWithAudioSync`)
    const syncSchedule = alignCuesWithAudioSync(
      cues,
      rawDurationsMs,
      breathPauseMs,
      dynamicTempoFit,
      totalDurationSec ? Math.round(totalDurationSec * 1000) : undefined,
      220
    );

    const syncedCues: SubtitleCue[] = [];
    const placedChunks: Array<{ startSample: number; pcm: Buffer }> = [];
    let maxEndMs = 0;
    let liveCursorMs = 60;
    let maxAppliedCueTempo = 1.0;

    for (let i = 0; i < syncSchedule.length; i++) {
      const item = syncSchedule[i];
      let pcm = rawPcmSegments[i];

      // Method 3 (Steady Tempo Fit): smoothly compress within <=1.12x via FFmpeg `atempo` so voice never rushes abruptly
      if (pcm && pcm.length > 4 && item.tempoFactor > 1.015) {
        const clampedTempo = Math.max(1.0, Math.min(1.12, item.tempoFactor));
        maxAppliedCueTempo = Math.max(maxAppliedCueTempo, clampedTempo);
        const inRaw = path.join(JOBS_TEMP_DIR, `${jobId}_stretch_in_${i}.pcm`);
        const outStretch = path.join(JOBS_TEMP_DIR, `${jobId}_stretch_out_${i}.pcm`);
        try {
          fs.writeFileSync(inRaw, pcm);
          await execFileAsync('ffmpeg', [
            '-y',
            '-f',
            's16le',
            '-ar',
            String(sampleRate),
            '-ac',
            '1',
            '-i',
            inRaw,
            '-af',
            `atempo=${clampedTempo}`,
            '-f',
            's16le',
            '-acodec',
            'pcm_s16le',
            '-ar',
            String(sampleRate),
            '-ac',
            '1',
            outStretch
          ]);
          if (fs.existsSync(outStretch)) {
            pcm = fs.readFileSync(outStretch);
          }
        } catch {}
        try {
          if (fs.existsSync(inRaw)) fs.unlinkSync(inRaw);
          if (fs.existsSync(outStretch)) fs.unlinkSync(outStretch);
        } catch {}
      }

      const safeStartMs = i === 0 ? item.cue.start_ms : Math.max(liveCursorMs, item.cue.start_ms);

      if (pcm && pcm.length > 4) {
        const actualSamples = Math.floor(pcm.length / 2);
        const actualMs = Math.max(320, Math.round((actualSamples / sampleRate) * 1000));
        const alignedCue: SubtitleCue = {
          ...item.cue,
          start_ms: safeStartMs,
          end_ms: safeStartMs + actualMs
        };
        syncedCues.push(alignedCue);
        const startSample = Math.max(0, Math.floor((alignedCue.start_ms / 1000) * sampleRate));
        placedChunks.push({ startSample, pcm });
        liveCursorMs = alignedCue.end_ms + item.breathPauseAfterMs;
        maxEndMs = Math.max(maxEndMs, liveCursorMs);
      } else {
        const fallbackDur = Math.max(320, item.cue.end_ms - item.cue.start_ms);
        const fallbackCue: SubtitleCue = {
          ...item.cue,
          start_ms: safeStartMs,
          end_ms: safeStartMs + fallbackDur
        };
        syncedCues.push(fallbackCue);
        liveCursorMs = fallbackCue.end_ms + item.breathPauseAfterMs;
        maxEndMs = Math.max(maxEndMs, liveCursorMs);
      }
    }

    let finalSyncedCues = syncedCues;
    const requestedTotalMs = totalDurationSec ? Math.round(totalDurationSec * 1000) : 0;
    const rawSpokenEndMs = finalSyncedCues.length
      ? finalSyncedCues[finalSyncedCues.length - 1].end_ms
      : maxEndMs;
    const targetTotalMs = Math.max(requestedTotalMs, rawSpokenEndMs + 120);
    const totalSamples = Math.max(
      sampleRate * 2,
      Math.ceil((targetTotalMs / 1000) * sampleRate)
    );
    let masterPcm = Buffer.alloc(totalSamples * 2, 0);

    for (const chunk of placedChunks) {
      const targetByteOffset = chunk.startSample * 2;
      if (targetByteOffset < masterPcm.length) {
        const bytesToCopy = Math.min(chunk.pcm.length, masterPcm.length - targetByteOffset);
        chunk.pcm.copy(masterPcm, targetByteOffset, 0, bytesToCopy);
      }
    }

    // If multi-cue narration slightly exceeded video duration, smoothly fit masterPcm within totalDurationSec
    // with a bounded combined tempo ceiling (<=1.15x) so voice never double-stacks into rushed speech.
    const capMs = requestedTotalMs > 1500 ? requestedTotalMs - 80 : 0;
    const maxSafeMasterFit = Number(Math.max(1.0, Math.min(1.12, 1.15 / Math.max(1.0, maxAppliedCueTempo))).toFixed(3));
    if (finalSyncedCues.length > 1 && capMs > 0 && rawSpokenEndMs > requestedTotalMs + 40 && maxSafeMasterFit > 1.01) {
      const fitFactor = Number(Math.min(maxSafeMasterFit, rawSpokenEndMs / capMs).toFixed(3));
      const spokenSamples = Math.min(masterPcm.length / 2, Math.ceil((rawSpokenEndMs / 1000) * sampleRate));
      const trimmedIn = path.join(JOBS_TEMP_DIR, `${jobId}_fit_in.pcm`);
      const fittedOut = path.join(JOBS_TEMP_DIR, `${jobId}_fit_out.pcm`);
      try {
        fs.writeFileSync(trimmedIn, masterPcm.subarray(0, spokenSamples * 2));
        await execFileAsync('ffmpeg', [
          '-y',
          '-f',
          's16le',
          '-ar',
          String(sampleRate),
          '-ac',
          '1',
          '-i',
          trimmedIn,
          '-af',
          `atempo=${fitFactor}`,
          '-f',
          's16le',
          '-acodec',
          'pcm_s16le',
          '-ar',
          String(sampleRate),
          '-ac',
          '1',
          fittedOut
        ]);
        if (fs.existsSync(fittedOut)) {
          const fittedPcm = fs.readFileSync(fittedOut);
          const fittedMs = Math.max(400, Math.round((Math.floor(fittedPcm.length / 2) / sampleRate) * 1000));
          const timeScale = fittedMs / rawSpokenEndMs;
          finalSyncedCues = finalSyncedCues.map((c) => ({
            ...c,
            start_ms: Math.round(c.start_ms * timeScale),
            end_ms: Math.max(Math.round(c.start_ms * timeScale) + 280, Math.round(c.end_ms * timeScale))
          }));
          const exactSamples = Math.ceil((requestedTotalMs / 1000) * sampleRate);
          const cappedPcm = Buffer.alloc(exactSamples * 2, 0);
          fittedPcm.copy(cappedPcm, 0, 0, Math.min(fittedPcm.length, cappedPcm.length));
          masterPcm = cappedPcm;
        }
      } catch {}
      try {
        if (fs.existsSync(trimmedIn)) fs.unlinkSync(trimmedIn);
        if (fs.existsSync(fittedOut)) fs.unlinkSync(fittedOut);
      } catch {}
    }

    return {
      wavBuffer: pcm16ToWavBuffer(masterPcm, sampleRate, 1),
      syncedCues: finalSyncedCues,
      voiceEngineUsed: edgeVoiceName
    };
  } catch (err) {
    console.warn('[TTS] Neural spoken TTS synthesis warning:', err);
    return null;
  }
}

/**
 * Formats milliseconds into ASS subtitle timestamp H:MM:SS.CC (centiseconds)
 */
function msToAssTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const mins = Math.floor((safe % 3_600_000) / 60_000);
  const secs = Math.floor((safe % 60_000) / 1000);
  const cs = Math.floor((safe % 1000) / 10);
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * Probes display-oriented video width, height (respecting phone rotate/displaymatrix metadata),
 * duration in seconds, and whether an audio stream exists via ffprobe.
 */
async function probeVideoDimensions(videoPath: string): Promise<{
  width: number;
  height: number;
  durationSec: number;
  hasAudio: boolean;
}> {
  let width = 720;
  let height = 1280;
  let durationSec = 0;
  let hasAudio = false;
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,width,height,duration,side_data_list:stream_tags=rotate:format=duration',
        '-of',
        'json',
        videoPath
      ],
      { timeout: 30_000 }
    );
    const parsed = JSON.parse(stdout.trim());
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
    const videoStream = streams.find((s: any) => s?.codec_type === 'video' && s?.width > 64 && s?.height > 64);
    const audioStream = streams.find((s: any) => s?.codec_type === 'audio');
    hasAudio = Boolean(audioStream);
    if (videoStream) {
      let w = Number(videoStream.width);
      let h = Number(videoStream.height);
      const tagRot = Number(videoStream?.tags?.rotate || 0);
      const sideRot = Array.isArray(videoStream?.side_data_list)
        ? Number(videoStream.side_data_list.find((d: any) => d?.rotation !== undefined)?.rotation || 0)
        : 0;
      const rot = Math.abs(tagRot || sideRot);
      if (rot === 90 || rot === 270) {
        [w, h] = [h, w];
      }
      width = Math.max(64, w - (w % 2));
      height = Math.max(64, h - (h % 2));
    }
    const formatDur = Number(parsed?.format?.duration);
    const videoDur = Number(videoStream?.duration);
    const audioDur = Number(audioStream?.duration);
    const bestDur =
      Number.isFinite(formatDur) && formatDur > 0.5
        ? formatDur
        : Number.isFinite(videoDur) && videoDur > 0.5
          ? videoDur
          : Number.isFinite(audioDur) && audioDur > 0.5
            ? audioDur
            : 0;
    if (bestDur > 0.5) {
      durationSec = bestDur;
    }
  } catch (probeErr) {
    console.warn('[ffprobe] probeVideoDimensions warning:', probeErr);
  }
  return { width, height, durationSec, hasAudio };
}

/**
 * Writes an uploaded base64 dataUrl brand logo image to a temporary PNG file for FFmpeg overlay
 */
function writeTempBrandLogoFile(editConfig: DeepRecapEditConfig | undefined, jobId: string): string | null {
  try {
    const dataUrl = editConfig?.brandLogo?.enabled ? editConfig.brandLogo.dataUrl : undefined;
    if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
    const base64Part = dataUrl.replace(/^data:image\/[^;]+;base64,/, '');
    if (base64Part.length < 32) return null;
    const logoPath = path.join(JOBS_TEMP_DIR, `${jobId}_logo.png`);
    fs.writeFileSync(logoPath, Buffer.from(base64Part, 'base64'));
    return fs.existsSync(logoPath) && fs.statSync(logoPath).size > 32 ? logoPath : null;
  } catch {
    return null;
  }
}

const pangoBoxMeasureCache = new Map<string, { w: number; h: number }>();

/**
 * Batch-measures exact pixel bounding boxes for Burmese/multilingual cues using PangoCairo
 * so ASS rounded pill boxes hug every subtitle tightly (with in-memory cache + deterministic heuristic fallback).
 */
function measureCueBoxesWithPango(
  texts: string[],
  pangoPx: number,
  maxTextWidthPx: number,
  pangoFontDesc = 'Padauk Bold'
): { w: number; h: number }[] {
  if (!texts.length) return [];
  const safeMaxW = Math.max(120, Math.round(maxTextWidthPx));
  const results: ({ w: number; h: number } | null)[] = new Array(texts.length).fill(null);
  const uncachedIndices: number[] = [];
  const uncachedTexts: string[] = [];

  for (let i = 0; i < texts.length; i++) {
    const key = `${pangoFontDesc}|${pangoPx}|${safeMaxW}|${texts[i]}`;
    const cached = pangoBoxMeasureCache.get(key);
    if (cached) {
      results[i] = cached;
    } else {
      uncachedIndices.push(i);
      uncachedTexts.push(texts[i]);
    }
  }

  if (uncachedTexts.length === 0) {
    return results as { w: number; h: number }[];
  }

  try {
    const pyCode = `
import ctypes, json, os, sys
data = json.loads(sys.stdin.read())
texts = data["texts"]
font_px = max(12, int(data["fontPx"]))
max_w = max(120, int(data["maxW"]))
font_desc = data.get("fontDesc") or "Padauk Bold"
fonts_dir = data.get("fontsDir") or ""
if fonts_dir and os.path.isdir(fonts_dir):
  fc = ctypes.CDLL("libfontconfig.so.1")
  fc.FcConfigGetCurrent.restype = ctypes.c_void_p
  fc.FcConfigAppFontAddDir.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
  fc.FcConfigAppFontAddDir(fc.FcConfigGetCurrent(), fonts_dir.encode("utf-8"))
cairo = ctypes.CDLL("libcairo.so.2")
pango = ctypes.CDLL("libpango-1.0.so.0")
pangocairo = ctypes.CDLL("libpangocairo-1.0.so.0")
cairo.cairo_image_surface_create.restype = ctypes.c_void_p
cairo.cairo_create.restype = ctypes.c_void_p
cairo.cairo_create.argtypes = [ctypes.c_void_p]
pangocairo.pango_cairo_create_layout.restype = ctypes.c_void_p
pangocairo.pango_cairo_create_layout.argtypes = [ctypes.c_void_p]
pango.pango_font_description_from_string.restype = ctypes.c_void_p
pango.pango_font_description_from_string.argtypes = [ctypes.c_char_p]
pango.pango_layout_set_font_description.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
pango.pango_layout_set_text.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
pango.pango_layout_set_width.argtypes = [ctypes.c_void_p, ctypes.c_int]
pango.pango_layout_set_alignment.argtypes = [ctypes.c_void_p, ctypes.c_int]
pango.pango_layout_get_pixel_size.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int)]
surf = cairo.cairo_image_surface_create(0, 10, 10)
cr = cairo.cairo_create(surf)
layout = pangocairo.pango_cairo_create_layout(cr)
desc = pango.pango_font_description_from_string(f"{font_desc} {font_px}px".encode("utf-8"))
pango.pango_layout_set_font_description(layout, desc)
pango.pango_layout_set_width(layout, max_w * 1024)
pango.pango_layout_set_alignment(layout, 1)
out = []
w = ctypes.c_int()
h = ctypes.c_int()
for t in texts:
  b = t.encode("utf-8")
  pango.pango_layout_set_text(layout, b, len(b))
  pango.pango_layout_get_pixel_size(layout, ctypes.byref(w), ctypes.byref(h))
  out.append({"w": max(24, int(w.value)), "h": max(font_px + 6, int(h.value))})
sys.stdout.write(json.dumps(out))
`;
    const raw = execFileSync('python3', ['-c', pyCode], {
      input: JSON.stringify({
        texts: uncachedTexts,
        fontPx: pangoPx,
        maxW: safeMaxW,
        fontDesc: pangoFontDesc,
        fontsDir: FONTS_DIR
      }),
      timeout: 3000,
      maxBuffer: 2 * 1024 * 1024
    }).toString();
    const parsed = JSON.parse(raw) as { w: number; h: number }[];
    if (Array.isArray(parsed) && parsed.length === uncachedTexts.length) {
      for (let j = 0; j < uncachedIndices.length; j++) {
        const origIdx = uncachedIndices[j];
        const box = parsed[j];
        results[origIdx] = box;
        if (pangoBoxMeasureCache.size > 4000) pangoBoxMeasureCache.clear();
        pangoBoxMeasureCache.set(`${pangoFontDesc}|${pangoPx}|${safeMaxW}|${texts[origIdx]}`, box);
      }
      return results as { w: number; h: number }[];
    }
  } catch {}
  return texts.map((t, idx) => {
    if (results[idx]) return results[idx]!;
    const estW = Math.min(safeMaxW, Math.max(60, Math.round(t.length * pangoPx * 0.62)));
    const lines = Math.max(1, Math.ceil((t.length * pangoPx * 0.62) / safeMaxW));
    return { w: estW, h: Math.round(lines * pangoPx * 1.45) };
  });
}

/**
 * Generates an Advanced SubStation Alpha (.ass) file for:
 * - Burned-in Burmese/multilingual subtitles with calibrated size, Unicode-accurate Myanmar fonts, rounded pill background, custom color & outline thickness
 * - Optional Channel Watermark Text (static 9-grid or smooth moving)
 */
function writeAssSubtitleFile(
  assFilePath: string,
  cues: SubtitleCue[],
  subtitleConfig: SubtitleOverlayConfig | undefined,
  vidW: number,
  vidH: number,
  editConfig?: DeepRecapEditConfig,
  totalDurationSec = 150
): boolean {
  const activeEdit = editConfig || DEFAULT_DEEPRECAP_EDIT_CONFIG;
  const hasCues = Boolean(cues && cues.length > 0 && subtitleConfig?.enabled !== false);
  const wmText = activeEdit.watermarkText?.enabled ? (activeEdit.watermarkText.text || '').trim() : '';
  const hasWatermark = wmText.length > 0;
  if (!hasCues && !hasWatermark) return false;

  const cfg: SubtitleOverlayConfig = subtitleConfig || {
    enabled: true,
    x: 50,
    y: 74,
    fontSize: 40,
    style: 'box_black',
    fontStyle: 'Yati_Round',
    maxWidth: 88,
    samplePreviewLight: false
  };

  const cueSampleText = (cues || [])
    .map((c) => (c?.text || '').trim())
    .filter(Boolean)
    .slice(0, 5)
    .join(' ');
  const fontMeta = resolveSubtitleFontMeta(
    cfg.fontStyle,
    cfg.subtitleLanguage,
    cueSampleText
  );
  const scaleFactor = vidW / 540;
  const fontSizePx = computeAssSubtitleFontSize(cfg.fontSize || 40, vidW, vidH);
  const marginSide = Math.max(24, Math.round(vidW * 0.06));
  const posX = Math.max(marginSide + 20, Math.min(vidW - marginSide - 20, Math.round(((cfg.x ?? 50) / 100) * vidW)));
  const posY = Math.max(40, Math.min(vidH - 40, Math.round((Math.min(cfg.y ?? 74, 86) / 100) * vidH)));

  // ASS colors are &HAABBGGRR (Alpha, Blue, Green, Red)
  const isBoxBlack = cfg.style === 'box_black';
  const customPrimary = hexToAssBgr(activeEdit.captionTextColor);
  const primaryColor = customPrimary || (isBoxBlack ? '&H0047E0FD' : '&H00FFFFFF');
  const outlineColor = '&H00000000';
  const backColor = '&H64000000';
  // Use BorderStyle=1 for both modes; Highlight (`box_black`) draws a true smooth rounded-corner pill on Layer 0!
  const borderStyle = 1;
  const customOutline =
    typeof activeEdit.captionOutlineWidth === 'number'
      ? Math.max(0, Math.round(activeEdit.captionOutlineWidth * scaleFactor * 1.15))
      : Math.max(2, Math.round(fontSizePx * 0.1));
  const outlineWidth = isBoxBlack ? Math.max(1.5, Number((fontSizePx * 0.04).toFixed(1))) : customOutline;
  const shadowDepth = isBoxBlack ? 0 : 2;

  // Watermark ASS Style
  const wmOpacity = Math.max(10, Math.min(100, activeEdit.watermarkText?.opacity ?? 75));
  const wmAlphaHex = Math.max(0, Math.min(230, Math.round((1 - wmOpacity / 100) * 255)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  const wmPrimary = `&H${wmAlphaHex}FFFFFF`;
  const wmOutline = `&H${wmAlphaHex}000000`;
  const wmSizePx = Math.max(16, Math.round((activeEdit.watermarkText?.sizePx || 18) * scaleFactor * 1.15));

  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${vidW}`,
    `PlayResY: ${vidH}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: BoxBg,Arial,20,&H24000000,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1`,
    `Style: Default,${fontMeta.assFontName},${fontSizePx},${primaryColor},&H000000FF,${outlineColor},${backColor},${fontMeta.assBold},0,0,0,100,100,0,0,${borderStyle},${outlineWidth},${shadowDepth},5,${marginSide},${marginSide},12,1`,
    `Style: Watermark,DejaVu Sans,${wmSizePx},${wmPrimary},&H000000FF,${wmOutline},&H64000000,-1,0,0,0,100,100,0,0,1,2,1,5,12,12,12,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  if (hasCues) {
    const maxTextWidthPx = Math.max(140, vidW - marginSide * 2);
    const maxLineVisualChars = Math.max(14, Math.floor(maxTextWidthPx / Math.max(12, fontSizePx * 0.56)));
    const cleanCueList = cues
      .map((cue) => {
        const cleanText = (cue.text || '').replace(/\r?\n/g, ' ').replace(/[{}]/g, '').trim();
        const wrappedLines = wrapSubtitleTextForAss(cleanText, maxLineVisualChars, 3);
        const longestLineVis = wrappedLines.reduce(
          (max, ln) => Math.max(max, countVisualSubtitleChars(ln)),
          0
        );
        return {
          cue,
          cleanText,
          wrappedLines,
          longestLineVis,
          assWrappedText: wrappedLines.join('\\N') || cleanText
        };
      })
      .filter((item) => item.cleanText.length > 0);

    // Calibrated per-font Pango px matching libass rendered glyphs inside bundled FONTS_DIR
    const pangoScale = fontMeta.pangoAssScale || 0.70;
    const pangoPx = Math.max(12, Math.round(fontSizePx * pangoScale));
    const measuredBoxes = isBoxBlack
      ? measureCueBoxesWithPango(
          cleanCueList.map((i) => i.wrappedLines.join('\n')),
          pangoPx,
          maxTextWidthPx,
          fontMeta.pangoFontDesc
        )
      : [];

    const padX = Math.max(20, Math.round(fontSizePx * 0.52));
    const padY = Math.max(11, Math.round(fontSizePx * 0.24));

    for (let idx = 0; idx < cleanCueList.length; idx++) {
      const { cue, wrappedLines, longestLineVis, assWrappedText } = cleanCueList[idx];
      const startStr = msToAssTime(cue.start_ms);
      const endStr = msToAssTime(Math.max(cue.start_ms + 300, cue.end_ms));
      const lineCount = Math.max(1, wrappedLines.length);
      const estBoxH = measuredBoxes[idx]
        ? Math.max(Math.round(fontSizePx * 1.18 * lineCount), measuredBoxes[idx].h + padY * 2)
        : Math.max(Math.round(fontSizePx * 1.18 * lineCount), Math.round(fontSizePx * 1.35 * lineCount));
      const safePosY = clampAssSubtitlePosY(
        posY,
        estBoxH,
        vidH,
        Math.max(14, Math.round(vidH * 0.025))
      );
      const estLongestPx = longestLineVis * fontSizePx * 0.54;
      const fscxTag =
        estLongestPx > maxTextWidthPx
          ? `\\fscx${Math.max(76, Math.floor((maxTextWidthPx / estLongestPx) * 100))}`
          : '';

      if (isBoxBlack && measuredBoxes[idx]) {
        const boxW = Math.min(Math.round(vidW * 0.90), measuredBoxes[idx].w + padX * 2);
        const boxH = estBoxH;
        const radius = Math.min(Math.floor(boxH / 2), Math.max(10, Math.round(fontSizePx * 0.30)));
        const pillPath = buildAssRoundedBoxPath(boxW, boxH, radius);
        lines.push(
          `Dialogue: 0,${startStr},${endStr},BoxBg,,0,0,0,,{\\an5\\pos(${posX},${safePosY})\\p1}${pillPath}{\\p0}`
        );
      }

      lines.push(
        `Dialogue: 1,${startStr},${endStr},Default,,0,0,0,,{\\an5\\pos(${posX},${safePosY})\\q0${fscxTag}}${assWrappedText}`
      );
    }
  }

  if (hasWatermark) {
    const safeWmText = wmText.replace(/\r?\n/g, ' ').replace(/[{}]/g, '').trim();
    const maxDurMs = Math.max(5000, Math.round(totalDurationSec * 1000) + 1000);
    if (activeEdit.watermarkText.moving) {
      const segMs = 6000;
      const pts = [
        { x: Math.round(vidW * 0.2), y: Math.round(vidH * 0.14) },
        { x: Math.round(vidW * 0.8), y: Math.round(vidH * 0.42) },
        { x: Math.round(vidW * 0.22), y: Math.round(vidH * 0.78) },
        { x: Math.round(vidW * 0.78), y: Math.round(vidH * 0.18) }
      ];
      let curMs = 0;
      let idx = 0;
      while (curMs < maxDurMs) {
        const nextMs = Math.min(maxDurMs, curMs + segMs);
        const p1 = pts[idx % pts.length];
        const p2 = pts[(idx + 1) % pts.length];
        lines.push(
          `Dialogue: 1,${msToAssTime(curMs)},${msToAssTime(nextMs)},Watermark,,0,0,0,,{\\an5\\move(${p1.x},${p1.y},${p2.x},${p2.y})}${safeWmText}`
        );
        curMs = nextMs;
        idx++;
      }
    } else {
      const marginPx = Math.max(16, Math.round(vidW * 0.04));
      const { x, y, assAlign } = resolveBrandGridCoords(
        activeEdit.watermarkText.pos || 'tr',
        vidW,
        vidH,
        0,
        0,
        marginPx
      );
      lines.push(
        `Dialogue: 1,0:00:00.00,${msToAssTime(maxDurMs)},Watermark,,0,0,0,,{\\an${assAlign}\\pos(${x},${y})}${safeWmText}`
      );
    }
  }

  fs.writeFileSync(assFilePath, lines.join('\n'), 'utf8');
  return fs.existsSync(assFilePath);
}

/**
 * Builds an FFmpeg complex filter graph fragment for video that applies:
 * 1) Mirror flip (`hflip`) if enabled
 * 2) Framing & Aspect Ratio (`Pad blur bg` with fast 1/4-res blur OR `Crop fill` top/center/bottom + `Frame Zoom`)
 * 3) Anti-Copyright Visual Effects (`Slight crop`, `Dynamic zoom`, `Color shift`, `Film grain`)
 * 4) Optional Full-Width Original Subtitle Cover Band (`boxblur` strip)
 * 5) User's draggable Blur watermark boxes (`boxblur` over exact x, y, width, height %)
 * 6) Optional Circular Brand Logo image overlay (`[2:v]`)
 * 7) Burned-in Subtitles + Channel Watermark Text (`ass` filter)
 */
function buildVideoBurnFilterGraph(
  vidW: number,
  vidH: number,
  needsDownscale: boolean,
  mirrorFlip: boolean,
  blurEnabled: boolean,
  blurRegions: BlurRegion[] | undefined,
  assFilePath: string | null,
  aspectLayout?: AspectCanvasLayout,
  editConfig?: DeepRecapEditConfig,
  hasBrandLogoInput = false,
  effects?: Partial<AntiCopyrightEffects>
): { filterSteps: string[]; finalVideoLabel: string; hasVisualEdits: boolean } {
  const filterSteps: string[] = [];
  let currentLabel = '[0:v]';
  let stepIdx = 0;

  if (mirrorFlip) {
    const nextLabel = `[vflip${stepIdx++}]`;
    filterSteps.push(`${currentLabel}hflip${nextLabel}`);
    currentLabel = nextLabel;
  }

  // Edge trim from Slight crop (~5.2%) and/or Dynamic zoom (~6.5%)
  const slightCropRatio = effects?.crop ? 0.948 : 1.0;
  const dynamicZoomRatio = effects?.zoom ? 0.935 : 1.0;
  const combinedEdgeKeep = Number((slightCropRatio * dynamicZoomRatio).toFixed(4));
  const combinedEdgeOffset = Number(((1 - combinedEdgeKeep) / 2).toFixed(4));
  const edgeCropExpr =
    combinedEdgeKeep < 0.995
      ? `crop=trunc(iw*${combinedEdgeKeep}/2)*2:trunc(ih*${combinedEdgeKeep}/2)*2:trunc(iw*${combinedEdgeOffset}/2)*2:trunc(ih*${combinedEdgeOffset}/2)*2,`
      : '';

  if (aspectLayout?.needsAspectBlurPad) {
    const bgInLbl = `[vabg_in${stepIdx}]`;
    const fgInLbl = `[vafg_in${stepIdx}]`;
    const bgOutLbl = `[vabg${stepIdx}]`;
    const fgOutLbl = `[vafg${stepIdx}]`;
    const aspectOutLbl = `[vaspect${stepIdx}]`;
    stepIdx++;

    // Fast 1/4-resolution blur for the backdrop (16x faster than full-HD boxblur with identical frosted look)
    const bgSmallW = Math.max(64, Math.round(aspectLayout.outW / 4 / 2) * 2);
    const bgSmallH = Math.max(64, Math.round(aspectLayout.outH / 4 / 2) * 2);

    filterSteps.push(`${currentLabel}split=2${bgInLbl}${fgInLbl}`);
    filterSteps.push(
      `${bgInLbl}scale=${bgSmallW}:${bgSmallH}:force_original_aspect_ratio=increase,crop=${bgSmallW}:${bgSmallH},boxblur=6:2,scale=${aspectLayout.outW}:${aspectLayout.outH}:flags=bilinear,setsar=1,eq=brightness=-0.12:saturation=1.08${bgOutLbl}`
    );
    const fgCropPrefix = aspectLayout.needsCropFill
      ? `crop=${aspectLayout.srcCropW}:${aspectLayout.srcCropH}:${aspectLayout.srcCropX}:${aspectLayout.srcCropY},`
      : '';
    filterSteps.push(
      `${fgInLbl}${fgCropPrefix}${edgeCropExpr}scale=${aspectLayout.fgW}:${aspectLayout.fgH},setsar=1${fgOutLbl}`
    );
    filterSteps.push(
      `${bgOutLbl}${fgOutLbl}overlay=${aspectLayout.fgX}:${aspectLayout.fgY}:shortest=1${aspectOutLbl}`
    );
    currentLabel = aspectOutLbl;
  } else if (aspectLayout?.needsCropFill) {
    const nextLabel = `[vcropfill${stepIdx++}]`;
    filterSteps.push(
      `${currentLabel}crop=${aspectLayout.srcCropW}:${aspectLayout.srcCropH}:${aspectLayout.srcCropX}:${aspectLayout.srcCropY},${edgeCropExpr}scale=${aspectLayout.outW}:${aspectLayout.outH},setsar=1${nextLabel}`
    );
    currentLabel = nextLabel;
  } else if (needsDownscale || edgeCropExpr) {
    const nextLabel = `[vscale${stepIdx++}]`;
    filterSteps.push(`${currentLabel}${edgeCropExpr}scale=${vidW}:${vidH},setsar=1${nextLabel}`);
    currentLabel = nextLabel;
  }

  // Anti-Copyright Color Shift & Film Grain
  if (effects?.colorShift || effects?.grain) {
    const fxParts: string[] = [];
    if (effects?.colorShift) {
      fxParts.push('hue=h=18:s=1.25,eq=contrast=1.06:brightness=0.015');
    }
    if (effects?.grain) {
      fxParts.push('noise=alls=5:allf=t');
    }
    if (fxParts.length > 0) {
      const nextLabel = `[vfx${stepIdx++}]`;
      filterSteps.push(`${currentLabel}${fxParts.join(',')}${nextLabel}`);
      currentLabel = nextLabel;
    }
  }

  // Full-Width Original Subtitle Cover Band
  if (editConfig?.coverSubtitleBand?.enabled) {
    const bandPct = Math.max(3, Math.min(50, editConfig.coverSubtitleBand.heightPct || 14));
    const bottomPct = Math.max(0, Math.min(60, editConfig.coverSubtitleBand.bottomPct ?? 6));
    const strength = Math.max(1, Math.min(40, editConfig.coverSubtitleBand.blurStrength || 20));
    const bw = Math.max(16, vidW - (vidW % 2));
    let bh = Math.max(16, Math.min(vidH, Math.round((bandPct / 100) * vidH)));
    bh = Math.max(16, bh - (bh % 2));
    const bottomPx = Math.round((bottomPct / 100) * vidH);
    let by = Math.max(0, Math.min(vidH - bh, vidH - bottomPx - bh));
    by = by - (by % 2);

    const maxR = Math.max(2, Math.min(22, Math.floor(Math.min(bw, bh) / 4) - 1));
    const lumaR = Math.max(2, Math.min(maxR, Math.round(strength / 1.4)));
    const chromaR = Math.max(1, Math.min(Math.floor(maxR / 2), lumaR));

    const bBase = `[vcband_base${stepIdx}]`;
    const bCrop = `[vcband_crop${stepIdx}]`;
    const bBlur = `[vcband_blur${stepIdx}]`;
    const bOut = `[vcband_out${stepIdx}]`;
    stepIdx++;

    filterSteps.push(`${currentLabel}split=2${bBase}${bCrop}`);
    filterSteps.push(
      `${bCrop}crop=${bw}:${bh}:0:${by},boxblur=${lumaR}:2:${chromaR}:1${bBlur}`
    );
    filterSteps.push(`${bBase}${bBlur}overlay=0:${by}:shortest=1${bOut}`);
    currentLabel = bOut;
  }

  const validBlurs =
    blurEnabled && Array.isArray(blurRegions)
      ? blurRegions.filter((r) => r && r.width > 1 && r.height > 1)
      : [];

  for (let i = 0; i < validBlurs.length; i++) {
    const r = validBlurs[i];
    let bx = Math.max(0, Math.min(vidW - 16, Math.round(((r.x || 0) / 100) * vidW)));
    let by = Math.max(0, Math.min(vidH - 16, Math.round(((r.y || 0) / 100) * vidH)));
    let bw = Math.max(16, Math.min(vidW - bx, Math.round(((r.width || 20) / 100) * vidW)));
    let bh = Math.max(16, Math.min(vidH - by, Math.round(((r.height || 10) / 100) * vidH)));
    // Ensure even dimensions for YUV420p boxblur
    bx = bx - (bx % 2);
    by = by - (by % 2);
    bw = Math.max(16, bw - (bw % 2));
    bh = Math.max(16, bh - (bh % 2));
    if (bx + bw > vidW) bw = Math.max(16, vidW - bx - ((vidW - bx) % 2));
    if (by + bh > vidH) bh = Math.max(16, vidH - by - ((vidH - by) % 2));

    const maxRadius = Math.max(2, Math.min(22, Math.floor(Math.min(bw, bh) / 4) - 1));
    const lumaRadius = Math.max(2, Math.min(maxRadius, Math.round((r.blurStrength ?? 24) / 1.5)));
    const chromaRadius = Math.max(1, Math.min(Math.floor(maxRadius / 2), lumaRadius));

    const baseLbl = `[vbase_${i}]`;
    const cropInLbl = `[vcropin_${i}]`;
    const blurredLbl = `[vblurred_${i}]`;
    const outLbl = `[vovr_${i}]`;

    filterSteps.push(`${currentLabel}split=2${baseLbl}${cropInLbl}`);
    filterSteps.push(
      `${cropInLbl}crop=${bw}:${bh}:${bx}:${by},boxblur=${lumaRadius}:2:${chromaRadius}:1${blurredLbl}`
    );
    filterSteps.push(`${baseLbl}${blurredLbl}overlay=${bx}:${by}:shortest=1${outLbl}`);
    currentLabel = outLbl;
  }

  // Circular Brand Logo Overlay (input [2:v])
  if (hasBrandLogoInput && editConfig?.brandLogo?.enabled) {
    const rawLogoSize = Math.round((editConfig.brandLogo.sizePx || 52) * (vidW / 540));
    const logoSize = Math.max(24, Math.min(Math.round(vidW * 0.25), rawLogoSize - (rawLogoSize % 2)));
    const opacityFloat = Math.max(0.1, Math.min(1.0, (editConfig.brandLogo.opacity ?? 90) / 100)).toFixed(2);
    const marginPx = Math.max(12, Math.round(vidW * 0.035));
    const { x, y } = resolveBrandGridCoords(
      editConfig.brandLogo.pos || 'tl',
      vidW,
      vidH,
      logoSize,
      logoSize,
      marginPx
    );
    const logoRgbaLbl = `[vlogo_rgba${stepIdx}]`;
    const logoOutLbl = `[vlogo_out${stepIdx}]`;
    stepIdx++;
    filterSteps.push(
      `[2:v]scale=${logoSize}:${logoSize},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),min(W,H)/2),alpha(X,Y)*${opacityFloat},0)'${logoRgbaLbl}`
    );
    filterSteps.push(`${currentLabel}${logoRgbaLbl}overlay=${x}:${y}:repeatlast=1:shortest=0${logoOutLbl}`);
    currentLabel = logoOutLbl;
  }

  if (assFilePath && fs.existsSync(assFilePath)) {
    const escapedAss = assFilePath.replace(/\\/g, '/').replace(/:/g, '\\:');
    const fontsDirOpt = fs.existsSync(FONTS_DIR)
      ? `:fontsdir='${FONTS_DIR.replace(/\\/g, '/').replace(/:/g, '\\:')}'`
      : '';
    const nextLabel = `[vass${stepIdx++}]`;
    filterSteps.push(`${currentLabel}scale=trunc(iw/2)*2:trunc(ih/2)*2,ass='${escapedAss}'${fontsDirOpt}${nextLabel}`);
    currentLabel = nextLabel;
  }

  const hasVisualEdits = filterSteps.length > 0;
  return {
    filterSteps,
    finalVideoLabel: currentLabel,
    hasVisualEdits
  };
}

/**
 * Replaces the original foreign speech audio track with the AI Burmese Voiceover WAV
 * AND burns in user-configured Blur Watermark boxes + Burmese Subtitles + Anti-Copyright Effects into a single downloadable MP4!
 */
async function muxVideoWithMixedAudio(
  inputVideoPath: string,
  voiceoverWavPath: string | null,
  outputVideoPath: string,
  mirrorFlip = false,
  keepOriginalAudio = false,
  cues?: SubtitleCue[],
  subtitleConfig?: SubtitleOverlayConfig,
  blurEnabled = false,
  blurRegions?: BlurRegion[],
  jobId = 'mux',
  aspectRatio: AspectRatioMode = 'original',
  editConfig?: DeepRecapEditConfig,
  captionsOnly = false,
  effects?: Partial<AntiCopyrightEffects>,
  fallbackDurationSec?: number
): Promise<boolean> {
  const assPath = path.join(JOBS_TEMP_DIR, `${jobId}_burn.ass`);
  const logoPath = writeTempBrandLogoFile(editConfig, jobId);
  const cleanupTemps = () => {
    try {
      if (fs.existsSync(assPath)) fs.unlinkSync(assPath);
    } catch {}
    try {
      if (logoPath && fs.existsSync(logoPath)) fs.unlinkSync(logoPath);
    } catch {}
  };

  try {
    const {
      width: rawW,
      height: rawH,
      durationSec: vidDur,
      hasAudio: inputHasAudio
    } = await probeVideoDimensions(inputVideoPath);
    const effectiveDur = resolveEffectiveVideoDurationSec(vidDur, fallbackDurationSec, cues);
    const safeDur = Math.max(3, Math.min(10800, Number(effectiveDur.toFixed(2))));

    const isOutputHD = Boolean(effects?.outputHD);
    const maxShortEdge = isOutputHD ? 1080 : 720;

    const aspectLayout = computeAspectCanvasLayout(rawW, rawH, aspectRatio, {
      ...editConfig,
      outputHD: isOutputHD
    });
    const wantsAspectTransform = aspectLayout.needsAspectBlurPad || aspectLayout.needsCropFill;
    const wantsSubtitles = Boolean(cues && cues.length > 0 && subtitleConfig?.enabled !== false);
    const wantsWatermarkText = Boolean(
      editConfig?.watermarkText?.enabled && editConfig.watermarkText.text.trim().length > 0
    );
    const wantsCoverBand = Boolean(editConfig?.coverSubtitleBand?.enabled);
    const wantsBrandLogo = Boolean(logoPath && editConfig?.brandLogo?.enabled);
    const wantsBlurs = Boolean(
      blurEnabled && Array.isArray(blurRegions) && blurRegions.some((r) => r && r.width > 1 && r.height > 1)
    );
    const wantsEffectFilters = Boolean(
      effects?.colorShift || effects?.crop || effects?.zoom || effects?.grain
    );
    const willReencodeVideo =
      mirrorFlip ||
      wantsSubtitles ||
      wantsWatermarkText ||
      wantsCoverBand ||
      wantsBrandLogo ||
      wantsBlurs ||
      wantsAspectTransform ||
      wantsEffectFilters;

    let vidW = rawW;
    let vidH = rawH;
    let needsDownscale = false;
    if (wantsAspectTransform || aspectRatio !== 'original') {
      vidW = aspectLayout.outW;
      vidH = aspectLayout.outH;
    } else if (willReencodeVideo && Math.min(rawW, rawH) > maxShortEdge) {
      const scaleRatio = maxShortEdge / Math.min(rawW, rawH);
      vidW = Math.max(64, Math.round((rawW * scaleRatio) / 2) * 2);
      vidH = Math.max(64, Math.round((rawH * scaleRatio) / 2) * 2);
      needsDownscale = true;
    }
    vidW = Math.max(64, vidW - (vidW % 2));
    vidH = Math.max(64, vidH - (vidH % 2));

    const hasAss =
      wantsSubtitles || wantsWatermarkText
        ? writeAssSubtitleFile(assPath, cues || [], subtitleConfig, vidW, vidH, editConfig, safeDur)
        : false;

    const { filterSteps, finalVideoLabel, hasVisualEdits } = buildVideoBurnFilterGraph(
      vidW,
      vidH,
      needsDownscale,
      mirrorFlip,
      blurEnabled,
      blurRegions,
      hasAss ? assPath : null,
      aspectLayout,
      editConfig,
      wantsBrandLogo,
      effects
    );

    const hasVoiceFile = Boolean(voiceoverWavPath && fs.existsSync(voiceoverWavPath));
    const audioInputArgs = hasVoiceFile
      ? ['-i', voiceoverWavPath!]
      : ['-f', 'lavfi', '-t', String(safeDur), '-i', 'anullsrc=r=24000:cl=mono'];

    const audioFilterPart = captionsOnly
      ? inputHasAudio
        ? `[0:a]volume=1.0,apad=whole_dur=${safeDur}[aout]`
        : `[1:a]volume=0.0,apad=whole_dur=${safeDur}[aout]`
      : keepOriginalAudio && inputHasAudio
        ? `[0:a]volume=0.08[orig];[1:a]volume=1.60,apad=whole_dur=${safeDur}[tts];[orig][tts]amix=inputs=2:duration=first:dropout_transition=2[aout]`
        : `[1:a]volume=1.65,apad=whole_dur=${safeDur}[aout]`;

    const fullFilterComplex = hasVisualEdits
      ? [...filterSteps, audioFilterPart].join(';')
      : audioFilterPart;

    const mapVideoArg = hasVisualEdits ? finalVideoLabel : '0:v:0';
    const targetMaxBitrateKbps = isOutputHD ? 3200 : 1850;
    const targetCrf = isOutputHD
      ? safeDur > 300
        ? '23'
        : '22'
      : safeDur > 300
        ? '24'
        : '23';

    const videoCodecArgs = hasVisualEdits
      ? [
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-threads',
          '2',
          '-g',
          '30',
          '-keyint_min',
          '15',
          '-crf',
          targetCrf,
          '-maxrate',
          `${targetMaxBitrateKbps}k`,
          '-bufsize',
          `${targetMaxBitrateKbps * 2}k`,
          '-pix_fmt',
          'yuv420p'
        ]
      : ['-c:v', 'copy'];

    const extraLogoInputArgs = wantsBrandLogo && logoPath ? ['-i', logoPath] : [];

    try {
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        inputVideoPath,
        ...audioInputArgs,
        ...extraLogoInputArgs,
        '-filter_complex',
        fullFilterComplex,
        '-map',
        mapVideoArg,
        '-map',
        '[aout]',
        '-t',
        String(safeDur),
        ...videoCodecArgs,
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        outputVideoPath
      ]);
      cleanupTemps();
      if (fs.existsSync(outputVideoPath) && fs.statSync(outputVideoPath).size > 1000) {
        return true;
      }
    } catch (innerErr) {
      console.warn('[FFmpeg Burn Mux] Complex filter error:', innerErr);
    }

    // Safe subtitle-only burn retry so subtitles are NEVER silently dropped
    if (hasAss && fs.existsSync(assPath)) {
      try {
        const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
        const fontsDirOpt = fs.existsSync(FONTS_DIR)
          ? `:fontsdir='${FONTS_DIR.replace(/\\/g, '/').replace(/:/g, '\\:')}'`
          : '';
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          inputVideoPath,
          ...audioInputArgs,
          '-filter_complex',
          `[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,ass='${escapedAss}'${fontsDirOpt}[vass_safe];${audioFilterPart}`,
          '-map',
          '[vass_safe]',
          '-map',
          '[aout]',
          '-t',
          String(safeDur),
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-threads',
          '2',
          '-g',
          '30',
          '-keyint_min',
          '15',
          '-crf',
          targetCrf,
          '-maxrate',
          `${targetMaxBitrateKbps}k`,
          '-bufsize',
          `${targetMaxBitrateKbps * 2}k`,
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
          outputVideoPath
        ]);
        cleanupTemps();
        if (fs.existsSync(outputVideoPath) && fs.statSync(outputVideoPath).size > 1000) {
          return true;
        }
      } catch (safeBurnErr) {
        console.warn('[FFmpeg Safe Burn] ASS burn retry failed:', safeBurnErr);
      }
      cleanupTemps();
      return false;
    }

    // Simple copy mux ONLY when no subtitles/overlays were requested
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      inputVideoPath,
      ...audioInputArgs,
      '-filter_complex',
      audioFilterPart,
      '-map',
      '0:v:0',
      '-map',
      '[aout]',
      '-t',
      String(safeDur),
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      outputVideoPath
    ]);
    cleanupTemps();
    return fs.existsSync(outputVideoPath) && fs.statSync(outputVideoPath).size > 1000;
  } catch (err) {
    cleanupTemps();
    console.warn('[FFmpeg Mux] Failed to mux video and audio:', err);
    return false;
  }
}

/**
 * Generates a standalone downloadable MP4 video with burned-in Subtitles, Blur regions, Watermark & AI Voiceover
 * when no local MP4 file was uploaded (e.g., URL or procedural demo clip).
 */
async function generateStandaloneRecapMp4(
  voiceoverWavPath: string,
  outputVideoPath: string,
  durationSec: number,
  cues?: SubtitleCue[],
  subtitleConfig?: SubtitleOverlayConfig,
  blurEnabled = false,
  blurRegions?: BlurRegion[],
  mirrorFlip = false,
  jobId = 'standalone',
  aspectRatio: AspectRatioMode = 'original',
  editConfig?: DeepRecapEditConfig,
  effects?: Partial<AntiCopyrightEffects>
): Promise<boolean> {
  const assPath = path.join(JOBS_TEMP_DIR, `${jobId}_standalone.ass`);
  const logoPath = writeTempBrandLogoFile(editConfig, `${jobId}_st`);
  const cleanupTemps = () => {
    try {
      if (fs.existsSync(assPath)) fs.unlinkSync(assPath);
    } catch {}
    try {
      if (logoPath && fs.existsSync(logoPath)) fs.unlinkSync(logoPath);
    } catch {}
  };

  try {
    const safeDur = Math.max(4, Math.min(10800, Math.round(durationSec || 15)));
    const isOutputHD = Boolean(effects?.outputHD);
    const vidW =
      aspectRatio === '16:9'
        ? isOutputHD
          ? 1920
          : 1280
        : isOutputHD
          ? 1080
          : 720;
    const vidH =
      aspectRatio === '16:9' || aspectRatio === '1:1'
        ? isOutputHD
          ? 1080
          : 720
        : aspectRatio === '4:5'
          ? isOutputHD
            ? 1350
            : 900
          : isOutputHD
            ? 1920
            : 1280;
    const wantsSubtitles = Boolean(cues && cues.length > 0 && subtitleConfig?.enabled !== false);
    const wantsWatermarkText = Boolean(
      editConfig?.watermarkText?.enabled && editConfig.watermarkText.text.trim().length > 0
    );
    const wantsBrandLogo = Boolean(logoPath && editConfig?.brandLogo?.enabled);

    const hasAss =
      wantsSubtitles || wantsWatermarkText
        ? writeAssSubtitleFile(assPath, cues || [], subtitleConfig, vidW, vidH, editConfig, safeDur)
        : false;

    const { filterSteps, finalVideoLabel, hasVisualEdits } = buildVideoBurnFilterGraph(
      vidW,
      vidH,
      false,
      mirrorFlip,
      blurEnabled,
      blurRegions,
      hasAss ? assPath : null,
      undefined,
      editConfig,
      wantsBrandLogo,
      effects
    );

    const audioFilterPart = `[1:a]volume=1.60,apad=whole_dur=${safeDur}[aout]`;
    const fullFilterComplex = hasVisualEdits
      ? [...filterSteps, audioFilterPart].join(';')
      : audioFilterPart;
    const mapVideoArg = hasVisualEdits ? finalVideoLabel : '0:v:0';
    const extraLogoInputArgs = wantsBrandLogo && logoPath ? ['-i', logoPath] : [];

    const fps = safeDur > 150 ? 12 : 24;
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=#111827:s=${vidW}x${vidH}:r=${fps}:d=${safeDur}`,
      '-i',
      voiceoverWavPath,
      ...extraLogoInputArgs,
      '-filter_complex',
      fullFilterComplex,
      '-map',
      mapVideoArg,
      '-map',
      '[aout]',
      '-t',
      String(safeDur),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-threads',
      '2',
      '-g',
      '30',
      '-keyint_min',
      '15',
      '-crf',
      isOutputHD ? '19' : '21',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      outputVideoPath
    ]);
    cleanupTemps();
    return fs.existsSync(outputVideoPath) && fs.statSync(outputVideoPath).size > 1000;
  } catch (err) {
    cleanupTemps();
    console.warn('[FFmpeg Standalone MP4] Failed:', err);
    return false;
  }
}

/**
 * Converts a WAV voiceover file into a 192kbps MP3 file for standalone audio download (CapCut ready)
 */
async function convertWavToMp3(wavPath: string, mp3Path: string): Promise<boolean> {
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      wavPath,
      '-codec:a',
      'libmp3lame',
      '-b:a',
      '192k',
      mp3Path
    ]);
    return fs.existsSync(mp3Path) && fs.statSync(mp3Path).size > 400;
  } catch (err) {
    console.warn('[FFmpeg MP3] Failed to convert WAV to MP3:', err);
    return false;
  }
}

// ============================================================================
// OWNER MULTI-API KEY POOL (Code + Env + Telegram Bot Only — Hidden From Web UI)
// - Credit Mode users NEVER enter API keys — requests automatically rotate across
//   Owner Gemini & Groq keys on the server.
// - When a key hits rate/quota limit, it rests for 24 HOURS, immediately sends a
//   Telegram alert to Admin, switches to the next healthy key, and auto-restores
//   after 24 hours.
// ============================================================================
const OWNER_GEMINI_API_KEYS: string[] = [
  // Add Gemini API keys directly here if desired, or add via Telegram Bot: /addgemini <keys>
];

const OWNER_GROQ_API_KEYS: string[] = [
  // Add Groq API keys directly here if desired, or add via Telegram Bot: /addgroq <keys>
];

const OWNER_TELEGRAM_BOT_TOKEN =
  process.env.TELEGRAM_BOT_TOKEN || '8931773634:AAH2f3iOB5rDU3CgTH2nQ3guS1HyqJZXYjM';
const OWNER_TELEGRAM_ADMIN_CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID || '1981253384';

const API_KEY_POOL_FILE = path.join(JOBS_TEMP_DIR, 'admin_api_key_pool.json');
const SITE_NOTIFICATION_FILE = path.join(JOBS_TEMP_DIR, 'site_notification.json');

function loadSiteNotification(): SiteOnlineNotification | null {
  try {
    if (fs.existsSync(SITE_NOTIFICATION_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SITE_NOTIFICATION_FILE, 'utf-8')) as Partial<SiteOnlineNotification>;
      if (parsed && parsed.active && typeof parsed.id === 'string' && typeof parsed.message === 'string' && parsed.message.trim()) {
        return {
          id: parsed.id.trim(),
          message: parsed.message.trim(),
          updatedAt: Number(parsed.updatedAt) || Date.now(),
          active: true
        };
      }
    }
  } catch (err) {
    console.warn('[SiteNotification] Failed to load site_notification.json:', err);
  }
  return null;
}

function saveSiteNotification(notification: SiteOnlineNotification | null): void {
  try {
    const payload: SiteOnlineNotification = notification
      ? {
          id: notification.id,
          message: notification.message.trim().slice(0, 500),
          updatedAt: notification.updatedAt || Date.now(),
          active: Boolean(notification.active)
        }
      : {
          id: '',
          message: '',
          updatedAt: Date.now(),
          active: false
        };
    fs.writeFileSync(SITE_NOTIFICATION_FILE, JSON.stringify(payload, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[SiteNotification] Failed to save site_notification.json:', err);
  }
}

interface StoredApiKeyPoolState {
  keys: AdminApiKeyRecord[];
  geminiCursor: number;
  groqCursor: number;
  totalFailovers: number;
}

function getEnvSeedKeys(): AdminApiKeyRecord[] {
  const seeds: AdminApiKeyRecord[] = [];
  const rawGeminiEnv = [
    ...OWNER_GEMINI_API_KEYS,
    process.env.GEMINI_API_KEY || '',
    ...(process.env.GEMINI_API_KEYS || '').split(/[\r\n,;\s]+/)
  ]
    .map((s) => s.trim())
    .filter((s) => s.length >= 12 && s !== 'MY_GEMINI_API_KEY');

  const seenGem = new Set<string>();
  rawGeminiEnv.forEach((keyVal, idx) => {
    if (seenGem.has(keyVal)) return;
    seenGem.add(keyVal);
    seeds.push({
      id: idx === 0 ? 'env_gemini_1' : `env_gemini_${idx + 1}`,
      provider: 'gemini',
      label: idx === 0 ? 'Gemini Key #1' : `Gemini Key #${idx + 1}`,
      apiKey: keyVal,
      maskedKey: maskApiKeyString(keyVal),
      enabled: true,
      status: 'healthy',
      cooldownUntil: 0,
      usageCount: 0,
      dailyUsageCount: 0,
      dailyDateKey: getPoolDateKey(),
      failoverCount: 0,
      addedAt: Date.now(),
      isEnvDefault: true
    });
  });

  const rawGroqEnv = [
    ...OWNER_GROQ_API_KEYS,
    process.env.GROQ_API_KEY || '',
    ...(process.env.GROQ_API_KEYS || '').split(/[\r\n,;\s]+/)
  ]
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  const seenGroq = new Set<string>();
  rawGroqEnv.forEach((keyVal, idx) => {
    if (seenGroq.has(keyVal)) return;
    seenGroq.add(keyVal);
    seeds.push({
      id: idx === 0 ? 'env_groq_1' : `env_groq_${idx + 1}`,
      provider: 'groq',
      label: idx === 0 ? 'Groq Key #1' : `Groq Key #${idx + 1}`,
      apiKey: keyVal,
      maskedKey: maskApiKeyString(keyVal),
      enabled: true,
      status: 'healthy',
      cooldownUntil: 0,
      usageCount: 0,
      dailyUsageCount: 0,
      dailyDateKey: getPoolDateKey(),
      failoverCount: 0,
      addedAt: Date.now(),
      isEnvDefault: true
    });
  });

  return seeds;
}

function loadApiKeyPoolState(): StoredApiKeyPoolState {
  let state: StoredApiKeyPoolState = {
    keys: [],
    geminiCursor: 0,
    groqCursor: 0,
    totalFailovers: 0
  };
  try {
    if (fs.existsSync(API_KEY_POOL_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(API_KEY_POOL_FILE, 'utf-8'));
      if (parsed && Array.isArray(parsed.keys)) {
        state = {
          keys: parsed.keys,
          geminiCursor: Number(parsed.geminiCursor) || 0,
          groqCursor: Number(parsed.groqCursor) || 0,
          totalFailovers: Number(parsed.totalFailovers) || 0
        };
      }
    }
  } catch (e) {
    console.warn('Error loading API key pool state:', e);
  }

  // Merge code/env seed keys if not already present, and auto-restore keys whose 24h rest ended
  const now = Date.now();
  const seeds = getEnvSeedKeys();
  let changed = false;
  for (const seed of seeds) {
    if (!state.keys.some((k) => k.apiKey === seed.apiKey && k.provider === seed.provider)) {
      state.keys.unshift(seed);
      changed = true;
    }
  }
  state.keys = state.keys.map((k) => {
    if (k.status === 'cooldown' && k.cooldownUntil <= now) {
      changed = true;
      return { ...k, status: 'healthy' as const, cooldownUntil: 0, lastError: undefined };
    }
    return k;
  });

  if (changed && state.keys.length > 0) {
    saveApiKeyPoolState(state);
  }
  return state;
}

function saveApiKeyPoolState(state: StoredApiKeyPoolState) {
  try {
    fs.writeFileSync(API_KEY_POOL_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch (e) {
    console.warn('Error saving API key pool state:', e);
  }
}

async function notifyTelegramKeyLimitAndSwitch(
  failedKey: AdminApiKeyRecord,
  nextKey: AdminApiKeyRecord | null,
  reason: string,
  cooldownUntil: number
) {
  try {
    const providerTitle = failedKey.provider === 'gemini' ? 'Gemini API Key' : 'Groq API Key';
    const todayKey = getPoolDateKey();
    const todayUsed = failedKey.dailyDateKey === todayKey ? failedKey.dailyUsageCount || 0 : 0;
    const resumeTime = new Date(cooldownUntil).toLocaleString('en-GB', {
      timeZone: 'Asia/Yangon'
    });

    const lines = [
      `⚠️ [API KEY LIMIT ALERT · 24H REST]`,
      `━━━━━━━━━━━━━━━━━━━`,
      `🔑 ${providerTitle}: ${failedKey.label} (${failedKey.maskedKey})`,
      `❗ အကြောင်းအရင်း: ${reason}`,
      `📊 သုံးစွဲထားမှု: စုစုပေါင်း ${failedKey.usageCount || 0}x | ယနေ့ ${todayUsed}x | Limit ဖြစ်မှု ${failedKey.failoverCount || 1}x`,
      `⏳ 24 Hours (24 နာရီ) ပေးနားထားပါပြီ`,
      `🕒 Auto ပြန်ဖွင့်မည့်အချိန်: ${resumeTime}`,
      `━━━━━━━━━━━━━━━━━━━`,
      nextKey
        ? `🔄 နောက် Key (${nextKey.label} · ${nextKey.maskedKey}) သို့ အလိုအလျောက် ပြောင်းလဲသုံးစွဲနေပါပြီ!`
        : `🚨 လောလောဆယ် Healthy Key မကျန်တော့ပါ! Telegram Bot မှ /addgemini သို့မဟုတ် /addgroq ဖြင့် Key အသစ် ထည့်သွင်းပါ။`
    ];

    await fetch(`https://api.telegram.org/bot${OWNER_TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: OWNER_TELEGRAM_ADMIN_CHAT_ID,
        text: lines.join('\n'),
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🔑 API Keys & Limit စစ်မည်', callback_data: 'cmd_keys' },
              { text: '🔓 24h Rest အားလုံး ဖွင့်မည်', callback_data: 'cmd_keys_reset_all' }
            ]
          ]
        }
      })
    });
  } catch (e) {
    console.warn('notifyTelegramKeyLimitAndSwitch error:', e);
  }
}

async function executeWithGeminiKeyPool<T>(
  runner: (ai: GoogleGenAI, keyRec: AdminApiKeyRecord) => Promise<T>,
  options?: { apiVersion?: string }
): Promise<{ result: T; keyRec: AdminApiKeyRecord } | null> {
  const initialState = loadApiKeyPoolState();
  const enabledCount = initialState.keys.filter(
    (k) => k.provider === 'gemini' && k.enabled && k.apiKey.trim().length > 0
  ).length;
  if (enabledCount === 0) return null;

  const maxAttempts = Math.min(Math.max(1, enabledCount), 12);
  const triedIds = new Set<string>();
  let lastTransientErr: unknown = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const state = loadApiKeyPoolState();
    const { selected, nextCursor, updatedKeys } = selectNextHealthyPoolKey(
      state.keys,
      'gemini',
      state.geminiCursor
    );
    state.keys = updatedKeys;
    if (!selected || triedIds.has(selected.id)) {
      break;
    }
    triedIds.add(selected.id);
    state.geminiCursor = nextCursor;
    saveApiKeyPoolState(state);

    const ai = new GoogleGenAI({
      apiKey: selected.apiKey,
      ...(options?.apiVersion ? { apiVersion: options.apiVersion } : {}),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });

    try {
      const result = await runner(ai, selected);
      const latest = loadApiKeyPoolState();
      latest.keys = latest.keys.map((k) =>
        k.id === selected.id ? recordPoolKeyOutcome(k, { ok: true }) : k
      );
      saveApiKeyPoolState(latest);
      return { result, keyRec: selected };
    } catch (err) {
      const errInfo = isApiKeyQuotaOrLimitError(err);
      const latest = loadApiKeyPoolState();
      const nowMs = Date.now();
      let updatedFailedKey: AdminApiKeyRecord = selected;
      latest.keys = latest.keys.map((k) => {
        if (k.id === selected.id) {
          updatedFailedKey = recordPoolKeyOutcome(k, { ok: false, error: err, nowMs });
          return updatedFailedKey;
        }
        return k;
      });
      if (errInfo.shouldRotate) {
        latest.totalFailovers = (latest.totalFailovers || 0) + 1;
        saveApiKeyPoolState(latest);
        const nextPick = selectNextHealthyPoolKey(
          latest.keys,
          'gemini',
          latest.geminiCursor,
          nowMs
        );
        const nextHealthy =
          nextPick.selected && nextPick.selected.id !== selected.id ? nextPick.selected : null;
        console.info(
          `[Gemini Key Pool] ${selected.label} (${selected.maskedKey}) hit limit (${errInfo.reason}); resting ${errInfo.cooldownMs >= 3_600_000 ? '24h' : Math.round(errInfo.cooldownMs / 1000) + 's'} & switching to ${nextHealthy ? nextHealthy.label : 'fallback'}...`
        );
        if (errInfo.cooldownMs >= 3_600_000) {
          void notifyTelegramKeyLimitAndSwitch(
            updatedFailedKey,
            nextHealthy,
            errInfo.reason,
            updatedFailedKey.cooldownUntil
          );
        }
        continue;
      }
      saveApiKeyPoolState(latest);
      if (isTransientModelOverloadError(err) && attempt + 1 < maxAttempts) {
        lastTransientErr = err;
        console.warn(
          `[Gemini Key Pool] ${selected.label} hit transient 503/overload; trying next healthy pool key without resting...`
        );
        continue;
      }
      throw err;
    }
  }
  if (lastTransientErr) {
    throw lastTransientErr;
  }
  return null;
}

const userGeminiKeyCooldowns = new Map<string, number>();

function hashUserApiKeyForCooldown(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey.trim()).digest('hex').slice(0, 20);
}

/**
 * Automatically rotates across a user's own Gemini API keys (Free: up to 2, Pro: up to 5, Pro Max: up to 10)
 * whenever a key hits rate-limit / quota / invalid-key errors, NEVER touching the Owner Admin pool.
 */
async function executeWithUserGeminiKeys<T>(
  rawKeys: string[],
  runner: (ai: GoogleGenAI, keyIndex: number) => Promise<T>,
  options?: { apiVersion?: string }
): Promise<{ result: T; keyIndex: number } | null> {
  const keys = sanitizeGeminiApiKeyList(rawKeys, 10);
  if (keys.length === 0) return null;

  const nowMs = Date.now();
  const indexed = keys.map((key, idx) => ({
    key,
    idx,
    hash: hashUserApiKeyForCooldown(key),
    coolingUntil: userGeminiKeyCooldowns.get(hashUserApiKeyForCooldown(key)) || 0
  }));

  // Prefer healthy keys first, then expired/cooling keys as last fallback
  const ordered = [
    ...indexed.filter((k) => k.coolingUntil <= nowMs),
    ...indexed.filter((k) => k.coolingUntil > nowMs).sort((a, b) => a.coolingUntil - b.coolingUntil)
  ];

  let lastErr: unknown = null;
  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];
    const ai = new GoogleGenAI({
      apiKey: entry.key,
      ...(options?.apiVersion ? { apiVersion: options.apiVersion } : {}),
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
    try {
      const result = await runner(ai, entry.idx);
      userGeminiKeyCooldowns.delete(entry.hash);
      return { result, keyIndex: entry.idx };
    } catch (err) {
      lastErr = err;
      const errInfo = isApiKeyQuotaOrLimitError(err);
      if (errInfo.shouldRotate) {
        const cooldownMs = Math.min(Math.max(errInfo.cooldownMs || 60_000, 30_000), 6 * 60 * 60 * 1000);
        userGeminiKeyCooldowns.set(entry.hash, Date.now() + cooldownMs);
        if (i + 1 < ordered.length) {
          console.info(
            `[User Gemini Pool] Key #${entry.idx + 1} hit limit (${errInfo.reason}); auto-rotating to Key #${ordered[i + 1].idx + 1}...`
          );
          continue;
        }
      }
      if (isTransientModelOverloadError(err) && i + 1 < ordered.length) {
        continue;
      }
      if (i + 1 < ordered.length && isGeminiApiKeyExplicitlyInvalid(err)) {
        userGeminiKeyCooldowns.set(entry.hash, Date.now() + 30 * 60 * 1000);
        continue;
      }
      throw err;
    }
  }
  if (lastErr) throw lastErr;
  return null;
}

async function executeWithGroqKeyPool<T>(
  runner: (apiKey: string, keyRec: AdminApiKeyRecord) => Promise<T>
): Promise<{ result: T; keyRec: AdminApiKeyRecord } | null> {
  const initialState = loadApiKeyPoolState();
  const enabledCount = initialState.keys.filter(
    (k) => k.provider === 'groq' && k.enabled && k.apiKey.trim().length > 0
  ).length;
  if (enabledCount === 0) return null;

  const maxAttempts = Math.min(Math.max(1, enabledCount), 12);
  const triedIds = new Set<string>();

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const state = loadApiKeyPoolState();
    const { selected, nextCursor, updatedKeys } = selectNextHealthyPoolKey(
      state.keys,
      'groq',
      state.groqCursor
    );
    state.keys = updatedKeys;
    if (!selected || triedIds.has(selected.id)) {
      break;
    }
    triedIds.add(selected.id);
    state.groqCursor = nextCursor;
    saveApiKeyPoolState(state);

    try {
      const result = await runner(selected.apiKey, selected);
      const latest = loadApiKeyPoolState();
      latest.keys = latest.keys.map((k) =>
        k.id === selected.id ? recordPoolKeyOutcome(k, { ok: true }) : k
      );
      saveApiKeyPoolState(latest);
      return { result, keyRec: selected };
    } catch (err) {
      const errInfo = isApiKeyQuotaOrLimitError(err);
      const latest = loadApiKeyPoolState();
      const nowMs = Date.now();
      let updatedFailedKey: AdminApiKeyRecord = selected;
      latest.keys = latest.keys.map((k) => {
        if (k.id === selected.id) {
          updatedFailedKey = recordPoolKeyOutcome(k, { ok: false, error: err, nowMs });
          return updatedFailedKey;
        }
        return k;
      });
      if (errInfo.shouldRotate) {
        latest.totalFailovers = (latest.totalFailovers || 0) + 1;
        saveApiKeyPoolState(latest);
        const nextPick = selectNextHealthyPoolKey(
          latest.keys,
          'groq',
          latest.groqCursor,
          nowMs
        );
        const nextHealthy =
          nextPick.selected && nextPick.selected.id !== selected.id ? nextPick.selected : null;
        console.info(
          `[Groq Key Pool] ${selected.label} (${selected.maskedKey}) hit limit (${errInfo.reason}); resting 24h & switching to ${nextHealthy ? nextHealthy.label : 'fallback'}...`
        );
        void notifyTelegramKeyLimitAndSwitch(
          updatedFailedKey,
          nextHealthy,
          errInfo.reason,
          updatedFailedKey.cooldownUntil
        );
        continue;
      }
      saveApiKeyPoolState(latest);
      throw err;
    }
  }
  return null;
}

async function transcribeWithDirectGroqKey(
  audioBuffer: Buffer,
  apiKey: string,
  sttModel: SttEngineId = 'whisper-large-v3-turbo',
  opts: { maxSegments?: number; preciseMs?: boolean } = {}
): Promise<string> {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(audioBuffer)], { type: 'audio/mpeg' });
  form.append('file', blob, 'audio.mp3');
  form.append('model', sttModel === 'whisper-large-v3' ? 'whisper-large-v3' : 'whisper-large-v3-turbo');
  form.append('response_format', 'verbose_json');
  form.append('temperature', '0');
  form.append('timestamp_granularities[]', 'segment');

  const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: form,
    signal: AbortSignal.timeout(25000)
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`Groq STT status: ${resp.status} ${errBody}`);
  }
  const data = (await resp.json()) as {
    text?: string;
    segments?: Array<{ start?: number; end?: number; text?: string }>;
  };
  return formatTimedSttSegments(
    data?.segments,
    String(data?.text || '').trim(),
    opts.maxSegments ?? 120,
    Boolean(opts.preciseMs)
  );
}

async function transcribeAudioWithGroqPool(
  audioBuffer: Buffer,
  sttModel: SttEngineId = 'whisper-large-v3-turbo',
  opts: { maxSegments?: number; preciseMs?: boolean } = {}
): Promise<{ text: string; keyLabel: string } | null> {
  if (!audioBuffer || audioBuffer.length < 200) return null;
  try {
    const res = await executeWithGroqKeyPool(async (apiKey, keyRec) => {
      const text = await transcribeWithDirectGroqKey(audioBuffer, apiKey, sttModel, opts);
      return { text, keyLabel: keyRec.label };
    });
    return res?.result && res.result.text ? res.result : null;
  } catch {
    return null;
  }
}

function loadCloudflareWorkersAiConfig(): { accountId: string; apiToken: string } | null {
  const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || process.env.R2_ACCOUNT_ID || '').trim();
  const apiToken = (process.env.CLOUDFLARE_WORKERS_AI_TOKEN || '').trim();
  if (!accountId || !apiToken) return null;
  return { accountId, apiToken };
}

async function transcribeAudioWithWorkersAi(
  audioBuffer: Buffer,
  sttModel: SttEngineId = 'whisper-large-v3-turbo',
  opts: { maxSegments?: number; vadFilter?: boolean; preciseMs?: boolean } = {}
): Promise<string | null> {
  const cfg = loadCloudflareWorkersAiConfig();
  if (!cfg || !audioBuffer || shouldSkipWorkersAiForPayloadSize(audioBuffer.length)) return null;
  const modelId =
    sttModel === 'whisper-large-v3' ? '@cf/openai/whisper' : WORKERS_AI_WHISPER_MODEL;
  try {
    const resp = await fetch(buildWorkersAiRunUrl(cfg.accountId, modelId), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        audio: audioBuffer.toString('base64'),
        vad_filter: opts.vadFilter ?? true
      }),
      signal: AbortSignal.timeout(22000)
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      console.warn(`[Workers AI STT] ${modelId} status ${resp.status}:`, errBody.slice(0, 160));
      return null;
    }
    const json = await resp.json();
    const parsedText = parseWorkersAiWhisperTimedResult(
      json,
      opts.maxSegments ?? 120,
      Boolean(opts.preciseMs)
    );
    return parsedText || null;
  } catch (err) {
    console.warn('[Workers AI STT] Request failed:', err);
    return null;
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Support uploading video files up to 150MB in base64 JSON payload
  app.use(express.json({ limit: '150mb' }));

  // ============================================================================
  // CLOUDFLARE R2 DIRECT UPLOAD (Presigned PUT + Multipart + Local Stream Fallback)
  // ============================================================================
  app.get('/api/r2/status', (_req, res) => {
    const cfg = loadR2Config();
    res.json({
      configured: Boolean(cfg),
      mode: cfg ? 'r2_direct' : 'local_stream',
      maxUploadBytes: R2_MAX_UPLOAD_BYTES,
      multipartThresholdBytes: R2_MULTIPART_THRESHOLD_BYTES
    });
  });

  async function createSignedR2PutPayload(
    cfg: R2StoredConfig,
    opts: { filename: string; contentType?: string; prefix: R2KeyPrefix }
  ) {
    const ulid = createUploadUlid();
    const resolvedType = getMediaContentType(opts.filename, opts.contentType || 'video/mp4');
    const objectKey = buildR2ObjectKey(opts.filename, opts.prefix, Date.now(), ulid.slice(-8));
    const client = createR2S3Client(cfg);
    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: cfg.bucketName,
        Key: objectKey,
        ContentType: resolvedType
      }),
      { expiresIn: 900 }
    );
    return {
      ok: true as const,
      ulid,
      key: objectKey,
      url,
      headers: { 'Content-Type': resolvedType },
      objectKey,
      uploadUrl: url,
      publicUrl: buildPublicR2ObjectUrl(cfg.publicUrl, objectKey)
    };
  }

  // StreamWave-compatible presign route for Recap Studio
  app.post('/api/upload/sign', async (req, res) => {
    try {
      const cfg = loadR2Config();
      if (!cfg) {
        return res.status(400).json({ ok: false, error: 'Cloudflare R2 Direct is not configured yet' });
      }
      const body = (req.body || {}) as {
        filename?: string;
        content_type?: string;
        contentType?: string;
        size?: number;
        sizeBytes?: number;
      };
      const sizeVal = Number(body.size ?? body.sizeBytes ?? 0);
      if (sizeVal > R2_MAX_UPLOAD_BYTES) {
        return res.status(413).json({ ok: false, error: 'File exceeds 2GB maximum upload size' });
      }
      const payload = await createSignedR2PutPayload(cfg, {
        filename: body.filename || 'video.mp4',
        contentType: body.content_type || body.contentType || 'video/mp4',
        prefix: 'uploads'
      });
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to generate R2 presigned URL'
      });
    }
  });

  // StreamWave-compatible presign route for Long-Form Movie Recap (video + srt)
  app.post('/api/movie-recap/upload/sign', async (req, res) => {
    try {
      const cfg = loadR2Config();
      if (!cfg) {
        return res.status(400).json({ ok: false, error: 'Cloudflare R2 Direct is not configured yet' });
      }
      const body = (req.body || {}) as {
        filename?: string;
        content_type?: string;
        contentType?: string;
        size?: number;
        sizeBytes?: number;
        upload_type?: 'video' | 'srt';
      };
      const sizeVal = Number(body.size ?? body.sizeBytes ?? 0);
      if (sizeVal > R2_MAX_UPLOAD_BYTES) {
        return res.status(413).json({ ok: false, error: 'File exceeds 2GB maximum upload size' });
      }
      const isSrt = body.upload_type === 'srt' || /\.(srt|vtt)$/i.test(body.filename || '');
      const payload = await createSignedR2PutPayload(cfg, {
        filename: body.filename || (isSrt ? 'subtitles.srt' : 'movie.mp4'),
        contentType:
          body.content_type ||
          body.contentType ||
          (isSrt ? 'application/x-subrip' : 'video/mp4'),
        prefix: isSrt ? 'subtitles' : 'uploads'
      });
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to sign movie recap upload'
      });
    }
  });

  app.post('/api/r2/presign-put', async (req, res) => {
    try {
      const cfg = loadR2Config();
      if (!cfg) {
        return res.status(400).json({ ok: false, error: 'Cloudflare R2 Direct is not configured yet' });
      }
      const { filename = 'video.mp4', contentType = 'video/mp4', sizeBytes = 0 } = (req.body || {}) as {
        filename?: string;
        contentType?: string;
        sizeBytes?: number;
      };
      if (Number(sizeBytes) > R2_MAX_UPLOAD_BYTES) {
        return res.status(413).json({ ok: false, error: 'File exceeds 2GB maximum upload size' });
      }
      const payload = await createSignedR2PutPayload(cfg, {
        filename,
        contentType,
        prefix: 'uploads'
      });
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to generate R2 presigned URL'
      });
    }
  });

  app.post('/api/r2/multipart/create', async (req, res) => {
    try {
      const cfg = loadR2Config();
      if (!cfg) {
        return res.status(400).json({ ok: false, error: 'Cloudflare R2 Direct is not configured yet' });
      }
      const { filename = 'movie.mp4', contentType = 'video/mp4', sizeBytes = 0 } = (req.body || {}) as {
        filename?: string;
        contentType?: string;
        sizeBytes?: number;
      };
      if (Number(sizeBytes) > R2_MAX_UPLOAD_BYTES) {
        return res.status(413).json({ ok: false, error: 'File exceeds 2GB maximum upload size' });
      }
      const objectKey = buildR2ObjectKey(filename, 'uploads');
      const plan = computeMultipartPlan(Math.max(1, Number(sizeBytes) || R2_DEFAULT_PART_SIZE_BYTES));
      const client = createR2S3Client(cfg);
      const created = await client.send(
        new CreateMultipartUploadCommand({
          Bucket: cfg.bucketName,
          Key: objectKey,
          ContentType: contentType || 'video/mp4'
        })
      );
      res.json({
        ok: true,
        uploadId: created.UploadId,
        objectKey,
        partSizeBytes: plan.partSizeBytes,
        totalParts: plan.totalParts
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to create R2 multipart upload'
      });
    }
  });

  app.post('/api/r2/multipart/sign-part', async (req, res) => {
    try {
      const cfg = loadR2Config();
      if (!cfg) {
        return res.status(400).json({ ok: false, error: 'Cloudflare R2 Direct is not configured' });
      }
      const { objectKey, uploadId, partNumber } = (req.body || {}) as {
        objectKey?: string;
        uploadId?: string;
        partNumber?: number;
      };
      if (!objectKey || !uploadId || !partNumber || partNumber < 1) {
        return res.status(400).json({ ok: false, error: 'Missing objectKey, uploadId, or partNumber' });
      }
      const client = createR2S3Client(cfg);
      const uploadUrl = await getSignedUrl(
        client,
        new UploadPartCommand({
          Bucket: cfg.bucketName,
          Key: objectKey,
          UploadId: uploadId,
          PartNumber: Number(partNumber)
        }),
        { expiresIn: 1800 }
      );
      res.json({ ok: true, uploadUrl });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to sign multipart part'
      });
    }
  });

  app.post('/api/r2/multipart/complete', async (req, res) => {
    try {
      const cfg = loadR2Config();
      if (!cfg) {
        return res.status(400).json({ ok: false, error: 'Cloudflare R2 Direct is not configured' });
      }
      const { objectKey, uploadId, parts = [] } = (req.body || {}) as {
        objectKey?: string;
        uploadId?: string;
        parts?: Array<{ PartNumber: number; ETag: string }>;
      };
      if (!objectKey || !uploadId || !Array.isArray(parts) || parts.length === 0) {
        return res.status(400).json({ ok: false, error: 'Missing multipart completion payload' });
      }
      const sortedParts = [...parts].sort((a, b) => a.PartNumber - b.PartNumber);
      const client = createR2S3Client(cfg);
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket: cfg.bucketName,
          Key: objectKey,
          UploadId: uploadId,
          MultipartUpload: { Parts: sortedParts }
        })
      );
      res.json({
        ok: true,
        objectKey,
        publicUrl: buildPublicR2ObjectUrl(cfg.publicUrl, objectKey)
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to complete R2 multipart upload'
      });
    }
  });

  app.post('/api/r2/multipart/abort', async (req, res) => {
    try {
      const cfg = loadR2Config();
      if (!cfg) {
        return res.json({ ok: true });
      }
      const { objectKey, uploadId } = (req.body || {}) as { objectKey?: string; uploadId?: string };
      if (objectKey && uploadId) {
        const client = createR2S3Client(cfg);
        await client.send(
          new AbortMultipartUploadCommand({
            Bucket: cfg.bucketName,
            Key: objectKey,
            UploadId: uploadId
          })
        );
      }
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  });

  // Streaming binary local fallback upload (supports offset-idempotent 6MB chunks so retries NEVER duplicate MP4 bytes)
  app.post('/api/upload/local-direct', async (req, res) => {
    try {
      const existingId =
        typeof req.query.uploadId === 'string'
          ? req.query.uploadId.replace(/[^a-zA-Z0-9_-]/g, '')
          : '';
      const hasOffsetParam = typeof req.query.offset === 'string' && req.query.offset.trim() !== '';
      const requestedOffset = hasOffsetParam ? Math.floor(Number(req.query.offset)) : NaN;
      const isAppend = req.query.append === '1' && existingId.length > 0;
      const localUploadId =
        existingId.length > 0 && (isAppend || (Number.isFinite(requestedOffset) && requestedOffset > 0))
          ? existingId
          : `loc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const destPath = path.join(JOBS_TEMP_DIR, `${localUploadId}_upload.mp4`);

      if (Number.isFinite(requestedOffset) && requestedOffset >= 0) {
        const chunks: Buffer[] = [];
        for await (const piece of req) {
          chunks.push(Buffer.isBuffer(piece) ? piece : Buffer.from(piece));
        }
        const chunkBuf = Buffer.concat(chunks);
        if (chunkBuf.length <= 0) {
          return res.status(400).json({ ok: false, error: 'Empty upload chunk' });
        }
        const isParallelChunk = req.query.parallel === '1';
        if (requestedOffset === 0 && !isParallelChunk) {
          await fs.promises.writeFile(destPath, chunkBuf);
        } else {
          if (!fs.existsSync(destPath)) {
            return res.status(409).json({ ok: false, error: 'Upload session missing initial chunk' });
          }
          if (!isParallelChunk) {
            const currentSize = (await fs.promises.stat(destPath)).size;
            if (currentSize < requestedOffset) {
              return res.status(409).json({ ok: false, error: 'Upload offset ahead of current file size' });
            }
          }
          const fh = await fs.promises.open(destPath, 'r+');
          try {
            if (!isParallelChunk) {
              await fh.truncate(requestedOffset);
            }
            await fh.write(chunkBuf, 0, chunkBuf.length, requestedOffset);
          } finally {
            await fh.close();
          }
        }
      } else {
        const writeStream = fs.createWriteStream(destPath, { flags: isAppend ? 'a' : 'w' });
        await pipeline(req, writeStream);
      }

      const size = fs.existsSync(destPath) ? fs.statSync(destPath).size : 0;
      if (size <= 0) {
        try {
          fs.unlinkSync(destPath);
        } catch {}
        return res.status(400).json({ ok: false, error: 'Empty upload stream' });
      }
      const expectedTotal = Number(req.query.totalBytes);
      if (
        Number.isFinite(expectedTotal) &&
        expectedTotal > 0 &&
        Number.isFinite(requestedOffset) &&
        size > expectedTotal
      ) {
        return res.status(409).json({ ok: false, error: 'Uploaded file size mismatch' });
      }
      res.json({ ok: true, localUploadId, sizeBytes: size });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Local direct stream failed'
      });
    }
  });

  // Serve generated/muxed recap MP4 videos with inline playback & explicit HTTP 206 Range seeking support
  app.get('/api/recap/video/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const filePath = path.join(JOBS_TEMP_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ ok: false, error: 'Rendered video not found' });
      return;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      res.status(404).json({ ok: false, error: 'Rendered video not readable' });
      return;
    }
    const fileSize = stat.size;
    const disp = resolveMediaContentDisposition(
      safeName,
      typeof req.query.name === 'string' ? req.query.name : undefined,
      typeof req.query.dl === 'string' ? req.query.dl : undefined,
      '.mp4'
    );
    const fullDispHeader =
      disp.mode === 'attachment'
        ? `${disp.headerValue}; filename*=UTF-8''${encodeURIComponent(disp.safeFilename)}`
        : disp.headerValue;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', fullDispHeader);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader(
      'Cache-Control',
      disp.mode === 'attachment' ? 'no-store' : 'private, max-age=3600'
    );

    const range = req.headers.range;
    if (range && fileSize > 0) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(fileSize - 1, parseInt(match[2], 10)) : fileSize - 1;
        if (start >= 0 && start < fileSize && start <= end) {
          const chunkSize = end - start + 1;
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
          res.setHeader('Content-Length', String(chunkSize));
          const stream = fs.createReadStream(filePath, { start, end });
          stream.on('error', () => {
            if (!res.headersSent) res.status(500).end();
            else res.destroy();
          });
          stream.pipe(res);
          return;
        }
        res.status(416);
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        res.end();
        return;
      }
    }

    res.setHeader('Content-Length', String(fileSize));
    const fullStream = fs.createReadStream(filePath);
    fullStream.on('error', () => {
      if (!res.headersSent) {
        res.status(404).json({ ok: false, error: 'Failed to stream rendered MP4' });
      } else {
        res.destroy();
      }
    });
    fullStream.pipe(res);
  });

  // StreamWaveAI-compatible video download resolver:
  // Returns a direct R2 presigned attachment URL when R2 is enabled (bypassing proxy/Cloudflare HTML issues),
  // or a verified local `/api/recap/video/...` attachment URL in Free / local VPS mode.
  app.get('/api/recap/:jobId/download/video', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const safeJobId = String(req.params.jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!safeJobId) {
        res.status(400).json({ ok: false, error: 'Invalid jobId' });
        return;
      }

      const requestedFile =
        typeof req.query.file === 'string' ? path.basename(req.query.file) : '';
      let targetFilePath: string | null = null;

      if (
        requestedFile &&
        requestedFile.startsWith(`${safeJobId}_`) &&
        requestedFile.endsWith('.mp4')
      ) {
        const candidate = path.join(JOBS_TEMP_DIR, requestedFile);
        if (fs.existsSync(candidate) && fs.statSync(candidate).size > 512) {
          targetFilePath = candidate;
        }
      }

      if (!targetFilePath) {
        const cachedExport = renderedJobExportCache.get(safeJobId);
        if (
          cachedExport &&
          fs.existsSync(cachedExport.outputVideoPath) &&
          fs.statSync(cachedExport.outputVideoPath).size > 512
        ) {
          targetFilePath = cachedExport.outputVideoPath;
        }
      }

      if (!targetFilePath) {
        try {
          const entries = fs
            .readdirSync(JOBS_TEMP_DIR)
            .filter(
              (f) =>
                f.startsWith(`${safeJobId}_`) &&
                (f.includes('_export_') || f.endsWith('_recap.mp4')) &&
                f.endsWith('.mp4')
            )
            .map((f) => {
              const fp = path.join(JOBS_TEMP_DIR, f);
              return { fp, mtimeMs: fs.statSync(fp).mtimeMs, size: fs.statSync(fp).size };
            })
            .filter((x) => x.size > 512)
            .sort((a, b) => b.mtimeMs - a.mtimeMs);
          if (entries.length > 0) {
            targetFilePath = entries[0].fp;
          }
        } catch {}
      }

      if (!targetFilePath || !fs.existsSync(targetFilePath)) {
        res.status(404).json({ ok: false, error: 'Rendered video file not found' });
        return;
      }

      const stat = fs.statSync(targetFilePath);
      const localFilename = path.basename(targetFilePath);
      const safeDownloadName = sanitizeMp4DownloadName(
        typeof req.query.name === 'string' ? req.query.name : localFilename,
        `${safeJobId}_recap`
      );
      const isFreeReq = req.query.free === '1' || req.query.free === 'true';
      const r2Cfg = !isFreeReq ? loadR2Config() : null;

      if (r2Cfg) {
        try {
          const cachedR2 = r2UploadedExportKeyCache.get(targetFilePath);
          let objectKey = '';
          if (
            cachedR2 &&
            cachedR2.sizeBytes === stat.size &&
            Math.abs(cachedR2.mtimeMs - stat.mtimeMs) < 10
          ) {
            objectKey = cachedR2.objectKey;
          } else {
            const outKey = buildR2ObjectKey(localFilename, 'outputs');
            const uploaded = await uploadLocalFileToR2(
              r2Cfg,
              targetFilePath,
              outKey,
              'video/mp4',
              safeDownloadName
            );
            objectKey = uploaded.objectKey;
            r2UploadedExportKeyCache.set(targetFilePath, {
              objectKey,
              sizeBytes: stat.size,
              mtimeMs: stat.mtimeMs
            });
          }
          const signedUrl = await signExistingR2DownloadUrl(
            r2Cfg,
            objectKey,
            safeDownloadName,
            'video/mp4'
          );
          res.json({
            ok: true,
            storage: 'r2',
            url: signedUrl,
            filename: safeDownloadName,
            sizeBytes: stat.size
          });
          return;
        } catch (r2DlSignErr) {
          console.warn('[Download] R2 presign fallback to local stream:', r2DlSignErr);
        }
      }

      res.json({
        ok: true,
        storage: 'local',
        url: `/api/recap/video/${encodeURIComponent(localFilename)}?dl=1&name=${encodeURIComponent(safeDownloadName)}`,
        filename: safeDownloadName,
        sizeBytes: stat.size
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to prepare video download URL'
      });
    }
  });

  // Serve standalone MP3 voiceover audio files with inline playback and explicit HTTP 206 Range seeking support
  app.get('/api/recap/audio/:filename', (req, res) => {
    const safeName = path.basename(req.params.filename);
    const filePath = path.join(JOBS_TEMP_DIR, safeName);
    if (!fs.existsSync(filePath)) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ ok: false, error: 'Audio file not found' });
      return;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      res.status(404).json({ ok: false, error: 'Audio file not readable' });
      return;
    }
    const fileSize = stat.size;
    const disp = resolveMediaContentDisposition(
      safeName,
      typeof req.query.name === 'string' ? req.query.name : undefined,
      typeof req.query.dl === 'string' ? req.query.dl : undefined,
      '.mp3'
    );
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Disposition', disp.headerValue);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader(
      'Cache-Control',
      disp.mode === 'attachment' ? 'no-store' : 'private, max-age=3600'
    );

    const range = req.headers.range;
    if (range && fileSize > 0) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(fileSize - 1, parseInt(match[2], 10)) : fileSize - 1;
        if (start >= 0 && start < fileSize && start <= end) {
          const chunkSize = end - start + 1;
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
          res.setHeader('Content-Length', String(chunkSize));
          const stream = fs.createReadStream(filePath, { start, end });
          stream.on('error', () => {
            if (!res.headersSent) res.status(500).end();
            else res.destroy();
          });
          stream.pipe(res);
          return;
        }
        res.status(416);
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        res.end();
        return;
      }
    }

    res.setHeader('Content-Length', String(fileSize));
    const fullStream = fs.createReadStream(filePath);
    fullStream.on('error', () => {
      if (!res.headersSent) res.status(404).end();
      else res.destroy();
    });
    fullStream.pipe(res);
  });

  // Convert WAV base64 to standalone MP3 on demand (for History jobs or direct MP3 export)
  app.post('/api/recap/convert-wav-to-mp3', async (req, res) => {
    try {
      const { audioBase64 } = (req.body || {}) as { audioBase64?: string };
      if (!audioBase64 || audioBase64.length < 40) {
        res.status(400).json({ ok: false, error: 'Missing audioBase64' });
        return;
      }
      const tempId = `mp3_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const wavPath = path.join(JOBS_TEMP_DIR, `${tempId}.wav`);
      const mp3Filename = `${tempId}_voiceover.mp3`;
      const mp3Path = path.join(JOBS_TEMP_DIR, mp3Filename);

      const cleanB64 = audioBase64.replace(/^data:[^;]+;base64,/, '');
      fs.writeFileSync(wavPath, Buffer.from(cleanB64, 'base64'));
      const ok = await convertWavToMp3(wavPath, mp3Path);
      try {
        fs.unlinkSync(wavPath);
      } catch {}

      if (!ok) {
        res.status(500).json({ ok: false, error: 'MP3 conversion failed' });
        return;
      }
      res.json({
        ok: true,
        voiceover_mp3_url: `/api/recap/audio/${mp3Filename}`
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'MP3 conversion failed'
      });
    }
  });

  // In-memory cache of rendered MP4 exports keyed by jobId + editSignature so unchanged or pre-warmed exports download in <5ms
  const renderedJobExportCache = new Map<
    string,
    { signature: string; outFilename: string; outputVideoPath: string }
  >();

  interface RenderExportJobStatus {
    exportId: string;
    jobId: string;
    signature: string;
    status: 'processing' | 'done' | 'error';
    progress: number;
    stageMessage: string;
    dubbedVideoUrl?: string;
    error?: string;
    createdAt: number;
  }

  const renderExportJobs = new Map<string, RenderExportJobStatus>();
  const renderExportInFlightBySignature = new Map<string, string>();

  function pruneOldExportJobs() {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [k, v] of renderExportJobs.entries()) {
      if (v.createdAt < cutoff) {
        renderExportJobs.delete(k);
        if (renderExportInFlightBySignature.get(v.signature) === k) {
          renderExportInFlightBySignature.delete(v.signature);
        }
      }
    }
  }

  function computeRenderExportSignature(payload: {
    jobId: string;
    mode?: string;
    translateAudio?: string;
    aspectRatio?: string;
    mirrorFlip?: boolean;
    effects?: Partial<AntiCopyrightEffects>;
    blurEnabled?: boolean;
    blurRegions?: BlurRegion[];
    subtitleConfig?: SubtitleOverlayConfig;
    editConfig?: DeepRecapEditConfig;
    cues?: SubtitleCue[];
  }): string {
    return crypto
      .createHash('sha1')
      .update(
        JSON.stringify({
          j: payload.jobId,
          m: payload.mode || 'recap',
          ta: payload.translateAudio || 'dub',
          ar: payload.aspectRatio || 'original',
          mf: Boolean(payload.mirrorFlip ?? payload.effects?.mirror),
          fx: {
            hd: Boolean(payload.effects?.outputHD),
            zm: Boolean(payload.effects?.zoom),
            cs: Boolean(payload.effects?.colorShift),
            cr: Boolean(payload.effects?.crop),
            gr: Boolean(payload.effects?.grain)
          },
          be: Boolean(payload.blurEnabled),
          br: payload.blurRegions || [],
          sc: payload.subtitleConfig || null,
          ec: payload.editConfig || null,
          cues: (payload.cues || []).map((c) => [c.start_ms, c.end_ms, c.text])
        })
      )
      .digest('hex');
  }

  async function fetchGtxJsonIpv4(url: string, timeoutMs = 6000): Promise<any> {
    try {
      const sec = Math.max(2, Math.ceil(timeoutMs / 1000));
      const { stdout } = await execFileAsync('curl', ['-4', '-s', '-m', String(sec), url], {
        maxBuffer: 2 * 1024 * 1024
      });
      if (stdout && stdout.trim().startsWith('[')) {
        return JSON.parse(stdout);
      }
    } catch {}
    return null;
  }

  async function translateSubtitleCuesToLanguage(
    cues: SubtitleCue[],
    targetSubtitleLang?: TargetLanguageCode,
    optionsOrAllowPool:
      | boolean
      | {
          allowOwnerPool?: boolean;
          userGeminiApiKey?: string;
          userGeminiApiKeys?: string[];
          userGroqApiKey?: string;
          sourceLanguage?: TargetLanguageCode;
        } = false
  ): Promise<SubtitleCue[]> {
    if (!Array.isArray(cues) || cues.length === 0) return [];
    const opts =
      typeof optionsOrAllowPool === 'boolean'
        ? { allowOwnerPool: optionsOrAllowPool }
        : optionsOrAllowPool || {};
    const allowOwnerPool = opts.allowOwnerPool === true;
    const userGeminiKeyList = sanitizeGeminiApiKeyList(
      [
        ...(Array.isArray(opts.userGeminiApiKeys) ? opts.userGeminiApiKeys : []),
        String(opts.userGeminiApiKey || '')
      ],
      10
    );
    const userGroqKey = String(opts.userGroqApiKey || '').trim();

    const withSourceSaved = cues.map((c) => ({
      ...c,
      burmeseText: c.burmeseText || c.text
    }));
    const lang: TargetLanguageCode = targetSubtitleLang || 'my';

    // Fast path: returning to Burmese when original Burmese source text is already preserved
    if (lang === 'my') {
      const hasRealBurmeseSource = withSourceSaved.some((c) =>
        doesTextMatchSubtitleLanguage(c.burmeseText || c.text, 'my')
      );
      if (hasRealBurmeseSource) {
        return withSourceSaved.map((c) => ({
          ...c,
          text: c.burmeseText || c.text
        }));
      }
    }

    // Fast path: cues are already in the requested target language (and match source language)
    if (!needsSubtitleTranslation(withSourceSaved, lang)) {
      return withSourceSaved;
    }

    const tlMap: Record<TargetLanguageCode, string> = {
      my: 'my',
      en: 'en',
      ko: 'ko',
      th: 'th',
      zh: 'zh-CN',
      ja: 'ja'
    };
    const myMemoryLangMap: Record<TargetLanguageCode, string> = {
      my: 'my',
      en: 'en',
      ko: 'ko',
      th: 'th',
      zh: 'zh-CN',
      ja: 'ja'
    };
    const langFullNameMap: Record<TargetLanguageCode, string> = {
      my: 'Burmese (Myanmar Unicode)',
      en: 'English',
      ko: 'Korean (Hangul)',
      th: 'Thai',
      zh: 'Simplified Chinese',
      ja: 'Japanese'
    };
    const tl = tlMap[lang] || 'en';
    const targetLangName = langFullNameMap[lang] || 'English';
    const translatedCues: SubtitleCue[] = [...withSourceSaved];

    const acceptTranslatedLine = (candidate: string | null, sourceText: string): string | null => {
      if (!candidate) return null;
      const clean = candidate.replace(/\r?\n/g, ' ').trim();
      if (!clean) return null;
      // Reject echoed untranslated source text when translating across languages
      if (clean === sourceText.trim() && !doesTextMatchSubtitleLanguage(clean, lang)) {
        return null;
      }
      if (!doesTextMatchSubtitleLanguage(clean, lang)) {
        return null;
      }
      return clean;
    };

    const translateChunkWithGeminiClient = async (
      ai: GoogleGenAI,
      sourceLines: string[]
    ): Promise<Array<string | null>> => {
      const numberedInput = sourceLines
        .map((line, idx) => `${idx + 1}. ${line}`)
        .join('\n');
      const prompt = `Translate all ${sourceLines.length} numbered movie subtitle lines below into natural, concise, accurate ${targetLangName} subtitles.\nCRITICAL RULES:\n- Output strictly in ${targetLangName} script ONLY.\n- Return EVERY line numbered 1 to ${sourceLines.length} in exact 1-to-1 order.\n- Preserve character names, numbers, and dramatic meaning.\n\n${numberedInput}`;
      const subModels: Array<{ model: string; thinkingLevel: ThinkingLevel }> = [
        { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL },
        { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW }
      ];
      for (const spec of subModels) {
        try {
          const resp = await ai.models.generateContent({
            model: spec.model,
            contents: prompt,
            config: {
              thinkingConfig: { thinkingLevel: spec.thinkingLevel },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  items: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        i: { type: Type.INTEGER },
                        t: { type: Type.STRING }
                      },
                      required: ['i', 't']
                    }
                  }
                },
                required: ['items']
              }
            }
          });
          if (resp.text) {
            const parsed = parseTranslatedSubtitleChunkOutput(resp.text, sourceLines.length);
            if (parsed.some((p, idx) => Boolean(acceptTranslatedLine(p, sourceLines[idx])))) {
              return parsed;
            }
          }
        } catch (subErr: any) {
          const msg = String(subErr?.message || subErr || '');
          if (
            msg.includes('404') ||
            msg.toLowerCase().includes('not found') ||
            msg.toLowerCase().includes('thinking') ||
            isTransientModelOverloadError(subErr)
          ) {
            continue;
          }
          throw subErr;
        }
      }
      return Array.from({ length: sourceLines.length }, () => null);
    };

    const translateChunkWithGroqKey = async (
      apiKey: string,
      sourceLines: string[]
    ): Promise<Array<string | null>> => {
      const numberedInput = sourceLines.map((line, idx) => `${idx + 1}. ${line}`).join('\n');
      const gResp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          response_format: { type: 'json_object' },
          temperature: 0.2,
          messages: [
            {
              role: 'system',
              content: `You are a professional movie subtitle translator. Return ONLY valid JSON: {"items":[{"i":1,"t":"..."}]}. Translate every line into natural ${targetLangName} ONLY, keeping exact 1-to-1 line numbering.`
            },
            {
              role: 'user',
              content: `Translate these ${sourceLines.length} subtitle lines into ${targetLangName}:\n\n${numberedInput}`
            }
          ]
        }),
        signal: AbortSignal.timeout(18000)
      });
      if (!gResp.ok) {
        throw new Error(`Groq subtitle translate ${gResp.status}`);
      }
      const gData = (await gResp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawOut = String(gData?.choices?.[0]?.message?.content || '').trim();
      return parseTranslatedSubtitleChunkOutput(rawOut, sourceLines.length);
    };

    const translateChunkWithCloudflareAi = async (
      sourceLines: string[]
    ): Promise<Array<string | null>> => {
      const cfCfg = loadCloudflareWorkersAiConfig();
      if (!cfCfg) return Array.from({ length: sourceLines.length }, () => null);
      const numberedInput = sourceLines.map((line, idx) => `${idx + 1}. ${line}`).join('\n');
      const cfResp = await fetch(
        buildWorkersAiRunUrl(cfCfg.accountId, '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfCfg.apiToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            messages: [
              {
                role: 'system',
                content: `You are an expert cinema subtitle translator. Translate every numbered line accurately into natural ${targetLangName} ONLY. Return STRICT valid JSON with double quotes: {"items":[{"i":1,"t":"translated text"}]}. Do not include any commentary outside JSON.`
              },
              {
                role: 'user',
                content: `Translate all ${sourceLines.length} lines below into ${targetLangName}:\n\n${numberedInput}`
              }
            ],
            max_tokens: Math.min(3200, Math.max(600, sourceLines.length * 110))
          }),
          signal: AbortSignal.timeout(22000)
        }
      );
      if (!cfResp.ok) {
        return Array.from({ length: sourceLines.length }, () => null);
      }
      const cfJson = (await cfResp.json()) as {
        result?: { response?: unknown };
      };
      return parseTranslatedSubtitleChunkOutput(cfJson?.result?.response, sourceLines.length);
    };

    const translateSingleLineWithMyMemory = async (src: string): Promise<string | null> => {
      const srcLangCode = /[\u1000-\u109F]/.test(src)
        ? 'my'
        : opts.sourceLanguage && opts.sourceLanguage !== lang
          ? myMemoryLangMap[opts.sourceLanguage] || 'en'
          : 'my';
      if (srcLangCode === myMemoryLangMap[lang]) return null;
      try {
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
          src.slice(0, 480)
        )}&langpair=${encodeURIComponent(`${srcLangCode}|${myMemoryLangMap[lang] || 'en'}`)}`;
        const resp = await fetch(url, { signal: AbortSignal.timeout(5500) });
        if (!resp.ok) return null;
        const json = (await resp.json()) as {
          responseStatus?: number;
          responseData?: { translatedText?: string };
        };
        const out = String(json?.responseData?.translatedText || '').trim();
        if (!out || out.toUpperCase().includes('MYMEMORY WARNING')) return null;
        return acceptTranslatedLine(out, src);
      } catch {
        return null;
      }
    };

    const translateChunk = async (startIdx: number, slice: SubtitleCue[]): Promise<void> => {
      const sourceLines = slice.map((c) =>
        String(c.burmeseText || c.text || '')
          .replace(/\r?\n/g, ' ')
          .trim()
      );
      const resolved: Array<string | null> = Array.from({ length: slice.length }, () => null);

      const mergeCandidates = (cands: Array<string | null>) => {
        for (let j = 0; j < slice.length; j++) {
          if (resolved[j] || !sourceLines[j]) continue;
          const valid = acceptTranslatedLine(cands[j], sourceLines[j]);
          if (valid) resolved[j] = valid;
        }
      };

      const countMissing = () =>
        sourceLines.reduce((acc, s, j) => (s && !resolved[j] ? acc + 1 : acc), 0);

      // Tier 1: Gemini (user's own multi-key pool for all regular users; Admin Pool strictly for Owner Admin)
      if (countMissing() > 0) {
        if (userGeminiKeyList.length > 0) {
          try {
            const userSubRes = await executeWithUserGeminiKeys(userGeminiKeyList, (userAi) =>
              translateChunkWithGeminiClient(userAi, sourceLines)
            );
            if (Array.isArray(userSubRes?.result)) {
              mergeCandidates(userSubRes.result);
            }
          } catch {}
        } else if (allowOwnerPool) {
          try {
            const geminiSubRes = await executeWithGeminiKeyPool((ai) =>
              translateChunkWithGeminiClient(ai, sourceLines)
            );
            if (Array.isArray(geminiSubRes?.result)) {
              mergeCandidates(geminiSubRes.result);
            }
          } catch {}
        }
      }

      // Tier 2: Groq (user's key in Free Mode OR Owner Key Pool in Credit Mode)
      if (countMissing() > 0) {
        if (userGroqKey) {
          try {
            mergeCandidates(await translateChunkWithGroqKey(userGroqKey, sourceLines));
          } catch {}
        } else if (allowOwnerPool) {
          try {
            const groqRes = await executeWithGroqKeyPool((k) =>
              translateChunkWithGroqKey(k, sourceLines)
            );
            if (Array.isArray(groqRes?.result)) {
              mergeCandidates(groqRes.result);
            }
          } catch {}
        }
      }

      // Tier 3: Cloudflare Workers AI Llama-3.3-70B (fast & available in BOTH Free Mode and Credit Mode)
      if (countMissing() > 0) {
        try {
          mergeCandidates(await translateChunkWithCloudflareAi(sourceLines));
        } catch {}
      }

      // Tier 4: MyMemory per-line fallback for any still-missing line
      if (countMissing() > 0) {
        await Promise.all(
          slice.map(async (_cueItem, j) => {
            if (resolved[j] || !sourceLines[j]) return;
            const mm = await translateSingleLineWithMyMemory(sourceLines[j]);
            if (mm) resolved[j] = mm;
          })
        );
      }

      // Tier 5: Last-resort Google GTX fallback (sl=auto) for VPS environments where GTX is unblocked
      if (countMissing() > 0) {
        await Promise.all(
          slice.map(async (_cueItem, j) => {
            if (resolved[j] || !sourceLines[j]) return;
            try {
              const singleUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(
                tl
              )}&dt=t&q=${encodeURIComponent(sourceLines[j])}`;
              const d = await fetchGtxJsonIpv4(singleUrl, 4500);
              if (Array.isArray(d?.[0])) {
                const txt = d[0]
                  .map((seg: any) => String(seg?.[0] || ''))
                  .join('')
                  .replace(/\r?\n/g, ' ')
                  .trim();
                const valid = acceptTranslatedLine(txt, sourceLines[j]);
                if (valid) resolved[j] = valid;
              }
            } catch {}
          })
        );
      }

      for (let j = 0; j < slice.length; j++) {
        if (resolved[j]) {
          translatedCues[startIdx + j] = {
            ...slice[j],
            text: resolved[j]!
          };
        }
      }
    };

    const chunkSize = 20;
    const chunks: Array<{ startIdx: number; slice: SubtitleCue[] }> = [];
    for (let i = 0; i < withSourceSaved.length; i += chunkSize) {
      chunks.push({ startIdx: i, slice: withSourceSaved.slice(i, i + chunkSize) });
    }

    // Run chunks with bounded concurrency (2 at a time) for fast turnaround on long videos
    for (let c = 0; c < chunks.length; c += 2) {
      const pair = chunks.slice(c, c + 2);
      await Promise.all(pair.map((item) => translateChunk(item.startIdx, item.slice)));
    }

    return translatedCues;
  }

  // Live endpoint to switch subtitle display language (e.g. Burmese -> English / Korean / Thai / Chinese / Japanese)
  // while keeping the spoken Voice Script in the chosen voiceover language!
  app.post('/api/recap/translate-subtitles', async (req, res) => {
    try {
      const {
        cues = [],
        subtitleLanguage = 'my',
        sourceLanguage,
        userGeminiApiKey,
        userGeminiApiKeys,
        userGroqApiKey
      } = (req.body || {}) as {
        cues?: SubtitleCue[];
        subtitleLanguage?: TargetLanguageCode;
        sourceLanguage?: TargetLanguageCode;
        isFreeMode?: boolean;
        userGeminiApiKey?: string;
        userGeminiApiKeys?: string[];
        userGroqApiKey?: string;
      };
      const subCaller = resolveCallerPlanAndKeys(req, { userGeminiApiKey, userGeminiApiKeys });
      const translated = await translateSubtitleCuesToLanguage(cues, subtitleLanguage, {
        allowOwnerPool: subCaller.isAdmin,
        userGeminiApiKeys: subCaller.userGeminiKeys,
        userGroqApiKey: typeof userGroqApiKey === 'string' ? userGroqApiKey.trim() : undefined,
        sourceLanguage
      });
      const translatedCount = translated.filter((c) =>
        doesTextMatchSubtitleLanguage(c.text, subtitleLanguage)
      ).length;
      res.json({
        ok: true,
        subtitleLanguage,
        translatedCount,
        cues: translated
      });
    } catch (err: any) {
      res.status(500).json({
        ok: false,
        error: err?.message ? String(err.message) : 'Failed to translate subtitles'
      });
    }
  });

  // Re-burn / Export MP4 with latest user-edited Subtitle position/scale/style, Blur regions, and Anti-Copyright Effects
  // Supports non-blocking `asyncMode: true` with `/api/recap/render-status/:exportId` polling to prevent Cloudflare 100s 524 timeouts!
  app.post('/api/recap/render-export', async (req, res) => {
    try {
      const exportAuthUser = resolveAuthenticatedUser(req);
      if (exportAuthUser) {
        const exportBan = isUserBanned(exportAuthUser.email, exportAuthUser.userId);
        if (exportBan) {
          clearAuthSessionCookies(res);
          res.status(403).json({
            ok: false,
            banned: true,
            error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
          });
          return;
        }
      }
      pruneOldExportJobs();
      const {
        jobId,
        durationSec = 15,
        cues = [],
        subtitleConfig,
        blurEnabled = false,
        blurRegions = [],
        mirrorFlip = false,
        effects,
        aspectRatio = 'original',
        editConfig,
        isFreeMode = false,
        mode = 'recap',
        translateAudio = 'dub',
        asyncMode = false,
        userGeminiApiKey,
        userGeminiApiKeys,
        userGroqApiKey
      } = (req.body || {}) as {
        jobId?: string;
        durationSec?: number;
        cues?: SubtitleCue[];
        subtitleConfig?: SubtitleOverlayConfig;
        blurEnabled?: boolean;
        blurRegions?: BlurRegion[];
        mirrorFlip?: boolean;
        effects?: Partial<AntiCopyrightEffects>;
        aspectRatio?: AspectRatioMode;
        editConfig?: DeepRecapEditConfig;
        isFreeMode?: boolean;
        mode?: 'recap' | 'translate';
        translateAudio?: 'dub' | 'captions-only';
        asyncMode?: boolean;
        userGeminiApiKey?: string;
        userGeminiApiKeys?: string[];
        userGroqApiKey?: string;
      };

      const isCaptionsOnly = mode === 'translate' && translateAudio === 'captions-only';
      const safeJobId = (jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!safeJobId) {
        res.status(400).json({ ok: false, error: 'Missing jobId' });
        return;
      }

      // Safety net: ensure burned-in MP4 subtitles are translated to the requested Subtitle Language
      // even if the user clicked Download immediately after switching languages
      let exportCues: SubtitleCue[] = Array.isArray(cues) ? cues : [];
      if (
        subtitleConfig?.enabled !== false &&
        subtitleConfig?.subtitleLanguage &&
        exportCues.length > 0 &&
        needsSubtitleTranslation(exportCues, subtitleConfig.subtitleLanguage)
      ) {
        try {
          const exportCaller = resolveCallerPlanAndKeys(req, { userGeminiApiKey, userGeminiApiKeys });
          exportCues = await translateSubtitleCuesToLanguage(
            exportCues,
            subtitleConfig.subtitleLanguage,
            {
              allowOwnerPool: exportCaller.isAdmin,
              userGeminiApiKeys: exportCaller.userGeminiKeys,
              userGroqApiKey: typeof userGroqApiKey === 'string' ? userGroqApiKey.trim() : undefined
            }
          );
        } catch {}
      }

      const effectiveExportEditConfig: DeepRecapEditConfig | undefined =
        isFreeMode && editConfig
          ? {
              ...editConfig,
              watermarkText: { ...editConfig.watermarkText, enabled: false },
              brandLogo: { ...editConfig.brandLogo, enabled: false }
            }
          : editConfig;

      const effectiveExportEffects: Partial<AntiCopyrightEffects> = {
        outputHD: isFreeMode ? false : Boolean(effects?.outputHD ?? true),
        zoom: isFreeMode ? false : Boolean(effects?.zoom),
        mirror: Boolean(effects?.mirror ?? mirrorFlip),
        colorShift: Boolean(effects?.colorShift),
        crop: Boolean(effects?.crop),
        grain: Boolean(effects?.grain),
        pitchShift: Boolean(effects?.pitchShift)
      };

      const signature = computeRenderExportSignature({
        jobId: safeJobId,
        mode,
        translateAudio,
        aspectRatio,
        mirrorFlip: effectiveExportEffects.mirror,
        effects: effectiveExportEffects,
        blurEnabled,
        blurRegions,
        subtitleConfig,
        editConfig: effectiveExportEditConfig,
        cues: exportCues
      });

      const cachedExport = renderedJobExportCache.get(safeJobId);
      if (
        cachedExport &&
        cachedExport.signature === signature &&
        fs.existsSync(cachedExport.outputVideoPath) &&
        fs.statSync(cachedExport.outputVideoPath).size > 1000
      ) {
        res.json({
          ok: true,
          cached: true,
          status: 'done',
          dubbed_video_url: `/api/recap/video/${cachedExport.outFilename}`
        });
        return;
      }

      const inputVideoPath = path.join(JOBS_TEMP_DIR, `${safeJobId}_input.mp4`);
      const voiceoverWavPath = path.join(JOBS_TEMP_DIR, `${safeJobId}_voiceover.wav`);
      const hasInputVideo = fs.existsSync(inputVideoPath);
      const hasVoiceoverWav = fs.existsSync(voiceoverWavPath);
      if (!hasVoiceoverWav && !isCaptionsOnly) {
        res.status(404).json({ ok: false, error: 'Voiceover audio not found for job' });
        return;
      }
      if (isCaptionsOnly && !hasInputVideo) {
        res.status(404).json({ ok: false, error: 'Source video expired on server. Please regenerate.' });
        return;
      }

      const outFilename = `${safeJobId}_export_${signature.slice(0, 10)}.mp4`;
      const outputVideoPath = path.join(JOBS_TEMP_DIR, outFilename);

      if (fs.existsSync(outputVideoPath) && fs.statSync(outputVideoPath).size > 1000) {
        renderedJobExportCache.set(safeJobId, { signature, outFilename, outputVideoPath });
        res.json({
          ok: true,
          cached: true,
          status: 'done',
          dubbed_video_url: `/api/recap/video/${outFilename}`
        });
        return;
      }

      const executeExportWork = async (onStep?: (pct: number, msg: string) => void): Promise<boolean> => {
        onStep?.(35, 'Rendering subtitles & effects with FFmpeg...');
        const expTag = `${safeJobId}_exp_${signature.slice(0, 6)}`;
        const ok = hasInputVideo
          ? await muxVideoWithMixedAudio(
              inputVideoPath,
              hasVoiceoverWav ? voiceoverWavPath : null,
              outputVideoPath,
              Boolean(effectiveExportEffects.mirror),
              false,
              exportCues,
              subtitleConfig,
              Boolean(blurEnabled),
              blurRegions,
              expTag,
              aspectRatio,
              effectiveExportEditConfig,
              isCaptionsOnly,
              effectiveExportEffects,
              durationSec
            )
          : await generateStandaloneRecapMp4(
              voiceoverWavPath,
              outputVideoPath,
              durationSec,
              exportCues,
              subtitleConfig,
              Boolean(blurEnabled),
              blurRegions,
              Boolean(effectiveExportEffects.mirror),
              expTag,
              aspectRatio,
              effectiveExportEditConfig,
              effectiveExportEffects
            );
        if (ok) {
          renderedJobExportCache.set(safeJobId, { signature, outFilename, outputVideoPath });
        }
        return ok;
      };

      if (asyncMode) {
        const existingExportId = renderExportInFlightBySignature.get(signature);
        if (existingExportId && renderExportJobs.has(existingExportId)) {
          const existingJob = renderExportJobs.get(existingExportId)!;
          if (existingJob.status === 'processing') {
            res.json({
              ok: true,
              pending: true,
              exportId: existingJob.exportId,
              status: existingJob.status,
              progress: existingJob.progress,
              stage_message: existingJob.stageMessage
            });
            return;
          }
          if (existingJob.status === 'done' && existingJob.dubbedVideoUrl) {
            res.json({
              ok: true,
              cached: true,
              status: 'done',
              exportId: existingJob.exportId,
              dubbed_video_url: existingJob.dubbedVideoUrl
            });
            return;
          }
        }

        const exportId = `exp_${safeJobId}_${signature.slice(0, 8)}_${Date.now().toString(36)}`;
        const statusRec: RenderExportJobStatus = {
          exportId,
          jobId: safeJobId,
          signature,
          status: 'processing',
          progress: 18,
          stageMessage: 'Starting MP4 video render...',
          createdAt: Date.now()
        };
        renderExportJobs.set(exportId, statusRec);
        renderExportInFlightBySignature.set(signature, exportId);

        void (async () => {
          try {
            const ok = await executeExportWork((pct, msg) => {
              const cur = renderExportJobs.get(exportId);
              if (cur && cur.status === 'processing') {
                cur.progress = pct;
                cur.stageMessage = msg;
              }
            });
            const cur = renderExportJobs.get(exportId);
            if (!cur) return;
            if (ok) {
              cur.status = 'done';
              cur.progress = 100;
              cur.stageMessage = 'MP4 export complete!';
              cur.dubbedVideoUrl = `/api/recap/video/${outFilename}`;
            } else {
              cur.status = 'error';
              cur.error = 'Failed to export video with edits';
            }
          } catch (bgErr) {
            const cur = renderExportJobs.get(exportId);
            if (cur) {
              cur.status = 'error';
              cur.error = bgErr instanceof Error ? bgErr.message : 'Export failed';
            }
          } finally {
            if (renderExportInFlightBySignature.get(signature) === exportId) {
              renderExportInFlightBySignature.delete(signature);
            }
          }
        })();

        res.json({
          ok: true,
          pending: true,
          exportId,
          status: 'processing',
          progress: 18,
          stage_message: statusRec.stageMessage
        });
        return;
      }

      const ok = await executeExportWork();
      if (!ok) {
        res.status(500).json({ ok: false, error: 'Failed to export video with edits' });
        return;
      }

      res.json({
        ok: true,
        cached: false,
        status: 'done',
        dubbed_video_url: `/api/recap/video/${outFilename}`
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Export failed'
      });
    }
  });

  app.get('/api/recap/render-status/:exportId', (req, res) => {
    const safeId = (req.params.exportId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const job = renderExportJobs.get(safeId);
    if (!job) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ ok: false, error: 'Export job not found' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: job.status !== 'error',
      exportId: job.exportId,
      status: job.status,
      progress: job.progress,
      stage_message: job.stageMessage,
      dubbed_video_url: job.dubbedVideoUrl,
      error: job.error
    });
  });

  // Health & Engine status route (never exposes Owner API key counts or pool details)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      engine: 'TTAK MOVIE RECAP WebCodecs + FFmpeg Audio Mixer',
      freeMaxDurationSec: FREE_MAX_DURATION_SEC,
      freeDailyLimit: 5,
      creditSecondsPerUnit: 70,
      workersAiConfigured: Boolean(loadCloudflareWorkersAiConfig()),
      models: {
        script: 'gemini-4-hydrogen',
        tts: 'gemini-3.8-flash-lite-tts',
        stt: 'whisper-large-v3-turbo'
      }
    });
  });

  // Public Read-Only Online Website Update Notification (updated exclusively via Admin Telegram Bot /notify & /clearnotify)
  app.get('/api/site-notification', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const activeNotification = loadSiteNotification();
    res.json({
      ok: true,
      notification: activeNotification
    });
  });

  // Live API Key Test Route for Free Mode User Keys (/settings) — never leaks Owner keys
  app.post('/api/recap/test-connection', async (req, res) => {
    const startedAt = Date.now();
    try {
      const {
        provider,
        userGeminiApiKey,
        userGroqApiKey,
        scriptModel = 'gemini-4-hydrogen'
      } = (req.body || {}) as {
        provider?: 'gemini' | 'groq';
        userGeminiApiKey?: string;
        userGroqApiKey?: string;
        scriptModel?: ScriptAiModelId;
      };

      let geminiOk = true;
      let geminiError: string | undefined;
      let geminiMessage: string | undefined;
      let groqOk = true;
      let groqError: string | undefined;

      if (provider === 'gemini' || userGeminiApiKey) {
        const cleanGem = (userGeminiApiKey || '').trim();
        if (!cleanGem || cleanGem.length < 12) {
          geminiOk = false;
          geminiError = 'Google AI Studio API Key ပုံစံ မမှန်ကန်ပါ';
          geminiMessage = geminiError;
        } else {
          let modelsEndpointOk = false;
          let modelsEndpointStatus = 0;
          let modelsEndpointBody = '';
          let generateSucceeded = false;
          let lastGenerateError: unknown = null;

          try {
            // 1) Lightweight quota-free key verification via /v1beta/models (immune to 503 model inference spikes)
            try {
              let modelsResp = await fetch(
                'https://generativelanguage.googleapis.com/v1beta/models?pageSize=3',
                {
                  headers: {
                    'x-goog-api-key': cleanGem,
                    'User-Agent': 'aistudio-build'
                  },
                  signal: AbortSignal.timeout(6500)
                }
              );
              modelsEndpointStatus = modelsResp.status;
              modelsEndpointBody = await modelsResp.text().catch(() => '');
              if (
                !modelsResp.ok &&
                !isGeminiApiKeyExplicitlyInvalid(modelsEndpointBody, modelsEndpointStatus)
              ) {
                modelsResp = await fetch(
                  `https://generativelanguage.googleapis.com/v1beta/models?pageSize=3&key=${encodeURIComponent(cleanGem)}`,
                  {
                    headers: { 'User-Agent': 'aistudio-build' },
                    signal: AbortSignal.timeout(6500)
                  }
                );
                modelsEndpointStatus = modelsResp.status;
                modelsEndpointBody = await modelsResp.text().catch(() => '');
              }
              if (modelsResp.ok) {
                modelsEndpointOk = true;
              }
            } catch (modelsErr: any) {
              modelsEndpointBody = modelsErr?.message ? String(modelsErr.message) : '';
            }

            // 2) Only run generateContent fallback when /v1beta/models wasn't conclusive and key isn't already explicitly invalid
            if (
              !modelsEndpointOk &&
              !isGeminiApiKeyExplicitlyInvalid(modelsEndpointBody, modelsEndpointStatus)
            ) {
              const userAi = new GoogleGenAI({
                apiKey: cleanGem,
                httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
              });
              const candidates = resolveFallbackScriptModels(scriptModel);
              for (let idx = 0; idx < candidates.length; idx++) {
                const candidateModel = candidates[idx];
                try {
                  await userAi.models.generateContent({
                    model: candidateModel,
                    contents: 'Reply with OK.',
                    config: { maxOutputTokens: 8 }
                  });
                  generateSucceeded = true;
                  break;
                } catch (err: any) {
                  lastGenerateError = err;
                  if (isGeminiApiKeyExplicitlyInvalid(err)) {
                    break;
                  }
                  const msg = String(err?.message || err || '');
                  const is503 = isTransientModelOverloadError(err);
                  if (
                    msg.includes('404') ||
                    msg.toLowerCase().includes('not found') ||
                    is503 ||
                    isApiKeyQuotaOrLimitError(err).isQuotaLimit
                  ) {
                    if (is503 && idx + 1 < candidates.length) {
                      await new Promise((r) => setTimeout(r, 350));
                    }
                    continue;
                  }
                  break;
                }
              }
            }

            const classification = classifyGeminiTestConnectionResult({
              modelsEndpointOk,
              modelsEndpointStatus,
              modelsEndpointBody,
              generateSucceeded,
              lastGenerateError,
              latencyMs: Math.max(18, Date.now() - startedAt)
            });
            geminiOk = classification.geminiOk;
            geminiMessage = classification.geminiMessage;
            geminiError = classification.geminiOk ? undefined : classification.geminiMessage;
          } catch (err: any) {
            const classification = classifyGeminiTestConnectionResult({
              modelsEndpointOk,
              modelsEndpointStatus,
              modelsEndpointBody,
              generateSucceeded: false,
              lastGenerateError: err,
              latencyMs: Math.max(18, Date.now() - startedAt)
            });
            geminiOk = classification.geminiOk;
            geminiMessage = classification.geminiMessage;
            geminiError = classification.geminiOk ? undefined : classification.geminiMessage;
          }
        }
      }

      if (provider === 'groq' || userGroqApiKey) {
        const cleanGroq = (userGroqApiKey || '').trim();
        if (!cleanGroq || cleanGroq.length < 12) {
          groqOk = false;
          groqError = 'Groq API Key ပုံစံ မမှန်ကန်ပါ';
        } else {
          try {
            const gResp = await fetch('https://api.groq.com/openai/v1/models', {
              headers: { Authorization: `Bearer ${cleanGroq}` },
              signal: AbortSignal.timeout(7000)
            });
            if (!gResp.ok) {
              groqOk = false;
              groqError = `Groq API error (${gResp.status})`;
            } else {
              groqOk = true;
            }
          } catch (err: any) {
            groqOk = false;
            groqError = err?.message ? String(err.message).slice(0, 120) : 'Groq connection failed';
          }
        }
      }

      const latencyMs = Math.max(18, Date.now() - startedAt);
      res.json({
        ok: true,
        latencyMs,
        geminiOk,
        geminiError,
        geminiMessage,
        groqOk,
        groqError
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Engine connection test failed'
      });
    }
  });

  interface RecapGenerationJobState {
    jobId: string;
    status: 'processing' | 'done' | 'error';
    progress: number;
    stageMessage: string;
    result?: Record<string, any>;
    error?: string;
    errorEn?: string;
    errorCode?: string;
    createdAt: number;
  }

  const recapGenerationJobs = new Map<string, RecapGenerationJobState>();

  function saveRecapJobStatusToDisk(job: RecapGenerationJobState) {
    try {
      const safeId = job.jobId.replace(/[^a-zA-Z0-9_-]/g, '');
      if (!safeId) return;
      fs.writeFileSync(
        path.join(JOBS_TEMP_DIR, `${safeId}_status.json`),
        JSON.stringify(job),
        'utf-8'
      );
    } catch {}
  }

  function loadRecapJobStatusFromDisk(safeId: string): RecapGenerationJobState | null {
    try {
      const fp = path.join(JOBS_TEMP_DIR, `${safeId}_status.json`);
      if (!fs.existsSync(fp)) return null;
      return JSON.parse(fs.readFileSync(fp, 'utf-8')) as RecapGenerationJobState;
    } catch {
      return null;
    }
  }

  function pruneOldRecapJobs() {
    const cutoff = Date.now() - 45 * 60 * 1000;
    for (const [k, v] of recapGenerationJobs.entries()) {
      if (v.createdAt < cutoff) {
        recapGenerationJobs.delete(k);
        try {
          const fp = path.join(JOBS_TEMP_DIR, `${k.replace(/[^a-zA-Z0-9_-]/g, '')}_status.json`);
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
        } catch {}
      }
    }
  }

  async function runRecapAssetGenerationPipeline(
    jobId: string,
    startTime: number,
    rawBody: any,
    onProgress: (pct: number, msg: string) => void,
    callerAccess?: {
      isAdmin: boolean;
      tier: UserPlanTier;
      maxGeminiKeys: number;
      userGeminiKeys: string[];
    }
  ): Promise<{ ok: true; payload: Record<string, any> } | { ok: false; statusCode: number; error: string; errorEn?: string; errorCode?: string }> {
    const {
      isFreeMode: rawIsFreeMode = false,
      userGeminiApiKey,
      userGeminiApiKeys,
      userGroqApiKey,
      durationSec = 15,
      mode = 'recap',
      translateAudio = 'dub',
      scriptStyle = 'narrator',
      narrationTone = 'Dramatic',
      targetLanguage: rawTargetLanguage = 'my',
      voiceGender: rawVoiceGender = 'male',
      customPrompt,
      transcriptText,
      title,
      videoBase64,
      r2ObjectKey,
      r2SrtKey,
      localUploadId,
      pitchShift = false,
      mirrorFlip = false,
      effects,
      scriptModel = 'gemini-4-hydrogen',
      ttsEngine = 'edge-neural',
      sttModel = 'whisper-large-v3-turbo',
      breathPauseMs = 100,
      dynamicTempoFit = true,
      subtitleConfig: rawSubtitleConfig,
      blurEnabled = false,
      blurRegions = [],
      aspectRatio = 'original',
      editConfig: rawEditConfig,
      isSttOnly = false,
      sttMode = 'translate',
      captionsEngine,
      speakerDiarization = false
    } = (rawBody || {}) as {
      isFreeMode?: boolean;
      userGeminiApiKey?: string;
      userGeminiApiKeys?: string[];
      userGroqApiKey?: string;
      durationSec?: number;
      mode?: 'recap' | 'translate';
      translateAudio?: 'dub' | 'captions-only';
      scriptStyle?: ScriptStyleId;
      narrationTone?: RecapNarrationToneId;
      targetLanguage?: TargetLanguageCode;
      voiceGender?: VoiceGender;
      customPrompt?: string;
      transcriptText?: string;
      title?: string;
      videoBase64?: string;
      r2ObjectKey?: string;
      r2SrtKey?: string;
      localUploadId?: string;
      pitchShift?: boolean;
      mirrorFlip?: boolean;
      effects?: Partial<AntiCopyrightEffects>;
      scriptModel?: ScriptAiModelId;
      ttsEngine?: TtsEngineId;
      sttModel?: SttEngineId;
      breathPauseMs?: number;
      dynamicTempoFit?: boolean;
      subtitleConfig?: SubtitleOverlayConfig;
      blurEnabled?: boolean;
      blurRegions?: BlurRegion[];
      aspectRatio?: AspectRatioMode;
      editConfig?: DeepRecapEditConfig;
      isSttOnly?: boolean;
      sttMode?: 'transcribe' | 'translate';
      captionsEngine?: 'gemini' | 'whisper';
      speakerDiarization?: boolean;
    };

    const isFreeMode = Boolean(
      rawIsFreeMode || (callerAccess && !callerAccess.isAdmin && callerAccess.tier === 'free')
    );
    const targetLanguage: TargetLanguageCode = isFreeMode ? 'my' : rawTargetLanguage;
    const voiceGender: VoiceGender =
      isFreeMode && !isVoiceAllowedInMode(rawVoiceGender, true) ? 'male' : rawVoiceGender;
    const subtitleConfig: SubtitleOverlayConfig | undefined =
      isFreeMode && rawSubtitleConfig
        ? {
            ...rawSubtitleConfig,
            fontStyle: resolveAllowedBurmeseFontStyle(rawSubtitleConfig.fontStyle, true),
            subtitleLanguage: 'my'
          }
        : rawSubtitleConfig;
    const editConfig = rawEditConfig;

    const effectiveServerEffects: Partial<AntiCopyrightEffects> = {
      outputHD: isFreeMode ? false : Boolean(effects?.outputHD ?? true),
      zoom: isFreeMode ? false : Boolean(effects?.zoom),
      mirror: Boolean(effects?.mirror ?? mirrorFlip),
      colorShift: Boolean(effects?.colorShift),
      colorShiftPreset: effects?.colorShiftPreset,
      crop: Boolean(effects?.crop),
      grain: Boolean(effects?.grain),
      pitchShift: Boolean(effects?.pitchShift ?? pitchShift)
    };

    const callerIsAdmin = Boolean(callerAccess?.isAdmin);
    const callerMaxGeminiKeys = callerAccess?.maxGeminiKeys || (isFreeMode ? 2 : 5);
    const effectiveUserGeminiKeys =
      callerAccess?.userGeminiKeys && callerAccess.userGeminiKeys.length > 0
        ? callerAccess.userGeminiKeys
        : sanitizeGeminiApiKeyList(
            [
              ...(Array.isArray(userGeminiApiKeys) ? userGeminiApiKeys : []),
              typeof userGeminiApiKey === 'string' ? userGeminiApiKey : ''
            ],
            callerMaxGeminiKeys
          );
    const freeGeminiKey = effectiveUserGeminiKeys[0] || '';
    const freeGroqKey =
      typeof userGroqApiKey === 'string' && userGroqApiKey.trim().length >= 12
        ? userGroqApiKey.trim()
        : '';

    let inputVideoPath: string | null = null;
    let extractedAudioBase64: string | null = null;
    let extractedAudioBuffer: Buffer | null = null;
    let probedDuration = Number(durationSec) || 15;
    const r2Config = loadR2Config();
    const effectiveServerR2Config = isFreeMode ? null : r2Config;
    const effectiveServerEditConfig: DeepRecapEditConfig | undefined =
      isFreeMode && editConfig
        ? {
            ...editConfig,
            watermarkText: { ...editConfig.watermarkText, enabled: false, text: '' },
            brandLogo: { ...editConfig.brandLogo, enabled: false, dataUrl: undefined },
            timedBlurs: [],
            timedTexts: []
          }
        : editConfig;

    let effectiveTranscriptText = transcriptText || '';

    onProgress(38, 'Preparing video & extracting audio...');

    if (!effectiveTranscriptText && r2SrtKey && effectiveServerR2Config) {
      const candidateSrtPath = path.join(JOBS_TEMP_DIR, `${jobId}_subtitles.srt`);
      try {
        const downloadedSrt = await downloadR2ObjectToFile(effectiveServerR2Config, r2SrtKey, candidateSrtPath);
        if (downloadedSrt && fs.existsSync(candidateSrtPath)) {
          effectiveTranscriptText = stripSrtTimestampsToText(
            fs.readFileSync(candidateSrtPath, 'utf-8')
          );
          try {
            fs.unlinkSync(candidateSrtPath);
          } catch {}
        }
      } catch (srtDlErr) {
        console.warn('[R2 Direct] Failed to download SRT from R2:', srtDlErr);
      }
    }

    const candidateInputPath = path.join(JOBS_TEMP_DIR, `${jobId}_input.mp4`);
    if (r2ObjectKey && effectiveServerR2Config) {
      try {
        const downloaded = await downloadR2ObjectToFile(effectiveServerR2Config, r2ObjectKey, candidateInputPath);
        if (downloaded) {
          inputVideoPath = candidateInputPath;
        }
      } catch (r2DlErr) {
        console.warn('[R2 Direct] Failed to download object from R2:', r2DlErr);
      }
    } else if (localUploadId) {
      const safeLocId = localUploadId.replace(/[^a-zA-Z0-9_-]/g, '');
      const localSrcPath = path.join(JOBS_TEMP_DIR, `${safeLocId}_upload.mp4`);
      if (fs.existsSync(localSrcPath)) {
        try {
          const statSize = fs.statSync(localSrcPath).size;
          if (statSize > 150 * 1024 * 1024) {
            fs.renameSync(localSrcPath, candidateInputPath);
          } else {
            fs.copyFileSync(localSrcPath, candidateInputPath);
          }
          inputVideoPath = candidateInputPath;
        } catch {
          try {
            fs.copyFileSync(localSrcPath, candidateInputPath);
            inputVideoPath = candidateInputPath;
          } catch {}
        }
      }
    } else if (videoBase64 && videoBase64.length > 100) {
      try {
        const cleanB64 = videoBase64.replace(/^data:[^;]+;base64,/, '');
        fs.writeFileSync(candidateInputPath, Buffer.from(cleanB64, 'base64'));
        inputVideoPath = candidateInputPath;
      } catch (writeErr) {
        console.warn('[Upload] Could not write uploaded video buffer:', writeErr);
        inputVideoPath = null;
      }
    }

    if (inputVideoPath && fs.existsSync(inputVideoPath)) {
      try {
        const probedMeta = await probeVideoDimensions(inputVideoPath);
        probedDuration = resolveEffectiveVideoDurationSec(probedMeta.durationSec, durationSec);

        const extractedMp3Path = path.join(JOBS_TEMP_DIR, `${jobId}_extracted.mp3`);
        const maxExtractSec = isFreeMode
          ? FREE_MAX_DURATION_SEC
          : Math.max(300, Math.min(3600, Math.ceil(probedDuration || 600)));
        const audioBitrate = maxExtractSec > 240 ? '32k' : '48k';
        try {
          await execFileAsync('ffmpeg', [
            '-y',
            '-i',
            inputVideoPath,
            '-t',
            String(maxExtractSec),
            '-vn',
            '-ar',
            '16000',
            '-ac',
            '1',
            '-b:a',
            audioBitrate,
            extractedMp3Path
          ]);
          if (fs.existsSync(extractedMp3Path) && fs.statSync(extractedMp3Path).size > 200) {
            extractedAudioBuffer = fs.readFileSync(extractedMp3Path);
            extractedAudioBase64 = extractedAudioBuffer.toString('base64');
          }
          fs.unlinkSync(extractedMp3Path);
        } catch {}
      } catch (probeErr) {
        console.warn('[Upload] Could not probe uploaded video:', probeErr);
      }
    }

    if (isFreeMode && probedDuration > FREE_MAX_DURATION_SEC + 2) {
      return {
        ok: false,
        statusCode: 400,
        error: `Free Mode တွင် ဗီဒီယို ၁ ပုဒ်လျှင် အများဆုံး 2:30 မိနစ် (${FREE_MAX_DURATION_SEC}s) အထိသာ ရပါသည်။`,
        errorEn: `Free Mode limit is max 2:30 minutes (${FREE_MAX_DURATION_SEC}s) per video.`
      };
    }

    const isTranslateMode = mode === 'translate' || Boolean(isSttOnly);
    const isCaptionsOnlyMode = isTranslateMode && (translateAudio === 'captions-only' || Boolean(isSttOnly));
    const effectiveCaptionsEngine: 'gemini' | 'whisper' =
      captionsEngine === 'whisper' ? 'whisper' : 'gemini';
    const isWhisperLockedCaptions =
      isCaptionsOnlyMode && !isSttOnly && effectiveCaptionsEngine === 'whisper';
    const isGeminiDirectCaptions =
      isCaptionsOnlyMode && !isSttOnly && effectiveCaptionsEngine === 'gemini';
    const safeDuration = Math.max(6, Math.min(isFreeMode ? FREE_MAX_DURATION_SEC : 10800, probedDuration));
    const styleDef = SCRIPT_STYLE_PROMPTS[scriptStyle] || SCRIPT_STYLE_PROMPTS.narrator;
    const toneDef = resolveRecapNarrationToneDef(narrationTone);
    const originalStyleDirective =
      ORIGINAL_FLOW_SCRIPT_STYLE_GUIDELINES[scriptStyle] ||
      ORIGINAL_FLOW_SCRIPT_STYLE_GUIDELINES.natural;
    const systemInstruction =
      customPrompt?.trim() ||
      (isTranslateMode
        ? buildCinematicTranslateSystemPrompt({
            targetLanguage,
            translateAudio: isCaptionsOnlyMode ? 'captions-only' : 'dub',
            sttMode: isSttOnly ? sttMode : 'translate',
            speakerDiarization: Boolean(speakerDiarization)
          })
        : buildEnhancedRecapSystemPrompt({
            scriptStyle,
            narrationTone: toneDef.id,
            targetLanguage
          }));

    const fallbackAssets = buildSyncedRecapCues(
      safeDuration,
      scriptStyle,
      targetLanguage,
      title
    );

    let finalTitle = fallbackAssets.title;
    let finalMasterBlueprint = '';
    let finalScriptText = fallbackAssets.scriptText;
    let finalCues = fallbackAssets.cues;
    let finalHighlights = fallbackAssets.highlightClips;
    let usedLiveGemini = false;
    let geminiFailureReason = '';

    const hasRealUserUpload = Boolean(
      r2ObjectKey || localUploadId || (videoBase64 && videoBase64.length > 100)
    );
    const isExplicitSaveTikDemoTitle = String(title || '').includes('7673413291896605967');
    const isWeddingDramaClip =
      !isTranslateMode &&
      targetLanguage === 'my' &&
      Math.abs(safeDuration - 70.7) <= 2.5 &&
      (!hasRealUserUpload || isExplicitSaveTikDemoTitle);

    if (isWeddingDramaClip) {
      const rawSceneCues = SAVETIK_WEDDING_DRAMA_CUES[scriptStyle] || SAVETIK_WEDDING_DRAMA_CUES.narrator;
      finalCues = rawSceneCues.map((c, idx) => ({ ...c, id: `cue-${idx + 1}` }));
      finalScriptText = finalCues.map((c) => c.text).join(' ');
    }

    // 1b. Speech-to-Text pre-pass (strict 35s overall ceiling so 48% NEVER stalls indefinitely)
    // Skip Whisper STT when user explicitly selected Gemini Direct in Captions-Only mode so
    // Whisper hallucinations never contaminate Gemini's direct audio + visual subtitle reading.
    onProgress(48, isGeminiDirectCaptions ? 'Preparing direct audio & frames...' : 'Listening to original audio...');
    let groqTranscript = '';
    let sttProviderUsed: 'cloudflare-workers-ai' | 'groq' | 'none' = 'none';
    if (!isGeminiDirectCaptions && !isWeddingDramaClip && !effectiveTranscriptText && extractedAudioBuffer) {
      const sttOrder = resolveSttStrategyForMode(
        Boolean(isFreeMode),
        Boolean(freeGroqKey),
        Boolean(loadCloudflareWorkersAiConfig())
      );
      const sttOpts = isTranslateMode
        ? { maxSegments: 1000, vadFilter: true, preciseMs: true }
        : { maxSegments: 120, vadFilter: true, preciseMs: false };
      const runSttChain = async () => {
        for (const step of sttOrder) {
          if (groqTranscript) break;
          if (step === 'user_groq' && freeGroqKey) {
            try {
              const t = await transcribeWithDirectGroqKey(extractedAudioBuffer!, freeGroqKey, sttModel, sttOpts);
              if (t) {
                groqTranscript = t;
                sttProviderUsed = 'groq';
              }
            } catch {}
          } else if (step === 'workers_ai' && !isFreeMode) {
            const cfText = await transcribeAudioWithWorkersAi(extractedAudioBuffer!, sttModel, sttOpts);
            if (cfText) {
              groqTranscript = cfText;
              sttProviderUsed = 'cloudflare-workers-ai';
            } else {
              onProgress(52, 'Checking speech timing & continuing to script...');
            }
          } else if (step === 'groq_pool') {
            onProgress(53, 'Transcribing dialogue...');
            const sttRes = await transcribeAudioWithGroqPool(extractedAudioBuffer!, sttModel, sttOpts);
            if (sttRes?.text) {
              groqTranscript = sttRes.text;
              sttProviderUsed = 'groq';
            }
          }
        }
      };
      let sttCapTimer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        runSttChain(),
        new Promise<void>((resolve) => {
          sttCapTimer = setTimeout(() => {
            console.warn('[STT] Reached 35s cap at 48%; proceeding directly to Gemini audio script generation');
            resolve();
          }, 35000);
        })
      ]).finally(() => {
        if (sttCapTimer) clearTimeout(sttCapTimer);
      });
    }

    // 2. Generate Script & Continuous Scene-Matched Subtitle Cues
    onProgress(58, 'Writing script & subtitles...');
    const poolState = loadApiKeyPoolState();
    const hasHealthyPoolGeminiKey = poolState.keys.some(
      (k) => k.provider === 'gemini' && k.enabled && k.apiKey.trim().length > 0
    );
    // Free Mode strictly uses ONLY the user's own Gemini API key (`freeGeminiKey`) and NEVER touches the Admin's Owner API Key Pool!
    const hasAnyGeminiKey = isFreeMode
      ? Boolean(freeGeminiKey)
      : Boolean(hasHealthyPoolGeminiKey);

    if (!isWeddingDramaClip) {
      try {
        const langLabel =
          targetLanguage === 'my'
            ? 'Burmese (မြန်မာဘာသာ စကားပြောဟန်)'
            : targetLanguage === 'th'
              ? 'Thai'
              : targetLanguage === 'ja'
                ? 'Japanese'
                : targetLanguage === 'ko'
                  ? 'Korean'
                  : targetLanguage === 'zh'
                    ? 'Chinese'
                    : 'English';

        const effectiveContext = effectiveTranscriptText || groqTranscript;
        const isLongTimeline = safeDuration > 110;
        const isDocumentaryOrDrama = scriptStyle === 'none' || scriptStyle === 'drama';
        const targetSecPerCue = isDocumentaryOrDrama
          ? safeDuration > 240
            ? 3.4
            : 3.2
          : safeDuration > 240
            ? 3.0
            : 2.8;
        const cueCount = Math.max(6, Math.min(120, Math.round(safeDuration / targetSecPerCue)));
        const phraseLengthRule =
          'Each cue.text MUST be one complete, natural spoken phrase of 5 to 9 words (26 to 48 Burmese characters, ~2.0s–2.8s when spoken cleanly in one breath). Never cut sentences awkwardly in half or write giant multi-sentence paragraphs.';
        const q1Sec = Math.round(safeDuration * 0.25);
        const q2Sec = Math.round(safeDuration * 0.55);
        const q3Sec = Math.round(safeDuration * 0.82);
        const timelineAnchorNote = isLongTimeline && !isTranslateMode
          ? `\n- MULTI-MINUTE SYNC ANCHORS: Distribute cues smoothly across ALL acts—Opening (0s–${q1Sec}s), Rising Conflict (${q1Sec}s–${q2Sec}s), Turning Point & Climax (${q2Sec}s–${q3Sec}s), and Finale (${q3Sec}s–${Math.round(safeDuration)}s)—locked directly to the timestamped transcript/audio at those exact seconds!`
          : '';
        const timeWindows = computeAudioScriptWindows(safeDuration, isCaptionsOnlyMode ? 30 : 75);

        const extractVisualKeyframesForSegment = async (
          srcVideoPath: string | null,
          segStartSec: number,
          segDurSec: number,
          segTag: string,
          prioritizeEndingTail = true
        ): Promise<Array<{ relSec: number; relMs: number; timeBadge: string; base64: string }>> => {
          if (!srcVideoPath || !fs.existsSync(srcVideoPath)) return [];
          if (isTranslateMode && (!isCaptionsOnlyMode || Boolean(isSttOnly))) return [];
          const useLightCaptionsFrames = isCaptionsOnlyMode && !isSttOnly;
          const plan = computeVisualKeyframePlan(
            segDurSec,
            useLightCaptionsFrames ? 12 : prioritizeEndingTail ? 22 : 16,
            useLightCaptionsFrames ? false : prioritizeEndingTail
          );

          const runKeyframePass = async (
            passName: string,
            relStartSec: number,
            passDurSec: number,
            intervalSec: number,
            minCutGapSec: number,
            sceneThreshold: number,
            maxPassFrames: number
          ): Promise<Array<{ relSec: number; relMs: number; timeBadge: string; base64: string }>> => {
            const patternPrefix = `${jobId}_vkf_${segTag}_${passName}_`;
            const outPattern = path.join(JOBS_TEMP_DIR, `${patternPrefix}%02d.jpg`);
            const cleanPassLeftovers = () => {
              try {
                const leftovers = fs
                  .readdirSync(JOBS_TEMP_DIR)
                  .filter((f) => f.startsWith(patternPrefix));
                for (const lf of leftovers) {
                  try {
                    fs.unlinkSync(path.join(JOBS_TEMP_DIR, lf));
                  } catch {}
                }
              } catch {}
            };

            const absStart = Math.max(0, segStartSec + relStartSec);
            const durArg = String(Math.max(2, Number((passDurSec + 0.35).toFixed(2))));
            const selectExpr = `select='isnan(prev_selected_t)+gte(t-prev_selected_t,${intervalSec})+gt(scene,${sceneThreshold})*gte(t-prev_selected_t,${minCutGapSec})',scale=640:-2,showinfo`;

            let stderrOut = '';
            try {
              const res = await execFileAsync('ffmpeg', [
                '-y',
                '-ss',
                String(absStart),
                '-t',
                durArg,
                '-i',
                srcVideoPath,
                '-vf',
                selectExpr,
                '-vsync',
                'vfr',
                '-frames:v',
                String(maxPassFrames),
                '-q:v',
                '4',
                outPattern
              ]);
              stderrOut = res.stderr || '';
            } catch {
              cleanPassLeftovers();
            }

            let files = fs
              .readdirSync(JOBS_TEMP_DIR)
              .filter((f) => f.startsWith(patternPrefix) && f.endsWith('.jpg'))
              .sort();

            if (files.length === 0) {
              try {
                const fallbackInterval = Math.max(1.4, intervalSec);
                const res = await execFileAsync('ffmpeg', [
                  '-y',
                  '-ss',
                  String(absStart),
                  '-t',
                  durArg,
                  '-i',
                  srcVideoPath,
                  '-vf',
                  `fps=1/${fallbackInterval},scale=640:-2,showinfo`,
                  '-frames:v',
                  String(maxPassFrames),
                  '-q:v',
                  '4',
                  outPattern
                ]);
                stderrOut = res.stderr || '';
                files = fs
                  .readdirSync(JOBS_TEMP_DIR)
                  .filter((f) => f.startsWith(patternPrefix) && f.endsWith('.jpg'))
                  .sort();
              } catch {
                cleanPassLeftovers();
                return [];
              }
            }

            const ptsTimes = parseFfmpegShowinfoPtsTimes(stderrOut, relStartSec);
            const passFrames: Array<{ relSec: number; relMs: number; timeBadge: string; base64: string }> = [];
            for (let idx = 0; idx < files.length; idx++) {
              const fp = path.join(JOBS_TEMP_DIR, files[idx]);
              try {
                const buf = fs.readFileSync(fp);
                if (buf.length > 200) {
                  const rawRelSec =
                    idx < ptsTimes.length
                      ? ptsTimes[idx]
                      : Math.min(Math.max(0, segDurSec - 0.5), relStartSec + idx * intervalSec);
                  const clampedRelSec = Math.max(0, Math.min(Math.max(0.1, segDurSec - 0.1), rawRelSec));
                  const relMs = Math.round(clampedRelSec * 1000);
                  const displaySec = Math.floor(clampedRelSec + 0.25);
                  const mm = String(Math.floor(displaySec / 60)).padStart(2, '0');
                  const ss = String(displaySec % 60).padStart(2, '0');
                  passFrames.push({
                    relSec: Math.round(clampedRelSec),
                    relMs,
                    timeBadge: `${mm}:${ss}`,
                    base64: buf.toString('base64')
                  });
                }
              } catch {}
              try {
                fs.unlinkSync(fp);
              } catch {}
            }
            return passFrames;
          };

          const mainFrames = await runKeyframePass(
            'm',
            0,
            plan.mainDurationSec,
            plan.mainIntervalSec,
            plan.mainMinCutGapSec,
            plan.mainSceneThreshold,
            plan.mainMaxFrames
          );

          if (!plan.useTwoPassTail || plan.tailDurationSec <= 0 || plan.tailMaxFrames <= 0) {
            return mainFrames;
          }

          const tailFrames = await runKeyframePass(
            't',
            plan.tailStartSec,
            plan.tailDurationSec,
            plan.tailIntervalSec,
            plan.tailMinCutGapSec,
            plan.tailSceneThreshold,
            plan.tailMaxFrames
          );

          const combined = [...mainFrames];
          const lastMainMs = combined.length > 0 ? combined[combined.length - 1].relMs : -1000;
          for (const tf of tailFrames) {
            if (tf.relMs > lastMainMs + 350) {
              combined.push(tf);
            }
          }
          return combined;
        };

        const buildPromptForWindow = (
          winDurSec: number,
          winContext: string,
          winIndex: number,
          totalWins: number,
          winStartSec: number,
          winEndSec: number,
          prevSummaryHint: string,
          hasVisualKeyframes = false
        ) => {
          const winCueCount = Math.max(4, Math.min(60, Math.round(winDurSec / targetSecPerCue)));
          const winSceneGuide = !isTranslateMode
            ? buildChronologicalSceneLockGuide(winContext, winDurSec)
            : '';
          const partBadge =
            totalWins > 1
              ? `\nVideo Segment: Part ${winIndex + 1} of ${totalWins} (Global video time ${Math.floor(winStartSec / 60)}:${String(Math.round(winStartSec % 60)).padStart(2, '0')} to ${Math.floor(winEndSec / 60)}:${String(Math.round(winEndSec % 60)).padStart(2, '0')}; output cue timestamps MUST be relative to this segment from 0ms to ${Math.round(winDurSec * 1000)}ms).${
                  winIndex > 0
                    ? `\nCONTINUATION & FACTUAL CONSISTENCY RULE: This is Part ${winIndex + 1} starting at ${Math.floor(winStartSec / 60)}:${String(Math.round(winStartSec % 60)).padStart(2, '0')}. Keep exact character identities, room numbers, locations, and plot facts consistent with earlier segments and do NOT restart the opening hook!${prevSummaryHint ? ` Previous story context: "${prevSummaryHint}" — continue seamlessly without repeating.` : ''}`
                    : '\nSEGMENT 1 RULE: Narrate ONLY the events in this first segment. Do NOT guess or invent how the movie ends later!'
                }`
              : '';
          const visualKeyframeNotice = hasVisualKeyframes
            ? `\n- MULTIMODAL VISUAL SCENE KEYFRAMES & BURNED-IN SUBTITLES ATTACHED: Timestamped scene frames [Visual Scene Frame at MM:SS (XXXXms)] and audio cover ONLY this exact segment. CAREFULLY READ any burned-in on-screen subtitles (Chinese/Korean/Japanese/Thai/English text at the bottom of the frames) together with the spoken audio & transcript so exact numbers, room numbers, names, and dialogue meanings are 100% accurate—never guess wrong numbers, never jump ahead, and never invent unrelated filler!`
            : '';

          if (isTranslateMode) {
            const captionsVisualHint =
              isCaptionsOnlyMode && hasVisualKeyframes
                ? `\n- BURNED-IN ON-SCREEN SUBTITLE CROSS-CHECK: Visual scene frames are attached so you can cross-read any burned-in original subtitles on screen alongside the spoken audio and Whisper transcript — if any spoken line was soft or masked by background music, capture and translate it too so ZERO lines are missed!`
                : '';
            const myanmarAiyaHint =
              targetLanguage === 'my' && !(isSttOnly && sttMode === 'transcribe')
                ? `\n- STRICT "哎呀" (Āiyā) RULE: ONLY when the speaker literally says "哎呀" (Āiyā), translate that exact word as "အိုက်ယား". NEVER use "အိုက်ယား" for any other exclamation ("啊", "啊呀", "哎哟", "哇", "哦", "天啊", "糟糕", "喂", "嘿") or unrelated dialogue!`
                : '';
            return `Segment Duration: ${winDurSec} seconds (${Math.round(winDurSec * 1000)} ms).${partBadge}
STT Engine: ${sttModel}.
Task: ${
              isSttOnly && sttMode === 'transcribe'
                ? 'Verbatim Speech-to-Text (STT) Subtitles in Original Spoken Language (DO NOT translate, DO NOT summarize).'
                : `Cinematic Movie Dialogue Translation (${isCaptionsOnlyMode ? 'Captions Only — Subtitles Match Original Audio' : 'Dialogue Dubbing'})`
            }.
Target Language: ${isSttOnly && sttMode === 'transcribe' ? 'Original Spoken Language of Audio' : langLabel}.
Video Title / Filename: ${title || 'Movie Clip'}.
${winContext ? `Timestamped Source Speech Transcript for this segment (0ms to ${Math.round(winDurSec * 1000)}ms):\n${winContext}` : 'Listen carefully to the attached audio segment and transcribe/translate every spoken dialogue line at its exact timestamp.'}

CRITICAL DIALOGUE & TIMING RULES:
- ONLY output actual spoken dialogue / speech cues heard in THIS segment (NEVER summarize or narrate like a third-person movie recap!).${
              isCaptionsOnlyMode
                ? `\n- ONE SPEAKER = ONE SEPARATE CUE (NEVER MERGE TWO PEOPLE!): Whenever Speaker A finishes and Speaker B replies (or a character speaks a second separate sentence), you MUST create a BRAND NEW separate cue object with its own exact start_ms and end_ms! NEVER join two people's dialogue or a question + answer into one cue (NEVER output "- Line A - Line B" or "Line A? Line B" together).\n- ZERO-SKIP 100% COVERAGE: Translate EVERY SINGLE spoken sentence and short 1–3 word reaction (such as "等等", "什么?", "好", "快走") into its own individual cue. NEVER drop, skip, or merge lines!`
                : ''
            }${captionsVisualHint}${myanmarAiyaHint}
- Lock every cue start_ms and end_ms directly to the exact milliseconds within this segment (0ms to ${Math.floor(winDurSec * 1000)}ms) when that ONE speaker talks. Leave truly silent/music-only pauses uncaptioned.
- All timestamps (start_ms, end_ms) MUST be in MILLISECONDS and strictly increasing.
- ${isCaptionsOnlyMode ? 'Keep each subtitle cue to ONE single speaker\'s short utterance (1 clean line, 1 to 10 words, max ~46 characters, ~0.5s–2.5s).' : phraseLengthRule}`;
          }

          const isHybridDialogueStyle = scriptStyle === 'hybrid';
          if (isHybridDialogueStyle) {
            return `Segment Duration: ${winDurSec} seconds (${Math.round(winDurSec * 1000)} ms).${partBadge}
STT Engine: ${sttModel}.
Mode: Hybrid Movie Recap + Direct Quoted Character Dialogue (${styleDef.labelEn}).
Script Style Directive: ${originalStyleDirective}
${toneDef.prompt}
Target Language: ${langLabel}.
Video Title / Filename: ${title || 'Dramatic Movie Clip'}.
${winContext ? `Timestamped Source Transcript / Scene Timeline for THIS segment (LOCK every cue's start_ms & end_ms directly to these exact [MM:SS - MM:SS] timestamps and visual keyframes from 0ms to ${Math.round(winDurSec * 1000)}ms — cross-verify with the attached audio, visual frames, and any burned-in on-screen subtitles so character roles, ages, numbers, and dialogue meaning stay 100% accurate):\n${winContext}${winSceneGuide}` : 'Examine the attached timestamped visual keyframes (including any burned-in on-screen subtitles) and audio segment carefully, covering 0ms to ' + Math.round(winDurSec * 1000) + 'ms.'}

CRITICAL HYBRID RECAP + DIRECT DIALOGUE & MASTER BLUEPRINT RULES:
- MASTER STORY BLUEPRINT (masterBlueprint): Include a concise chronological Master Story Blueprint (premise, characters, key turning points, resolution) in ${langLabel} strictly faithful to observed events.
- MAIN SPOKEN SCRIPT (scriptText): Write the cohesive spoken recap script matching the blueprint, then output synced millisecond cues matching it.
- STRICT FACTUAL, NUMBER & ON-SCREEN SUBTITLE ACCURACY: Translate and narrate ONLY the real dialogue, burned-in on-screen subtitles, visual scenes, exact ages/numbers/room numbers, and character actions present in THIS segment. NEVER substitute wrong numbers and NEVER invent generic filler!${visualKeyframeNotice}${timelineAnchorNote}
- SCENE SPLIT RULE (NON-DIALOGUE vs ACTIVE SPEECH):
  1) Before or between character speaking scenes (setup, actions, reveals, twists): Narrate in crisp third-person Burmese Movie Recap style ("ကောင်မလေးတစ်ယောက်ဟာ", "သူဟာ", "ဒါပေမဲ့...", "...ခဲ့ပါတယ်").
  2) Whenever a character is clearly speaking on screen (phone call, lip-sync, direct reaction): Switch seamlessly to DIRECT FIRST/SECOND-PERSON CHARACTER DIALOGUE wrapped in double quotes ("...") translating the exact real meaning with natural colloquial Burmese particles matching their age, gender, and emotion ("မောင်ရေ...", "...လေး", "...ရဲ့လားဟင်", "ဟာ...", "...လိုက်တာ", "...ပဲ").
- STRICT 1:1 SCENE-TIMESTAMP LOCK: Lock every narration cue and every quoted dialogue line precisely to the exact milliseconds when that scene or spoken line happens (0ms to ${Math.floor(winDurSec * 1000 - 100)}ms)!
- ZERO REPETITION: Never narrate what a character is about to say right before quoting the same line.
- Generate approximately ${winCueCount} non-overlapping cues in ${langLabel} spanning this entire ${winDurSec}s segment from ~80ms up to ${Math.floor(winDurSec * 1000 - 100)}ms!
- All timestamps (start_ms, end_ms) MUST be in MILLISECONDS (0 to ${Math.round(winDurSec * 1000)}) and strictly increasing.
- ${phraseLengthRule}`;
          }

          return `Segment Duration: ${winDurSec} seconds (${Math.round(winDurSec * 1000)} ms).${partBadge}
STT Engine: ${sttModel}.
Mode: Movie Recap (${styleDef.labelEn}) — STRICT THIRD-PERSON MOVIE STORYTELLER (NOT DIALOGUE TRANSLATION).
Script Style Directive: ${originalStyleDirective}
${toneDef.prompt}
Target Language: ${langLabel}.
Video Title / Filename: ${title || 'Dramatic Movie Clip'}.
${winContext ? `Timestamped Source Transcript / Scene Timeline for THIS segment (LOCK every cue's start_ms & end_ms directly to these exact [MM:SS - MM:SS] timestamps and visual keyframes from 0ms to ${Math.round(winDurSec * 1000)}ms — cross-verify with the attached audio, visual frames, and any burned-in on-screen subtitles so exact numbers, room numbers, character roles, and dialogue meaning stay 100% accurate throughout the video, converting dialogue + visual action into accurate 3rd-person narration!):\n${winContext}${winSceneGuide}` : 'Examine the attached timestamped visual keyframes (including any burned-in on-screen subtitles) and audio segment carefully, and narrate ONLY what actually happens and is spoken in this segment in third-person movie recap style from 0ms to ' + Math.round(winDurSec * 1000) + 'ms.'}

CRITICAL MOVIE RECAP NARRATION, MASTER BLUEPRINT & TIMESTAMP SYNC RULES:
- MASTER STORY BLUEPRINT (masterBlueprint): First summarize the chronological Master Story Blueprint (premise, characters, key turning points, climax, and outcome) in ${langLabel} strictly from observed frames and audio.
- MAIN SPOKEN SCRIPT (scriptText): Write a cohesive Main Spoken Script built directly from the Master Story Blueprint in the selected Script Style and Narration Tone, then split it cleanly into synced millisecond cues.
- STRICT FACTUAL, NUMBER & ON-SCREEN SUBTITLE ACCURACY: Translate and narrate ONLY the real dialogue, burned-in on-screen subtitles, visual scenes, plot events, exact numbers/room numbers, and character actions present in THIS segment. NEVER substitute wrong numbers (e.g., if the frame or audio says 214, write ၂၁၄) and NEVER invent generic filler storylines!${visualKeyframeNotice}${timelineAnchorNote}
- CHARACTER & FACT CONSISTENCY ACROSS ENTIRE TIMELINE: Maintain the exact same character identities, relationships, room numbers, and locations established in the video without contradicting earlier scenes.
- STRICT THIRD-PERSON RECAP NARRATION ONLY: You are a movie recap narrator telling the story to viewers in third person ("သူက", "သူမက", "ကောင်လေးက", "ကောင်မလေးက", "သူတို့က"). NEVER write first-person or second-person character dialogue ("ငါ", "မင်း", "နင်") as if dubbing the actors! Always convert character dialogue into accurate reported third-person Burmese recap narration.
- STRICT 1:1 SCENE-TIMESTAMP LOCK: A cue at start_ms: T MUST ONLY narrate the visual/audio scene happening at timestamp T in this segment (0ms to ${Math.floor(winDurSec * 1000 - 100)}ms)!
- ZERO REPETITION: Never write two consecutive cues with the same meaning.
- Generate approximately ${winCueCount} non-overlapping spoken recap cues in ${langLabel} spanning this entire ${winDurSec}s segment from ~80ms up to ${Math.floor(winDurSec * 1000 - 100)}ms!
- All timestamps (start_ms, end_ms) MUST be in MILLISECONDS (0 to ${Math.round(winDurSec * 1000)}) and strictly increasing.
- ${phraseLengthRule}`;
        };

        const runScriptRequestWithParts = async (
          ai: GoogleGenAI,
          partsPayload: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>,
          opts: { allowModelFallbackOnQuota?: boolean; overrideModels?: ScriptAiModelId[] } = {}
        ) => {
          const candidateModels =
            opts.overrideModels && opts.overrideModels.length > 0
              ? opts.overrideModels
              : resolveFallbackScriptModels(scriptModel || 'gemini-4-hydrogen');
          const hasTranscriptContext = Boolean(effectiveContext && effectiveContext.trim().length >= 30);
          let lastScriptErr: unknown = null;
          const quotaExhaustedModels = new Set<ScriptAiModelId>();

          const waves: Array<{
            waveIdx: number;
            models: ScriptAiModelId[];
            payload: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
            primaryRetries: number;
          }> = [
            {
              waveIdx: 0,
              models: candidateModels,
              payload: partsPayload,
              primaryRetries: 2
            },
            {
              waveIdx: 1,
              models:
                opts.overrideModels && opts.overrideModels.length > 0
                  ? opts.overrideModels
                  : resolveFallbackScriptModels('gemini-4-hydrogen'),
              payload: compactMultimodalPartsForOverloadRetry(partsPayload, {
                maxFrames: 8,
                dropLargeAudioWhenTranscriptPresent: true,
                hasTranscript: hasTranscriptContext
              }),
              primaryRetries: 1
            },
            {
              waveIdx: 2,
              models:
                opts.overrideModels && opts.overrideModels.length > 0
                  ? opts.overrideModels
                  : ['gemini-4-hydrogen', 'gemini-3.8-flash'],
              payload: compactMultimodalPartsForOverloadRetry(partsPayload, {
                maxFrames: 4,
                dropLargeAudioWhenTranscriptPresent: true,
                hasTranscript: hasTranscriptContext
              }),
              primaryRetries: 1
            }
          ];

          for (const wave of waves) {
            const activeWaveModels = wave.models.filter((m) => !quotaExhaustedModels.has(m));
            if (activeWaveModels.length === 0) {
              continue;
            }

            if (wave.waveIdx > 0) {
              const backoffMs = computeGeminiBackoffDelayMs(wave.waveIdx);
              onProgress(60, 'Server busy — retrying...');
              await new Promise((r) => setTimeout(r, backoffMs));
            }

            let waveShouldAdvance = false;

            for (let modelIdx = 0; modelIdx < activeWaveModels.length; modelIdx++) {
              const targetModel = activeWaveModels[modelIdx];
              const maxAttemptsForModel = modelIdx === 0 ? wave.primaryRetries : 1;
              const supportsThinkingLevel =
                targetModel === 'gemini-4-hydrogen' ||
                targetModel === 'gemini-4-argon' ||
                targetModel === 'gemini-3.1-flash-lite';

              for (let attemptIdx = 0; attemptIdx < maxAttemptsForModel; attemptIdx++) {
                let reqTimer: ReturnType<typeof setTimeout> | null = null;
                try {
                  if (wave.waveIdx === 0 && (modelIdx > 0 || attemptIdx > 0)) {
                    onProgress(
                      60,
                      modelIdx > 0 ? 'Processing script...' : 'Retrying script generation...'
                    );
                  }

                  return await Promise.race([
                    ai.models.generateContent({
                      model: targetModel,
                      contents: { parts: wave.payload },
                      config: {
                        systemInstruction,
                        ...(supportsThinkingLevel
                          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                          : {}),
                        responseMimeType: 'application/json',
                        responseSchema: {
                          type: Type.OBJECT,
                          properties: {
                            title: { type: Type.STRING },
                            masterBlueprint: { type: Type.STRING },
                            scriptText: { type: Type.STRING },
                            cues: {
                              type: Type.ARRAY,
                              items: {
                                type: Type.OBJECT,
                                properties: {
                                  start_ms: { type: Type.INTEGER },
                                  end_ms: { type: Type.INTEGER },
                                  text: { type: Type.STRING }
                                },
                                required: ['start_ms', 'end_ms', 'text']
                              }
                            },
                            highlight_clips: {
                              type: Type.ARRAY,
                              items: {
                                type: Type.OBJECT,
                                properties: {
                                  start_ms: { type: Type.INTEGER },
                                  end_ms: { type: Type.INTEGER },
                                  label: { type: Type.STRING }
                                },
                                required: ['start_ms', 'end_ms']
                              }
                            }
                          },
                          required: ['title', 'scriptText', 'cues']
                        }
                      }
                    }),
                    new Promise<never>((_, reject) => {
                      reqTimer = setTimeout(
                        () => reject(new Error(`Gemini script request (${targetModel}) timed out after 55s`)),
                        55000
                      );
                    })
                  ]);
                } catch (err) {
                  lastScriptErr = err;
                  const keyErrInfo = isApiKeyQuotaOrLimitError(err);
                  if (keyErrInfo.shouldRotate) {
                    const hasMoreModels =
                      modelIdx + 1 < activeWaveModels.length ||
                      waves.some(
                        (w) =>
                          w.waveIdx > wave.waveIdx &&
                          w.models.some((m) => m !== targetModel && !quotaExhaustedModels.has(m))
                      );
                    if (
                      opts.allowModelFallbackOnQuota &&
                      shouldAllowSameKeyModelFallbackOnQuota(err, hasMoreModels)
                    ) {
                      quotaExhaustedModels.add(targetModel);
                      console.warn(
                        `[Gemini Script] Model ${targetModel} hit 429 quota (${keyErrInfo.reason}); trying backup model on same key...`
                      );
                      onProgress(60, 'Processing script...');
                      break;
                    }
                    throw err;
                  }
                  const errText = err instanceof Error ? err.message : String(err || '');
                  const isModelNotFound =
                    errText.includes('404') || errText.toLowerCase().includes('not found');
                  if (isModelNotFound) {
                    waveShouldAdvance = true;
                    console.warn(`[Gemini Script] Model ${targetModel} unavailable (404); trying next fallback model.`);
                    break;
                  }
                  if (isTransientModelOverloadError(err)) {
                    waveShouldAdvance = true;
                    console.warn(
                      `[Gemini Script] Wave ${wave.waveIdx} model ${targetModel} hit transient 503/overload (attempt ${attemptIdx + 1}/${maxAttemptsForModel}).`
                    );
                    if (attemptIdx + 1 < maxAttemptsForModel) {
                      const jitterMs = computeGeminiBackoffDelayMs(0);
                      await new Promise((r) => setTimeout(r, jitterMs));
                      continue;
                    }
                    break;
                  }
                  throw err;
                } finally {
                  if (reqTimer) clearTimeout(reqTimer);
                }
              }
            }

            if (!waveShouldAdvance) {
              break;
            }
          }

          throw lastScriptErr || new Error('All Gemini script model candidates failed');
        };

        const invokeGeminiWithParts = async (
          partsPayload: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>
        ) => {
          // Regular users (Free Mod, Pro Plan, Pro Max) ALWAYS rotate through their own Gemini API key(s) from Settings.
          // ONLY Owner Admin (aungkyawbk96@gmail.com) may use the server Admin Gemini Key Pool!
          if (effectiveUserGeminiKeys.length > 0) {
            const userRun = await executeWithUserGeminiKeys(effectiveUserGeminiKeys, (ai) =>
              runScriptRequestWithParts(ai, partsPayload, { allowModelFallbackOnQuota: true })
            );
            return userRun?.result;
          }
          if (!callerIsAdmin) {
            throw new Error(
              'Settings (/settings) ထဲတွင် သင့်ကိုယ်ပိုင် Gemini API Key ထည့်သွင်းပေးပါ။ (Server Admin API Key ကို Owner Admin မှလွဲ၍ အသုံးမပြုနိုင်ပါ)။'
            );
          }
          const primaryPoolAttempt = await executeWithGeminiKeyPool((ai) =>
            runScriptRequestWithParts(ai, partsPayload, { allowModelFallbackOnQuota: false })
          );
          if (primaryPoolAttempt?.result) {
            return primaryPoolAttempt.result;
          }
          // If all Admin keys rotated out on the primary model (per-model 429 quota), fail over to backup script models
          const secondaryModels = resolveFallbackScriptModels(
            scriptModel || 'gemini-4-hydrogen'
          ).slice(1);
          if (secondaryModels.length > 0) {
            const fallbackPoolAttempt = await executeWithGeminiKeyPool((ai) =>
              runScriptRequestWithParts(ai, partsPayload, {
                allowModelFallbackOnQuota: true,
                overrideModels: secondaryModels
              })
            );
            return fallbackPoolAttempt?.result;
          }
          return undefined;
        };

        const parseWindowResponseCues = (
          parsedObj: any,
          winDurSec: number,
          winOffsetMs: number
        ): SubtitleCue[] => {
          if (!Array.isArray(parsedObj?.cues) || parsedObj.cues.length === 0) return [];
          const rawEnds = parsedObj.cues.map((c: { end_ms?: number }) => Number(c.end_ms) || 0);
          const rawStarts = parsedObj.cues.map((c: { start_ms?: number }) => Number(c.start_ms) || 0);
          const maxReturnedEnd = Math.max(...rawEnds);
          const winDurMs = Math.round(winDurSec * 1000);
          const winEndSec = winOffsetMs / 1000 + winDurSec;
          const unitMultiplier =
            maxReturnedEnd > 0 &&
            maxReturnedEnd <= Math.max(winDurSec, winEndSec) * 1.5 &&
            maxReturnedEnd <= 600 &&
            rawEnds.every((v: number) => v <= Math.max(winDurSec, winEndSec) * 1.6)
              ? 1000
              : 1;

          const firstScaledStart = Math.round((rawStarts[0] || 0) * unitMultiplier);
          const scaledMaxEnd = Math.round(maxReturnedEnd * unitMultiplier);
          const looksGlobal =
            winOffsetMs > 0 &&
            firstScaledStart >= winOffsetMs - 2000 &&
            (scaledMaxEnd > winDurMs + 2000 || firstScaledStart >= winOffsetMs * 0.8);

          const rawWinCues: SubtitleCue[] = parsedObj.cues
            .map((c: { start_ms?: number; end_ms?: number; text?: string }, idx: number) => {
              const hasStart = c.start_ms !== undefined && c.start_ms !== null && Number.isFinite(Number(c.start_ms));
              const hasEnd = c.end_ms !== undefined && c.end_ms !== null && Number.isFinite(Number(c.end_ms));
              let rawStart = hasStart ? Math.round(Number(c.start_ms) * unitMultiplier) : idx * 2500;
              let rawEnd = hasEnd ? Math.round(Number(c.end_ms) * unitMultiplier) : rawStart + 2000;
              if (looksGlobal) {
                rawStart = Math.max(0, rawStart - winOffsetMs);
                rawEnd = Math.max(rawStart + 350, rawEnd - winOffsetMs);
              }
              const minCueDurMs = isCaptionsOnlyMode ? 320 : 800;
              const startMs = Math.max(0, Math.min(winDurMs - 260, rawStart));
              const endMs = Math.max(startMs + minCueDurMs, Math.min(winDurMs, rawEnd));
              return {
                id: `cue-w-${idx + 1}`,
                start_ms: startMs,
                end_ms: endMs,
                text: String(c.text || '').trim()
              };
            })
            .filter((c: SubtitleCue) => c.text.length > 0);

          if (rawWinCues.length === 0) return [];
          const separatedWin = isCaptionsOnlyMode
            ? splitMultiSpeakerDialogueCues(rawWinCues)
            : rawWinCues;
          const splitWin = splitCuesIntoShortPhrases(
            separatedWin,
            isCaptionsOnlyMode ? 58 : isTranslateMode ? 54 : 74
          );
          const normWin = isTranslateMode
            ? normalizeDialogueSubtitleCues(splitWin, winDurSec)
            : normalizeRecapTimelineCues(splitWin, winDurSec);
          return normWin.map((c) => ({
            ...c,
            start_ms: c.start_ms + winOffsetMs,
            end_ms: c.end_ms + winOffsetMs
          }));
        };

        // 2a. Whisper 1:1 Timestamp-Locked Captions-Only Translation Path
        // Locks 100% of start_ms / end_ms to Whisper's exact millisecond speech boundaries
        // while Gemini translates each line 1-to-1 with full surrounding dialogue context.
        let whisperLockedSucceeded = false;
        if (isWhisperLockedCaptions && effectiveContext) {
          const whisperSourceCues = parseTimedSttTranscriptToCues(effectiveContext, safeDuration);
          if (whisperSourceCues.length > 0) {
            try {
              const batchSize = 25;
              const totalBatches = Math.ceil(whisperSourceCues.length / batchSize);
              const translatedLockedCues: SubtitleCue[] = [];
              let prevTailHint = '';

              for (let b = 0; b < totalBatches; b++) {
                const batch = whisperSourceCues.slice(b * batchSize, (b + 1) * batchSize);
                const pct = 58 + Math.round(((b + 1) / totalBatches) * 14);
                onProgress(
                  pct,
                  `Translating Whisper synced lines (Part ${b + 1}/${totalBatches})...`
                );
                const numberedLines = batch
                  .map(
                    (seg, i) =>
                      `${i + 1}. [${seg.start_ms}ms - ${seg.end_ms}ms] ${seg.text}`
                  )
                  .join('\n');
                const aiyaBatchRule =
                  targetLanguage === 'my'
                    ? `\n- STRICT "哎呀" (Āiyā) RULE: ONLY when a source line literally contains "哎呀" (Āiyā), translate that exact word as "အိုက်ယား". NEVER use "အိုက်ယား" for any other exclamation ("啊", "啊呀", "哎哟", "哇", "哦", "天啊", "糟糕", "喂", "嘿") or unrelated line!`
                    : '';
                const batchPrompt = `Translate ALL ${batch.length} numbered movie dialogue lines below into natural spoken ${langLabel} (1-to-1, exact same order, NEVER skip, merge, or reorder any line!).
${prevTailHint ? `Previous dialogue context (for pronoun/story consistency ONLY — do NOT repeat): ${prevTailHint}\n` : ''}RULES:
- Output EXACTLY ${batch.length} items in cues[] matching lines 1..${batch.length} in order.
- Keep each item's EXACT start_ms and end_ms from the input.
- Natural movie subtitle dialogue only (NO third-person movie recap narration!).
- Fix obvious minor speech-to-text homophone typos using conversation context so the Burmese meaning is 100% natural and accurate.${aiyaBatchRule}

LINES TO TRANSLATE:
${numberedLines}

Return JSON { title: "${String(finalTitle || title || 'Captions').replace(/"/g, '')}", scriptText: "...", cues: [{ start_ms, end_ms, text }] }.`;

                const batchResp = await invokeGeminiWithParts([{ text: batchPrompt }]);
                if (!batchResp?.text) {
                  throw new Error(`Empty Gemini response for Whisper batch ${b + 1}`);
                }
                const batchParsed = JSON.parse(batchResp.text);
                if (b === 0 && batchParsed?.title) {
                  finalTitle = String(batchParsed.title);
                }
                const returnedCues: Array<{ start_ms?: number; end_ms?: number; text?: string }> =
                  Array.isArray(batchParsed?.cues) ? batchParsed.cues : [];
                if (returnedCues.length === 0) {
                  throw new Error(`Zero cues parsed for Whisper batch ${b + 1}`);
                }

                // Lock EVERY translated cue strictly to Whisper's exact millisecond start_ms & end_ms!
                const exactCountMatch = returnedCues.length === batch.length;
                const usedReturnIndices = new Set<number>();
                for (let i = 0; i < batch.length; i++) {
                  const srcSeg = batch[i];
                  let matched: { start_ms?: number; end_ms?: number; text?: string } | undefined;
                  if (exactCountMatch) {
                    matched = returnedCues[i];
                  } else {
                    let bestIdx = -1;
                    let bestDiff = Infinity;
                    for (let r = 0; r < returnedCues.length; r++) {
                      if (usedReturnIndices.has(r)) continue;
                      const rcStart = Number(returnedCues[r]?.start_ms);
                      if (!Number.isFinite(rcStart)) continue;
                      const diff = Math.abs(rcStart - srcSeg.start_ms);
                      if (diff <= 400 && diff < bestDiff) {
                        bestDiff = diff;
                        bestIdx = r;
                      }
                    }
                    if (bestIdx >= 0) {
                      usedReturnIndices.add(bestIdx);
                      matched = returnedCues[bestIdx];
                    }
                  }
                  const translatedText = String(matched?.text || '').trim();
                  if (!translatedText) continue;
                  translatedLockedCues.push({
                    id: `cue-${translatedLockedCues.length + 1}`,
                    start_ms: srcSeg.start_ms,
                    end_ms: srcSeg.end_ms,
                    text: translatedText,
                    originalText: srcSeg.text
                  });
                }
                prevTailHint = batch
                  .slice(-2)
                  .map((seg) => seg.text)
                  .join(' / ');
              }

              if (translatedLockedCues.length >= Math.max(1, Math.floor(whisperSourceCues.length * 0.6))) {
                finalCues = normalizeDialogueSubtitleCues(translatedLockedCues, safeDuration);
                finalScriptText = finalCues.map((c) => c.text).join(' ');
                usedLiveGemini = true;
                whisperLockedSucceeded = true;
              }
            } catch (whisperBatchErr) {
              console.warn('[Whisper 1:1 Locked Captions] Falling back to Gemini multimodal windows:', whisperBatchErr);
            }
          }
        }

        let multiWindowSucceeded = whisperLockedSucceeded;
        if (!whisperLockedSucceeded && timeWindows.length > 1) {
          try {
            const stitchedCues: SubtitleCue[] = [];
            let storyContextHint = '';
            for (const win of timeWindows) {
              const pct = 58 + Math.round(((win.index + 1) / timeWindows.length) * 12);
              onProgress(
                pct,
                `Writing accurate scene script (Part ${win.index + 1}/${timeWindows.length}: ${Math.floor(win.startSec / 60)}:${String(Math.round(win.startSec % 60)).padStart(2, '0')}–${Math.floor(win.endSec / 60)}:${String(Math.round(win.endSec % 60)).padStart(2, '0')})...`
              );

              let winAudioBase64: string | null = null;
              let winAudioBuffer: Buffer | null = null;
              if (inputVideoPath && fs.existsSync(inputVideoPath)) {
                const winMp3Path = path.join(JOBS_TEMP_DIR, `${jobId}_win_${win.index}.mp3`);
                try {
                  // Place -ss AFTER -i for sample-accurate audio slicing (zero keyframe seek drift!)
                  await execFileAsync('ffmpeg', [
                    '-y',
                    '-i',
                    inputVideoPath,
                    '-ss',
                    String(win.startSec),
                    '-t',
                    String(win.durationSec),
                    '-vn',
                    '-ar',
                    '16000',
                    '-ac',
                    '1',
                    '-b:a',
                    '48k',
                    winMp3Path
                  ]);
                  if (fs.existsSync(winMp3Path) && fs.statSync(winMp3Path).size > 200) {
                    winAudioBuffer = fs.readFileSync(winMp3Path);
                    winAudioBase64 = winAudioBuffer.toString('base64');
                  }
                  if (fs.existsSync(winMp3Path)) fs.unlinkSync(winMp3Path);
                } catch {}
              }

              const winKeyframes = await extractVisualKeyframesForSegment(
                inputVideoPath,
                win.startSec,
                win.durationSec,
                `w${win.index}`,
                win.index === timeWindows.length - 1
              );

              let winTranscript = isGeminiDirectCaptions
                ? ''
                : sliceTimedTranscriptForWindow(effectiveContext, win.startSec, win.endSec);
              if (!isGeminiDirectCaptions && !winTranscript && winAudioBuffer) {
                try {
                  const winSttOpts = isTranslateMode
                    ? { maxSegments: 1000, preciseMs: true }
                    : {};
                  if (freeGroqKey) {
                    winTranscript = await transcribeWithDirectGroqKey(winAudioBuffer, freeGroqKey, sttModel, winSttOpts);
                  } else if (!isFreeMode) {
                    const poolStt = await transcribeAudioWithGroqPool(winAudioBuffer, sttModel, winSttOpts);
                    if (poolStt?.text) winTranscript = poolStt.text;
                  }
                } catch {}
              }
              if (
                inputVideoPath &&
                !winAudioBase64 &&
                !extractedAudioBase64 &&
                !winTranscript &&
                winKeyframes.length === 0
              ) {
                throw new Error('CORRUPT_UPLOADED_VIDEO: Uploaded video could not be decoded for audio or frames');
              }

              const winPrompt = buildPromptForWindow(
                win.durationSec,
                winTranscript,
                win.index,
                timeWindows.length,
                win.startSec,
                win.endSec,
                storyContextHint,
                winKeyframes.length > 0
              );
              const winParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
              for (const kf of winKeyframes) {
                winParts.push({
                  text: `[Visual Scene Frame at ${kf.timeBadge} (${kf.relMs}ms)]`
                });
                winParts.push({
                  inlineData: {
                    mimeType: 'image/jpeg',
                    data: kf.base64
                  }
                });
              }
              if (winAudioBase64) {
                winParts.push({
                  inlineData: {
                    mimeType: 'audio/mp3',
                    data: winAudioBase64
                  }
                });
              } else if (extractedAudioBase64) {
                winParts.push({
                  inlineData: {
                    mimeType: 'audio/mp3',
                    data: extractedAudioBase64
                  }
                });
              }
              winParts.push({ text: winPrompt });

              const winResp = await invokeGeminiWithParts(winParts);
              if (!winResp?.text) {
                throw new Error(`Empty Gemini response for window ${win.index + 1}`);
              }
              const winParsed = JSON.parse(winResp.text);
              if (win.index === 0 && winParsed.title) {
                finalTitle = winParsed.title;
              }
              if (typeof winParsed.masterBlueprint === 'string' && winParsed.masterBlueprint.trim()) {
                finalMasterBlueprint = finalMasterBlueprint
                  ? `${finalMasterBlueprint}\n${winParsed.masterBlueprint.trim()}`
                  : winParsed.masterBlueprint.trim();
              }
              const winCues = parseWindowResponseCues(
                winParsed,
                win.durationSec,
                Math.round(win.startSec * 1000)
              );
              if (winCues.length === 0) {
                throw new Error(`Zero cues parsed for window ${win.index + 1}`);
              }
              const numberCues = winCues
                .map((c) => c.text)
                .filter((t) => /[0-9၀-၉]/.test(t))
                .slice(-2);
              const recentContextBits = Array.from(
                new Set([
                  winCues[0]?.text,
                  ...numberCues,
                  winCues[winCues.length - 2]?.text,
                  winCues[winCues.length - 1]?.text
                ])
              ).filter(Boolean);
              storyContextHint = recentContextBits.join(' -> ');
              stitchedCues.push(...winCues);
            }

            if (stitchedCues.length > 0) {
              const seamGapMs = isCaptionsOnlyMode ? 20 : 90;
              const minStitchedDurMs = isCaptionsOnlyMode ? 280 : 450;
              const maxTotalMs = Math.round(safeDuration * 1000);
              let seamCursorMs = isCaptionsOnlyMode ? 0 : 60;
              finalCues = stitchedCues.map((c, idx) => {
                const s = Math.max(seamCursorMs, Math.min(maxTotalMs - 260, c.start_ms));
                const nextStart = idx + 1 < stitchedCues.length ? stitchedCues[idx + 1].start_ms : maxTotalMs;
                const maxEndBeforeNext =
                  isCaptionsOnlyMode && idx + 1 < stitchedCues.length && nextStart > s + 280
                    ? nextStart - seamGapMs
                    : maxTotalMs;
                const desiredEnd = Math.min(maxTotalMs, Math.max(s + minStitchedDurMs, c.end_ms));
                const e = Math.min(maxTotalMs, Math.max(s + 240, Math.min(desiredEnd, maxEndBeforeNext)));
                seamCursorMs = Math.min(maxTotalMs, e + seamGapMs);
                return {
                  ...c,
                  id: `cue-${idx + 1}`,
                  start_ms: s,
                  end_ms: e
                };
              });
              finalScriptText = finalCues.map((c) => c.text).join(' ');
              usedLiveGemini = true;
              multiWindowSucceeded = true;
            }
          } catch (winErr) {
            console.warn('[Gemini Multi-Window] Falling back to single-pass script generation:', winErr);
          }
        }

        if (!multiWindowSucceeded) {
          const singlePassKeyframes = await extractVisualKeyframesForSegment(
            inputVideoPath,
            0,
            safeDuration,
            'full',
            true
          );
          if (
            inputVideoPath &&
            !extractedAudioBase64 &&
            !effectiveContext &&
            singlePassKeyframes.length === 0
          ) {
            throw new Error('CORRUPT_UPLOADED_VIDEO: Uploaded video could not be decoded for audio or frames');
          }
          const singlePassPrompt = buildPromptForWindow(
            safeDuration,
            isGeminiDirectCaptions ? '' : effectiveContext,
            0,
            1,
            0,
            safeDuration,
            '',
            singlePassKeyframes.length > 0
          );
          const contentsParts: Array<
            { text: string } | { inlineData: { mimeType: string; data: string } }
          > = [];
          for (const kf of singlePassKeyframes) {
            contentsParts.push({
              text: `[Visual Scene Frame at ${kf.timeBadge} (${kf.relMs}ms)]`
            });
            contentsParts.push({
              inlineData: {
                mimeType: 'image/jpeg',
                data: kf.base64
              }
            });
          }
          if (extractedAudioBase64) {
            contentsParts.push({
              inlineData: {
                mimeType: 'audio/mp3',
                data: extractedAudioBase64
              }
            });
          }
          contentsParts.push({ text: singlePassPrompt });

          const response = await invokeGeminiWithParts(contentsParts);
          if (response?.text) {
            const parsed = JSON.parse(response.text);
            if (parsed.title) finalTitle = parsed.title;
            if (typeof parsed.masterBlueprint === 'string' && parsed.masterBlueprint.trim()) {
              finalMasterBlueprint = parsed.masterBlueprint.trim();
            }
            const parsedSingleCues = parseWindowResponseCues(parsed, safeDuration, 0);
            if (parsedSingleCues.length > 0) {
              finalCues = parsedSingleCues.map((c, idx) => ({ ...c, id: `cue-${idx + 1}` }));
              finalScriptText =
                typeof parsed.scriptText === 'string' && parsed.scriptText.trim().length > 10
                  ? parsed.scriptText.trim()
                  : finalCues.map((c) => c.text).join(' ');
              if (Array.isArray(parsed.highlight_clips) && parsed.highlight_clips.length > 0) {
                finalHighlights = parsed.highlight_clips;
              }
              usedLiveGemini = true;
            }
          } else if (!hasAnyGeminiKey) {
            geminiFailureReason = 'No Gemini API Key configured';
          } else {
            geminiFailureReason = 'Gemini returned empty script or all keys exhausted quota';
          }
        }

        // 2c. Captions-Only Missing-Line Coverage Audit & Targeted 1-to-1 Repair Pass
        // Only run when Whisper transcript was actually used (skip in Gemini Direct mode and Whisper 1:1 locked mode).
        if (
          isCaptionsOnlyMode &&
          !whisperLockedSucceeded &&
          !isGeminiDirectCaptions &&
          !(isSttOnly && sttMode === 'transcribe') &&
          usedLiveGemini &&
          effectiveContext
        ) {
          try {
            const uncoveredSegs = findUncoveredTranscriptSegments(
              effectiveContext,
              finalCues,
              safeDuration
            ).slice(0, 40);
            if (uncoveredSegs.length > 0) {
              onProgress(70, 'Filling missed subtitle lines...');
              const repairLinesText = uncoveredSegs
                .map((seg, idx) => `${idx + 1}. [${seg.start_ms}ms - ${seg.end_ms}ms] ${seg.text}`)
                .join('\n');
              const repairPrompt = `You MUST translate ALL ${uncoveredSegs.length} missed spoken dialogue lines below into ${langLabel} (1-to-1, do NOT skip ANY line!).
${targetLanguage === 'my' ? 'STRICT RULE: ONLY when a line literally says "哎呀" (Āiyā), translate that exact word as "အိုက်ယား". NEVER use "အိုက်ယား" for any other exclamation or line.\n' : ''}Keep the EXACT start_ms and end_ms milliseconds for every single item:
${repairLinesText}

Return JSON { title: "${String(finalTitle || 'Captions').replace(/"/g, '')}", scriptText: "...", cues: [{ start_ms, end_ms, text }] } containing ALL ${uncoveredSegs.length} translated cues in the exact same order.`;
              const repairResp = await invokeGeminiWithParts([{ text: repairPrompt }]);
              if (repairResp?.text) {
                const repairParsed = JSON.parse(repairResp.text);
                if (Array.isArray(repairParsed?.cues) && repairParsed.cues.length > 0) {
                  const repairedCues: SubtitleCue[] = repairParsed.cues
                    .map((c: { start_ms?: number; end_ms?: number; text?: string }, idx: number) => {
                      const fallbackSeg = uncoveredSegs[idx];
                      const s = Number.isFinite(Number(c.start_ms))
                        ? Math.max(0, Math.round(Number(c.start_ms)))
                        : fallbackSeg?.start_ms ?? 0;
                      const e = Number.isFinite(Number(c.end_ms))
                        ? Math.max(s + 350, Math.round(Number(c.end_ms)))
                        : fallbackSeg?.end_ms ?? s + 1200;
                      return {
                        id: `repaired-${idx + 1}`,
                        start_ms: s,
                        end_ms: e,
                        text: String(c.text || '').trim()
                      };
                    })
                    .filter((c: SubtitleCue) => c.text.length > 0);
                  if (repairedCues.length > 0) {
                    finalCues = mergeMissingDialogueCues(finalCues, repairedCues, safeDuration);
                    finalScriptText = finalCues.map((c) => c.text).join(' ');
                  }
                }
              }
            }
          } catch (repairErr) {
            console.warn('[Captions-Only Repair] Skipped missing-line repair pass:', repairErr);
          }
        }
      } catch (err: any) {
        geminiFailureReason = err?.message ? String(err.message) : String(err || 'Gemini error');
        console.warn('Gemini script generation fell back:', geminiFailureReason);
      }

      // 2b. Real secondary AI rescue (Groq Llama / Cloudflare Workers AI) if Gemini failed with 503 overload OR 429 quota exhaustion AND real Whisper transcript exists
      const transcriptContextForRescue = (effectiveTranscriptText || groqTranscript || '').trim();
      const geminiErrQuotaInfo = isApiKeyQuotaOrLimitError(geminiFailureReason);
      if (
        !usedLiveGemini &&
        (isTransientModelOverloadError(geminiFailureReason) ||
          (geminiErrQuotaInfo.isQuotaLimit && !geminiErrQuotaInfo.isInvalidKey)) &&
        transcriptContextForRescue.length >= 30
      ) {
        try {
          onProgress(63, 'Generating synced script...');
          const rescueLangLabel =
            targetLanguage === 'my'
              ? 'Burmese (မြန်မာဘာသာ စကားပြောဟန်)'
              : targetLanguage === 'th'
                ? 'Thai'
                : targetLanguage === 'ja'
                  ? 'Japanese'
                  : targetLanguage === 'ko'
                    ? 'Korean'
                    : targetLanguage === 'zh'
                      ? 'Chinese'
                      : 'English';
          const rescueUserPrompt = `Video Duration: ${safeDuration}s (${Math.round(safeDuration * 1000)}ms).
Target Language: ${rescueLangLabel}.
Mode: ${isTranslateMode ? 'Dialogue Translation' : scriptStyle === 'hybrid' ? 'Movie Recap (Hybrid Dialogue) - 3rd-person narration for setup scenes + direct quoted character dialogue ("...") for active speech' : `Movie Recap (${styleDef.labelEn}) - STRICT 3rd-person movie storytelling`}.${!isTranslateMode ? `\nNarration Tone: ${toneDef.id} (${toneDef.prompt})` : ''}
Timestamped Source Speech Transcript:
${transcriptContextForRescue}

Return ONLY valid JSON matching:
${isTranslateMode ? '{"title":"Short title","scriptText":"Full script","cues":[{"start_ms":80,"end_ms":2800,"text":"..."}]}' : '{"title":"Short title","masterBlueprint":"Concise Master Story Blueprint (Hook, Characters, Key Turning Points, Ending) in target language","scriptText":"Full Main Spoken Script","cues":[{"start_ms":80,"end_ms":2800,"text":"..."}]}'}
Generate concise, natural, strictly increasing millisecond cues covering 0ms to ${Math.round(safeDuration * 1000)}ms based ONLY on the real transcript above.`;

          let rescueRawJsonText = '';
          const tryGroqChatWithKey = async (apiKey: string): Promise<string> => {
            const gResp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                model: 'llama-3.3-70b-versatile',
                response_format: { type: 'json_object' },
                temperature: 0.35,
                messages: [
                  { role: 'system', content: systemInstruction },
                  { role: 'user', content: rescueUserPrompt }
                ]
              }),
              signal: AbortSignal.timeout(30000)
            });
            if (!gResp.ok) {
              throw new Error(`Groq rescue ${gResp.status}`);
            }
            const gData = (await gResp.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            return String(gData?.choices?.[0]?.message?.content || '').trim();
          };

          if (freeGroqKey) {
            try {
              rescueRawJsonText = await tryGroqChatWithKey(freeGroqKey);
            } catch {}
          } else if (!isFreeMode) {
            try {
              const groqRes = await executeWithGroqKeyPool((k) => tryGroqChatWithKey(k));
              if (groqRes?.result) rescueRawJsonText = groqRes.result;
            } catch {}
            if (!rescueRawJsonText) {
              const cfCfg = loadCloudflareWorkersAiConfig();
              if (cfCfg) {
                try {
                  const cfResp = await fetch(
                    buildWorkersAiRunUrl(cfCfg.accountId, '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
                    {
                      method: 'POST',
                      headers: {
                        Authorization: `Bearer ${cfCfg.apiToken}`,
                        'Content-Type': 'application/json'
                      },
                      body: JSON.stringify({
                        messages: [
                          { role: 'system', content: systemInstruction },
                          { role: 'user', content: rescueUserPrompt }
                        ],
                        max_tokens: 2600
                      }),
                      signal: AbortSignal.timeout(30000)
                    }
                  );
                  if (cfResp.ok) {
                    const cfJson = (await cfResp.json()) as {
                      result?: { response?: string };
                    };
                    const rawOut = String(cfJson?.result?.response || '').trim();
                    const jsonStart = rawOut.indexOf('{');
                    const jsonEnd = rawOut.lastIndexOf('}');
                    if (jsonStart >= 0 && jsonEnd > jsonStart) {
                      rescueRawJsonText = rawOut.slice(jsonStart, jsonEnd + 1);
                    }
                  }
                } catch {}
              }
            }
          }

          if (rescueRawJsonText) {
            const parsedRescue = JSON.parse(rescueRawJsonText);
            if (Array.isArray(parsedRescue?.cues) && parsedRescue.cues.length >= 2) {
              const unitMult =
                Math.max(...parsedRescue.cues.map((c: { end_ms?: number }) => Number(c.end_ms) || 0)) <=
                safeDuration * 1.5
                  ? 1000
                  : 1;
              const rawCues: SubtitleCue[] = parsedRescue.cues
                .map((c: { start_ms?: number; end_ms?: number; text?: string }, idx: number) => {
                  const s = Math.max(0, Math.round((Number(c.start_ms) || idx * 2500) * unitMult));
                  const e = Math.max(s + 600, Math.round((Number(c.end_ms) || s + 2400) * unitMult));
                  return {
                    id: `cue-${idx + 1}`,
                    start_ms: Math.min(Math.round(safeDuration * 1000) - 400, s),
                    end_ms: Math.min(Math.round(safeDuration * 1000), e),
                    text: String(c.text || '').trim()
                  };
                })
                .filter((c: SubtitleCue) => c.text.length > 0);
              if (rawCues.length >= 2) {
                const splitRescue = splitCuesIntoShortPhrases(rawCues, isTranslateMode ? 54 : 74);
                const normRescue = isTranslateMode
                  ? normalizeDialogueSubtitleCues(splitRescue, safeDuration)
                  : normalizeRecapTimelineCues(splitRescue, safeDuration);
                finalCues = normRescue.map((c, idx) => ({ ...c, id: `cue-${idx + 1}` }));
                finalScriptText =
                  typeof parsedRescue.scriptText === 'string' && parsedRescue.scriptText.trim().length > 20
                    ? parsedRescue.scriptText.trim()
                    : finalCues.map((c) => c.text).join(' ');
                if (typeof parsedRescue.masterBlueprint === 'string' && parsedRescue.masterBlueprint.trim()) {
                  finalMasterBlueprint = parsedRescue.masterBlueprint.trim();
                }
                if (parsedRescue.title) finalTitle = String(parsedRescue.title);
                usedLiveGemini = true;
                geminiFailureReason = '';
              }
            }
          }
        } catch (rescueErr) {
          console.warn('[503 Rescue LLM] Backup script attempt failed:', rescueErr);
        }
      }
    }

    // Deterministic Burmese exclamation pass (哎呀 / Āiyā / 啊呀 -> အိုက်ယား) for Translate mode
    if (isTranslateMode && targetLanguage === 'my' && !(isSttOnly && sttMode === 'transcribe')) {
      finalCues = applyBurmeseDialogueExclamationRules(
        finalCues,
        effectiveTranscriptText || groqTranscript,
        targetLanguage
      );
      finalScriptText = finalCues.map((c) => c.text).join(' ');
    }

    // For Verbatim Original Speech STT mode, timed Whisper segments can satisfy cues directly if Gemini failed
    if (isSttOnly && sttMode === 'transcribe' && !usedLiveGemini && groqTranscript) {
      const parsedWhisperCues = parseTimedSttTranscriptToCues(groqTranscript, safeDuration);
      if (parsedWhisperCues.length > 0) {
        finalCues = parsedWhisperCues;
        finalScriptText = finalCues.map((c) => c.text).join(' ');
        usedLiveGemini = true;
      }
    }

    const hasUploadedSource = Boolean(
      inputVideoPath ||
        r2ObjectKey ||
        localUploadId ||
        (videoBase64 && videoBase64.length > 100)
    );
    if (
      shouldFailInsteadOfWeddingFallback({
        isWeddingDemoClip: isWeddingDramaClip,
        usedLiveGemini,
        hasUploadedSource
      })
    ) {
      if (geminiFailureReason.includes('CORRUPT_UPLOADED_VIDEO')) {
        return {
          ok: false,
          statusCode: 422,
          error: 'ဗီဒီယိုဖိုင် Upload မပြည့်စုံ (သို့) ဖိုင်ပျက်စီးနေပါသဖြင့် ဗီဒီယိုကို ပြန်ရွေးပြီး ထပ်မံ Upload တင်ပေးပါ။',
          errorEn: 'Uploaded video file was incomplete or unreadable (corrupted container). Please re-upload your video.',
          errorCode: 'corrupt_video'
        };
      }
      const errMeta = detectGeminiFailureMessage(
        geminiFailureReason,
        hasAnyGeminiKey,
        Boolean(isFreeMode)
      );
      return {
        ok: false,
        statusCode: 502,
        error: errMeta.messageMy,
        errorEn: errMeta.messageEn,
        errorCode: errMeta.code
      };
    }

    if (isSttOnly) {
      onProgress(100, 'Done!');
      return {
        ok: true,
        payload: {
          ok: true,
          job_id: jobId,
          title: finalTitle,
          script_text: finalScriptText,
          system_prompt_used: systemInstruction,
          cues: finalCues,
          highlight_clips: [],
          stt_provider: sttProviderUsed,
          used_live_gemini: usedLiveGemini,
          elapsed_ms: Date.now() - startTime
        }
      };
    }

    // 3. Synthesize Real Spoken Voiceover WAV (skip completely in Captions-Only mode to preserve original audio & save quota)
    let voiceoverWavBuffer: Buffer | null = null;
    const voiceDef = VOICE_OPTIONS.find((v) => v.id === voiceGender) || VOICE_OPTIONS[0];
    if (!isCaptionsOnlyMode) {
      const totalVoiceLines = finalCues.length;
      const emitVoiceLineProgress = (doneLines: number, totalLines: number) => {
        const safeTot = Math.max(1, totalLines || totalVoiceLines);
        const ratio = Math.min(1, Math.max(0, doneLines / safeTot));
        const pct = Math.min(83, Math.round(74 + ratio * 9));
        onProgress(pct, formatVoiceLineProgressLabel(doneLines, safeTot));
      };
      emitVoiceLineProgress(0, totalVoiceLines);

      const useGeminiPrimary =
        !isFreeMode &&
        (ttsEngine === 'gemini-3.8-flash-lite-tts' ||
          ttsEngine === 'gemini-3.8-flash-tts' ||
          ttsEngine === 'gemini-2.5-flash-preview-tts' ||
          voiceDef.tier === 'pro');

      if (useGeminiPrimary) {
        try {
          const runGeminiProTts = async (ai: GoogleGenAI) =>
            await synthesizeGeminiProVoiceCuesWavBuffer(
              ai,
              finalCues,
              voiceDef.geminiVoice,
              jobId,
              safeDuration,
              true,
              emitVoiceLineProgress
            );
          let geminiTtsResult =
            effectiveUserGeminiKeys.length > 0
              ? (
                  await executeWithUserGeminiKeys(effectiveUserGeminiKeys, (ai) => runGeminiProTts(ai), {
                    apiVersion: 'v1beta'
                  })
                )?.result || null
              : null;
          if (!geminiTtsResult && callerIsAdmin) {
            geminiTtsResult =
              (
                await executeWithGeminiKeyPool((ai) => runGeminiProTts(ai), {
                  apiVersion: 'v1beta'
                })
              )?.result || null;
          }
          if (geminiTtsResult) {
            voiceoverWavBuffer = geminiTtsResult.wavBuffer;
            finalCues = geminiTtsResult.syncedCues;
            finalScriptText = finalCues.map((c) => c.text).join(' ');
          }
        } catch {}
      }

      if (!voiceoverWavBuffer) {
        const neuralResult = await synthesizeNeuralSpokenWavBuffer(
          finalCues,
          targetLanguage,
          voiceGender,
          jobId,
          pitchShift,
          safeDuration,
          breathPauseMs,
          dynamicTempoFit,
          emitVoiceLineProgress
        );

        if (neuralResult) {
          voiceoverWavBuffer = neuralResult.wavBuffer;
          finalCues = neuralResult.syncedCues;
          finalScriptText = finalCues.map((c) => c.text).join(' ');
        }
      }

      if (!voiceoverWavBuffer && !isFreeMode) {
        try {
          const runGeminiFallbackTts = async (ai: GoogleGenAI) =>
            await synthesizeGeminiProVoiceCuesWavBuffer(
              ai,
              finalCues,
              voiceDef.geminiVoice,
              jobId,
              safeDuration,
              true,
              emitVoiceLineProgress
            );
          let geminiFallbackResult =
            effectiveUserGeminiKeys.length > 0
              ? (
                  await executeWithUserGeminiKeys(
                    effectiveUserGeminiKeys,
                    (ai) => runGeminiFallbackTts(ai),
                    { apiVersion: 'v1beta' }
                  )
                )?.result || null
              : null;
          if (!geminiFallbackResult && callerIsAdmin) {
            geminiFallbackResult =
              (
                await executeWithGeminiKeyPool((ai) => runGeminiFallbackTts(ai), {
                  apiVersion: 'v1beta'
                })
              )?.result || null;
          }
          if (geminiFallbackResult) {
            voiceoverWavBuffer = geminiFallbackResult.wavBuffer;
            finalCues = geminiFallbackResult.syncedCues;
            finalScriptText = finalCues.map((c) => c.text).join(' ');
          }
        } catch {}
      }

      if (!voiceoverWavBuffer) {
        voiceoverWavBuffer = synthesizeCadenceWavBuffer(finalCues, safeDuration, voiceGender);
      }
    }

    finalCues = isTranslateMode
      ? normalizeDialogueSubtitleCues(
          splitCuesIntoShortPhrases(
            isCaptionsOnlyMode ? splitMultiSpeakerDialogueCues(finalCues) : finalCues,
            isCaptionsOnlyMode ? 58 : 54
          ),
          safeDuration
        )
      : splitCuesIntoShortPhrases(finalCues, 74);
    if (isTranslateMode && targetLanguage === 'my' && !(isSttOnly && sttMode === 'transcribe')) {
      finalCues = applyBurmeseDialogueExclamationRules(
        finalCues,
        effectiveTranscriptText || groqTranscript,
        targetLanguage
      );
    }
    finalCues = finalCues.map((c) => ({ ...c, burmeseText: c.burmeseText || c.text }));
    finalScriptText = finalCues.map((c) => c.burmeseText || c.text).join(' ');

    if (
      subtitleConfig?.subtitleLanguage &&
      (subtitleConfig.subtitleLanguage !== targetLanguage ||
        needsSubtitleTranslation(finalCues, subtitleConfig.subtitleLanguage))
    ) {
      onProgress(84, `Translating subtitles to ${subtitleConfig.subtitleLanguage.toUpperCase()}...`);
      finalCues = await translateSubtitleCuesToLanguage(finalCues, subtitleConfig.subtitleLanguage, {
        allowOwnerPool: callerIsAdmin,
        userGeminiApiKeys: effectiveUserGeminiKeys,
        userGroqApiKey: freeGroqKey,
        sourceLanguage: targetLanguage
      });
    }

    let voiceoverWavPath: string | null = null;
    let audioBase64: string | undefined = undefined;
    let voiceoverMp3Url: string | undefined = undefined;

    if (voiceoverWavBuffer) {
      voiceoverWavPath = path.join(JOBS_TEMP_DIR, `${jobId}_voiceover.wav`);
      fs.writeFileSync(voiceoverWavPath, voiceoverWavBuffer);
      audioBase64 =
        voiceoverWavBuffer.length <= 2_500_000
          ? voiceoverWavBuffer.toString('base64')
          : undefined;

      onProgress(88, 'Syncing voiceover & video...');
      const mp3Filename = `${jobId}_voiceover.mp3`;
      const voiceoverMp3Path = path.join(JOBS_TEMP_DIR, mp3Filename);
      if (await convertWavToMp3(voiceoverWavPath, voiceoverMp3Path)) {
        voiceoverMp3Url = `/api/recap/audio/${mp3Filename}`;
      }
    } else {
      onProgress(88, 'Syncing subtitles & original audio...');
    }

    // 4. Mux fast preview MP4 (<2s async -c:v copy) so Cloudflare/Nginx never time out
    let dubbedVideoUrl: string | undefined = undefined;
    let previewVideoUrl: string | undefined = undefined;
    const outFilename = `${jobId}_recap.mp4`;
    const outputVideoPath = path.join(JOBS_TEMP_DIR, outFilename);
    const previewFilename = `${jobId}_preview.mp4`;
    const previewVideoPath = path.join(JOBS_TEMP_DIR, previewFilename);

    const initialSignature = computeRenderExportSignature({
      jobId,
      mode,
      translateAudio,
      aspectRatio,
      mirrorFlip: effectiveServerEffects.mirror,
      effects: effectiveServerEffects,
      blurEnabled,
      blurRegions,
      subtitleConfig,
      editConfig: effectiveServerEditConfig,
      cues: finalCues
    });

    if (inputVideoPath && fs.existsSync(inputVideoPath)) {
      const previewOk = await muxVideoWithMixedAudio(
        inputVideoPath,
        voiceoverWavPath,
        previewVideoPath,
        false,
        false,
        undefined,
        undefined,
        false,
        undefined,
        'mux_prev',
        'original',
        undefined,
        isCaptionsOnlyMode,
        undefined,
        safeDuration
      );
      if (previewOk) {
        previewVideoUrl = `/api/recap/video/${previewFilename}`;
        dubbedVideoUrl = previewVideoUrl;
      } else {
        const muxSuccess = await muxVideoWithMixedAudio(
          inputVideoPath,
          voiceoverWavPath,
          outputVideoPath,
          Boolean(effectiveServerEffects.mirror),
          false,
          finalCues,
          subtitleConfig,
          Boolean(blurEnabled),
          blurRegions,
          jobId,
          aspectRatio,
          effectiveServerEditConfig,
          isCaptionsOnlyMode,
          effectiveServerEffects,
          safeDuration
        );
        if (muxSuccess) {
          dubbedVideoUrl = `/api/recap/video/${outFilename}`;
          renderedJobExportCache.set(jobId, {
            signature: initialSignature,
            outFilename,
            outputVideoPath
          });
        }
      }
    } else if (voiceoverWavPath) {
      const previewOk = await generateStandaloneRecapMp4(
        voiceoverWavPath,
        previewVideoPath,
        safeDuration
      );
      if (previewOk) {
        previewVideoUrl = `/api/recap/video/${previewFilename}`;
      }

      if (safeDuration > 120 && previewVideoUrl) {
        dubbedVideoUrl = previewVideoUrl;
      } else {
        const standaloneOk = await generateStandaloneRecapMp4(
          voiceoverWavPath,
          outputVideoPath,
          safeDuration,
          finalCues,
          subtitleConfig,
          Boolean(blurEnabled),
          blurRegions,
          Boolean(effectiveServerEffects.mirror),
          jobId,
          aspectRatio,
          effectiveServerEditConfig,
          effectiveServerEffects
        );
        if (standaloneOk) {
          dubbedVideoUrl = `/api/recap/video/${outFilename}`;
          renderedJobExportCache.set(jobId, {
            signature: initialSignature,
            outFilename,
            outputVideoPath
          });
        } else if (previewVideoUrl) {
          dubbedVideoUrl = previewVideoUrl;
        }
      }
    }

    onProgress(97, isCaptionsOnlyMode ? 'Finalizing subtitled video...' : 'Finalizing recap video...');
    let r2OutputUrl: string | undefined = undefined;
    if (effectiveServerR2Config && dubbedVideoUrl && fs.existsSync(outputVideoPath)) {
      try {
        const outKey = buildR2ObjectKey(`${jobId}_recap.mp4`, 'outputs');
        const uploadedOut = await uploadLocalFileToR2(effectiveServerR2Config, outputVideoPath, outKey, 'video/mp4');
        r2OutputUrl = uploadedOut.publicUrl || uploadedOut.signedGetUrl;
      } catch (r2UpErr) {
        console.warn('[R2 Direct] Output mirror upload skipped:', r2UpErr);
      }
    }

    return {
      ok: true,
      payload: {
        ok: true,
        job_id: jobId,
        duration_sec: safeDuration,
        title: finalTitle,
        master_blueprint: finalMasterBlueprint,
        narration_tone: toneDef.id,
        script_text: finalScriptText,
        system_prompt_used: systemInstruction,
        cues: finalCues,
        highlight_clips: finalHighlights,
        translate_audio: mode === 'translate' ? translateAudio : undefined,
        audio_base64: audioBase64,
        audio_mime: voiceoverWavBuffer ? 'audio/wav' : undefined,
        voiceover_mp3_url: voiceoverMp3Url,
        preview_video_url: previewVideoUrl || dubbedVideoUrl,
        dubbed_video_url: dubbedVideoUrl,
        r2_output_url: r2OutputUrl,
        storage_mode: effectiveServerR2Config ? 'r2_direct' : 'local_stream',
        stt_provider: sttProviderUsed,
        voice_engine: isCaptionsOnlyMode ? 'original-audio' : voiceDef.ttsEngineId,
        used_live_gemini: usedLiveGemini,
        elapsed_ms: Date.now() - startTime
      }
    };
  }

  // TTAK MOVIE RECAP Free Recap & Studio Auto-Flow Asset Generator + Audio/Video Mixer
  // Supports `asyncMode: true` + `/api/recap/job-status/:jobId` polling so long 3+ min videos never hit Cloudflare's 100s timeout!
  app.post('/api/recap/free/generate-assets', async (req, res) => {
    const authUser = resolveAuthenticatedUser(req);
    if (!authUser) {
      res.status(401).json({
        ok: false,
        error: 'အကောင့်ဝင်ရောက်ပြီးမှသာ အသုံးပြုနိုင်ပါသည် (Please sign in first)',
        error_en: 'Authentication required. Please sign in first.'
      });
      return;
    }

    const banRecord = isUserBanned(authUser.email, authUser.userId);
    if (banRecord) {
      clearAuthSessionCookies(res);
      res.status(403).json({
        ok: false,
        banned: true,
        error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎',
        error_en: 'Your account has been permanently banned by the administrator.'
      });
      return;
    }

    const pipelineCaller = resolveCallerPlanAndKeys(req, req.body);
    const isFreeReq = (!pipelineCaller.isAdmin && pipelineCaller.tier === 'free') || Boolean(req.body?.isFreeMode);
    const reqDurationSec = Math.max(1, Number(req.body?.durationSec) || 15);

    if (isFreeReq) {
      if (reqDurationSec > FREE_MAX_DURATION_SEC + 2) {
        res.status(400).json({
          ok: false,
          error: `Free Mode တွင် ဗီဒီယို ၁ ပုဒ်လျှင် အများဆုံး 2:30 မိနစ် (${FREE_MAX_DURATION_SEC}s) အထိသာ ရပါသည်။`,
          error_en: `Free Mode limit is max 2:30 minutes (${FREE_MAX_DURATION_SEC}s) per video.`
        });
        return;
      }
      const freeSnap = getUserFreeUsageSnapshot(authUser.userId);
      if (freeSnap.freeRemaining <= 0) {
        res.status(429).json({
          ok: false,
          error: `ယနေ့ Free Mode ကန့်သတ်ချက် (${freeSnap.freeLimit} ပုဒ်) ပြည့်သွားပါပြီ။ Paid Mode (Unlimited) သို့ ပြောင်းလဲအသုံးပြုပါ။`,
          error_en: `Daily Free Mode limit (${freeSnap.freeLimit} videos/day) reached. Please upgrade to Paid Mode (Unlimited).`
        });
        return;
      }
    } else {
      // 100% Server-Side Paid Mode Enforcement (Unlimited usage — 0 credits deducted)
      const balSnap = getEffectiveUserBalance(authUser.userId, authUser.email);
      if (!balSnap.paidMode) {
        res.status(402).json({
          ok: false,
          errorCode: 'PAID_MODE_REQUIRED',
          error:
            'Paid Mode ဖွင့်ထားမှသာ အသုံးပြုနိုင်ပါသည်။ Plans စာမျက်နှာတွင် Paid Mode (Unlimited) ဝယ်ယူအသုံးပြုပါ။',
          error_en:
            'Paid Mode (Unlimited) is required. Please activate Paid Mode from the Plans page.'
        });
        return;
      }
    }

    const suppressTelegram =
      isSyntheticTestUser(authUser.userId, authUser.email) ||
      req.headers['x-test-suppress-telegram'] === '1';

    const finalizePaidModeCompletion = (payload: Record<string, any>) => {
      if (isFreeReq) {
        const freeSnapAfter = recordUserFreeUsage(authUser.userId);
        payload.server_deducted = true;
        payload.is_free_mode = true;
        payload.free_remaining = freeSnapAfter.freeRemaining;
        payload.free_limit = freeSnapAfter.freeLimit;
        return;
      }
      const effectiveDur = Math.max(1, Number(payload?.duration_sec) || reqDurationSec);
      const usageAfter = recordUserPaidUsage(authUser.userId);
      payload.server_deducted = true;
      payload.server_credits_deducted = 0;
      payload.is_paid_mode = true;
      payload.unlimited = true;
      payload.paid_videos_today = usageAfter.paidVideosToday;
      payload.total_paid_videos = usageAfter.totalPaidVideos;

      if (!suppressTelegram) {
        const modeLabel = req.body?.isSttOnly
          ? 'Auto Subtitles (STT)'
          : req.body?.mode === 'translate'
            ? 'Paid Translate'
            : 'Paid Recap';
        notifyPaidModeVideoGenerated({
          userId: authUser.userId,
          email: authUser.email,
          name: authUser.name,
          durationSec: effectiveDur,
          modeLabel,
          usage: usageAfter
        }).catch(() => {});
      }
    };

    if (!pipelineCaller.isAdmin && pipelineCaller.userGeminiKeys.length === 0) {
      res.status(403).json({
        ok: false,
        errorCode: 'OWN_API_KEY_REQUIRED',
        error:
          'Settings (/settings) ထဲတွင် သင့်ကိုယ်ပိုင် Gemini API Key ထည့်သွင်းပြီးမှ စတင်ပါ။ (Free Mod 2 ခု / Pro 5 ခု / Pro Max 10 ခု ထည့်နိုင်ပြီး Limit ပြည့်လျှင် အလိုအလျောက်လှည့်သုံးပေးပါမည်)။',
        error_en: 'Please add your own Gemini API Key in Settings before generating.'
      });
      return;
    }

    pruneOldRecapJobs();
    const startTime = Date.now();
    const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const asyncMode = Boolean(req.body?.asyncMode);

    if (asyncMode) {
      const initialJob: RecapGenerationJobState = {
        jobId,
        status: 'processing',
        progress: 38,
        stageMessage: 'Preparing video & extracting audio...',
        createdAt: Date.now()
      };
      recapGenerationJobs.set(jobId, initialJob);
      saveRecapJobStatusToDisk(initialJob);

      void (async () => {
        try {
          const outcome = await runRecapAssetGenerationPipeline(
            jobId,
            startTime,
            req.body,
            (pct, msg) => {
              const cur = recapGenerationJobs.get(jobId);
              if (cur && cur.status === 'processing') {
                cur.progress = pct;
                cur.stageMessage = msg;
                saveRecapJobStatusToDisk(cur);
              }
            },
            pipelineCaller
          );
          const cur = recapGenerationJobs.get(jobId);
          if (!cur) return;
          if (outcome.ok) {
            finalizePaidModeCompletion(outcome.payload);
            cur.status = 'done';
            cur.progress = 100;
            cur.stageMessage = 'Done!';
            cur.result = outcome.payload;
          } else {
            cur.status = 'error';
            cur.error = outcome.error;
            cur.errorEn = outcome.errorEn;
            cur.errorCode = outcome.errorCode;
          }
          saveRecapJobStatusToDisk(cur);
        } catch (err) {
          const cur = recapGenerationJobs.get(jobId);
          if (cur) {
            cur.status = 'error';
            cur.error = err instanceof Error ? err.message : 'Failed to generate recap assets';
            saveRecapJobStatusToDisk(cur);
          }
        }
      })();

      res.json({
        ok: true,
        async: true,
        job_id: jobId,
        status: 'processing',
        progress: 38,
        stage_message: initialJob.stageMessage
      });
      return;
    }

    try {
      const outcome = await runRecapAssetGenerationPipeline(
        jobId,
        startTime,
        req.body,
        () => {},
        pipelineCaller
      );
      if (!outcome.ok) {
        res.status(outcome.statusCode).json({
          ok: false,
          error: outcome.error,
          error_en: outcome.errorEn,
          error_code: outcome.errorCode
        });
        return;
      }
      finalizePaidModeCompletion(outcome.payload);
      res.json(outcome.payload);
    } catch (error) {
      console.error('Error in /api/recap/free/generate-assets:', error);
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Failed to generate recap assets'
      });
    }
  });

  // Shared helper for Thumbnail Studio routes: locate cached server video & extract up to 6 scan keyframes
  const resolveServerVideoPathForThumbnail = (
    jobId?: string | null,
    localUploadId?: string | null
  ): string | null => {
    const safeJob = String(jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const safeLoc = String(localUploadId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const candidatePaths = [
      safeJob ? path.join(JOBS_TEMP_DIR, `${safeJob}_input.mp4`) : '',
      safeLoc ? path.join(JOBS_TEMP_DIR, `${safeLoc}_upload.mp4`) : '',
      safeJob ? path.join(JOBS_TEMP_DIR, `${safeJob}_recap.mp4`) : '',
      safeJob ? path.join(JOBS_TEMP_DIR, `${safeJob}_preview.mp4`) : ''
    ].filter((p) => Boolean(p) && fs.existsSync(p));
    return candidatePaths[0] || null;
  };

  const extractServerScanFrames = async (
    srcVideo: string,
    durationSecHint: number,
    count: number
  ): Promise<
    Array<{
      id: string;
      label: string;
      timeSec: number;
      dataUrl: string;
      mimeType: string;
      base64: string;
    }>
  > => {
    let dur = Math.max(4, Number(durationSecHint) || 30);
    try {
      const probeRes = await execFileAsync('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        srcVideo
      ]);
      const parsedDur = parseFloat(String(probeRes.stdout || '').trim());
      if (Number.isFinite(parsedDur) && parsedDur > 1) dur = parsedDur;
    } catch {}

    const safeCount = Math.max(3, Math.min(6, Math.floor(count || 6)));
    const fracs =
      safeCount >= 6
        ? [0.06, 0.18, 0.34, 0.52, 0.7, 0.86]
        : [0.16, 0.5, 0.82];
    const labels =
      safeCount >= 6
        ? ['Opening Title', 'Hero Hook', 'Early Drama', 'Turning Point', 'High Tension', 'Climax Scene']
        : ['Opening Hook', 'Turning Point', 'Climax Scene'];

    const frames: Array<{
      id: string;
      label: string;
      timeSec: number;
      dataUrl: string;
      mimeType: string;
      base64: string;
    }> = [];
    const reqTag = `thscan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    for (let i = 0; i < fracs.length; i++) {
      const ts = Math.max(0.25, Math.min(Math.max(1, dur) - 0.35, dur * fracs[i]));
      const outImg = path.join(JOBS_TEMP_DIR, `${reqTag}_${i}.jpg`);
      try {
        await execFileAsync('ffmpeg', [
          '-y',
          '-ss',
          ts.toFixed(2),
          '-i',
          srcVideo,
          '-frames:v',
          '1',
          '-vf',
          'scale=720:-2,eq=contrast=1.08:saturation=1.12,unsharp=3:3:0.55',
          '-q:v',
          '2',
          outImg
        ]);
        if (fs.existsSync(outImg)) {
          const buf = fs.readFileSync(outImg);
          if (buf.length > 300) {
            const base64 = buf.toString('base64');
            frames.push({
              id: `srv-frame-${i + 1}`,
              label: labels[i] || `Scene ${i + 1}`,
              timeSec: Math.round(ts),
              mimeType: 'image/jpeg',
              base64,
              dataUrl: `data:image/jpeg;base64,${base64}`
            });
          }
        }
      } catch (ffErr) {
        console.warn(`[extractServerScanFrames] frame ${i} failed:`, ffErr instanceof Error ? ffErr.message : ffErr);
      } finally {
        try {
          if (fs.existsSync(outImg)) fs.unlinkSync(outImg);
        } catch {}
      }
    }
    return frames;
  };

  // Movie Recap Visual Director: scans real video frames + script -> video-accurate Burmese titles, movie title, genre & best hero frames
  app.post('/api/recap/suggest-titles', async (req, res) => {
    const {
      isFreeMode = true,
      allowAllModes = false,
      userGeminiApiKey,
      userGeminiApiKeys,
      scriptText = '',
      cues = [],
      videoTitle = '',
      scriptStyle = 'narrator',
      targetLanguage = 'my',
      partNumber = 1,
      aspectRatio = '9:16',
      referenceFrameDataUrl,
      scanFrames = [],
      jobId,
      localUploadId,
      videoDuration = 30,
      excludeTitles = [],
      regenerate = false
    } = (req.body || {}) as {
      isFreeMode?: boolean;
      allowAllModes?: boolean;
      userGeminiApiKey?: string;
      userGeminiApiKeys?: string[];
      scriptText?: string;
      cues?: Array<{ text: string }>;
      videoTitle?: string;
      scriptStyle?: ScriptStyleId;
      targetLanguage?: TargetLanguageCode;
      partNumber?: number | null;
      aspectRatio?: string;
      referenceFrameDataUrl?: string;
      scanFrames?: Array<{ dataUrl?: string; timeSec?: number; label?: string }>;
      jobId?: string | null;
      localUploadId?: string | null;
      videoDuration?: number;
      excludeTitles?: string[];
      regenerate?: boolean;
    };

    if (isFreeMode && !allowAllModes) {
      res.status(403).json({
        ok: false,
        errorCode: 'PAID_MODE_REQUIRED',
        error: 'Thumbnail Studio ကို Paid Mode တွင်သာ အသုံးပြုနိုင်ပါသည် (Paid Mode သို့ ပြောင်းလဲပြီး အသုံးပြုပါ)။'
      });
      return;
    }
    if (!isFreeMode) {
      const authUser = resolveAuthenticatedUser(req);
      if (!authUser) {
        res.status(401).json({ ok: false, error: 'အကောင့်ဝင်ရောက်ပြီးမှသာ အသုံးပြုနိုင်ပါသည်' });
        return;
      }
      if (isUserBanned(authUser.email, authUser.userId)) {
        clearAuthSessionCookies(res);
        res.status(403).json({ ok: false, banned: true, error: 'ဤအကောင့်ကို Admin မှ ပိတ်ပင်ထားပါသည်။' });
        return;
      }
      const balSnap = getEffectiveUserBalance(authUser.userId, authUser.email);
      if (!balSnap.paidMode) {
        res.status(402).json({
          ok: false,
          errorCode: 'PAID_MODE_REQUIRED',
          error: 'Thumbnail Studio ကို Paid Mode (Unlimited) ဖွင့်ထားမှသာ အသုံးပြုနိုင်ပါသည်။'
        });
        return;
      }
    }

    const normalizedExcluded = Array.isArray(excludeTitles)
      ? excludeTitles
          .map((t) => stripPartSuffixFromTitle(String(t || '').trim()))
          .filter((t) => t.length >= 2)
          .slice(0, 20)
      : [];

    const localBaseline = normalizeDirectorAnalysisResult({
      raw: null,
      scriptText,
      cues,
      rawTitle: videoTitle,
      scriptStyle,
      partNumber,
      aspectRatio
    });

    // When regenerating locally without AI, rotate diverse viral Burmese title variants so user gets fresh options
    const rotateLocalFallbackTitles = (base: ThumbnailDirectorAnalysis): ThumbnailDirectorAnalysis => {
      if (!regenerate && normalizedExcluded.length === 0) return base;
      const excludedSet = new Set(normalizedExcluded.map((t) => t.toLowerCase()));
      const extraPool = [
        'မထင်မှတ်ထားတဲ့ နောက်ကွယ်က လျှို့ဝှက်ဇာတ်ကြောင်း',
        'တစ်ကားလုံး ရင်တထိတ်ထိတ် ကြည့်ရမယ့် အလှည့်အပြောင်း',
        'ဘယ်သူမှ မသိခဲ့တဲ့ ကြောက်မက်ဖွယ် အဖြစ်မှန်',
        'နောက်ဆုံးအချိန်မှာမှ ပေါ်လာတဲ့ လျှို့ဝှက်ချက်ကြီး',
        'အားလုံးကို အံ့သြတုန်လှုပ်သွားစေမယ့် ဇာတ်သိမ်းပိုင်း',
        'ကံကြမ္မာကို ပြောင်းပြန်လှန်ပစ်လိုက်တဲ့ ညတစ်ည',
        'လှည့်ကွက်တွေပြည့်နေတဲ့ စိတ်လှုပ်ရှားဖွယ် ဇာတ်လမ်း',
        'အသက်ရှူမှားလောက်အောင် ပြင်းထန်တဲ့ ထိပ်တိုက်တွေ့ဆုံမှု',
        'အတိတ်ရဲ့ အရိပ်မည်းကြီး ပြန်လည်နိုးထလာတဲ့အခါ',
        'သစ္စာဖောက်မှုနဲ့ လက်စားချေမှုကြားက မုန်တိုင်း'
      ];
      const freshCandidates = [...base.suggested_titles, ...extraPool].filter(
        (t) => !excludedSet.has(t.toLowerCase())
      );
      const uniqueFresh = Array.from(new Set(freshCandidates));
      const picked =
        uniqueFresh.length >= 5
          ? uniqueFresh.slice(0, 5)
          : Array.from(new Set([...uniqueFresh, ...extraPool])).slice(0, 5);
      return {
        ...base,
        suggested_titles: picked,
        selected_title: picked[0] || base.selected_title
      };
    };

    const freeKey = String(userGeminiApiKey || '').trim();
    const cueSummary = Array.isArray(cues)
      ? cues
          .slice(0, 28)
          .map((c) => String(c?.text || '').trim())
          .filter(Boolean)
          .join(' ')
      : '';
    const storyContext = (cueSummary || String(scriptText || '')).trim().slice(0, 3500);

    // Collect up to 6 real video frames (prefer client-extracted scanFrames, else extract directly from server video via FFmpeg)
    type ScanFrameItem = {
      index: number;
      timeSec: number;
      label: string;
      mimeType: string;
      base64: string;
      dataUrl: string;
    };
    const visualFrames: ScanFrameItem[] = [];
    let extractedOnServer = false;

    const pushParsedFrame = (dataUrl: string, timeSec: number, label: string) => {
      if (visualFrames.length >= 6 || typeof dataUrl !== 'string') return;
      const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (match && match[2] && match[2].length > 400 && match[2].length < 1_800_000) {
        visualFrames.push({
          index: visualFrames.length,
          timeSec: Math.max(0, Math.round(Number(timeSec) || 0)),
          label: label || `Frame ${visualFrames.length + 1}`,
          mimeType: match[1] || 'image/jpeg',
          base64: match[2],
          dataUrl
        });
      }
    };

    if (Array.isArray(scanFrames) && scanFrames.length > 0) {
      for (const sf of scanFrames.slice(0, 6)) {
        pushParsedFrame(String(sf?.dataUrl || ''), Number(sf?.timeSec) || 0, String(sf?.label || ''));
      }
    }

    if (visualFrames.length < 2) {
      const serverVideoPath = resolveServerVideoPathForThumbnail(jobId, localUploadId);
      if (serverVideoPath) {
        const srvFrames = await extractServerScanFrames(serverVideoPath, Number(videoDuration) || 30, 6);
        if (srvFrames.length > 0) {
          visualFrames.length = 0;
          extractedOnServer = true;
          srvFrames.forEach((f, idx) => {
            visualFrames.push({
              index: idx,
              timeSec: f.timeSec,
              label: f.label,
              mimeType: f.mimeType,
              base64: f.base64,
              dataUrl: f.dataUrl
            });
          });
        }
      }
    }

    if (visualFrames.length === 0 && typeof referenceFrameDataUrl === 'string') {
      pushParsedFrame(referenceFrameDataUrl, 0, 'Reference Frame');
    }

    // Only skip AI if we have NEITHER story text NOR real video frames to scan
    if (!storyContext && visualFrames.length === 0) {
      res.json({
        ok: true,
        ...localBaseline,
        titles: localBaseline.suggested_titles,
        scannedFrameCount: 0,
        source: 'fallback'
      });
      return;
    }

    const askDirectorWithAi = async (ai: GoogleGenAI): Promise<ThumbnailDirectorAnalysis> => {
      const langInstruction = '100% natural spoken/written Burmese (Myanmar Unicode script ONLY — ZERO English, Chinese, Korean, Thai, or Romanized words)';
      const styleDef = SCRIPT_STYLE_PROMPTS[scriptStyle] || SCRIPT_STYLE_PROMPTS.narrator;
      const frameIndexList = visualFrames
        .map((f) => `Frame ${f.index} (${f.timeSec}s - ${f.label})`)
        .join(', ');

      const directorPrompt = `You are an expert Myanmar Movie Recap Visual Director. Carefully SCAN ALL attached video frames (and read the recap script if provided) exactly like watching the movie clip, then generate hyper-accurate ${langInstruction} movie recap titles and identify the best real video scenes to transform into theatrical movie posters.

${visualFrames.length > 0 ? `Attached video frames scanned in chronological order: ${frameIndexList}` : 'No video frames attached — analyze from script context.'}
Style tone: ${styleDef.labelEn}
${storyContext ? `Recap script / audio context:\n${storyContext}` : 'No script generated yet — rely heavily on visually scanning the attached video frames (characters, expressions, costumes, setting, props, and any on-screen Chinese/English/Korean/Thai movie title cards).'}
${videoTitle ? `\nSource clip filename/hint: ${videoTitle}` : ''}

Strict Video-Scan & Title Rules:
1. VISUAL SCAN FIRST: Inspect every frame carefully. Look for any on-screen movie title cards (e.g. 《怨尸》, Chinese/English/Korean titles, chapter cards), the true genre/setting (e.g., zombie/curse horror, courtroom trial, school principal, action fight, martial arts, crime thriller, romance betrayal), main character appearance, and iconic visual hooks (e.g., blood characters carved on a man's back, courtroom gavel, undead eyes).
2. "original_title": If an actual movie title is visible on screen or identifiable from the clip/script, return it (e.g. "《怨尸》 (Yuàn Shī)" or the exact English/Chinese title); otherwise return "Unknown".
3. "detected_genre_burmese": Short 2-4 word Burmese genre/topic tag based on what is actually in the video (e.g. "သရဲ / ဖုတ်ကောင်", "တရားရုံး / ဒရာမာ", "အက်ရှင် / လျှို့ဝှက်", "ကျိန်စာ / သည်းထိတ်ရင်ဖို").
4. "visual_hook_summary": One brief Burmese phrase describing the strongest iconic visual seen in the frames.
5. "summary_burmese": Write a crisp 2-sentence plot summary in Burmese (Myanmar Unicode) strictly grounded in what happens in the frames/script. Never invent unrelated plot details.
6. "suggested_titles": Provide EXACTLY 5 razor-sharp, plot-specific, click-worthy recap titles written STRICTLY IN BURMESE ONLY (${langInstruction}) tailored to THIS exact video's characters, setting, and central hook (like a real viral Myanmar movie recap creator: mix a direct punchy Burmese title, a vivid visual-hook title like "ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ", and a character-conflict title). STRICT BURMESE-ONLY RULE: Every single one of the 5 titles MUST use Myanmar Unicode script ONLY — NEVER include English, Chinese, Thai, Korean, or Latin words/brackets inside any of the 5 titles, even if the video or script is in another language. NEVER output generic boilerplate like "မထင်မှတ်ထားတဲ့ ဇာတ်လမ်း". Keep each title punchy (under 14 words, ideal for a movie poster headline). DO NOT put "အပိုင်း (၁)" or "Part 1" inside the titles.${
        normalizedExcluded.length > 0 || regenerate
          ? `\n   IMPORTANT REGENERATION RULE: Generate 5 COMPLETELY NEW, FRESH, CREATIVE Burmese-only titles! Do NOT repeat or slightly reword any of these previously rejected titles: ${normalizedExcluded.map((t) => `"${t}"`).join(', ') || '(invent 5 brand-new viral Burmese alternatives)'}.`
          : ''
      }
7. "selected_title": Choose the single strongest, most poster-worthy Burmese-only headline from your 5 suggested_titles (Myanmar Unicode ONLY).
8. "best_frame_indices": Pick 3 distinct integer indices (0 to ${Math.max(0, visualFrames.length - 1)}) from the attached frames that showcase the BEST iconic hero character / dramatic focal scene to turn into a movie poster. Strongly avoid black frames, blurry transitions, or pure text-only title cards — prefer clear, intense character/scene shots!
9. "scene_descriptions_en": Write 3 ultra-specific PHOTOREALISTIC LIVE-ACTION film photography descriptions matching each of your 3 chosen scenes (in the same order as best_frame_indices) — describe the REAL person's appearance, pose, clothing, iconic physical marks/props (e.g. cracked skin, crimson characters on bare back, courtroom bench, hospital corridor), and exact setting visible in that frame, plus realistic 35mm theatrical lighting and subtle sparks. NEVER output abstract metaphors (like umbrella in rain, cartoon silhouettes, or fantasy flames) and NEVER mention copyrighted movie/actor names.`;

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      for (const vf of visualFrames) {
        parts.push({ text: `[Frame ${vf.index} at ${vf.timeSec}s]` });
        parts.push({
          inlineData: {
            mimeType: vf.mimeType,
            data: vf.base64
          }
        });
      }
      parts.push({ text: directorPrompt });

      const directorSchema = {
        type: Type.OBJECT,
        properties: {
          original_title: { type: Type.STRING },
          detected_genre_burmese: { type: Type.STRING },
          visual_hook_summary: { type: Type.STRING },
          summary_burmese: { type: Type.STRING },
          suggested_titles: {
            type: Type.ARRAY,
            items: { type: Type.STRING }
          },
          selected_title: { type: Type.STRING },
          best_frame_indices: {
            type: Type.ARRAY,
            items: { type: Type.INTEGER }
          },
          scene_descriptions_en: {
            type: Type.ARRAY,
            items: { type: Type.STRING }
          }
        },
        required: [
          'original_title',
          'detected_genre_burmese',
          'summary_burmese',
          'suggested_titles',
          'selected_title',
          'best_frame_indices',
          'scene_descriptions_en'
        ]
      };

      const callModel = async (modelName: string) =>
        Promise.race([
          ai.models.generateContent({
            model: modelName,
            contents: { parts },
            config: {
              responseMimeType: 'application/json',
              responseSchema: directorSchema
            }
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Director video-scan analysis timeout')), 28000)
          )
        ]);

      let resp;
      try {
        resp = await callModel('gemini-4-hydrogen');
      } catch (primaryErr) {
        const msg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
          resp = await callModel('gemini-3.8-flash');
        } else {
          throw primaryErr;
        }
      }

      const parsed = JSON.parse(resp.text || '{}') as Partial<ThumbnailDirectorAnalysis>;
      return normalizeDirectorAnalysisResult({
        raw: parsed,
        scriptText,
        cues,
        rawTitle: videoTitle,
        scriptStyle,
        partNumber,
        aspectRatio
      });
    };

    try {
      const titleCaller = resolveCallerPlanAndKeys(req, { userGeminiApiKey, userGeminiApiKeys });
      let aiResult: ThumbnailDirectorAnalysis | null = null;
      if (titleCaller.userGeminiKeys.length > 0) {
        const userTitleRun = await executeWithUserGeminiKeys(titleCaller.userGeminiKeys, (ai) =>
          askDirectorWithAi(ai)
        );
        if (userTitleRun?.result) {
          aiResult = userTitleRun.result;
        }
      } else if (titleCaller.isAdmin) {
        const poolRes = await executeWithGeminiKeyPool((ai) => askDirectorWithAi(ai));
        if (poolRes?.result) {
          aiResult = poolRes.result;
        }
      }

      if (!aiResult && storyContext) {
        const cfCfg = loadCloudflareWorkersAiConfig();
        if (cfCfg) {
          try {
            const cfDirectorResp = await fetch(
              buildWorkersAiRunUrl(cfCfg.accountId, '@cf/meta/llama-3.3-70b-instruct-fp8-fast'),
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${cfCfg.apiToken}`,
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  messages: [
                    {
                      role: 'system',
                      content:
                        'You are an expert Myanmar Movie Recap Director. Return ONLY valid JSON with keys: original_title, detected_genre_burmese, summary_burmese, suggested_titles (array of EXACTLY 5 catchy natural Burmese-ONLY titles in Myanmar Unicode under 14 words, ZERO English/Chinese/Latin words, NO "အပိုင်း" suffix), selected_title (Myanmar Unicode ONLY), scene_descriptions_en (array of 3 specific photorealistic live-action English film still descriptions grounded strictly in the story — NO cartoons, NO umbrellas, NO unrelated scenes).'
                    },
                    {
                      role: 'user',
                      content: `Analyze this movie recap script and return the JSON:\n${storyContext.slice(0, 2600)}`
                    }
                  ],
                  max_tokens: 900
                }),
                signal: AbortSignal.timeout(18000)
              }
            );
            if (cfDirectorResp.ok) {
              const cfJson = (await cfDirectorResp.json().catch(() => null)) as {
                result?: { response?: unknown };
              } | null;
              const rawCf = cfJson?.result?.response;
              const parsedCf =
                rawCf && typeof rawCf === 'object'
                  ? (rawCf as Partial<ThumbnailDirectorAnalysis>)
                  : typeof rawCf === 'string'
                    ? (JSON.parse(
                        rawCf.replace(/^```json\s*/i, '').replace(/```$/i, '').trim()
                      ) as Partial<ThumbnailDirectorAnalysis>)
                    : null;
              if (parsedCf && Array.isArray(parsedCf.suggested_titles) && parsedCf.suggested_titles.length > 0) {
                aiResult = normalizeDirectorAnalysisResult({
                  raw: parsedCf,
                  scriptText,
                  cues,
                  rawTitle: videoTitle,
                  scriptStyle,
                  partNumber,
                  aspectRatio
                });
              }
            }
          } catch (cfErr) {
            console.warn(
              '[suggest-titles] Cloudflare Llama director fallback skipped:',
              cfErr instanceof Error ? cfErr.message : cfErr
            );
          }
        }
      }

      if (aiResult) {
        const selectedFrames =
          extractedOnServer && visualFrames.length > 0
            ? selectBestFramesByIndices(
                visualFrames.map((f, idx) => ({
                  id: `srv-scan-${idx + 1}`,
                  label: f.label,
                  timeSec: f.timeSec,
                  dataUrl: f.dataUrl
                })),
                aiResult.best_frame_indices
              )
            : undefined;

        res.json({
          ok: true,
          ...aiResult,
          titles: aiResult.suggested_titles,
          scannedFrameCount: visualFrames.length,
          selected_frames: selectedFrames,
          source: 'gemini'
        });
        return;
      }
    } catch (err) {
      console.warn(
        '[suggest-titles] Falling back to local director titles:',
        err instanceof Error ? err.message : err
      );
    }

    const finalFallback = rotateLocalFallbackTitles(localBaseline);
    res.json({
      ok: true,
      ...finalFallback,
      titles: finalFallback.suggested_titles,
      scannedFrameCount: visualFrames.length,
      source: 'fallback'
    });
  });

  // Prepend a user-uploaded Thumbnail image cleanly to the front of ANY finished recap MP4 (all modes)
  app.post('/api/recap/prepend-thumbnail', async (req, res) => {
    const {
      videoUrl = '',
      filename = '',
      thumbnailDataUrl = '',
      fitMode = 'crop',
      introDurationSec = 1.5,
      aspectRatio = 'original'
    } = (req.body || {}) as {
      videoUrl?: string;
      filename?: string;
      thumbnailDataUrl?: string;
      fitMode?: ThumbnailPrependFitMode;
      introDurationSec?: number;
      aspectRatio?: string;
    };

    const safeVideoName = parseSafeLocalVideoFilename(videoUrl || filename);
    if (!safeVideoName) {
      res.status(400).json({
        ok: false,
        error: 'Valid local recap MP4 filename or URL is required.'
      });
      return;
    }

    const srcVideoPath = path.join(JOBS_TEMP_DIR, safeVideoName);
    if (!fs.existsSync(srcVideoPath)) {
      res.status(404).json({
        ok: false,
        error: 'Recap MP4 file not found on server (it may have expired). Please regenerate or re-export.'
      });
      return;
    }

    const imgMatch = String(thumbnailDataUrl || '').match(
      /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i
    );
    if (!imgMatch) {
      res.status(400).json({
        ok: false,
        error: 'Please upload a valid PNG, JPG, or WebP thumbnail image.'
      });
      return;
    }

    const imgExt = imgMatch[1].toLowerCase() === 'jpeg' ? 'jpg' : imgMatch[1].toLowerCase();
    const imgBuf = Buffer.from(imgMatch[2].replace(/\s+/g, ''), 'base64');
    if (imgBuf.length < 200 || imgBuf.length > 25 * 1024 * 1024) {
      res.status(400).json({
        ok: false,
        error: 'Thumbnail image size must be between 200 bytes and 25 MB.'
      });
      return;
    }

    const reqTag = `thumbcover_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const tempThumbPath = path.join(JOBS_TEMP_DIR, `${reqTag}_img.${imgExt}`);
    const outFilename = `${reqTag}.mp4`;
    const outVideoPath = path.join(JOBS_TEMP_DIR, outFilename);

    try {
      fs.writeFileSync(tempThumbPath, imgBuf);

      const srcMeta = await probeVideoDimensions(srcVideoPath);
      const { width: targetW, height: targetH } = resolveThumbnailPrependDimensions({
        srcW: srcMeta.width,
        srcH: srcMeta.height,
        targetAspectRatio: aspectRatio
      });
      const safeFitMode: ThumbnailPrependFitMode = fitMode === 'pad' ? 'pad' : 'crop';
      const safeIntroDur = clampThumbnailIntroDuration(introDurationSec);

      const { filterComplex, videoMap, audioMap } = buildThumbnailPrependFfmpegFilter({
        targetW,
        targetH,
        targetFps: 30,
        introDurationSec: safeIntroDur,
        fitMode: safeFitMode,
        hasMainAudio: srcMeta.hasAudio
      });

      const ffArgs: string[] = [
        '-y',
        '-loop',
        '1',
        '-t',
        String(safeIntroDur),
        '-i',
        tempThumbPath,
        '-i',
        srcVideoPath,
        '-filter_complex',
        filterComplex,
        '-map',
        videoMap
      ];
      if (audioMap) {
        ffArgs.push('-map', audioMap);
      }
      ffArgs.push(
        '-threads',
        '2',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-max_muxing_queue_size',
        '1024',
        '-movflags',
        '+faststart'
      );
      if (audioMap) {
        ffArgs.push('-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
      } else {
        ffArgs.push('-an');
      }
      ffArgs.push(outVideoPath);

      await execFileAsync('ffmpeg', ffArgs, { timeout: 240_000, maxBuffer: 16 * 1024 * 1024 });

      if (!fs.existsSync(outVideoPath) || fs.statSync(outVideoPath).size < 1024) {
        throw new Error('Merged thumbnail MP4 output was empty.');
      }

      const outMeta = await probeVideoDimensions(outVideoPath);
      res.json({
        ok: true,
        outputVideoUrl: `/api/recap/video/${encodeURIComponent(outFilename)}`,
        filename: outFilename,
        width: outMeta.width,
        height: outMeta.height,
        durationSec: outMeta.durationSec,
        introDurationSec: safeIntroDur,
        hasAudio: outMeta.hasAudio
      });
    } catch (err) {
      console.error('[prepend-thumbnail] FFmpeg merge failed:', err);
      try {
        if (fs.existsSync(outVideoPath)) fs.unlinkSync(outVideoPath);
      } catch {}
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error
            ? `Thumbnail + Video merge failed: ${err.message.slice(0, 220)}`
            : 'Thumbnail + Video merge failed.'
      });
    } finally {
      try {
        if (fs.existsSync(tempThumbPath)) fs.unlinkSync(tempThumbPath);
      } catch {}
    }
  });

  // Generate 3 dramatic AI Movie Poster artworks by transforming REAL video scenes via Gemini Image-to-Image (strictly Free Key vs Credit Pool isolated)
  app.post('/api/recap/generate-poster-art', async (req, res) => {
    const {
      isFreeMode = true,
      userGeminiApiKey,
      userGeminiApiKeys,
      sceneDescriptionsEn = [],
      selectedTitle = '',
      partNumber = 1,
      aspectRatio = '9:16',
      highQuality = false,
      directPromptWithText = false,
      customPrompt,
      referenceFrames = [],
      localUploadId,
      jobId
    } = (req.body || {}) as {
      isFreeMode?: boolean;
      userGeminiApiKey?: string;
      userGeminiApiKeys?: string[];
      sceneDescriptionsEn?: string[];
      selectedTitle?: string;
      partNumber?: number | null;
      aspectRatio?: string;
      highQuality?: boolean;
      directPromptWithText?: boolean;
      customPrompt?: string;
      referenceFrames?: string[];
      localUploadId?: string;
      jobId?: string | null;
    };

    if (isFreeMode) {
      res.status(403).json({
        ok: false,
        errorCode: 'PAID_MODE_REQUIRED',
        error: 'AI Movie Poster & Thumbnail Studio ကို Paid Mode တွင်သာ အသုံးပြုနိုင်ပါသည် (Paid Mode သို့ ပြောင်းလဲပြီး အသုံးပြုပါ)။'
      });
      return;
    }
    {
      const authUser = resolveAuthenticatedUser(req);
      if (!authUser) {
        res.status(401).json({ ok: false, error: 'အကောင့်ဝင်ရောက်ပြီးမှသာ အသုံးပြုနိုင်ပါသည်' });
        return;
      }
      if (isUserBanned(authUser.email, authUser.userId)) {
        clearAuthSessionCookies(res);
        res.status(403).json({ ok: false, banned: true, error: 'ဤအကောင့်ကို Admin မှ ပိတ်ပင်ထားပါသည်။' });
        return;
      }
      const balSnap = getEffectiveUserBalance(authUser.userId, authUser.email);
      if (!balSnap.paidMode) {
        res.status(402).json({
          ok: false,
          errorCode: 'PAID_MODE_REQUIRED',
          error: 'AI Movie Poster & Thumbnail Studio ကို Paid Mode (Unlimited) ဖွင့်ထားမှသာ အသုံးပြုနိုင်ပါသည်။'
        });
        return;
      }
    }

    const freeKey = String(userGeminiApiKey || '').trim();
    const validRatio =
      aspectRatio === '16:9' ||
      aspectRatio === '1:1' ||
      aspectRatio === '4:3' ||
      aspectRatio === '3:4'
        ? aspectRatio
        : '9:16';

    const fallbackScenes = [
      'dramatic hero character from the reference video scene with intense theatrical lighting, razor-sharp focus, glowing crimson tension highlights and drifting orange embers',
      'high-contrast dramatic turning point from the reference scene with golden amber rim lighting, rich shadow depth, and cinematic suspense',
      'moody atmospheric climax frame from the reference scene with cold teal-and-crimson chiaroscuro spotlight, crisp character detail, and glowing sparks'
    ];
    const scenes = [0, 1, 2].map(
      (i) => String(sceneDescriptionsEn[i] || '').trim() || fallbackScenes[i]
    );
    const styleVariants: Array<'crimson_corridor' | 'golden_drama' | 'dark_mystery'> = [
      'crimson_corridor',
      'golden_drama',
      'dark_mystery'
    ];
    const labels = ['AI Hero Scene Poster', 'Dramatic Turning Poster', 'Climax Scene Poster'];
    const primaryModelId = highQuality ? 'gemini-nano-banana-2.1' : 'gemini-3.1-flash-lite-image';

    const dimsByRatio: Record<string, { w: number; h: number }> = {
      '9:16': { w: 540, h: 960 },
      '16:9': { w: 960, h: 540 },
      '1:1': { w: 768, h: 768 },
      '3:4': { w: 600, h: 800 },
      '4:3': { w: 800, h: 600 }
    };
    const posterDims = dimsByRatio[validRatio] || dimsByRatio['9:16'];

    // Resolve up to 3 REAL video reference frames (from client referenceFrames or server FFmpeg)
    type RefImage = { mimeType: string; data: string; buf: Buffer };
    const resolvedRefFrames: Array<RefImage | null> = [null, null, null];
    if (Array.isArray(referenceFrames)) {
      referenceFrames.slice(0, 3).forEach((rawUrl, idx) => {
        if (typeof rawUrl !== 'string') return;
        const match = rawUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (match && match[2] && match[2].length > 2000 && match[2].length < 3_000_000) {
          resolvedRefFrames[idx] = {
            mimeType: match[1] || 'image/jpeg',
            data: match[2],
            buf: Buffer.from(match[2], 'base64')
          };
        }
      });
    }

    if (!resolvedRefFrames.some(Boolean)) {
      const serverVideoPath = resolveServerVideoPathForThumbnail(jobId, localUploadId);
      if (serverVideoPath) {
        const srvFrames = await extractServerScanFrames(serverVideoPath, 30, 3);
        srvFrames.slice(0, 3).forEach((f, idx) => {
          resolvedRefFrames[idx] = {
            mimeType: f.mimeType,
            data: f.base64,
            buf: Buffer.from(f.base64, 'base64')
          };
        });
      }
    }

    // Ensure if at least 1 real frame exists, all 3 slots have a real scene reference
    const firstValidRef = resolvedRefFrames.find(Boolean) || null;
    if (firstValidRef) {
      for (let i = 0; i < 3; i++) {
        if (!resolvedRefFrames[i]) resolvedRefFrames[i] = firstValidRef;
      }
    }
    const hasRealVideoReference = Boolean(firstValidRef);

    // Theatrical real-scene cinema enhancer (preserves actual movie character & adds dramatic poster lighting + dark top headroom)
    const enhanceRealFrameToCinemaPoster = async (
      ref: RefImage,
      idx: number
    ): Promise<string | null> => {
      const tag = `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      const inImg = path.join(JOBS_TEMP_DIR, `scref_in_${tag}.jpg`);
      const outImg = path.join(JOBS_TEMP_DIR, `scref_out_${tag}.jpg`);
      try {
        fs.writeFileSync(inImg, ref.buf);
        const { w, h } = posterDims;
        const isVertical = h > w;
        const zoomScale = idx === 1 ? 1.16 : idx === 2 ? 1.22 : 1.1;
        const zw = Math.round(w * zoomScale);
        const zh = Math.round(h * zoomScale);
        // Shift crop slightly upward/downward so the hero character sits prominently in the lower 2/3 below the 3D title
        const cropYExpr = isVertical
          ? idx === 0
            ? '(ih-oh)*0.22'
            : idx === 1
              ? '(ih-oh)*0.35'
              : '(ih-oh)*0.18'
          : '(ih-oh)/2';
        const colorGrades = [
          'eq=contrast=1.28:saturation=1.26:brightness=-0.04,colorbalance=rs=0.14:gs=-0.03:bs=-0.06:rh=0.15:bh=0.06,unsharp=5:5:1.05,vignette=PI/3.1',
          'eq=contrast=1.26:saturation=1.34:brightness=-0.04,colorbalance=rs=0.22:gs=0.06:bs=-0.14:rh=0.18:gh=0.04,unsharp=5:5:1.0,vignette=PI/3.0',
          'eq=contrast=1.32:saturation=1.18:brightness=-0.05,colorbalance=rs=-0.08:gs=0.05:bs=0.20:rh=0.06:bh=0.18,unsharp=5:5:1.0,vignette=PI/3.0'
        ];
        const vf = `scale=${zw}:${zh}:force_original_aspect_ratio=increase,crop=${w}:${h}:(iw-${w})/2:${cropYExpr},${colorGrades[idx % colorGrades.length]}`;
        await execFileAsync('ffmpeg', [
          '-y',
          '-i',
          inImg,
          '-frames:v',
          '1',
          '-vf',
          vf,
          '-q:v',
          '2',
          outImg
        ]);
        if (!fs.existsSync(outImg)) return null;
        const buf = fs.readFileSync(outImg);
        if (buf.length < 1500) return null;
        return `data:image/jpeg;base64,${buf.toString('base64')}`;
      } catch {
        return null;
      } finally {
        try {
          if (fs.existsSync(inImg)) fs.unlinkSync(inImg);
          if (fs.existsSync(outImg)) fs.unlinkSync(outImg);
        } catch {}
      }
    };

    const generateCloudflareFluxPoster = async (
      idx: number
    ): Promise<{ dataUrl: string; buf: Buffer; mime: string; modelUsed: string; usedImg2Img: boolean } | null> => {
      const cfCfg = loadCloudflareWorkersAiConfig();
      if (!cfCfg) return null;
      const { w, h } = posterDims;
      // Cloudflare FLUX-2 & Leonardo support exact 9:16 (576x1024), 16:9 (1024x576), 1:1 (768x768) multiples of 64
      const cfW = Math.max(512, Math.min(1024, Math.round(w / 64) * 64));
      const cfH = Math.max(512, Math.min(1024, Math.round(h / 64) * 64));
      const refImg = resolvedRefFrames[idx];

      const img2imgPrompt = refImg
        ? buildSceneTransformPosterPrompt({
            sceneDescriptionEn: scenes[idx],
            aspectRatio: validRatio,
            styleVariant: styleVariants[idx],
            directPromptWithText: false
          })
            .replace(/\s+/g, ' ')
            .slice(0, 950)
        : '';

      const cleanArtPrompt = buildCleanPosterArtworkPrompt({
        sceneDescriptionEn: scenes[idx],
        aspectRatio: validRatio,
        styleVariant: styleVariants[idx]
      })
        .replace(/\s+/g, ' ')
        .slice(0, 950);

      const parseCfImageResponse = async (
        resp: Response
      ): Promise<{ imgBuf: Buffer; mime: string } | null> => {
        if (!resp.ok) return null;
        const ct = String(resp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) {
          const json = (await resp.json().catch(() => null)) as {
            result?: { image?: string };
            image?: string;
          } | null;
          const b64 = json?.result?.image || json?.image || '';
          if (b64 && b64.length > 5000) {
            return {
              imgBuf: Buffer.from(b64, 'base64'),
              mime: b64.startsWith('iVBOR') ? 'image/png' : 'image/jpeg'
            };
          }
        } else if (ct.startsWith('image/')) {
          const arr = Buffer.from(await resp.arrayBuffer());
          if (arr.length > 10000) {
            return {
              imgBuf: arr,
              mime: ct.split(';')[0].trim() || 'image/jpeg'
            };
          }
        }
        return null;
      };

      // 1. Primary: FLUX-2 (multipart/form-data) — supports TRUE Image-to-Image (`input_image_0`) preserving the real video character & scene!
      const flux2Models = highQuality
        ? ['@cf/black-forest-labs/flux-2-klein-9b', '@cf/black-forest-labs/flux-2-dev']
        : ['@cf/black-forest-labs/flux-2-klein-9b'];
      for (const flux2Model of flux2Models) {
        try {
          const fd = new FormData();
          fd.append('prompt', refImg ? img2imgPrompt : cleanArtPrompt);
          fd.append('width', String(cfW));
          fd.append('height', String(cfH));
          fd.append('steps', flux2Model.includes('dev') ? '8' : '4');
          if (refImg) {
            fd.append(
              'input_image_0',
              new Blob([new Uint8Array(refImg.buf)], { type: refImg.mimeType || 'image/jpeg' }),
              `scene_${idx}.jpg`
            );
          }
          const resp = await fetch(buildWorkersAiRunUrl(cfCfg.accountId, flux2Model), {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfCfg.apiToken}`
            },
            body: fd,
            signal: AbortSignal.timeout(32000)
          });
          const parsed = await parseCfImageResponse(resp);
          if (parsed) {
            return {
              dataUrl: `data:${parsed.mime};base64,${parsed.imgBuf.toString('base64')}`,
              buf: parsed.imgBuf,
              mime: parsed.mime,
              modelUsed: flux2Model,
              usedImg2Img: Boolean(refImg)
            };
          }
        } catch {}
      }

      // 2. Secondary: Leonardo Lucid Origin & Phoenix 1.0 (ultra-photorealistic 9:16 cinema photography, never cartoon SDXL-Lightning)
      for (const leoModel of ['@cf/leonardo/lucid-origin', '@cf/leonardo/phoenix-1.0']) {
        try {
          const resp = await fetch(buildWorkersAiRunUrl(cfCfg.accountId, leoModel), {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfCfg.apiToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              prompt: cleanArtPrompt,
              width: cfW,
              height: cfH,
              num_steps: 20
            }),
            signal: AbortSignal.timeout(30000)
          });
          const parsed = await parseCfImageResponse(resp);
          if (parsed) {
            return {
              dataUrl: `data:${parsed.mime};base64,${parsed.imgBuf.toString('base64')}`,
              buf: parsed.imgBuf,
              mime: parsed.mime,
              modelUsed: leoModel,
              usedImg2Img: false
            };
          }
        } catch {}
      }

      return null;
    };

    const generateFreePublicAiPoster = async (
      idx: number
    ): Promise<{ dataUrl: string; buf: Buffer; mime: string } | null> => {
      const { w, h } = posterDims;
      const cleanArtPrompt = buildCleanPosterArtworkPrompt({
        sceneDescriptionEn: scenes[idx],
        aspectRatio: validRatio,
        styleVariant: styleVariants[idx]
      })
        .replace(/\s+/g, ' ')
        .slice(0, 380);
      const seed = Math.floor(1000 + Math.random() * 900000) + idx * 137;
      for (const pollModel of ['flux', 'zimage']) {
        try {
          const targetUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(
            cleanArtPrompt
          )}?width=${w}&height=${h}&model=${encodeURIComponent(pollModel)}&nologo=true&seed=${seed}`;
          const resp = await fetch(targetUrl, {
            headers: {
              Accept: 'image/*',
              'User-Agent': 'TTAK-Movie-Recap-Poster/1.0'
            },
            signal: AbortSignal.timeout(22000)
          });
          // Strictly require HTTP 200 (never accept 402/429 placeholder banners)
          if (resp.status !== 200) continue;
          const ct = String(resp.headers.get('content-type') || '').toLowerCase();
          if (!ct.startsWith('image/')) continue;
          const arr = Buffer.from(await resp.arrayBuffer());
          if (arr.length < 22000) continue;
          const mime = ct.split(';')[0].trim() || 'image/jpeg';
          const rawImg = path.join(JOBS_TEMP_DIR, `poll_raw_${Date.now()}_${idx}.jpg`);
          const cleanImg = path.join(JOBS_TEMP_DIR, `poll_clean_${Date.now()}_${idx}.jpg`);
          let finalBuf: Buffer = arr;
          try {
            fs.writeFileSync(rawImg, arr);
            await execFileAsync('ffmpeg', [
              '-y',
              '-i',
              rawImg,
              '-frames:v',
              '1',
              '-vf',
              `crop=iw*0.92:ih*0.92:iw*0.04:0,scale=${w}:${h}`,
              '-q:v',
              '2',
              cleanImg
            ]);
            if (fs.existsSync(cleanImg)) {
              const cBuf = fs.readFileSync(cleanImg);
              if (cBuf.length > 5000) {
                finalBuf = cBuf;
              }
            }
          } catch {
          } finally {
            try {
              if (fs.existsSync(rawImg)) fs.unlinkSync(rawImg);
              if (fs.existsSync(cleanImg)) fs.unlinkSync(cleanImg);
            } catch {}
          }
          return {
            dataUrl: `data:${mime};base64,${finalBuf.toString('base64')}`,
            buf: finalBuf,
            mime
          };
        } catch {}
      }
      return null;
    };

    const runFallbackHollywoodPosterBatch = async (): Promise<{
      frames: Array<{
        id: string;
        label: string;
        timeSec: number;
        dataUrl: string;
        isAiPoster: boolean;
      }>;
      provider: 'cloudflare-flux' | 'free-ai-poster' | 'cinema-scene-poster';
      model: string;
    }> => {
      // Tier 2: Cloudflare Workers AI FLUX-2 Image-to-Image (@cf/black-forest-labs/flux-2-klein-9b) + Leonardo Photorealistic Cinema
      if (loadCloudflareWorkersAiConfig()) {
        const cfSettled = await Promise.allSettled([
          generateCloudflareFluxPoster(0),
          generateCloudflareFluxPoster(1),
          generateCloudflareFluxPoster(2)
        ]);
        let detectedCfModel = '@cf/black-forest-labs/flux-2-klein-9b';
        const cfFrames = cfSettled
          .map((item, idx) => {
            if (item.status === 'fulfilled' && item.value?.dataUrl) {
              detectedCfModel = item.value.modelUsed || detectedCfModel;
              return {
                id: `ai-poster-${idx + 1}`,
                label: labels[idx],
                timeSec: 0,
                dataUrl: item.value.dataUrl,
                isAiPoster: true
              };
            }
            return null;
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        if (cfFrames.length > 0) {
          // Fill any missing slots with cinema-enhanced real video scenes if available
          for (let idx = 0; idx < 3 && cfFrames.length < 3; idx++) {
            const ref = resolvedRefFrames[idx];
            if (!ref) continue;
            const enhanced = await enhanceRealFrameToCinemaPoster(ref, idx);
            if (enhanced) {
              cfFrames.push({
                id: `ai-poster-${cfFrames.length + 1}`,
                label: 'Hero Scene · Cinema Poster',
                timeSec: 0,
                dataUrl: enhanced,
                isAiPoster: true
              });
            }
          }
          return {
            frames: cfFrames.slice(0, 3),
            provider: 'cloudflare-flux',
            model: detectedCfModel
          };
        }
      }

      // Tier 3: Free Public FLUX AI Poster (generates genuine AI poster art for Card 1+, paired with Cinema-Enhanced Real Video Scenes)
      const fluxFrames: Array<{
        id: string;
        label: string;
        timeSec: number;
        dataUrl: string;
        isAiPoster: boolean;
      }> = [];
      let fluxSuccessCount = 0;
      const cinemaLabels = [
        'Hero Scene · Cinema Poster',
        'Turning Scene · Inferno Grade',
        'Climax Scene · Noir Poster'
      ];

      for (let idx = 0; idx < 3; idx++) {
        // Try Free FLUX AI first so the user gets dramatic illustrated movie poster artwork!
        const aiArt = idx === 0 || fluxSuccessCount > 0 ? await generateFreePublicAiPoster(idx) : null;
        if (aiArt?.dataUrl) {
          fluxSuccessCount += 1;
          fluxFrames.push({
            id: `ai-poster-${idx + 1}`,
            label: labels[idx],
            timeSec: 0,
            dataUrl: aiArt.dataUrl,
            isAiPoster: true
          });
          if (idx < 2) {
            await new Promise((r) => setTimeout(r, 900));
          }
          continue;
        }
        // If Free FLUX hits IP rate-limit on card 2/3 (or is busy), fill seamlessly with Cinema-Enhanced Real Video Scene!
        const ref = resolvedRefFrames[idx];
        if (ref) {
          const enhanced = await enhanceRealFrameToCinemaPoster(ref, idx);
          if (enhanced) {
            fluxFrames.push({
              id: `ai-poster-${idx + 1}`,
              label: cinemaLabels[idx] || labels[idx],
              timeSec: 0,
              dataUrl: enhanced,
              isAiPoster: true
            });
          }
        }
      }

      if (fluxFrames.length > 0) {
        return {
          frames: fluxFrames,
          provider: fluxSuccessCount > 0 ? 'free-ai-poster' : 'cinema-scene-poster',
          model: fluxSuccessCount > 0 ? 'flux-free-ai' : 'real-scene-cinema-grade'
        };
      }

      return { frames: [], provider: 'cinema-scene-poster', model: 'real-scene-cinema-grade' };
    };

    const generateSinglePoster = async (
      ai: GoogleGenAI,
      idx: number,
      targetModel: string
    ): Promise<string | null> => {
      const refImg = resolvedRefFrames[idx];
      const prompt =
        idx === 0 && customPrompt && String(customPrompt).trim()
          ? String(customPrompt).trim()
          : refImg
            ? buildSceneTransformPosterPrompt({
                sceneDescriptionEn: scenes[idx],
                aspectRatio: validRatio,
                styleVariant: styleVariants[idx],
                directPromptWithText: Boolean(directPromptWithText),
                selectedTitle,
                partNumber
              })
            : directPromptWithText
              ? buildThumbnailImagePromptTemplate({
                  sceneDescriptionEn: scenes[idx],
                  selectedTitle,
                  partNumber,
                  aspectRatio: validRatio
                })
              : buildCleanPosterArtworkPrompt({
                  sceneDescriptionEn: scenes[idx],
                  aspectRatio: validRatio,
                  styleVariant: styleVariants[idx]
                });

      // TRUE Image-to-Image: pass the real video scene frame FIRST as inlineData, then the transformation prompt
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (refImg) {
        parts.push({
          inlineData: {
            mimeType: refImg.mimeType,
            data: refImg.data
          }
        });
      }
      parts.push({ text: prompt });

      const response = await Promise.race([
        ai.models.generateContent({
          model: targetModel,
          contents: { parts },
          config: {
            imageConfig: {
              aspectRatio: validRatio,
              ...(targetModel === 'gemini-nano-banana-2.1' ? { imageSize: '1K' } : {})
            }
          }
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('AI poster image timeout')), 48000)
        )
      ]);

      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          const mime = part.inlineData.mimeType || 'image/png';
          return `data:${mime};base64,${part.inlineData.data}`;
        }
      }
      return null;
    };

    try {
      const runBatch = async (ai: GoogleGenAI) => {
        const executeModelBatch = async (targetModel: string) => {
          const settled = await Promise.allSettled([
            generateSinglePoster(ai, 0, targetModel),
            generateSinglePoster(ai, 1, targetModel),
            generateSinglePoster(ai, 2, targetModel)
          ]);
          const frames = settled
            .map((resItem, idx) => {
              if (resItem.status === 'fulfilled' && resItem.value) {
                return {
                  id: `ai-poster-${idx + 1}`,
                  label: labels[idx],
                  timeSec: 0,
                  dataUrl: resItem.value,
                  isAiPoster: true
                };
              }
              return null;
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x));

          if (frames.length === 0) {
            const firstRejected = settled.find((s) => s.status === 'rejected') as
              | PromiseRejectedResult
              | undefined;
            throw firstRejected?.reason || new Error('No poster image returned by model');
          }
          return { frames, modelUsed: targetModel };
        };

        try {
          return await executeModelBatch(primaryModelId);
        } catch (primaryErr) {
          if (primaryModelId !== 'gemini-3.1-flash-lite-image') {
            return await executeModelBatch('gemini-3.1-flash-lite-image');
          }
          throw primaryErr;
        }
      };

      let frames: Array<{
        id: string;
        label: string;
        timeSec: number;
        dataUrl: string;
        isAiPoster: boolean;
      }> = [];
      let usedProvider: 'gemini' | 'cloudflare-flux' | 'cinema-scene-poster' | 'free-ai-poster' = 'gemini';
      let usedModelLabel = primaryModelId;

      const posterCaller = resolveCallerPlanAndKeys(req, { userGeminiApiKey, userGeminiApiKeys });
      if (posterCaller.userGeminiKeys.length > 0) {
        try {
          const userBatchRun = await executeWithUserGeminiKeys(posterCaller.userGeminiKeys, (ai) =>
            runBatch(ai)
          );
          if (userBatchRun?.result && userBatchRun.result.frames.length > 0) {
            frames = userBatchRun.result.frames;
            usedModelLabel = userBatchRun.result.modelUsed;
          }
        } catch (gemErr) {
          console.warn(
            '[generate-poster-art] User Gemini key(s) could not call Gemini image model; switching to Hollywood AI fallback:',
            gemErr instanceof Error ? gemErr.message.slice(0, 140) : gemErr
          );
        }
      } else if (posterCaller.isAdmin) {
        try {
          const poolRes = await executeWithGeminiKeyPool((ai) => runBatch(ai));
          if (poolRes?.result && poolRes.result.frames.length > 0) {
            frames = poolRes.result.frames;
            usedModelLabel = poolRes.result.modelUsed;
          }
        } catch (poolErr) {
          console.warn(
            '[generate-poster-art] Admin Gemini key pool image model unavailable; switching to Hollywood AI fallback:',
            poolErr instanceof Error ? poolErr.message.slice(0, 140) : poolErr
          );
        }
      }

      if (frames.length === 0) {
        const fb = await runFallbackHollywoodPosterBatch();
        frames = fb.frames;
        usedProvider = fb.provider;
        usedModelLabel = fb.model;
      }

      if (frames.length === 0) {
        res.status(isFreeMode ? 503 : 402).json({
          ok: false,
          error: isFreeMode
            ? 'Free AI Poster Server ယာယီမအားလပ်သေးပါ — ခဏစောင့်ပြီး ထပ်နှိပ်ကြည့်ပါ (သို့မဟုတ် Gemini App Prompt Copy ယူပြီး Gemini App တွင် တိုက်ရိုက်ထုတ်နိုင်ပါသည်)။'
            : 'AI Poster ထုတ်ရန် Billing-enabled Gemini API Key သို့မဟုတ် Cloudflare Workers AI Token လိုအပ်နိုင်ပါသည် (Settings / Admin တွင် စစ်ဆေးပါ)။',
          errorCode: isFreeMode ? 'FREE_IMAGE_SERVER_BUSY' : 'IMAGE_GEN_UNAVAILABLE'
        });
        return;
      }

      res.json({
        ok: true,
        frames,
        model: usedModelLabel,
        provider: usedProvider,
        sceneBased: hasRealVideoReference,
        directPromptWithText: usedProvider === 'gemini' ? Boolean(directPromptWithText) : false
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isQuotaOrBilling =
        /429|RESOURCE_EXHAUSTED|PERMISSION_DENIED|403|400|billing|quota|paid/i.test(msg);
      res.status(isQuotaOrBilling ? 402 : 500).json({
        ok: false,
        error: isQuotaOrBilling
          ? 'AI Poster ပုံထုတ်ရန် Paid/Billing-enabled Gemini API Key လိုအပ်ပါသည် — Prompt ကို Copy ယူ၍ Gemini App တွင် တိုက်ရိုက်သုံးနိုင်သလို Video Scene Poster များကိုလည်း ဆက်သုံးနိုင်ပါသည်။'
          : `AI Poster generation failed: ${msg}`,
        errorCode: isQuotaOrBilling ? 'PAID_KEY_OR_QUOTA_REQUIRED' : 'IMAGE_GEN_ERROR'
      });
    }
  });

  // Extract 3 or 6 crisp scene JPEG screenshots from an already-loaded job/upload video for Thumbnail scanning & cards
  app.post('/api/recap/extract-thumbnails', async (req, res) => {
    try {
      const { jobId, localUploadId, durationSec = 30, timestampsSec, count = 3 } = (req.body || {}) as {
        jobId?: string;
        localUploadId?: string;
        durationSec?: number;
        timestampsSec?: number[];
        count?: number;
      };

      const srcVideo = resolveServerVideoPathForThumbnail(jobId, localUploadId);
      if (!srcVideo) {
        res.status(200).json({ ok: false, error: 'Source video not cached on server' });
        return;
      }

      if (Array.isArray(timestampsSec) && timestampsSec.length >= 3) {
        const safeDur = Math.max(6, Number(durationSec) || 30);
        const targetTimes = timestampsSec
          .slice(0, 6)
          .map((t) => Math.max(0.2, Math.min(safeDur - 0.5, Number(t) || 1)));
        const labels = ['Opening Hook', 'Turning Point', 'Climax Scene', 'Scene 4', 'Scene 5', 'Scene 6'];
        const frames: Array<{ id: string; label: string; timeSec: number; dataUrl: string }> = [];
        const reqTag = `th_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

        for (let i = 0; i < targetTimes.length; i++) {
          const ts = targetTimes[i];
          const outImg = path.join(JOBS_TEMP_DIR, `${reqTag}_${i}.jpg`);
          try {
            await execFileAsync('ffmpeg', [
              '-y',
              '-ss',
              String(ts),
              '-i',
              srcVideo,
              '-frames:v',
              '1',
              '-vf',
              'scale=720:-2,eq=contrast=1.10:saturation=1.16:brightness=-0.02,unsharp=3:3:0.65,vignette=PI/4.6',
              '-q:v',
              '2',
              outImg
            ]);
            if (fs.existsSync(outImg)) {
              const buf = fs.readFileSync(outImg);
              if (buf.length > 300) {
                frames.push({
                  id: `srv-frame-${i + 1}`,
                  label: labels[i] || `Scene ${i + 1}`,
                  timeSec: Math.round(ts),
                  dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`
                });
              }
            }
          } catch (ffErr) {
            console.warn(`[extract-thumbnails] frame ${i} failed:`, ffErr instanceof Error ? ffErr.message : ffErr);
          } finally {
            try {
              if (fs.existsSync(outImg)) fs.unlinkSync(outImg);
            } catch {}
          }
        }
        if (frames.length === 0) {
          res.status(500).json({ ok: false, error: 'Failed to extract frames from video' });
          return;
        }
        res.json({ ok: true, frames });
        return;
      }

      const srvFrames = await extractServerScanFrames(
        srcVideo,
        Math.max(6, Number(durationSec) || 30),
        Math.max(3, Math.min(6, Number(count) || 3))
      );
      if (srvFrames.length === 0) {
        res.status(500).json({ ok: false, error: 'Failed to extract frames from video' });
        return;
      }

      res.json({
        ok: true,
        frames: srvFrames.map(({ id, label, timeSec, dataUrl }) => ({
          id,
          label,
          timeSec,
          dataUrl
        }))
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Thumbnail frame extraction failed'
      });
    }
  });

  app.get('/api/recap/job-status/:jobId', (req, res) => {
    const safeId = (req.params.jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const job = recapGenerationJobs.get(safeId) || loadRecapJobStatusFromDisk(safeId);
    if (!job) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ ok: false, error: 'Recap job not found' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: job.status !== 'error',
      job_id: job.jobId,
      status: job.status,
      progress: job.progress,
      stage_message: job.stageMessage,
      result: job.status === 'done' ? job.result : undefined,
      error: job.error,
      error_en: job.errorEn,
      error_code: job.errorCode
    });
  });

  const URL_FETCH_MAX_BYTES = 260 * 1024 * 1024;
  const YT_DLP_BIN_DIR = path.join(JOBS_TEMP_DIR, 'bin');
  const YT_DLP_BIN_PATH = path.join(YT_DLP_BIN_DIR, 'yt-dlp');
  let ytDlpInstallPromise: Promise<string | null> | null = null;

  async function resolveYtDlpBinaryPath(): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync('which', ['yt-dlp'], { timeout: 3000 });
      if (stdout.trim()) return stdout.trim();
    } catch {}
    if (fs.existsSync(YT_DLP_BIN_PATH) && fs.statSync(YT_DLP_BIN_PATH).size > 1_000_000) {
      return YT_DLP_BIN_PATH;
    }
    if (fs.existsSync('/tmp/sw_recap_bin/yt-dlp') && fs.statSync('/tmp/sw_recap_bin/yt-dlp').size > 1_000_000) {
      return '/tmp/sw_recap_bin/yt-dlp';
    }
    if (!ytDlpInstallPromise) {
      ytDlpInstallPromise = (async () => {
        try {
          fs.mkdirSync(YT_DLP_BIN_DIR, { recursive: true });
          const dlUrl =
            process.arch === 'arm64'
              ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64'
              : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';
          const resp = await fetch(dlUrl, {
            headers: { 'User-Agent': 'TTAK-Movie-Recap/1.0' },
            signal: AbortSignal.timeout(35_000)
          });
          if (!resp.ok || !resp.body) return null;
          const tmpBin = `${YT_DLP_BIN_PATH}.tmp`;
          await pipeline(Readable.fromWeb(resp.body as any), fs.createWriteStream(tmpBin));
          fs.chmodSync(tmpBin, 0o755);
          fs.renameSync(tmpBin, YT_DLP_BIN_PATH);
          return YT_DLP_BIN_PATH;
        } catch {
          return null;
        } finally {
          ytDlpInstallPromise = null;
        }
      })();
    }
    return ytDlpInstallPromise;
  }

  async function downloadStreamToFileWithLimit(
    streamUrl: string,
    destPath: string,
    referer?: string,
    timeoutMs = 55_000
  ): Promise<{ ok: boolean; contentType: string; bytes: number }> {
    const resp = await fetch(streamUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        ...(referer ? { Referer: referer } : {})
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
    if (!resp.ok || !resp.body) {
      return { ok: false, contentType, bytes: 0 };
    }
    if (contentType.includes('text/html') || contentType.includes('application/json')) {
      return { ok: false, contentType, bytes: 0 };
    }
    const contentLen = Number(resp.headers.get('content-length') || 0);
    if (contentLen > URL_FETCH_MAX_BYTES) {
      throw new Error('Video file size exceeds 260MB limit.');
    }

    let written = 0;
    const ws = fs.createWriteStream(destPath);
    try {
      const reader = resp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          written += value.byteLength;
          if (written > URL_FETCH_MAX_BYTES) {
            reader.cancel().catch(() => {});
            throw new Error('Video file size exceeds 260MB limit.');
          }
          if (!ws.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => ws.once('drain', resolve));
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.on('finish', resolve);
        ws.on('error', reject);
        ws.end();
      });
    } catch (dlErr) {
      try {
        ws.destroy();
      } catch {}
      throw dlErr;
    }

    return { ok: written > 10_000, contentType, bytes: written };
  }

  interface UrlFetchJobState {
    fetchId: string;
    status: 'processing' | 'done' | 'error';
    progress: number;
    stageMessage: string;
    result?: {
      ok: true;
      localUploadId: string;
      videoUrl: string;
      filename: string;
      title: string;
      durationSec: number;
      width: number;
      height: number;
      sizeBytes: number;
      platform: string;
    };
    error?: string;
    errorEn?: string;
    createdAt: number;
  }

  const urlFetchJobs = new Map<string, UrlFetchJobState>();

  async function ensureBrowserCompatibleH264Mp4(filePath: string): Promise<void> {
    if (!fs.existsSync(filePath)) return;
    try {
      const { stdout } = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=codec_name',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          filePath
        ],
        { timeout: 15_000 }
      );
      const codec = stdout.trim().toLowerCase();
      if (codec && codec !== 'h264') {
        const tmpH264 = `${filePath}.h264.mp4`;
        await execFileAsync(
          'ffmpeg',
          [
            '-y',
            '-i',
            filePath,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '20',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-movflags',
            '+faststart',
            tmpH264
          ],
          { timeout: 90_000 }
        );
        if (fs.existsSync(tmpH264) && fs.statSync(tmpH264).size > 10_000) {
          fs.renameSync(tmpH264, filePath);
        }
      }
    } catch {}
  }

  async function resolveUrlWithCookies(
    startUrl: string,
    userAgent: string,
    maxHops = 5
  ): Promise<{ finalUrl: string; html: string; cookieHeader: string }> {
    let currentUrl = startUrl;
    const cookies = new Map<string, string>();
    let lastHtml = '';
    for (let hop = 0; hop < maxHops; hop++) {
      const cookieHeader = Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      const resp = await fetch(currentUrl, {
        redirect: 'manual',
        headers: {
          'User-Agent': userAgent,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
          Referer: 'https://www.xiaohongshu.com/',
          ...(cookieHeader ? { Cookie: cookieHeader } : {})
        },
        signal: AbortSignal.timeout(15_000)
      });
      const setCookies =
        typeof (resp.headers as any).getSetCookie === 'function'
          ? ((resp.headers as any).getSetCookie() as string[])
          : resp.headers.get('set-cookie')
            ? [resp.headers.get('set-cookie') as string]
            : [];
      for (const sc of setCookies) {
        const kv = String(sc).split(';')[0]?.trim();
        const eqIdx = kv?.indexOf('=') ?? -1;
        if (kv && eqIdx > 0) {
          cookies.set(kv.slice(0, eqIdx).trim(), kv.slice(eqIdx + 1).trim());
        }
      }
      const loc = resp.headers.get('location');
      if (resp.status >= 300 && resp.status < 400 && loc) {
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      const ct = String(resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/xhtml')) {
        lastHtml = await resp.text();
      }
      break;
    }
    const finalCookieHeader = Array.from(cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    return { finalUrl: currentUrl, html: lastHtml, cookieHeader: finalCookieHeader };
  }

  async function executeUrlVideoFetch(
    rawUrl: string,
    onProgress: (pct: number, msg: string) => void
  ): Promise<
    | { ok: true; payload: NonNullable<UrlFetchJobState['result']> }
    | { ok: false; statusCode: number; error: string; errorEn: string }
  > {
    const parsed = parseAndNormalizeVideoSourceUrl(rawUrl);
    if (!parsed.valid) {
      return {
        ok: false,
        statusCode: 400,
        error: parsed.errorMy || 'Invalid video URL',
        errorEn: parsed.errorEn || 'Invalid video URL'
      };
    }

    const localUploadId = `loc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const destPath = path.join(JOBS_TEMP_DIR, `${localUploadId}_upload.mp4`);
    let resolvedTitle = '';
    let resolvedDuration = 0;

    const cleanupDest = () => {
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {}
    };

    try {
      onProgress(20, `Resolving ${parsed.platform.toUpperCase()} video link...`);

      // Strategy 1: Direct MP4 / MOV / WEBM link
      if (parsed.platform === 'direct') {
        try {
          onProgress(45, 'Downloading direct video file...');
          const dl = await downloadStreamToFileWithLimit(parsed.normalizedUrl, destPath);
          if (dl.ok && fs.existsSync(destPath)) {
            const meta = await probeVideoDimensions(destPath);
            if (meta.durationSec > 0.4 && meta.width > 0 && meta.height > 0) {
              const filename = buildSafeFetchedVideoFilename(
                parsed.normalizedUrl.split('/').pop(),
                'direct',
                localUploadId
              );
              return {
                ok: true,
                payload: {
                  ok: true,
                  localUploadId,
                  videoUrl: `/api/recap/video/${localUploadId}_upload.mp4`,
                  filename,
                  title: filename.replace(/\.mp4$/i, ''),
                  durationSec: Math.round(meta.durationSec),
                  width: meta.width,
                  height: meta.height,
                  sizeBytes: fs.statSync(destPath).size,
                  platform: parsed.platform
                }
              };
            }
          }
          cleanupDest();
        } catch {
          cleanupDest();
        }
      }

      // Strategy 2: TikTok & Douyin watermark-free resolver (TikWM API)
      if (parsed.platform === 'tiktok' || parsed.platform === 'douyin') {
        try {
          onProgress(35, 'Fetching watermark-free TikTok/Douyin stream...');
          const tikwmResp = await fetch(
            `https://www.tikwm.com/api/?url=${encodeURIComponent(parsed.normalizedUrl)}&hd=1`,
            {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                Accept: 'application/json'
              },
              signal: AbortSignal.timeout(18_000)
            }
          );
          if (tikwmResp.ok) {
            const tikwmData = (await tikwmResp.json()) as {
              code?: number;
              data?: {
                title?: string;
                duration?: number;
                play?: string;
                hdplay?: string;
                wmplay?: string;
              };
            };
            if (tikwmData?.code === 0 && tikwmData.data) {
              resolvedTitle = String(tikwmData.data.title || '').trim();
              resolvedDuration = Number(tikwmData.data.duration || 0);
              const candidateStreams = [
                tikwmData.data.hdplay,
                tikwmData.data.play,
                tikwmData.data.wmplay
              ]
                .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
                .map((u) => (u.startsWith('/') ? `https://www.tikwm.com${u}` : u));

              for (const streamUrl of candidateStreams) {
                try {
                  onProgress(58, 'Downloading MP4 video...');
                  const dl = await downloadStreamToFileWithLimit(
                    streamUrl,
                    destPath,
                    'https://www.tikwm.com/'
                  );
                  if (dl.ok && fs.existsSync(destPath)) {
                    const meta = await probeVideoDimensions(destPath);
                    if (meta.durationSec > 0.4 && meta.width > 0 && meta.height > 0) {
                      const filename = buildSafeFetchedVideoFilename(
                        resolvedTitle,
                        parsed.platform,
                        localUploadId
                      );
                      return {
                        ok: true,
                        payload: {
                          ok: true,
                          localUploadId,
                          videoUrl: `/api/recap/video/${localUploadId}_upload.mp4`,
                          filename,
                          title: resolvedTitle || `${parsed.platform.toUpperCase()} Video`,
                          durationSec: Math.round(meta.durationSec || resolvedDuration || 15),
                          width: meta.width,
                          height: meta.height,
                          sizeBytes: fs.statSync(destPath).size,
                          platform: parsed.platform
                        }
                      };
                    }
                  }
                  cleanupDest();
                } catch {
                  cleanupDest();
                }
              }
            }
          }
        } catch {
          cleanupDest();
        }
      }

      // Strategy 2B: RedNote (Xiaohongshu / xhslink.com / rednote.com) Watermark-Free Resolver
      let redNoteResolvedUrl = '';
      if (parsed.platform === 'rednote') {
        try {
          onProgress(35, 'Resolving RedNote (Xiaohongshu) watermark-free video...');
          const desktopUa =
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
          const mobileUa =
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

          const firstHop = await resolveUrlWithCookies(parsed.normalizedUrl, desktopUa);
          redNoteResolvedUrl = normalizeRedNoteCanonicalUrl(firstHop.finalUrl || parsed.normalizedUrl);

          const htmlCandidates: string[] = [];
          if (firstHop.html) htmlCandidates.push(firstHop.html);

          const altUrls = Array.from(
            new Set([redNoteResolvedUrl, normalizeRedNoteCanonicalUrl(parsed.normalizedUrl)].filter(Boolean))
          );
          for (const pageUrl of altUrls) {
            for (const ua of [desktopUa, mobileUa]) {
              if (htmlCandidates.some((h) => extractRedNoteVideoInfoFromHtml(h).videoUrls.length > 0)) {
                break;
              }
              try {
                const hopRes = await resolveUrlWithCookies(pageUrl, ua);
                if (hopRes.finalUrl && !redNoteResolvedUrl) {
                  redNoteResolvedUrl = normalizeRedNoteCanonicalUrl(hopRes.finalUrl);
                }
                if (hopRes.html) htmlCandidates.push(hopRes.html);
              } catch {}
            }
          }

          let extractedRedNote = { videoUrls: [] as string[], title: '', durationSec: 0 };
          for (const htmlBody of htmlCandidates) {
            const info = extractRedNoteVideoInfoFromHtml(htmlBody);
            if (info.videoUrls.length > 0) {
              extractedRedNote = info;
              break;
            }
          }

          if (extractedRedNote.title) resolvedTitle = extractedRedNote.title;
          if (extractedRedNote.durationSec > 0) resolvedDuration = extractedRedNote.durationSec;

          for (const streamUrl of extractedRedNote.videoUrls) {
            try {
              onProgress(58, 'Downloading RedNote MP4 (No Watermark)...');
              const dl = await downloadStreamToFileWithLimit(
                streamUrl,
                destPath,
                'https://www.xiaohongshu.com/'
              );
              if (dl.ok && fs.existsSync(destPath)) {
                await ensureBrowserCompatibleH264Mp4(destPath);
                const meta = await probeVideoDimensions(destPath);
                if (meta.durationSec > 0.4 && meta.width > 0 && meta.height > 0) {
                  const filename = buildSafeFetchedVideoFilename(
                    resolvedTitle || 'RedNote_NoWatermark',
                    'rednote',
                    localUploadId
                  );
                  return {
                    ok: true,
                    payload: {
                      ok: true,
                      localUploadId,
                      videoUrl: `/api/recap/video/${localUploadId}_upload.mp4`,
                      filename,
                      title: resolvedTitle || 'RedNote Video',
                      durationSec: Math.round(meta.durationSec || resolvedDuration || 15),
                      width: meta.width,
                      height: meta.height,
                      sizeBytes: fs.statSync(destPath).size,
                      platform: 'rednote'
                    }
                  };
                }
              }
              cleanupDest();
            } catch {
              cleanupDest();
            }
          }
        } catch {
          cleanupDest();
        }
      }

      // Strategy 3: Universal yt-dlp extractor (YouTube, Shorts, TikTok, RedNote XiaoHongShu fallback, Facebook, Instagram, etc.)
      onProgress(65, 'Extracting video stream with yt-dlp...');
      const ytDlpBin = await resolveYtDlpBinaryPath();
      if (ytDlpBin) {
        try {
          const ytOutTemplate = path.join(JOBS_TEMP_DIR, `${localUploadId}_ytdl.%(ext)s`);
          const ytTargetUrl =
            parsed.platform === 'rednote'
              ? normalizeRedNoteCanonicalUrl(redNoteResolvedUrl || parsed.normalizedUrl)
              : parsed.normalizedUrl;
          const ytArgs = [
            '--no-playlist',
            '--no-warnings',
            '--max-filesize',
            '250M',
            ...(parsed.platform === 'rednote'
              ? ['--add-header', 'Referer:https://www.xiaohongshu.com/']
              : []),
            '-f',
            'bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4]/b',
            '--merge-output-format',
            'mp4',
            '--ffmpeg-location',
            '/usr/bin/ffmpeg',
            '-o',
            ytOutTemplate,
            ytTargetUrl
          ];
          await execFileAsync(ytDlpBin, ytArgs, { timeout: 85_000, maxBuffer: 10 * 1024 * 1024 });
          const downloadedCandidate = path.join(JOBS_TEMP_DIR, `${localUploadId}_ytdl.mp4`);
          const matchedFile = fs.existsSync(downloadedCandidate)
            ? downloadedCandidate
            : fs
                .readdirSync(JOBS_TEMP_DIR)
                .map((f) => path.join(JOBS_TEMP_DIR, f))
                .find((full) => path.basename(full).startsWith(`${localUploadId}_ytdl.`));

          if (matchedFile && fs.existsSync(matchedFile) && fs.statSync(matchedFile).size > 10_000) {
            if (!matchedFile.endsWith('.mp4')) {
              await execFileAsync(
                'ffmpeg',
                ['-y', '-i', matchedFile, '-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', destPath],
                { timeout: 60_000 }
              );
              try {
                fs.unlinkSync(matchedFile);
              } catch {}
            } else {
              fs.renameSync(matchedFile, destPath);
            }
          }
          if (fs.existsSync(destPath)) {
            if (parsed.platform === 'rednote') {
              await ensureBrowserCompatibleH264Mp4(destPath);
            }
            const meta = await probeVideoDimensions(destPath);
            if (meta.durationSec > 0.4 && meta.width > 0 && meta.height > 0) {
              const filename = buildSafeFetchedVideoFilename(resolvedTitle, parsed.platform, localUploadId);
              return {
                ok: true,
                payload: {
                  ok: true,
                  localUploadId,
                  videoUrl: `/api/recap/video/${localUploadId}_upload.mp4`,
                  filename,
                  title: resolvedTitle || `${parsed.platform.toUpperCase()} Video`,
                  durationSec: Math.round(meta.durationSec),
                  width: meta.width,
                  height: meta.height,
                  sizeBytes: fs.statSync(destPath).size,
                  platform: parsed.platform
                }
              };
            }
          }
          cleanupDest();
        } catch (ytErr) {
          console.warn('[URL Fetch yt-dlp error]:', ytErr instanceof Error ? ytErr.message : ytErr);
          cleanupDest();
        }
      }

      // Strategy 4: Unknown/generic direct URL content-type probe
      if (parsed.platform === 'other') {
        try {
          onProgress(80, 'Checking direct media stream...');
          const dl = await downloadStreamToFileWithLimit(parsed.normalizedUrl, destPath);
          if (dl.ok && fs.existsSync(destPath)) {
            const meta = await probeVideoDimensions(destPath);
            if (meta.durationSec > 0.4 && meta.width > 0 && meta.height > 0) {
              const filename = buildSafeFetchedVideoFilename(resolvedTitle, 'url', localUploadId);
              return {
                ok: true,
                payload: {
                  ok: true,
                  localUploadId,
                  videoUrl: `/api/recap/video/${localUploadId}_upload.mp4`,
                  filename,
                  title: filename.replace(/\.mp4$/i, ''),
                  durationSec: Math.round(meta.durationSec),
                  width: meta.width,
                  height: meta.height,
                  sizeBytes: fs.statSync(destPath).size,
                  platform: 'direct'
                }
              };
            }
          }
          cleanupDest();
        } catch {
          cleanupDest();
        }
      }

      return {
        ok: false,
        statusCode: 422,
        error:
          'ထည့်သွင်းထားသော Video URL မှ ဗီဒီယိုကို ဆွဲယူ၍မရပါ (Link မှားနေခြင်း၊ Private ဖြစ်နေခြင်း သို့မဟုတ် Platform က ပိတ်ထားခြင်း ဖြစ်နိုင်ပါသည်)။ ဗီဒီယိုဖိုင်ကို Upload ဖြင့် တိုက်ရိုက်တင်ကြည့်ပါ။',
        errorEn:
          'Could not download video from this URL (the post may be private, removed, or blocked by the platform). Please check the link or upload the video file directly.'
      };
    } catch (err) {
      cleanupDest();
      const msg = err instanceof Error ? err.message : 'Failed to fetch video URL';
      return {
        ok: false,
        statusCode: 500,
        error: `Video URL ဆွဲယူရာတွင် အမှားဖြစ်ပေါ်နေပါသည်: ${msg}`,
        errorEn: `Failed to fetch video URL: ${msg}`
      };
    }
  }

  app.post('/api/recap/fetch-url', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const asyncMode = Boolean(req.body?.asyncMode);

    if (asyncMode) {
      const parsedCheck = parseAndNormalizeVideoSourceUrl(rawUrl);
      if (!parsedCheck.valid) {
        return res.status(400).json({
          ok: false,
          error: parsedCheck.errorMy || 'Invalid video URL',
          error_en: parsedCheck.errorEn || 'Invalid video URL'
        });
      }
      const fetchId = `url_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const initial: UrlFetchJobState = {
        fetchId,
        status: 'processing',
        progress: 15,
        stageMessage: 'Connecting to video link...',
        createdAt: Date.now()
      };
      urlFetchJobs.set(fetchId, initial);

      // Prune stale fetch jobs >20m
      const cutoff = Date.now() - 20 * 60 * 1000;
      for (const [k, v] of urlFetchJobs.entries()) {
        if (v.createdAt < cutoff) urlFetchJobs.delete(k);
      }

      void (async () => {
        const outcome = await executeUrlVideoFetch(rawUrl, (pct, msg) => {
          const cur = urlFetchJobs.get(fetchId);
          if (cur && cur.status === 'processing') {
            cur.progress = pct;
            cur.stageMessage = msg;
          }
        });
        const cur = urlFetchJobs.get(fetchId);
        if (!cur) return;
        if (outcome.ok) {
          cur.status = 'done';
          cur.progress = 100;
          cur.stageMessage = 'Video loaded!';
          cur.result = outcome.payload;
        } else {
          cur.status = 'error';
          cur.error = outcome.error;
          cur.errorEn = outcome.errorEn;
        }
      })();

      return res.json({
        ok: true,
        async: true,
        fetch_id: fetchId,
        status: 'processing',
        progress: 15,
        stage_message: initial.stageMessage
      });
    }

    const outcome = await executeUrlVideoFetch(rawUrl, () => {});
    if (!outcome.ok) {
      return res.status(outcome.statusCode).json({
        ok: false,
        error: outcome.error,
        error_en: outcome.errorEn
      });
    }
    return res.json(outcome.payload);
  });

  app.get('/api/recap/fetch-url-status/:fetchId', (req, res) => {
    const safeId = (req.params.fetchId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    const job = urlFetchJobs.get(safeId);
    res.setHeader('Cache-Control', 'no-store');
    if (!job) {
      return res.status(404).json({ ok: false, error: 'URL fetch job not found' });
    }
    return res.json({
      ok: job.status !== 'error',
      fetch_id: job.fetchId,
      status: job.status,
      progress: job.progress,
      stage_message: job.stageMessage,
      result: job.status === 'done' ? job.result : undefined,
      error: job.error,
      error_en: job.errorEn
    });
  });

  // Standalone TTS endpoint for Voice Preview before generating video + regenerating cues
  const ttsPreviewCache = new Map<
    string,
    { audio_base64: string; voice_engine: string; tts_provider: string; sample_text: string; expiresAt: number }
  >();

  const handleTtsPreviewRequest: express.RequestHandler = async (req, res) => {
    const jobId = `tts_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      const {
        text,
        voiceGender = 'male',
        targetLanguage = 'my',
        durationSec = 5,
        ttsEngine,
        isFreeMode = false,
        userGeminiApiKey,
        userGeminiApiKeys
      } = (req.body || {}) as {
        text?: string;
        voiceGender?: VoiceGender;
        targetLanguage?: TargetLanguageCode;
        durationSec?: number;
        ttsEngine?: TtsEngineId;
        isFreeMode?: boolean;
        userGeminiApiKey?: string;
        userGeminiApiKeys?: string[];
      };
      const ttsCaller = resolveCallerPlanAndKeys(req, { userGeminiApiKey, userGeminiApiKeys });
      const voiceDef = VOICE_OPTIONS.find((v) => v.id === voiceGender) || VOICE_OPTIONS[0];
      const sampleText =
        text && text.trim().length > 0
          ? text.trim()
          : getVoicePreviewSampleText(voiceGender, targetLanguage);

      const isGeminiTtsRequested =
        ttsEngine === 'gemini-3.8-flash-lite-tts' ||
        ttsEngine === 'gemini-3.8-flash-tts' ||
        ttsEngine === 'gemini-2.5-flash-preview-tts';
      const wantsGeminiPreview = voiceDef.tier === 'pro' || isGeminiTtsRequested;
      const canTryGemini = wantsGeminiPreview && (ttsCaller.userGeminiKeys.length > 0 || ttsCaller.isAdmin);
      const cacheKey = `${isFreeMode ? 'free' : 'pro'}:${canTryGemini ? 'gemini' : 'neural'}:${voiceGender}:${targetLanguage}:${ttsEngine || 'auto'}:${sampleText}`;
      const cached = ttsPreviewCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        res.json({
          ok: true,
          sample_text: cached.sample_text,
          audio_base64: cached.audio_base64,
          voice_engine: cached.voice_engine,
          tts_provider: cached.tts_provider
        });
        return;
      }

      let wavBuf: Buffer | null = null;
      let providerUsed = voiceDef.ttsEngineId;
      let usedGeminiPro = false;

      if (wantsGeminiPreview && ttsCaller.userGeminiKeys.length > 0) {
        try {
          const userPreviewRun = await executeWithUserGeminiKeys(
            ttsCaller.userGeminiKeys,
            async (ai) => {
              return await synthesizeGeminiProVoiceWavBuffer(
                ai,
                sampleText,
                voiceDef.geminiVoice,
                jobId,
                undefined,
                true
              );
            },
            { apiVersion: 'v1beta' }
          );
          if (userPreviewRun?.result) {
            wavBuf = userPreviewRun.result.wavBuffer;
            providerUsed = `${userPreviewRun.result.modelUsed || 'user-gemini-tts'}:${voiceDef.geminiVoice}`;
            usedGeminiPro = true;
          }
        } catch {}
      }
      if (!wavBuf && wantsGeminiPreview && ttsCaller.isAdmin) {
        try {
          const geminiPreviewRun = await executeWithGeminiKeyPool(
            async (ai) => {
              return await synthesizeGeminiProVoiceWavBuffer(
                ai,
                sampleText,
                voiceDef.geminiVoice,
                jobId,
                undefined,
                true
              );
            },
            { apiVersion: 'v1beta' }
          );
          if (geminiPreviewRun?.result) {
            wavBuf = geminiPreviewRun.result.wavBuffer;
            providerUsed = `${geminiPreviewRun.result.modelUsed || 'gemini-3.8-flash-lite-tts'}:${voiceDef.geminiVoice}`;
            usedGeminiPro = true;
          }
        } catch {}
      }

      const cues: SubtitleCue[] = [
        {
          id: 'preview-1',
          start_ms: 60,
          end_ms: Math.max(2500, durationSec * 1000 - 100),
          text: sampleText
        }
      ];

      if (!wavBuf) {
        const neuralRes = await synthesizeNeuralSpokenWavBuffer(
          cues,
          targetLanguage,
          voiceGender,
          jobId,
          true,
          durationSec
        );
        if (neuralRes) {
          wavBuf = neuralRes.wavBuffer;
          providerUsed = `${neuralRes.voiceEngineUsed}:${voiceGender}`;
        }
      }

      if (!wavBuf) {
        wavBuf = synthesizeCadenceWavBuffer(cues, durationSec, voiceGender);
      }

      const audioBase64 = wavBuf.toString('base64');
      // Only cache Pro preview under the `:gemini:` cache key if Gemini Pro TTS actually succeeded
      const shouldCachePreview = wavBuf.length > 44 && (!canTryGemini || usedGeminiPro);
      if (shouldCachePreview) {
        if (ttsPreviewCache.size >= 64) {
          const firstKey = ttsPreviewCache.keys().next().value;
          if (firstKey) ttsPreviewCache.delete(firstKey);
        }
        ttsPreviewCache.set(cacheKey, {
          audio_base64: audioBase64,
          voice_engine: voiceDef.ttsEngineId,
          tts_provider: providerUsed,
          sample_text: sampleText,
          expiresAt: Date.now() + 6 * 3600_000
        });
      }

      res.json({
        ok: true,
        sample_text: sampleText,
        audio_base64: audioBase64,
        voice_engine: voiceDef.ttsEngineId,
        tts_provider: providerUsed,
        used_pro_voice: usedGeminiPro
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  };

  app.post('/api/recap/tts', handleTtsPreviewRequest);
  app.post('/api/voice-preview', handleTtsPreviewRequest);

  // ============================================================================
  // TELEGRAM BOT & PAYMENT APPROVAL SYSTEM
  // Bot: @ttakrecap_bot (8931773634:AAH2f3iOB5rDU3CgTH2nQ3guS1HyqJZXYjM)
  // Admin Chat ID: 1981253384
  // Mobile Wallets:
  //   Wave Pay: 09772350006 (KAUNG HTET)
  //   KBZ Pay: 09797407339 (Ma Pyone Pyone)
  // ============================================================================
  const TELEGRAM_BOT_TOKEN = '8931773634:AAH2f3iOB5rDU3CgTH2nQ3guS1HyqJZXYjM';
  const TELEGRAM_ADMIN_CHAT_ID = '1981253384';
  const OWNER_ADMIN_EMAIL = (process.env.OWNER_ADMIN_EMAIL || 'aungkyawbk96@gmail.com')
    .trim()
    .toLowerCase();
  const PAYMENT_FILE = path.join(JOBS_TEMP_DIR, 'payment_submissions.json');
  const USER_BALANCES_FILE = path.join(JOBS_TEMP_DIR, 'user_balances.json');
  const BANNED_USERS_FILE = path.join(JOBS_TEMP_DIR, 'banned_users.json');
  const CRACK_REMEDIATION_FILE = path.join(JOBS_TEMP_DIR, 'crack_remediation_v1.json');
  const ADMIN_CREDENTIAL_FILE = path.join(JOBS_TEMP_DIR, 'admin_credential.json');

  interface UserBalanceRecord {
    credits: number;
    paidMode?: boolean;
    activePlanId?: string;
    lastUpdated: number;
  }

  interface BannedUserRecord {
    id: string;
    email?: string;
    userId?: string;
    reason: string;
    bannedAt: number;
    bannedBy: string;
  }

  function loadUserBalances(): Record<string, UserBalanceRecord> {
    try {
      if (fs.existsSync(USER_BALANCES_FILE)) {
        return JSON.parse(fs.readFileSync(USER_BALANCES_FILE, 'utf-8'));
      }
    } catch (e) {
      console.warn('Error reading user balances:', e);
    }
    return {};
  }

  function saveUserBalances(data: Record<string, UserBalanceRecord>) {
    try {
      fs.writeFileSync(USER_BALANCES_FILE, JSON.stringify(data, null, 2), 'utf-8');
    } catch (e) {
      console.warn('Error saving user balances:', e);
    }
  }

  function loadBannedUsers(): BannedUserRecord[] {
    try {
      if (fs.existsSync(BANNED_USERS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(BANNED_USERS_FILE, 'utf-8'));
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.warn('Error reading banned users:', e);
    }
    return [];
  }

  function saveBannedUsers(list: BannedUserRecord[]) {
    try {
      fs.writeFileSync(BANNED_USERS_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (e) {
      console.warn('Error saving banned users:', e);
    }
  }

  function resolveUserAndBalanceKeys(identifier: string) {
    const raw = String(identifier || '').trim();
    const lower = raw.toLowerCase();
    const users = loadUsers();
    const matchedUser = users.find(
      (u) =>
        u.userId.toLowerCase() === lower ||
        u.email.toLowerCase() === lower
    );
    const canonicalUserId = matchedUser?.userId || (raw.toUpperCase().startsWith('UID-') ? raw : '');
    const email = matchedUser?.email?.toLowerCase() || (lower.includes('@') ? lower : '');
    const balances = loadUserBalances();
    const keySet = new Set<string>();
    if (canonicalUserId) keySet.add(canonicalUserId);
    if (raw) keySet.add(raw);
    if (email) keySet.add(email);
    for (const k of Object.keys(balances)) {
      const kl = k.toLowerCase();
      if ((canonicalUserId && kl === canonicalUserId.toLowerCase()) || (email && kl === email) || (lower && kl === lower)) {
        keySet.add(k);
      }
    }
    return {
      raw,
      matchedUser,
      canonicalUserId: canonicalUserId || email || raw,
      email,
      balanceKeys: Array.from(keySet)
    };
  }

  function getEffectiveUserBalance(userId: string, email?: string): UserBalanceRecord {
    const balances = loadUserBalances();
    const resolved = resolveUserAndBalanceKeys(userId || email || '');
    const targetEmail = (email || resolved.email || '').trim().toLowerCase();
    const matchedKeys = new Set<string>(resolved.balanceKeys);
    if (userId) matchedKeys.add(userId);
    if (targetEmail) matchedKeys.add(targetEmail);

    let totalCredits = 0;
    let paidMode = false;
    let activePlanId = 'free';
    let lastUpdated = 0;
    for (const k of matchedKeys) {
      const rec = balances[k];
      if (!rec) continue;
      if (typeof rec.credits === 'number' && Number.isFinite(rec.credits) && rec.credits > 0) {
        totalCredits += Math.floor(rec.credits);
      }
      if (rec.paidMode === true) {
        paidMode = true;
      }
      if (rec.activePlanId && rec.activePlanId !== 'free') {
        activePlanId = rec.activePlanId;
      }
      if (rec.lastUpdated && rec.lastUpdated > lastUpdated) {
        lastUpdated = rec.lastUpdated;
      }
    }
    const isOwnerAdmin = isOwnerAdminEmail(targetEmail);
    const isEffectivePaid =
      isOwnerAdmin ||
      paidMode ||
      totalCredits > 0 ||
      Boolean(activePlanId && activePlanId !== 'free');
    return {
      credits: isEffectivePaid ? Math.max(1, totalCredits || 999999) : 0,
      paidMode: isEffectivePaid,
      activePlanId: isOwnerAdmin
        ? 'studio-unlimited'
        : isEffectivePaid
          ? activePlanId !== 'free'
            ? activePlanId
            : 'creator-pro'
          : 'free',
      lastUpdated: lastUpdated || Date.now()
    };
  }

  function isUserBanned(email?: string, userId?: string): BannedUserRecord | null {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUid = String(userId || '').trim().toLowerCase();
    if (!cleanEmail && !cleanUid) return null;

    let resolvedEmail = cleanEmail;
    let resolvedUid = cleanUid;
    if (!resolvedEmail && resolvedUid) {
      const u = loadUsers().find((x) => x.userId.toLowerCase() === resolvedUid);
      if (u?.email) resolvedEmail = u.email.toLowerCase();
    } else if (!resolvedUid && resolvedEmail) {
      const u = loadUsers().find((x) => x.email.toLowerCase() === resolvedEmail);
      if (u?.userId) resolvedUid = u.userId.toLowerCase();
    }

    const list = loadBannedUsers();
    return (
      list.find((b) => {
        const bEmail = (b.email || '').trim().toLowerCase();
        const bUid = (b.userId || '').trim().toLowerCase();
        return (
          (Boolean(resolvedEmail) && bEmail === resolvedEmail) ||
          (Boolean(resolvedUid) && bUid === resolvedUid)
        );
      }) || null
    );
  }

  function revokeAllSessionsForUser(userId?: string, email?: string) {
    try {
      const sessions = loadSessions();
      const lowerUid = (userId || '').trim().toLowerCase();
      const lowerEmail = (email || '').trim().toLowerCase();
      const users = loadUsers();
      const matched = users.find(
        (u) =>
          (lowerUid && u.userId.toLowerCase() === lowerUid) ||
          (lowerEmail && u.email.toLowerCase() === lowerEmail)
      );
      const targetUid = (matched?.userId || userId || '').trim().toLowerCase();
      let changed = false;
      for (const [tok, sess] of Object.entries(sessions)) {
        if (targetUid && String(sess.userId || '').toLowerCase() === targetUid) {
          revokeSessionToken(tok);
          delete sessions[tok];
          changed = true;
        }
      }
      if (changed) saveSessions(sessions);
    } catch {}
  }

  function banUserAccount(
    identifier: string,
    reason = 'Admin Permanent Ban',
    bannedBy = 'Admin'
  ): { ok: boolean; record?: BannedUserRecord; alreadyBanned?: boolean; error?: string } {
    const resolved = resolveUserAndBalanceKeys(identifier);
    const cleanEmail = resolved.email || (resolved.raw.includes('@') ? resolved.raw.toLowerCase() : '');
    const cleanUid = resolved.matchedUser?.userId || (resolved.raw.toUpperCase().startsWith('UID-') ? resolved.raw : '');
    if (!cleanEmail && !cleanUid) {
      return { ok: false, error: 'မှန်ကန်သော Gmail သို့မဟုတ် UID ထည့်သွင်းပါ' };
    }
    if (cleanEmail && cleanEmail === OWNER_ADMIN_EMAIL) {
      return { ok: false, error: 'Owner Admin အကောင့်ကို Ban ၍ မရပါ' };
    }

    const list = loadBannedUsers();
    const existing = list.find(
      (b) =>
        (cleanEmail && (b.email || '').toLowerCase() === cleanEmail) ||
        (cleanUid && (b.userId || '').toLowerCase() === cleanUid.toLowerCase())
    );
    if (existing) {
      if (cleanEmail && !existing.email) existing.email = cleanEmail;
      if (cleanUid && !existing.userId) existing.userId = cleanUid;
      existing.reason = reason.trim() || existing.reason;
      existing.bannedAt = Date.now();
      existing.bannedBy = bannedBy;
      saveBannedUsers(list);
      revokeAllSessionsForUser(cleanUid, cleanEmail);
      return { ok: true, record: existing, alreadyBanned: true };
    }

    const record: BannedUserRecord = {
      id: `ban_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      email: cleanEmail || undefined,
      userId: cleanUid || undefined,
      reason: reason.trim() || 'Admin Permanent Ban',
      bannedAt: Date.now(),
      bannedBy
    };
    list.unshift(record);
    saveBannedUsers(list);
    revokeAllSessionsForUser(cleanUid, cleanEmail);
    return { ok: true, record, alreadyBanned: false };
  }

  function unbanUserAccount(identifier: string): { ok: boolean; removedCount: number; targetLabel: string } {
    const resolved = resolveUserAndBalanceKeys(identifier);
    const lowerRaw = resolved.raw.toLowerCase();
    const lowerEmail = resolved.email.toLowerCase();
    const lowerUid = (resolved.matchedUser?.userId || '').toLowerCase();
    const list = loadBannedUsers();
    const next = list.filter((b) => {
      const bEmail = (b.email || '').toLowerCase();
      const bUid = (b.userId || '').toLowerCase();
      const matches =
        (lowerRaw && (bEmail === lowerRaw || bUid === lowerRaw || b.id.toLowerCase() === lowerRaw)) ||
        (lowerEmail && bEmail === lowerEmail) ||
        (lowerUid && bUid === lowerUid);
      return !matches;
    });
    const removedCount = list.length - next.length;
    if (removedCount > 0) saveBannedUsers(next);
    return {
      ok: removedCount > 0,
      removedCount,
      targetLabel: resolved.email || resolved.matchedUser?.userId || resolved.raw
    };
  }

  function normalizeTelegramPlanSelection(rawPlan?: string): {
    planId: 'creator-pro' | 'creator-pro-max';
    displayName: string;
    priceMmk: string;
  } {
    const raw = String(rawPlan || '').trim().toLowerCase();
    if (
      raw.includes('pro-max') ||
      raw.includes('promax') ||
      raw.includes('pro max') ||
      raw.includes('45,000') ||
      raw.includes('45000') ||
      raw.includes('45k') ||
      raw === 'max'
    ) {
      return {
        planId: 'creator-pro-max',
        displayName: 'Pro Max (45,000 MMK · Video စဆုံး + 10 Keys)',
        priceMmk: '45,000 MMK'
      };
    }
    return {
      planId: 'creator-pro',
      displayName: 'Pro Plan (25,000 MMK · Dub 7m + 5 Keys)',
      priceMmk: '25,000 MMK'
    };
  }

  function formatUserTierBadgeForTelegram(isPaidUser: boolean, activePlanId?: string): string {
    if (!isPaidUser) return '🆓 Free Mod (0 MMK · 2 Keys)';
    const tier = normalizePlanIdToTier(activePlanId, true);
    if (tier === 'pro-max') return '👑 Pro Max (45,000 MMK · Video စဆုံး · 10 Keys)';
    return '⭐ Pro Plan (25,000 MMK · Dub 7m · 5 Keys)';
  }

  function activateUserPaidMode(
    identifier: string,
    planName?: string
  ): {
    ok: boolean;
    error?: string;
    targetLabel: string;
    targetUserId: string;
    targetEmail: string;
    planName: string;
    planId: 'creator-pro' | 'creator-pro-max';
  } {
    const resolved = resolveUserAndBalanceKeys(identifier);
    if (!resolved.raw) {
      return {
        ok: false,
        error: 'Gmail သို့မဟုတ် User ID ထည့်သွင်းပါ',
        targetLabel: '',
        targetUserId: '',
        targetEmail: '',
        planName: 'Pro Plan (25,000 MMK)',
        planId: 'creator-pro'
      };
    }
    const balances = loadUserBalances();
    const canonicalKey = resolved.matchedUser?.userId || resolved.canonicalUserId || identifier.trim();
    const normalizedPlan = normalizeTelegramPlanSelection(planName);

    for (const k of resolved.balanceKeys) {
      if (k !== canonicalKey && balances[k]) {
        delete balances[k];
      }
    }
    balances[canonicalKey] = {
      credits: Math.max(1, balances[canonicalKey]?.credits || 999999),
      paidMode: true,
      activePlanId: normalizedPlan.planId,
      lastUpdated: Date.now()
    };
    saveUserBalances(balances);

    return {
      ok: true,
      targetLabel: resolved.email
        ? `${resolved.matchedUser?.userId ? `${resolved.matchedUser.userId} · ` : ''}${resolved.email}`
        : canonicalKey,
      targetUserId: resolved.matchedUser?.userId || canonicalKey,
      targetEmail: resolved.email,
      planName: normalizedPlan.displayName,
      planId: normalizedPlan.planId
    };
  }

  function grantUserCredits(identifier: string, _credits: number, planName?: string): number {
    activateUserPaidMode(identifier, planName || 'creator-pro');
    return 999999;
  }

  function chargeUserCreditsForGeneration(
    userId: string,
    email: string,
    _amount: number
  ): { prevCredits: number; remainingCredits: number; deducted: number } {
    // Unlimited Paid Mode: 0 credits deducted per video
    const cur = getEffectiveUserBalance(userId, email);
    return {
      prevCredits: cur.credits,
      remainingCredits: cur.credits,
      deducted: 0
    };
  }

  function deductOrZeroUserCredits(
    identifier: string,
    _amountOrAll: number | 'all',
    reason = 'Paid Mode Revoked (Switched to Free Mode)',
    actor = 'Admin'
  ): {
    ok: boolean;
    error?: string;
    targetLabel: string;
    targetUserId: string;
    targetEmail: string;
    prevCredits: number;
    newCredits: number;
    deducted: number;
  } {
    const resolved = resolveUserAndBalanceKeys(identifier);
    if (!resolved.raw) {
      return {
        ok: false,
        error: 'Gmail သို့မဟုတ် User ID ထည့်သွင်းပါ',
        targetLabel: '',
        targetUserId: '',
        targetEmail: '',
        prevCredits: 0,
        newCredits: 0,
        deducted: 0
      };
    }

    const balances = loadUserBalances();
    const prevBal = getEffectiveUserBalance(resolved.canonicalUserId, resolved.email);
    const canonicalKey = resolved.matchedUser?.userId || resolved.canonicalUserId;

    for (const k of resolved.balanceKeys) {
      if (k !== canonicalKey && balances[k]) {
        delete balances[k];
      }
    }
    balances[canonicalKey] = {
      credits: 0,
      paidMode: false,
      activePlanId: 'free',
      lastUpdated: Date.now()
    };
    saveUserBalances(balances);

    const auditRecord: PaymentRecord = {
      id: `revoke_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      userId: canonicalKey,
      planName: 'Paid Mode Revoked → Free Mode',
      credits: 0,
      amountMmk: `0 MMK (${actor})`,
      walletType: 'Admin Revoke',
      walletAccountName: actor,
      walletPhone: 'REVOKE',
      senderPhone: resolved.email || canonicalKey,
      txnId: `REV${Math.floor(100000 + Math.random() * 900000)}`,
      status: 'rejected',
      rejectionReason: reason,
      createdAt: Date.now(),
      telegramDelivered: true
    };
    const allPayments = loadPayments();
    allPayments.unshift(auditRecord);
    savePayments(allPayments);

    return {
      ok: true,
      targetLabel: resolved.email
        ? `${resolved.matchedUser?.userId ? `${resolved.matchedUser.userId} · ` : ''}${resolved.email}`
        : canonicalKey,
      targetUserId: resolved.matchedUser?.userId || canonicalKey,
      targetEmail: resolved.email,
      prevCredits: prevBal.credits,
      newCredits: 0,
      deducted: prevBal.paidMode ? 1 : 0
    };
  }

  // Persistent User Accounts, Sessions & Daily Free/Credit Mode Usage Tracking
  const USERS_FILE = path.join(JOBS_TEMP_DIR, 'users.json');
  const SESSIONS_FILE = path.join(JOBS_TEMP_DIR, 'user_sessions.json');
  const USER_USAGE_FILE = path.join(JOBS_TEMP_DIR, 'user_daily_usage.json');
  const FREE_DAILY_VIDEO_LIMIT_SERVER = 5;

  function getMyanmarDateKey(): string {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yangon' }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  }

  interface StoredUserAccount {
    userId: string;
    name: string;
    email: string;
    provider: 'google' | 'email' | 'telegram';
    photoUrl?: string;
    telegramChatId?: string;
    passwordHash?: string;
    passwordSalt?: string;
    createdAt: number;
  }

  interface StoredSession {
    token: string;
    userId: string;
    createdAt: number;
    expiresAt: number;
  }

  interface UserDailyUsageRecord {
    dateKey: string;
    freeVideosUsedToday: number;
    paidVideosToday?: number;
    totalFreeVideos: number;
    totalPaidVideos: number;
    lastUsedAt: number;
    lastMode?: 'free' | 'paid';
  }

  function isSyntheticTestUser(userId?: string, email?: string, name?: string): boolean {
    return isSyntheticTestAccount(userId, email, name);
  }

  function loadUsers(): StoredUserAccount[] {
    try {
      if (fs.existsSync(USERS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(USERS_FILE, 'utf-8'));
        if (Array.isArray(parsed)) {
          return parsed.filter((u: StoredUserAccount) => !isSyntheticTestUser(u?.userId, u?.email, u?.name));
        }
      }
    } catch {}
    return [];
  }

  function saveUsers(users: StoredUserAccount[]) {
    try {
      const cleaned = users.filter((u) => !isSyntheticTestUser(u?.userId, u?.email, u?.name));
      fs.writeFileSync(USERS_FILE, JSON.stringify(cleaned, null, 2), 'utf-8');
    } catch (e) {
      console.warn('Error saving users:', e);
    }
  }

  function loadSessions(): Record<string, StoredSession> {
    try {
      if (fs.existsSync(SESSIONS_FILE)) {
        return JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf-8'));
      }
    } catch {}
    return {};
  }

  function saveSessions(sessions: Record<string, StoredSession>) {
    try {
      fs.writeFileSync(SESSIONS_FILE, JSON.stringify(sessions, null, 2), 'utf-8');
    } catch (e) {
      console.warn('Error saving sessions:', e);
    }
  }

  function loadUserUsageMap(): Record<string, UserDailyUsageRecord> {
    try {
      if (fs.existsSync(USER_USAGE_FILE)) {
        return JSON.parse(fs.readFileSync(USER_USAGE_FILE, 'utf-8'));
      }
    } catch {}
    return {};
  }

  function saveUserUsageMap(usageMap: Record<string, UserDailyUsageRecord>) {
    try {
      fs.writeFileSync(USER_USAGE_FILE, JSON.stringify(usageMap, null, 2), 'utf-8');
    } catch (e) {
      console.warn('Error saving user daily usage:', e);
    }
  }

  function getUserFreeUsageSnapshot(userId: string) {
    const todayKey = getMyanmarDateKey();
    const usageMap = loadUserUsageMap();
    const rec = usageMap[userId];
    const freeUsedToday = rec && rec.dateKey === todayKey ? Math.max(0, rec.freeVideosUsedToday || 0) : 0;
    const paidVideosToday = rec && rec.dateKey === todayKey ? Math.max(0, rec.paidVideosToday || 0) : 0;
    const freeRemaining = Math.max(0, FREE_DAILY_VIDEO_LIMIT_SERVER - freeUsedToday);
    return {
      dateKey: todayKey,
      freeUsedToday,
      freeRemaining,
      freeLimit: FREE_DAILY_VIDEO_LIMIT_SERVER,
      usedFreeToday: freeUsedToday > 0,
      paidVideosToday,
      totalFreeVideos: rec?.totalFreeVideos || 0,
      totalPaidVideos: rec?.totalPaidVideos || 0,
      lastUsedAt: rec?.lastUsedAt || 0,
      lastMode: rec?.lastMode
    };
  }

  function recordUserFreeUsage(userId: string) {
    const todayKey = getMyanmarDateKey();
    const usageMap = loadUserUsageMap();
    const prev = usageMap[userId];
    const prevFreeToday = prev && prev.dateKey === todayKey ? Math.max(0, prev.freeVideosUsedToday || 0) : 0;
    const prevPaidToday = prev && prev.dateKey === todayKey ? Math.max(0, prev.paidVideosToday || 0) : 0;
    usageMap[userId] = {
      dateKey: todayKey,
      freeVideosUsedToday: prevFreeToday + 1,
      paidVideosToday: prevPaidToday,
      totalFreeVideos: (prev?.totalFreeVideos || 0) + 1,
      totalPaidVideos: prev?.totalPaidVideos || 0,
      lastUsedAt: Date.now(),
      lastMode: 'free'
    };
    saveUserUsageMap(usageMap);
    return getUserFreeUsageSnapshot(userId);
  }

  function recordUserPaidUsage(userId: string) {
    if (!userId) return getUserFreeUsageSnapshot('');
    const todayKey = getMyanmarDateKey();
    const usageMap = loadUserUsageMap();
    const prev = usageMap[userId];
    const prevFreeToday = prev && prev.dateKey === todayKey ? Math.max(0, prev.freeVideosUsedToday || 0) : 0;
    const prevPaidToday = prev && prev.dateKey === todayKey ? Math.max(0, prev.paidVideosToday || 0) : 0;
    usageMap[userId] = {
      dateKey: todayKey,
      freeVideosUsedToday: prevFreeToday,
      paidVideosToday: prevPaidToday + 1,
      totalFreeVideos: prev?.totalFreeVideos || 0,
      totalPaidVideos: (prev?.totalPaidVideos || 0) + 1,
      lastUsedAt: Date.now(),
      lastMode: 'paid'
    };
    saveUserUsageMap(usageMap);
    return getUserFreeUsageSnapshot(userId);
  }

  function getWebsiteUserStats() {
    const users = loadUsers();
    const bannedUsers = loadBannedUsers();

    const enriched = users.map((u) => {
      const bal = getEffectiveUserBalance(u.userId, u.email);
      const usage = getUserFreeUsageSnapshot(u.userId);
      const isPaidUser = Boolean(bal.paidMode);
      const banRec = isUserBanned(u.email, u.userId);
      return {
        ...u,
        credits: bal.credits || 0,
        paidMode: Boolean(bal.paidMode),
        activePlanId: bal.activePlanId || 'free',
        isPaidUser,
        isBanned: Boolean(banRec),
        banReason: banRec?.reason,
        usage
      };
    });

    const sorted = [...enriched].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const paidUsers = sorted.filter((u) => u.isPaidUser);
    const freeUsers = sorted.filter((u) => !u.isPaidUser);
    const activeFreeTodayUsers = sorted.filter((u) => u.usage.usedFreeToday);
    const activePaidTodayUsers = sorted.filter((u) => u.usage.paidVideosToday > 0);
    const totalFreeVideosToday = sorted.reduce((acc, u) => acc + u.usage.freeUsedToday, 0);
    const totalPaidVideosToday = sorted.reduce((acc, u) => acc + u.usage.paidVideosToday, 0);
    const totalPaidVideosAllTime = sorted.reduce((acc, u) => acc + u.usage.totalPaidVideos, 0);

    return {
      dateKey: getMyanmarDateKey(),
      totalUsers: sorted.length,
      freeUsersCount: freeUsers.length,
      paidUsersCount: paidUsers.length,
      bannedUsersCount: bannedUsers.length,
      activeFreeTodayCount: activeFreeTodayUsers.length,
      activePaidTodayCount: activePaidTodayUsers.length,
      totalFreeVideosToday,
      totalPaidVideosToday,
      totalPaidVideosAllTime,
      users: sorted,
      freeUsers,
      paidUsers,
      bannedUsers,
      activeFreeTodayUsers,
      activePaidTodayUsers
    };
  }

  function runOneTimeCrackRemediation() {
    try {
      if (fs.existsSync(CRACK_REMEDIATION_FILE)) return;
      const offendingEmail = 'thesix070bio@gmail.com';
      const deductRes = deductOrZeroUserCredits(
        offendingEmail,
        'all',
        'Unauthorized VIP Creator Grant (+3000 Cr) revoked automatically',
        'Security Remediation'
      );
      banUserAccount(
        offendingEmail,
        'Unauthorized Credit Exploit (VIP Creator Grant)',
        'Security Remediation'
      );
      fs.writeFileSync(
        CRACK_REMEDIATION_FILE,
        JSON.stringify(
          {
            appliedAt: Date.now(),
            target: offendingEmail,
            deducted: deductRes.deducted
          },
          null,
          2
        ),
        'utf-8'
      );
      console.log(
        `🛡️ [Security Remediation] Revoked ${deductRes.deducted} credits & permanently banned ${offendingEmail}`
      );
    } catch (err) {
      console.warn('[Security Remediation] Warning:', err);
    }
  }

  interface PaymentRecord {
    id: string;
    userId: string;
    planName: string;
    credits: number;
    amountMmk: string;
    walletType: string;
    walletAccountName: string;
    walletPhone: string;
    senderPhone: string;
    txnId: string;
    slipBase64?: string | null;
    status: 'pending' | 'approved' | 'rejected';
    rejectionReason?: string;
    createdAt: number;
    approvedAt?: number;
    telegramDelivered: boolean;
    telegramError?: string;
  }

  function loadPayments(): PaymentRecord[] {
    try {
      if (fs.existsSync(PAYMENT_FILE)) {
        const raw = fs.readFileSync(PAYMENT_FILE, 'utf-8');
        return JSON.parse(raw);
      }
    } catch (e) {
      console.warn('Error reading payment submissions:', e);
    }
    // Seed initial realistic payment records
    const initialRecords: PaymentRecord[] = [
      {
        id: 'txn_seed_1',
        userId: 'UID-84920',
        planName: 'Starter Pack',
        credits: 500,
        amountMmk: '12,000 MMK',
        walletType: 'KBZ Pay',
        walletAccountName: 'Ma Pyone Pyone',
        walletPhone: '09797407339',
        senderPhone: '09965412890',
        txnId: '521409',
        slipBase64: null,
        status: 'pending',
        createdAt: Date.now() - 25 * 60 * 1000,
        telegramDelivered: false
      },
      {
        id: 'txn_seed_2',
        userId: 'UID-38192',
        planName: 'Creator Pro',
        credits: 1500,
        amountMmk: '30,000 MMK',
        walletType: 'Wave Pay',
        walletAccountName: 'KAUNG HTET',
        walletPhone: '09772350006',
        senderPhone: '09781234567',
        txnId: '894120',
        slipBase64: null,
        status: 'pending',
        createdAt: Date.now() - 45 * 60 * 1000,
        telegramDelivered: false
      },
      {
        id: 'txn_seed_3',
        userId: 'UID-91823',
        planName: 'Creator Pro Max',
        credits: 3500,
        amountMmk: '65,000 MMK',
        walletType: 'Wave Pay',
        walletAccountName: 'KAUNG HTET',
        walletPhone: '09772350006',
        senderPhone: '09420088912',
        txnId: '310948',
        slipBase64: null,
        status: 'approved',
        createdAt: Date.now() - 3 * 3600 * 1000,
        approvedAt: Date.now() - 2 * 3600 * 1000,
        telegramDelivered: true
      }
    ];
    savePayments(initialRecords);
    return initialRecords;
  }

  function savePayments(records: PaymentRecord[]) {
    try {
      fs.writeFileSync(PAYMENT_FILE, JSON.stringify(records, null, 2), 'utf-8');
    } catch (e) {
      console.warn('Error saving payment submissions:', e);
    }
  }

  const PUBLIC_ADMIN_URL =
    process.env.APP_URL ||
    'https://ais-pre-iwslrdcjvk4m6m3i2tsp6k-944018305379.asia-southeast1.run.app/admin';

  async function notifyTelegramAdmin(
    text: string,
    photoBase64?: string | null,
    replyMarkup?: any
  ): Promise<{ success: boolean; error?: string }> {
    try {
      if (photoBase64 && photoBase64.startsWith('data:image')) {
        const matches = photoBase64.match(/^data:image\/([a-zA-Z0-9]+);base64,(.+)$/);
        if (matches && matches[2]) {
          try {
            const imageBuffer = Buffer.from(matches[2], 'base64');
            const formData = new FormData();
            formData.append('chat_id', TELEGRAM_ADMIN_CHAT_ID);
            formData.append('caption', text);
            if (replyMarkup) {
              formData.append('reply_markup', JSON.stringify(replyMarkup));
            }
            const blob = new Blob([imageBuffer], { type: `image/${matches[1] || 'jpeg'}` });
            formData.append('photo', blob, `slip_${Date.now()}.${matches[1] || 'jpg'}`);

            const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendPhoto`, {
              method: 'POST',
              body: formData
            });
            const resJson = (await response.json()) as any;
            if (resJson.ok) {
              return { success: true };
            }
          } catch (photoErr) {
            console.warn('sendPhoto error, falling back to sendMessage:', photoErr);
          }
        }
      }

      const postBody: Record<string, any> = {
        chat_id: TELEGRAM_ADMIN_CHAT_ID,
        text: text
      };
      if (replyMarkup) {
        postBody.reply_markup = replyMarkup;
      }

      const response = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(postBody)
      });
      const resJson = (await response.json()) as any;
      if (resJson.ok) {
        return { success: true };
      }
      return { success: false, error: resJson.description || 'Telegram API returned error' };
    } catch (err) {
      return { success: false, error: String(err) };
    }
  }

  // Answer callback queries from inline buttons
  async function answerTelegramCallbackQuery(queryId: string, text?: string, showAlert = false) {
    try {
      await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          callback_query_id: queryId,
          text: text,
          show_alert: showAlert
        })
      });
    } catch (e) {
      console.warn('answerTelegramCallbackQuery error:', e);
    }
  }

  async function notifyPaidModeVideoGenerated(opts: {
    userId: string;
    email?: string;
    name?: string;
    durationSec?: number;
    modeLabel?: string;
    usage: ReturnType<typeof getUserFreeUsageSnapshot>;
  }) {
    try {
      if (isSyntheticTestUser(opts.userId, opts.email, opts.name)) return;
      const stats = getWebsiteUserStats();
      const durSec = Math.max(0, Math.round(opts.durationSec || 0));
      const durLabel =
        durSec > 0
          ? `${Math.floor(durSec / 60)}:${String(durSec % 60).padStart(2, '0')}`
          : '-';
      const safeUidForCb = String(opts.userId || '').slice(0, 40);
      const msg = [
        `💎 [PAID MODE · UNLIMITED] ဗီဒီယို ထုတ်ယူပြီးစီးမှု`,
        `━━━━━━━━━━━━━━━━━━━`,
        `🪪 User ID: ${opts.userId}`,
        formatTelegramUserContactLine({ email: opts.email }),
        `🎬 Studio Mode: ${opts.modeLabel || 'Paid Mode Studio'} (${durLabel})`,
        `⚡ အဆင့်: PAID MODE (Unlimited)`,
        `📊 ယနေ့ Paid Mode ဗီဒီယို: ${opts.usage.paidVideosToday} ပုဒ်`,
        `📈 စုစုပေါင်း Paid Mode ဗီဒီယို: ${opts.usage.totalPaidVideos} ပုဒ်`,
        `━━━━━━━━━━━━━━━━━━━`,
        `💎 ယနေ့ Paid Mode စုစုပေါင်း: ${stats.totalPaidVideosToday} ပုဒ် (All-time: ${stats.totalPaidVideosAllTime} ပုဒ်)`,
        `⏰ အချိန်: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Yangon' })}`
      ].join('\n');

      const kb: any[][] = [
        [{ text: `💎 Paid Mode Users & Videos (${stats.totalPaidVideosAllTime})`, callback_data: 'cmd_paid_users' }]
      ];
      if (safeUidForCb) {
        kb.push([
          { text: '🔒 Free Mode ပြန်ချ', callback_data: `revokepaid_${safeUidForCb}` },
          { text: '🚫 Ban အကောင့်', callback_data: `ban_${safeUidForCb}` }
        ]);
      }
      await notifyTelegramAdmin(msg, null, { inline_keyboard: kb });
    } catch (e) {
      console.warn('notifyPaidModeVideoGenerated error:', e);
    }
  }

  async function sendTelegramBanListReport(chatId: string) {
    try {
      const list = loadBannedUsers();
      const lines: string[] = [
        `🚫 [TTAK RECAP] Banned Accounts စာရင်း (${list.length} ဦး)`,
        `━━━━━━━━━━━━━━━━━━━`
      ];
      const kb: any[][] = [];

      if (list.length === 0) {
        lines.push(`✅ လက်ရှိ Ban ထားသော Gmail / User မရှိပါ။`);
      } else {
        list.slice(0, 15).forEach((b, idx) => {
          const label = [b.email, b.userId].filter(Boolean).join(' · ') || b.id;
          const dt = new Date(b.bannedAt).toLocaleString('en-GB', { timeZone: 'Asia/Yangon' });
          lines.push(
            `${idx + 1}. 🚫 ${label}\n   └ Reason: ${b.reason}\n   └ By: ${b.bannedBy} (${dt})`
          );
          if (idx < 6) {
            const cbTarget = (b.userId || b.id).slice(0, 48);
            kb.push([{ text: `✅ Unban: ${label.slice(0, 28)}`, callback_data: `unban_${cbTarget}` }]);
          }
        });
      }

      lines.push(
        `━━━━━━━━━━━━━━━━━━━`,
        `📌 Commands: /plans · /grantpro <Gmail|UID> · /grantpromax <Gmail|UID> · /revokepaid <Gmail|UID> · /ban <Gmail|UID> · /unban <Gmail|UID>`
      );
      kb.push([{ text: '👑 Admin Panel', callback_data: 'cmd_admin' }]);

      await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: lines.join('\n').slice(0, 4000),
          reply_markup: { inline_keyboard: kb }
        })
      });
    } catch (e) {
      console.warn('sendTelegramBanListReport error:', e);
    }
  }

  async function sendTelegramUserStatsReport(
    chatId: string,
    filter: 'all' | 'free' | 'paid' | 'free_active' = 'all'
  ) {
    try {
      const stats = getWebsiteUserStats();
      const targetList =
        filter === 'paid'
          ? stats.paidUsers
          : filter === 'free'
            ? stats.freeUsers
            : filter === 'free_active'
              ? stats.activeFreeTodayUsers
              : stats.users;

      const titleMap: Record<typeof filter, string> = {
        all: '👥 Website Sign Up Users အားလုံး',
        free: '🆓 FREE MODE Users စာရင်း',
        paid: '💎 PAID MODE (Unlimited) Users နှင့် ဗီဒီယို စာရင်း',
        free_active: `🎬 ယနေ့ (${stats.dateKey}) FREE MODE သုံးနေသူများ`
      };

      const lines: string[] = [
        `📊 [TTAK RECAP] ${titleMap[filter]}`,
        `━━━━━━━━━━━━━━━━━━━`,
        `👥 စုစုပေါင်း Sign Up: ${stats.totalUsers} ဦး (🚫 Banned: ${stats.bannedUsersCount} ဦး)`,
        `🆓 FREE MODE: ${stats.freeUsersCount} ဦး | 💎 PAID MODE: ${stats.paidUsersCount} ဦး`,
        `🎬 ယနေ့ FREE MODE: ${stats.activeFreeTodayCount} ဦး (${stats.totalFreeVideosToday} ပုဒ်)`,
        `💎 PAID MODE ဗီဒီယို: ယနေ့ ${stats.totalPaidVideosToday} ပုဒ် | စုစုပေါင်း ${stats.totalPaidVideosAllTime} ပုဒ်`,
        `━━━━━━━━━━━━━━━━━━━`
      ];

      if (targetList.length === 0) {
        lines.push(`ℹ️ ဤစာရင်းတွင် User မရှိသေးပါ။`);
      } else {
        const shown = targetList.slice(0, 15);
        shown.forEach((u, idx) => {
          const banTag = u.isBanned ? ' 🚫[BANNED]' : '';
          const typeTag = formatUserTierBadgeForTelegram(u.isPaidUser, u.activePlanId);
          const paidVidInfo = `💎 Paid ဗီဒီယို: ယနေ့ ${u.usage.paidVideosToday} ပုဒ် | စုစုပေါင်း ${u.usage.totalPaidVideos} ပုဒ်`;
          const freeStatus = u.usage.usedFreeToday
            ? `Free ယနေ့ ${u.usage.freeUsedToday}/${u.usage.freeLimit} ပုဒ်`
            : `Free 0/${u.usage.freeLimit}`;
          lines.push(
            `${idx + 1}. ${u.userId} · ${u.email}${banTag}\n   └ ${typeTag} | ${paidVidInfo}\n   └ ${freeStatus}`
          );
        });
        if (targetList.length > 15) {
          lines.push(`\n… နှင့် အခြား User ${targetList.length - 15} ဦး ထပ်မံရှိပါသေးသည်။\n(အသေးစိတ်စစ်ရန် /user <UID သို့မဟုတ် Gmail> ဟု ပို့ပါ)`);
        }
      }

      await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: lines.join('\n').slice(0, 4000),
          reply_markup: {
            inline_keyboard: [
              [
                { text: `👥 All (${stats.totalUsers})`, callback_data: 'cmd_users' },
                { text: `🎬 Free Active (${stats.activeFreeTodayCount})`, callback_data: 'cmd_free_active' }
              ],
              [
                { text: `🆓 FREE MODE (${stats.freeUsersCount})`, callback_data: 'cmd_free_users' },
                { text: `💎 PAID MODE (${stats.paidUsersCount})`, callback_data: 'cmd_paid_users' }
              ],
              [
                { text: `🚫 Ban List (${stats.bannedUsersCount})`, callback_data: 'cmd_banlist' },
                { text: '👑 Admin Panel', callback_data: 'cmd_admin' }
              ]
            ]
          }
        })
      });
    } catch (e) {
      console.warn('sendTelegramUserStatsReport error:', e);
    }
  }

  async function notifyNewUserSignup(user: StoredUserAccount) {
    try {
      if (isSyntheticTestUser(user.userId, user.email, user.name)) {
        return;
      }
      const stats = getWebsiteUserStats();
      const methodLabel =
        user.provider === 'google'
          ? 'Google / Gmail (One-Tap)'
          : user.provider === 'telegram'
            ? 'Telegram OTP'
            : 'Email';
      const msg = [
        `🆕 [TTAK RECAP] Website Sign Up အသစ်!`,
        `━━━━━━━━━━━━━━━━━━━`,
        `🪪 User ID: ${user.userId}`,
        `👤 Name: ${user.name}`,
        formatTelegramUserContactLine({
          email: user.email,
          provider: user.provider,
          telegramChatId: user.telegramChatId
        }),
        `🔐 Login Method: ${methodLabel}`,
        `🆓 Free Daily Usage: 0 / ${FREE_DAILY_VIDEO_LIMIT_SERVER} ပုဒ် (သုံးမထားသေးပါ)`,
        `━━━━━━━━━━━━━━━━━━━`,
        `👥 စုစုပေါင်း Sign Up: ${stats.totalUsers} ဦး`,
        `🆓 Free Users: ${stats.freeUsersCount} ဦး | 💎 Paid Users: ${stats.paidUsersCount} ဦး`,
        `⏰ အချိန်: ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Yangon' })}`
      ].join('\n');

      await notifyTelegramAdmin(msg, null, {
        inline_keyboard: [
          [
            { text: `👥 Users စာရင်း (${stats.totalUsers})`, callback_data: 'cmd_users' },
            { text: '🎬 Daily Free Usage စစ်မည်', callback_data: 'cmd_free_active' }
          ]
        ]
      });
    } catch (e) {
      console.warn('notifyNewUserSignup error:', e);
    }
  }

  function escapeTelegramHtml(text: string): string {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  async function sendTelegramChunkedMessages(
    chatId: string,
    sections: string[],
    options?: {
      parseMode?: 'HTML';
      replyMarkup?: Record<string, unknown>;
    }
  ) {
    const MAX_LEN = 3800;
    const chunks: string[] = [];
    let current = '';

    for (const section of sections) {
      const candidate = current ? `${current}\n${section}` : section;
      if (candidate.length <= MAX_LEN) {
        current = candidate;
      } else {
        if (current) {
          chunks.push(current);
          current = '';
        }
        if (section.length <= MAX_LEN) {
          current = section;
        } else {
          for (let i = 0; i < section.length; i += MAX_LEN) {
            chunks.push(section.slice(i, i + MAX_LEN));
          }
        }
      }
    }
    if (current) chunks.push(current);
    if (chunks.length === 0) return;

    for (let i = 0; i < chunks.length; i++) {
      const isLast = i === chunks.length - 1;
      const prefix = chunks.length > 1 ? `📄 [${i + 1}/${chunks.length}]\n` : '';
      const payload: Record<string, unknown> = {
        chat_id: chatId,
        text: `${prefix}${chunks[i]}`.slice(0, 4096)
      };
      if (options?.parseMode) {
        payload.parse_mode = options.parseMode;
      }
      if (isLast && options?.replyMarkup) {
        payload.reply_markup = options.replyMarkup;
      }
      await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }
  }

  async function sendTelegramApiKeysReport(
    chatId: string,
    options?: { showFullKeys?: boolean }
  ) {
    try {
      if (String(chatId) !== TELEGRAM_ADMIN_CHAT_ID) return;
      const showFullKeys = Boolean(options?.showFullKeys);
      const state = loadApiKeyPoolState();
      const now = Date.now();
      const todayKey = getPoolDateKey(now);

      const gemKeys = state.keys.filter((k) => k.provider === 'gemini');
      const groqKeys = state.keys.filter((k) => k.provider === 'groq');

      const formatList = (list: AdminApiKeyRecord[], offset: number) => {
        if (list.length === 0) {
          return ['  (Key မထည့်ရသေးပါ)'];
        }
        return list.map((k, idx) => {
          const num = offset + idx + 1;
          const isCooling = k.status === 'cooldown' && k.cooldownUntil > now;
          const isInvalid = k.status === 'invalid';
          const statusLabel = !k.enabled
            ? '⏸️ Paused'
            : isCooling
              ? `⏳ 24h Rest (${formatCooldownRemaining(k.cooldownUntil, now)} ကျန်)`
              : isInvalid
                ? `❌ Invalid (${formatCooldownRemaining(k.cooldownUntil, now)} ကျန်)`
                : '✅ Ready';
          const dailyUsed = k.dailyDateKey === todayKey ? k.dailyUsageCount || 0 : 0;
          const statsLine = `   └ သုံးပြီး: စုစုပေါင်း ${k.usageCount || 0}x (ယနေ့ ${dailyUsed}x) | Limit Hits: ${k.failoverCount || 0}x`;
          if (showFullKeys) {
            return `${num}. <b>${escapeTelegramHtml(k.label)}</b> · ${escapeTelegramHtml(statusLabel)}\n   <code>${escapeTelegramHtml(k.apiKey)}</code>\n${escapeTelegramHtml(statsLine)}`;
          }
          return `${num}. ${k.label} (${k.maskedKey}) · ${statusLabel}\n${statsLine}`;
        });
      };

      const gemReady = gemKeys.filter((k) => k.enabled && k.status === 'healthy').length;
      const groqReady = groqKeys.filter((k) => k.enabled && k.status === 'healthy').length;

      const headerLine = showFullKeys
        ? `🔓 [TTAK OWNER API KEYS · FULL KEYS VIEW]`
        : `🔑 [TTAK OWNER API KEYS & LIMIT MONITOR]`;

      const lines = [
        showFullKeys ? `<b>${escapeTelegramHtml(headerLine)}</b>` : headerLine,
        `━━━━━━━━━━━━━━━━━━━`,
        `🤖 Gemini Keys (${gemReady}/${gemKeys.length} Ready):`,
        ...formatList(gemKeys, 0),
        `━━━━━━━━━━━━━━━━━━━`,
        `🎙️ Groq STT Keys (${groqReady}/${groqKeys.length} Ready):`,
        ...formatList(groqKeys, gemKeys.length),
        `━━━━━━━━━━━━━━━━━━━`,
        `⚡ စုစုပေါင်း Limit Auto-Switch: ${state.totalFailovers || 0} ကြိမ်`,
        `📌 Commands: /keys · /fullkeys · /key &lt;#&gt; · /addgemini · /addgroq · /resetkeys · /resetkey &lt;#&gt; · /delkey &lt;#&gt;`.replace(
          /&lt;|&gt;/g,
          (m) => (showFullKeys ? m : m === '&lt;' ? '<' : '>')
        )
      ];

      await sendTelegramChunkedMessages(chatId, lines, {
        parseMode: showFullKeys ? 'HTML' : undefined,
        replyMarkup: {
          inline_keyboard: [
            [
              showFullKeys
                ? { text: '🔒 Key ဝှက်ပြီး ကြည့်မည်', callback_data: 'cmd_keys' }
                : { text: '👁️ Key အစအဆုံး ကြည့်မည် (Full Keys)', callback_data: 'cmd_keys_full' }
            ],
            [
              { text: '➕ Gemini Key ထည့်နည်း', callback_data: 'cmd_keys_add_gemini' },
              { text: '➕ Groq Key ထည့်နည်း', callback_data: 'cmd_keys_add_groq' }
            ],
            [
              { text: '🔓 24h Rest အားလုံး ပြန်ဖွင့်', callback_data: 'cmd_keys_reset_all' },
              {
                text: '🔄 Refresh Keys',
                callback_data: showFullKeys ? 'cmd_keys_full' : 'cmd_keys'
              }
            ],
            [{ text: '👑 Admin Panel', callback_data: 'cmd_admin' }]
          ]
        }
      });
    } catch (e) {
      console.warn('sendTelegramApiKeysReport error:', e);
    }
  }

  // Send Admin Dashboard message in Telegram
  async function sendTelegramAdminDashboard(chatId: string) {
    try {
      const all = loadPayments();
      const pending = all.filter((p) => p.status === 'pending');
      const approvedCount = all.filter((p) => p.status === 'approved').length;
      const stats = getWebsiteUserStats();

      const inlineKeyboard: any[][] = [];

      // Add 1-tap approve buttons for up to 4 pending items
      if (pending.length > 0) {
        for (const p of pending.slice(0, 4)) {
          inlineKeyboard.push([
            {
              text: `✅ အတည်ပြု (PAID): ${p.txnId}`,
              callback_data: `approve_${p.id}`
            },
            {
              text: `❌ ငြင်း: ${p.txnId}`,
              callback_data: `reject_${p.id}`
            }
          ]);
        }
      }

      // User & Daily Free Usage Inspection Buttons
      inlineKeyboard.push([
        {
          text: `👥 Users (${stats.totalUsers}) & Free Daily`,
          callback_data: 'cmd_users'
        },
        {
          text: `🎬 ယနေ့ FREE သုံးသူ (${stats.activeFreeTodayCount})`,
          callback_data: 'cmd_free_active'
        }
      ]);

      inlineKeyboard.push([
        {
          text: `🆓 FREE MODE (${stats.freeUsersCount})`,
          callback_data: 'cmd_free_users'
        },
        {
          text: `💎 PAID MODE (${stats.paidUsersCount})`,
          callback_data: 'cmd_paid_users'
        }
      ]);

      inlineKeyboard.push([
        {
          text: `🚫 Ban List (${stats.bannedUsersCount})`,
          callback_data: 'cmd_banlist'
        },
        {
          text: `🔑 API Keys`,
          callback_data: 'cmd_keys'
        },
        {
          text: `👁️ Full Keys`,
          callback_data: 'cmd_keys_full'
        }
      ]);

      inlineKeyboard.push([
        {
          text: `💎 Plans & ဈေးနှုန်း (25k / 45k)`,
          callback_data: 'cmd_plans'
        },
        {
          text: `🌐 Web Admin Panel`,
          url: PUBLIC_ADMIN_URL
        }
      ]);

      // Add refresh button
      inlineKeyboard.push([
        {
          text: `🔄 စာရင်း ပြန်စစ်မည် (Refresh)`,
          callback_data: `cmd_admin`
        }
      ]);

      let messageText = [
        `👑 [TTAK RECAP] ADMIN CONTROL PANEL`,
        `━━━━━━━━━━━━━━━━━━━`,
        `👥 Website Sign Up စုစုပေါင်း: ${stats.totalUsers} ဦး (🚫 Banned: ${stats.bannedUsersCount} ဦး)`,
        `🆓 Free Mod: ${stats.freeUsersCount} ဦး | 💎 Pro / Pro Max: ${stats.paidUsersCount} ဦး`,
        `🎬 ယနေ့ Free Mod: ${stats.activeFreeTodayCount} ဦး (ဗီဒီယို ${stats.totalFreeVideosToday} ပုဒ်)`,
        `💎 Paid Mode ဗီဒီယို: ယနေ့ ${stats.totalPaidVideosToday} ပုဒ် | စုစုပေါင်း ${stats.totalPaidVideosAllTime} ပုဒ်`,
        `━━━━━━━━━━━━━━━━━━━`,
        `📦 Plan ဈေးနှုန်းများ:`,
        `  • 🆓 Free Mod: 0 MMK (All Modes · 5/day · 2:30m · 2 Gemini Keys)`,
        `  • ⭐ Pro Plan: 25,000 MMK (1080p · Captions Only · Dub 7m · 5 Keys)`,
        `  • 👑 Pro Max: 45,000 MMK (Dub Video စဆုံး · Pro Director · 10 Keys)`,
        `━━━━━━━━━━━━━━━━━━━`,
        `📊 စစ်ဆေးရန် ပြေစာများ (Pending): ${pending.length} ခု`,
        `✅ အတည်ပြုပြီး (Approved): ${approvedCount} ခု`,
        `💰 လက်ခံ Wallet များ:`,
        `  • Wave: 09772350006 (KAUNG HTET)`,
        `  • KBZ: 09797407339 (Ma Pyone Pyone)`,
        `━━━━━━━━━━━━━━━━━━━`,
        `🔍 Bot Commands: /plans · /grantpro <Gmail|UID> · /grantpromax <Gmail|UID> · /revokepaid <Gmail|UID> · /ban · /users · /user · /keys · /help`
      ].join('\n');

      if (pending.length > 0) {
        messageText += `\n👇 အောက်ပါ ခလုတ်များဖြင့် တိုက်ရိုက် အတည်ပြု/စစ်ဆေးနိုင်ပါသည်:`;
      } else {
        messageText += `\n✨ စစ်ဆေးရန် ပြေစာ မရှိသေးပါ (All Clear)`;
      }

      await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: messageText,
          reply_markup: {
            inline_keyboard: inlineKeyboard
          }
        })
      });
    } catch (e) {
      console.warn('sendTelegramAdminDashboard error:', e);
    }
  }

  function isTelegramAdminSender(msg: any): boolean {
    const chatId = String(msg?.chat?.id || '');
    const fromId = String(msg?.from?.id || '');
    return chatId === TELEGRAM_ADMIN_CHAT_ID && fromId === TELEGRAM_ADMIN_CHAT_ID;
  }

  function isTelegramAdminCallback(cb: any): boolean {
    const chatId = String(cb?.message?.chat?.id || '');
    const fromId = String(cb?.from?.id || '');
    return chatId === TELEGRAM_ADMIN_CHAT_ID && fromId === TELEGRAM_ADMIN_CHAT_ID;
  }

  // Handle incoming Telegram Updates (Messages & Button Clicks)
  async function handleTelegramUpdate(update: any) {
    try {
      // 1. If user sent a message (or edited message)
      const incomingMessage = update.message || update.edited_message;
      if (incomingMessage) {
        const chatId = String(incomingMessage.chat?.id);
        const isAdminSender = isTelegramAdminSender(incomingMessage);
        const text = (incomingMessage.text || '').trim();
        const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase();

        if (cmd === '/id' || !isAdminSender) {
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: `🪪 သင့် Telegram Chat ID: ${chatId}\n\nWebsite Sign Up / Login စာမျက်နှာတွင် ဤ Chat ID ကို ထည့်သွင်း၍ OTP ကုဒ် ရယူနိုင်ပါသည်။`
            })
          });
          return;
        }

        if (isAdminSender && (cmd === '/admin' || cmd === '/start' || cmd === '/pending')) {
          await sendTelegramAdminDashboard(chatId);
          return;
        }

        // Owner API Key Management Commands (Admin Chat ID ONLY)
        const lowerFullText = text.toLowerCase();
        const isBurmeseFullKeyRequest =
          lowerFullText.includes('စဆုံး') ||
          lowerFullText.includes('fullkey') ||
          lowerFullText.includes('full key');
        if (
          chatId === TELEGRAM_ADMIN_CHAT_ID &&
          (cmd === '/keys' ||
            cmd === '/apikeys' ||
            cmd === '/keylimit' ||
            cmd === '/keystats' ||
            cmd === '/fullkeys' ||
            cmd === '/keysfull' ||
            isBurmeseFullKeyRequest)
        ) {
          const arg = text.split(/\s+/)[1]?.toLowerCase() || '';
          const showFull =
            isBurmeseFullKeyRequest ||
            cmd === '/fullkeys' ||
            cmd === '/keysfull' ||
            arg === 'full' ||
            arg === 'all' ||
            arg === 'show';
          await sendTelegramApiKeysReport(chatId, { showFullKeys: showFull });
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && cmd === '/key') {
          const arg = text.replace(/^\/key(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim();
          const state = loadApiKeyPoolState();
          const ordered = [
            ...state.keys.filter((k) => k.provider === 'gemini'),
            ...state.keys.filter((k) => k.provider === 'groq')
          ];
          const numIdx = parseInt(arg, 10);
          const target =
            !Number.isNaN(numIdx) && numIdx >= 1 && numIdx <= ordered.length
              ? ordered[numIdx - 1]
              : state.keys.find((k) => k.id === arg);

          if (!target) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ Key "${arg || '?'}" မတွေ့ရှိပါ (ဥပမာ: /key 18 သို့မဟုတ် /fullkeys)`
              })
            });
            return;
          }

          const now = Date.now();
          const todayKey = getPoolDateKey(now);
          const dailyUsed = target.dailyDateKey === todayKey ? target.dailyUsageCount || 0 : 0;
          const isCooling = target.status === 'cooldown' && target.cooldownUntil > now;
          const statusLabel = !target.enabled
            ? '⏸️ Paused'
            : isCooling
              ? `⏳ 24h Rest (${formatCooldownRemaining(target.cooldownUntil, now)} ကျန်)`
              : target.status === 'invalid'
                ? '❌ Invalid'
                : '✅ Ready';
          const displayNum = ordered.findIndex((k) => k.id === target.id) + 1;

          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              parse_mode: 'HTML',
              text: [
                `🔑 <b>#${displayNum}. ${escapeTelegramHtml(target.label)}</b> (${escapeTelegramHtml(target.provider.toUpperCase())})`,
                `━━━━━━━━━━━━━━━━━━━`,
                `Status: ${escapeTelegramHtml(statusLabel)}`,
                `Full Key (နှိပ်၍ Copy ယူပါ):`,
                `<code>${escapeTelegramHtml(target.apiKey)}</code>`,
                `သုံးပြီး: စုစုပေါင်း ${target.usageCount || 0}x (ယနေ့ ${dailyUsed}x) | Limit Hits: ${target.failoverCount || 0}x`,
                target.lastError ? `Last Error: ${escapeTelegramHtml(target.lastError)}` : ''
              ]
                .filter(Boolean)
                .join('\n'),
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '👁️ Full Keys အားလုံးကြည့်', callback_data: 'cmd_keys_full' },
                    { text: '🔑 Key List', callback_data: 'cmd_keys' }
                  ]
                ]
              }
            })
          });
          return;
        }

        if (
          chatId === TELEGRAM_ADMIN_CHAT_ID &&
          (cmd === '/addgemini' || cmd === '/addgroq')
        ) {
          const isGeminiCmd = cmd === '/addgemini';
          const provider: ApiProviderType = isGeminiCmd ? 'gemini' : 'groq';
          const rawBody = text.replace(/^\/add(?:gemini|groq)(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim();

          if (!rawBody) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: isGeminiCmd
                  ? `➕ Gemini API Key ထည့်သွင်းနည်း:\n/addgemini KEY1 KEY2 ...\n(တစ်ကြောင်းစီ သို့မဟုတ် Space ခြားပြီး Key ၅-၆ ခု တစ်ပြိုင်နက် ထည့်နိုင်ပါသည်)`
                  : `➕ Groq API Key ထည့်သွင်းနည်း:\n/addgroq gsk_KEY1 gsk_KEY2 ...\n(တစ်ကြောင်းစီ သို့မဟုတ် Space ခြားပြီး Key ၅-၆ ခု တစ်ပြိုင်နက် ထည့်နိုင်ပါသည်)`
              })
            });
            return;
          }

          const parsedKeys = parseBulkApiKeysInput(rawBody, provider);
          if (parsedKeys.length === 0) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ မှန်ကန်သော API Key မတွေ့ရှိပါ (Key အရှည် အနည်းဆုံး ၁၂ လုံး ရှိရပါမည်)`
              })
            });
            return;
          }

          const state = loadApiKeyPoolState();
          let existingCount = state.keys.filter((k) => k.provider === provider).length;
          const addedList: string[] = [];
          let skippedDup = 0;

          for (const keyVal of parsedKeys) {
            if (state.keys.some((k) => k.provider === provider && k.apiKey === keyVal)) {
              skippedDup++;
              continue;
            }
            existingCount++;
            const rec: AdminApiKeyRecord = {
              id: `${provider}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              provider,
              label: `${provider === 'gemini' ? 'Gemini' : 'Groq'} Key #${existingCount}`,
              apiKey: keyVal,
              maskedKey: maskApiKeyString(keyVal),
              enabled: true,
              status: 'healthy',
              cooldownUntil: 0,
              usageCount: 0,
              dailyUsageCount: 0,
              dailyDateKey: getPoolDateKey(),
              failoverCount: 0,
              addedAt: Date.now(),
              isEnvDefault: false
            };
            state.keys.push(rec);
            addedList.push(`• ${rec.label} (${rec.maskedKey})`);
          }

          saveApiKeyPoolState(state);
          const totalProviderCount = state.keys.filter((k) => k.provider === provider).length;
          const summaryMsg = [
            addedList.length > 0
              ? `✅ ${provider.toUpperCase()} API Key ${addedList.length} ခု ထည့်သွင်းပြီးပါပြီ!`
              : `ℹ️ ထည့်ထားပြီးသား Duplicate Key များသာ ဖြစ်နေပါသည်`,
            ...addedList,
            skippedDup > 0 ? `⏭️ Duplicate ကျော်လိုက်မှု: ${skippedDup} ခု` : '',
            `📦 စုစုပေါင်း ${provider.toUpperCase()} Keys: ${totalProviderCount} ခု`
          ]
            .filter(Boolean)
            .join('\n');

          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: summaryMsg,
              reply_markup: {
                inline_keyboard: [[{ text: '🔑 API Keys & Limit စစ်မည်', callback_data: 'cmd_keys' }]]
              }
            })
          });
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && cmd === '/resetkeys') {
          const state = loadApiKeyPoolState();
          state.keys = state.keys.map((k) => ({
            ...k,
            status: 'healthy',
            cooldownUntil: 0,
            lastError: undefined
          }));
          saveApiKeyPoolState(state);
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: '🔓 24h Rest ကျနေသော Owner API Key အားလုံးကို ပြန်လည်ဖွင့်ပေးပြီးပါပြီ!'
            })
          });
          await sendTelegramApiKeysReport(chatId);
          return;
        }

        // Website Online Update Notification Commands (Admin Telegram Bot ONLY)
        if (
          chatId === TELEGRAM_ADMIN_CHAT_ID &&
          (cmd === '/notify' || cmd === '/announce')
        ) {
          const rawNotice = text.replace(/^\/(?:notify|announce)(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim();
          if (!rawNotice) {
            const currentNotice = loadSiteNotification();
            const statusText = currentNotice
              ? [
                  `📢 လက်ရှိ Website Online Notification:`,
                  `━━━━━━━━━━━━━━━━━━━`,
                  currentNotice.message,
                  `━━━━━━━━━━━━━━━━━━━`,
                  `🕒 Updated: ${new Date(currentNotice.updatedAt).toLocaleString('en-GB')}`,
                  ``,
                  `✏️ အသစ်ပြောင်းရန်: /notify <စာသား>`,
                  `🗑️ ဖျောက်ရန်: /clearnotify`
                ].join('\n')
              : [
                  `📢 လက်ရှိ Website Notification မတင်ထားပါ။`,
                  ``,
                  `✏️ Notification တင်ရန်:`,
                  `/notify Website Update တင်ပြီးပါပြီ (Paid Mode Unlimited!)`,
                  `🗑️ ဖျောက်ရန်: /clearnotify`
                ].join('\n');

            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: statusText
              })
            });
            return;
          }

          const cleanNotice = rawNotice.slice(0, 500);
          const nextNotice: SiteOnlineNotification = {
            id: `notif_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            message: cleanNotice,
            updatedAt: Date.now(),
            active: true
          };
          saveSiteNotification(nextNotice);

          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: [
                `✅ Website Online Notification တင်ပြီးပါပြီ!`,
                `━━━━━━━━━━━━━━━━━━━`,
                `📢 ${nextNotice.message}`,
                `━━━━━━━━━━━━━━━━━━━`,
                `ℹ️ User များ Website ပေါ်တွင် ၁ ကြိမ် မြင်ရပြီး X နှိပ်၍ ဖျောက်ထားပါက Reload လုပ်တိုင်း ထပ်မပေါ်တော့ပါ။`,
                `🗑️ ဖျောက်လိုပါက /clearnotify ပို့ပါ။`
              ].join('\n')
            })
          });
          return;
        }

        if (
          chatId === TELEGRAM_ADMIN_CHAT_ID &&
          (cmd === '/clearnotify' || cmd === '/delnotify')
        ) {
          saveSiteNotification(null);
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: '🗑️ Website Online Notification ကို ဖယ်ရှားပိတ်သိမ်းပြီးပါပြီ။'
            })
          });
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && cmd === '/resetkey') {
          const arg = text.replace(/^\/resetkey(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim();
          const state = loadApiKeyPoolState();
          const ordered = [
            ...state.keys.filter((k) => k.provider === 'gemini'),
            ...state.keys.filter((k) => k.provider === 'groq')
          ];
          const numIdx = parseInt(arg, 10);
          const target =
            !Number.isNaN(numIdx) && numIdx >= 1 && numIdx <= ordered.length
              ? ordered[numIdx - 1]
              : state.keys.find((k) => k.id === arg);

          if (!target) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ Key "${arg}" မတွေ့ရှိပါ (/keys ဖြင့် နံပါတ်စစ်ပါ)`
              })
            });
            return;
          }
          state.keys = state.keys.map((k) =>
            k.id === target.id
              ? { ...k, status: 'healthy', cooldownUntil: 0, lastError: undefined }
              : k
          );
          saveApiKeyPoolState(state);
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: `🔓 ${target.label} (${target.maskedKey}) ကို 24h Rest မှ ပြန်ဖွင့်ပေးပြီးပါပြီ!`
            })
          });
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && cmd === '/delkey') {
          const arg = text.replace(/^\/delkey(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim();
          const state = loadApiKeyPoolState();
          const ordered = [
            ...state.keys.filter((k) => k.provider === 'gemini'),
            ...state.keys.filter((k) => k.provider === 'groq')
          ];
          const numIdx = parseInt(arg, 10);
          const target =
            !Number.isNaN(numIdx) && numIdx >= 1 && numIdx <= ordered.length
              ? ordered[numIdx - 1]
              : state.keys.find((k) => k.id === arg);

          if (!target) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ Key "${arg}" မတွေ့ရှိပါ (/keys ဖြင့် နံပါတ်စစ်ပါ)`
              })
            });
            return;
          }
          if (target.isEnvDefault) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `⚠️ ${target.label} သည် server.ts / env default key ဖြစ်သောကြောင့် Bot မှ ဖျက်၍မရပါ။`
              })
            });
            return;
          }
          state.keys = state.keys.filter((k) => k.id !== target.id);
          saveApiKeyPoolState(state);
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: `🗑️ ${target.label} (${target.maskedKey}) ကို ဖယ်ရှားပြီးပါပြီ!`
            })
          });
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && (cmd === '/users' || cmd === '/stats')) {
          await sendTelegramUserStatsReport(chatId, 'all');
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && (cmd === '/free' || cmd === '/freeusage' || cmd === '/daily')) {
          await sendTelegramUserStatsReport(chatId, 'free_active');
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && cmd === '/freeusers') {
          await sendTelegramUserStatsReport(chatId, 'free');
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && cmd === '/paid') {
          await sendTelegramUserStatsReport(chatId, 'paid');
          return;
        }

        if (chatId === TELEGRAM_ADMIN_CHAT_ID && cmd === '/user') {
          const query = text.replace(/^\/user(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim().toLowerCase();
          if (!query) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `🔍 User တစ်ဦးချင်းစီ အသေးစိတ်စစ်ရန်:\n/user <UID သို့မဟုတ် Gmail>\nဥပမာ: /user UID-84920 သို့မဟုတ် /user mgkaung@gmail.com`
              })
            });
            return;
          }

          const stats = getWebsiteUserStats();
          const matched = stats.users.filter(
            (u) =>
              u.userId.toLowerCase().includes(query) ||
              u.email.toLowerCase().includes(query) ||
              u.name.toLowerCase().includes(query)
          );

          if (matched.length === 0) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ "${query}" နှင့် ကိုက်ညီသော Website User မတွေ့ရှိပါ။`
              })
            });
            return;
          }

          const detailBlocks = matched.slice(0, 5).map((u) => {
            const typeText = formatUserTierBadgeForTelegram(u.isPaidUser, u.activePlanId);
            const banLine = u.isBanned
              ? `🚫 Account Status: BANNED (${u.banReason || 'Admin Ban'})`
              : `✅ Account Status: Active`;
            const dailyStatus = u.usage.usedFreeToday
              ? `✅ ယနေ့ FREE MODE သုံးနေသည် (${u.usage.freeUsedToday}/${u.usage.freeLimit} ပုဒ် ပြီး, ကျန် ${u.usage.freeRemaining} ပုဒ်)`
              : `⏸️ ယနေ့ FREE MODE မသုံးသေးပါ (0/${u.usage.freeLimit} ပုဒ်)`;
            return [
              `🪪 User ID: ${u.userId}`,
              `👤 Name: ${u.name}`,
              formatTelegramUserContactLine({
                email: u.email,
                provider: u.provider,
                telegramChatId: u.telegramChatId
              }),
              banLine,
              `🏷️ Plan / အဆင့်: ${typeText}`,
              `💎 Paid ဗီဒီယို: ယနေ့ ${u.usage.paidVideosToday} ပုဒ် | စုစုပေါင်း ${u.usage.totalPaidVideos} ပုဒ်`,
              `🎬 Free Daily (${u.usage.dateKey}): ${dailyStatus}`,
              `📈 စုစုပေါင်း Free: ${u.usage.totalFreeVideos} ပုဒ်`,
              `📅 Sign Up: ${new Date(u.createdAt).toLocaleString('en-GB', { timeZone: 'Asia/Yangon' })}`
            ].join('\n');
          });

          const firstMatch = matched[0];
          const safeTarget = firstMatch.userId.slice(0, 38);
          const inlineRows: any[][] = [
            [
              { text: '⭐ Pro ဖွင့် (25k)', callback_data: `grantpro_${safeTarget}` },
              { text: '👑 Pro Max ဖွင့် (45k)', callback_data: `grantpromax_${safeTarget}` }
            ],
            [
              ...(firstMatch.isPaidUser
                ? [{ text: '🔒 Free Mod ပြန်ချ', callback_data: `revokepaid_${safeTarget}` }]
                : []),
              firstMatch.isBanned
                ? { text: '✅ Unban', callback_data: `unban_${safeTarget}` }
                : { text: '🚫 Ban အကောင့်', callback_data: `ban_${safeTarget}` }
            ]
          ];

          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: `🔍 [User စစ်ဆေးချက်]\n━━━━━━━━━━━━━━━━━━━\n${detailBlocks.join('\n━━━━━━━━━━━━━━━━━━━\n')}`,
              reply_markup: { inline_keyboard: inlineRows }
            })
          });
          return;
        }

        // Show Plans & Pricing (Free Mod / Pro 25,000 MMK / Pro Max 45,000 MMK)
        if (isAdminSender && (cmd === '/plans' || cmd === '/pricing' || cmd === '/price')) {
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: [
                `💎 [TTAK RECAP] Plan ဈေးနှုန်းနှင့် Feature ကွာခြားချက်များ`,
                `━━━━━━━━━━━━━━━━━━━`,
                `🆓 FREE MOD — 0 MMK`,
                `• All Modes: 5 ပုဒ်/နေ့ · 2:30 မိနစ်ထိ · 720p (Free Features)`,
                `• ကိုယ်ပိုင် Gemini API Key: 2 ခုထိ (Auto-Rotate)`,
                `• 🔒 Lock: Paid Voices · Extra Fonts · 1080p · Overlays · >2:30m Video`,
                `━━━━━━━━━━━━━━━━━━━`,
                `⭐ PRO PLAN — 25,000 MMK`,
                `• Paid Mode Studio 1080p HD (Unlimited)`,
                `• မြန်မာစာတန်းထိုး သီးသန့် (AI Voice မပါ · Captions Only)`,
                `• Dub Video — RECAP LONG: 7 မိနစ်ထိ (7m Lock)`,
                `• ကိုယ်ပိုင် Gemini API Key: 5 ခုထိ (Limit ပြည့်လျှင် Auto-Rotate)`,
                `• 🔒 Lock: Dub Video 7 မိနစ်အထက် (Full Video) · Pro Director Flow`,
                `━━━━━━━━━━━━━━━━━━━`,
                `👑 PRO MAX — 45,000 MMK`,
                `• Pro Plan ဖန်ရှင်အားလုံး ပါဝင်သည်`,
                `• Dub Video — RECAP LONG: Video စဆုံး (Unlimited) Unlocked!`,
                `• Pro Director Flow (AI Auto-Cut) Unlocked!`,
                `• ကိုယ်ပိုင် Gemini API Key: 10 ခုထိ (Auto-Rotate)`,
                `━━━━━━━━━━━━━━━━━━━`,
                `⚡ ဖွင့်ပေးရန် Commands:`,
                `• /grantpro <Gmail|UID> (25,000 MMK)`,
                `• /grantpromax <Gmail|UID> (45,000 MMK)`
              ].join('\n'),
              reply_markup: {
                inline_keyboard: [[{ text: '👑 Admin Panel', callback_data: 'cmd_admin' }]]
              }
            })
          });
          return;
        }

        // Activate Pro Plan (25,000 MMK) or Pro Max (45,000 MMK) from Telegram Bot (Admin ONLY)
        if (
          isAdminSender &&
          (cmd === '/grantpro' ||
            cmd === '/grantpromax' ||
            cmd === '/grantpaid' ||
            cmd === '/setpaid' ||
            cmd === '/addpaid')
        ) {
          const rest = text
            .replace(/^\/(?:grantpromax|grantpro|grantpaid|setpaid|addpaid)(?:@[a-zA-Z0-9_]+)?\s*/i, '')
            .trim();
          const parts = rest.split(/\s+/).filter(Boolean);
          const targetId = parts[0] || '';
          const explicitPlanArg =
            cmd === '/grantpromax'
              ? 'creator-pro-max'
              : cmd === '/grantpro'
                ? 'creator-pro'
                : parts.slice(1).join(' ').trim() || 'creator-pro';

          if (!targetId) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: [
                  `💎 Pro Plan (25,000 MMK) / Pro Max (45,000 MMK) ဖွင့်ပေးနည်း:`,
                  `• /grantpro <Gmail|UID> — ⭐ Pro Plan (25,000 MMK · Dub 7m · 5 Keys)`,
                  `• /grantpromax <Gmail|UID> — 👑 Pro Max (45,000 MMK · Video စဆုံး · 10 Keys)`,
                  `• /grantpaid <Gmail|UID> [pro|promax]`,
                  ``,
                  `ဥပမာ:`,
                  `• /grantpro user@gmail.com`,
                  `• /grantpromax UID-84920`
                ].join('\n')
              })
            });
            return;
          }

          const resGrant = activateUserPaidMode(targetId, explicitPlanArg);
          if (!resGrant.ok) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ ${resGrant.error || 'Plan ဖွင့်၍ မရပါ'}`
              })
            });
            return;
          }

          const cbTarget = (resGrant.targetUserId || targetId).slice(0, 38);
          const isMax = resGrant.planId === 'creator-pro-max';
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: [
                `${isMax ? '👑 [PRO MAX ACTIVATED]' : '⭐ [PRO PLAN ACTIVATED]'} Plan ဖွင့်ပေးပြီးပါပြီ!`,
                `━━━━━━━━━━━━━━━━━━━`,
                `👤 User: ${resGrant.targetLabel}`,
                `📦 Plan: ${resGrant.planName}`,
                `💰 ဈေးနှုန်း: ${isMax ? '45,000 MMK' : '25,000 MMK'}`,
                `🎬 Dub Video: ${isMax ? 'Video စဆုံး (Unlimited)' : '7 မိနစ်ထိ (7m Max)'}`,
                `🔑 Gemini API Keys: ${isMax ? '10 ခုထိ (Auto-Rotate)' : '5 ခုထိ (Auto-Rotate)'}`
              ].join('\n'),
              reply_markup: {
                inline_keyboard: [
                  [
                    isMax
                      ? { text: '⭐ Pro (25k) ပြောင်း', callback_data: `grantpro_${cbTarget}` }
                      : { text: '👑 Pro Max (45k) တင်', callback_data: `grantpromax_${cbTarget}` },
                    { text: '🔒 Free Mod ပြန်ချ', callback_data: `revokepaid_${cbTarget}` }
                  ],
                  [{ text: '👑 Admin Panel', callback_data: 'cmd_admin' }]
                ]
              }
            })
          });
          return;
        }

        // Revoke Paid Mode -> Free Mode from Telegram Bot (Admin ONLY)
        if (
          isAdminSender &&
          (cmd === '/revokepaid' || cmd === '/setfree' || cmd === '/removepaid' || cmd === '/deduct')
        ) {
          const rest = text
            .replace(/^\/(?:revokepaid|setfree|removepaid|deduct)(?:@[a-zA-Z0-9_]+)?\s*/i, '')
            .trim();
          const parts = rest.split(/\s+/).filter(Boolean);
          const targetId = parts[0] || '';
          const reason = parts.slice(1).join(' ').trim() || 'Telegram Admin Switched to Free Mode';

          if (!targetId) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: [
                  `🔒 PAID MODE ပိတ်ပြီး FREE MODE ပြန်ချနည်း:`,
                  `/revokepaid <Gmail သို့မဟုတ် UID> [အကြောင်းပြချက်]`,
                  ``,
                  `ဥပမာ:`,
                  `• /revokepaid user@gmail.com Expired`,
                  `• /revokepaid UID-84920`
                ].join('\n')
              })
            });
            return;
          }

          const result = deductOrZeroUserCredits(targetId, 'all', reason, 'Telegram Admin');
          if (!result.ok) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ ${result.error || 'Free Mode ပြန်ချ၍ မရပါ'}`
              })
            });
            return;
          }

          const cbTarget = (result.targetUserId || targetId).slice(0, 44);
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: [
                `🔒 [FREE MODE] Paid Mode ကို ပိတ်သိမ်းပြီးပါပြီ!`,
                `━━━━━━━━━━━━━━━━━━━`,
                `👤 User: ${result.targetLabel}`,
                `🏷️ လက်ရှိအဆင့်: FREE MODE`,
                `📝 Reason: ${reason}`
              ].join('\n'),
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '🚫 ဤအကောင့်ကို Ban မည်', callback_data: `ban_${cbTarget}` },
                    { text: '👑 Admin Panel', callback_data: 'cmd_admin' }
                  ]
                ]
              }
            })
          });
          return;
        }

        // Permanently Ban Gmail / UID from Telegram Bot (Admin ONLY)
        if (isAdminSender && cmd === '/ban') {
          const rest = text.replace(/^\/ban(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim();
          const parts = rest.split(/\s+/).filter(Boolean);
          const targetId = parts[0] || '';
          const reason = parts.slice(1).join(' ').trim() || 'Telegram Admin Permanent Ban';

          if (!targetId) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: [
                  `🚫 Gmail / UID အပြီး Ban နည်း:`,
                  `/ban <Gmail သို့မဟုတ် UID> [အကြောင်းပြချက်]`,
                  ``,
                  `ဥပမာ:`,
                  `• /ban user@gmail.com Abuse`,
                  `• /ban UID-84920 Abuse`
                ].join('\n')
              })
            });
            return;
          }

          const banRes = banUserAccount(targetId, reason, 'Telegram Admin');
          if (!banRes.ok || !banRes.record) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ ${banRes.error || 'Ban ပြုလုပ်၍ မရပါ'}`
              })
            });
            return;
          }

          const label = [banRes.record.email, banRes.record.userId].filter(Boolean).join(' · ');
          const cbTarget = (banRes.record.userId || banRes.record.id).slice(0, 44);
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: [
                `🚫 [BANNED] အကောင့်အား အပြီးပိတ်ပင်ပြီးပါပြီ!`,
                `━━━━━━━━━━━━━━━━━━━`,
                `👤 Target: ${label}`,
                `📝 Reason: ${banRes.record.reason}`,
                `🔒 လက်ရှိ Login Session များအားလုံးကိုပါ ဖျက်သိမ်းပြီးပါပြီ (ဝင်ရောက်၍ မရတော့ပါ)`
              ].join('\n'),
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '🔒 Free Mode ပြန်ချ', callback_data: `revokepaid_${cbTarget}` },
                    { text: '✅ Unban', callback_data: `unban_${cbTarget}` }
                  ],
                  [{ text: '🚫 Ban List ကြည့်မည်', callback_data: 'cmd_banlist' }]
                ]
              }
            })
          });
          return;
        }

        // Unban Gmail / UID from Telegram Bot (Admin ONLY)
        if (isAdminSender && cmd === '/unban') {
          const targetId = text.replace(/^\/unban(?:@[a-zA-Z0-9_]+)?\s*/i, '').trim().split(/\s+/)[0] || '';
          if (!targetId) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `✅ Unban ပြုလုပ်နည်း:\n/unban <Gmail သို့မဟုတ် UID>\nဥပမာ: /unban user@gmail.com`
              })
            });
            return;
          }

          const resUnban = unbanUserAccount(targetId);
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: resUnban.ok
                ? `✅ [UNBANNED] ${resUnban.targetLabel} အား Ban စာရင်းမှ ပြန်လည်ဖွင့်ပေးပြီးပါပြီ။`
                : `ℹ️ "${targetId}" သည် Ban စာရင်းထဲတွင် မရှိပါ။`
            })
          });
          return;
        }

        if (isAdminSender && (cmd === '/banlist' || cmd === '/banned')) {
          await sendTelegramBanListReport(chatId);
          return;
        }

        if (isAdminSender && cmd === '/help') {
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: [
                `🤖 [TTAK RECAP] Admin Bot Commands (Free / Pro 25k / Pro Max 45k):`,
                `• /admin - Admin Control Panel & Live Summary`,
                `• /plans - Free Mod / Pro (25,000) / Pro Max (45,000) ဈေးနှုန်းနှင့် Feature များ`,
                `• /grantpro <Gmail|UID> - ⭐ Pro Plan (25,000 MMK · Dub 7m · 5 Keys) ဖွင့်ရန်`,
                `• /grantpromax <Gmail|UID> - 👑 Pro Max (45,000 MMK · Video စဆုံး · 10 Keys) ဖွင့်ရန်`,
                `• /grantpaid <Gmail|UID> [pro|promax] - Plan အမည်ဖြင့် ဖွင့်ရန်`,
                `• /revokepaid <Gmail|UID> [Reason] - Free Mod ပြန်ချရန်`,
                `• /paid · /free · /users · /user <UID|Gmail>`,
                `• /approve <Txn ID> - ငွေလွှဲ အတည်ပြုပြီး Plan ဖွင့်ရန်`,
                `• /ban <Gmail|UID> [reason] · /unban <Gmail|UID> · /banlist`,
                `• /keys · /fullkeys · /key <#> · /addgemini · /addgroq · /resetkeys · /notify · /clearnotify`
              ].join('\n')
            })
          });
          return;
        }

        if (isAdminSender && cmd === '/approve') {
          const parts = text.split(/\s+/);
          const query = parts[1];
          if (!query) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: 'အသုံးပြုပုံ - /approve <Txn ID နောက်ဆုံး ၆ လုံး>\nဥပမာ: /approve 464566'
              })
            });
            return;
          }

          const records = loadPayments();
          const target = records.find(
            (r) => r.txnId.toLowerCase().includes(query.toLowerCase()) || r.id === query
          );

          if (!target) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `❌ Txn ID: "${query}" နှင့် ကိုက်ညီသော ငွေလွှဲပြေစာ မတွေ့ရှိပါ`
              })
            });
            return;
          }

          if (target.status === 'approved') {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `ℹ️ Txn ID: ${target.txnId} သည် အတည်ပြုပြီးသား (Already Approved) ဖြစ်နေပါသည်။`
              })
            });
            return;
          }

          target.status = 'approved';
          target.approvedAt = Date.now();
          savePayments(records);
          const activated = activateUserPaidMode(target.userId, `${target.planName} ${target.amountMmk}`);

          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: `✅ [အတည်ပြုပြီး] Txn ID: ${target.txnId} — User (${target.userId}) အတွက် ${activated.planName} ကို ဖွင့်ပေးပြီးပါပြီ!`
            })
          });
          return;
        }

        // Default reply with Admin options (Admin Chat ONLY — non-admins returned above)
        await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text: `မင်္ဂလာပါ! Admin Panel, Free / Pro (25k) / Pro Max (45k) Users, Ban နှင့် API Keys များကို စီမံရန် အောက်ပါ ခလုတ်များကို နှိပ်ပါ:`,
            reply_markup: {
              inline_keyboard: [
                [
                  { text: '👑 Admin Control Panel', callback_data: 'cmd_admin' },
                  { text: '💎 Plans (25k / 45k)', callback_data: 'cmd_plans' }
                ],
                [
                  { text: '💎 Pro / Pro Max Users', callback_data: 'cmd_paid_users' },
                  { text: '🆓 Free Mod Users', callback_data: 'cmd_free_users' }
                ],
                [
                  { text: '👥 Users & Daily Free', callback_data: 'cmd_users' },
                  { text: '🚫 Ban List', callback_data: 'cmd_banlist' }
                ],
                [
                  { text: '🔑 Owner API Keys', callback_data: 'cmd_keys' },
                  { text: '👁️ Full Keys (အစအဆုံး)', callback_data: 'cmd_keys_full' }
                ],
                [{ text: '🌐 Web Admin Panel', url: PUBLIC_ADMIN_URL }]
              ]
            }
          })
        });
      }

      // 2. If user tapped an Inline Button (callback query) — STRICT ADMIN ONLY
      if (update.callback_query) {
        const queryId = update.callback_query.id;
        const data = String(update.callback_query.data || '');
        const chatId = String(update.callback_query.message?.chat?.id || '');
        const messageId = update.callback_query.message?.message_id;

        if (!isTelegramAdminCallback(update.callback_query)) {
          await answerTelegramCallbackQuery(queryId, '⛔ Admin Only', true);
          return;
        }

        if (data === 'cmd_admin') {
          await answerTelegramCallbackQuery(queryId, '🔄 Loading Admin Panel...');
          await sendTelegramAdminDashboard(chatId);
          return;
        }

        if (data === 'cmd_banlist') {
          await answerTelegramCallbackQuery(queryId, '🚫 Loading Ban List...');
          await sendTelegramBanListReport(chatId);
          return;
        }

        if (data === 'cmd_keys') {
          await answerTelegramCallbackQuery(queryId, '🔑 Loading Owner API Keys...');
          await sendTelegramApiKeysReport(chatId, { showFullKeys: false });
          return;
        }

        if (data === 'cmd_keys_full') {
          await answerTelegramCallbackQuery(queryId, '🔓 Loading Full API Keys...');
          await sendTelegramApiKeysReport(chatId, { showFullKeys: true });
          return;
        }

        if (data === 'cmd_keys_add_gemini' || data === 'cmd_keys_add_groq') {
          const isGem = data === 'cmd_keys_add_gemini';
          await answerTelegramCallbackQuery(queryId, isGem ? 'Gemini Key ထည့်နည်း' : 'Groq Key ထည့်နည်း');
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: isGem
                ? `➕ Gemini API Key များ ထည့်သွင်းရန် Bot ထဲသို့ ဤပုံစံအတိုင်း ပို့ပေးပါ:\n\n/addgemini AIzaSyKey1 AIzaSyKey2 AIzaSyKey3`
                : `➕ Groq API Key များ ထည့်သွင်းရန် Bot ထဲသို့ ဤပုံစံအတိုင်း ပို့ပေးပါ:\n\n/addgroq gsk_Key1 gsk_Key2 gsk_Key3`
            })
          });
          return;
        }

        if (data === 'cmd_keys_reset_all') {
          const state = loadApiKeyPoolState();
          state.keys = state.keys.map((k) => ({
            ...k,
            status: 'healthy',
            cooldownUntil: 0,
            lastError: undefined
          }));
          saveApiKeyPoolState(state);
          await answerTelegramCallbackQuery(queryId, '🔓 24h Rest Keys အားလုံး ပြန်ဖွင့်ပြီးပါပြီ!', true);
          await sendTelegramApiKeysReport(chatId);
          return;
        }

        if (data === 'cmd_users') {
          await answerTelegramCallbackQuery(queryId, '📊 Loading Users...');
          await sendTelegramUserStatsReport(chatId, 'all');
          return;
        }

        if (data === 'cmd_free_users') {
          await answerTelegramCallbackQuery(queryId, '🆓 Loading FREE MODE Users...');
          await sendTelegramUserStatsReport(chatId, 'free');
          return;
        }

        if (data === 'cmd_paid_users') {
          await answerTelegramCallbackQuery(queryId, '💎 Loading PAID MODE Users...');
          await sendTelegramUserStatsReport(chatId, 'paid');
          return;
        }

        if (data === 'cmd_free_active') {
          await answerTelegramCallbackQuery(queryId, '🎬 Loading Active FREE MODE Users...');
          await sendTelegramUserStatsReport(chatId, 'free_active');
          return;
        }

        if (data === 'cmd_plans') {
          await answerTelegramCallbackQuery(queryId, '💎 Loading Plans & Pricing...');
          await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: [
                `💎 [TTAK RECAP] Plan ဈေးနှုန်းနှင့် Feature ကွာခြားချက်များ`,
                `━━━━━━━━━━━━━━━━━━━`,
                `🆓 FREE MOD — 0 MMK`,
                `• All Modes (5/day · 2:30m · 720p) · 2 Gemini Keys`,
                `• 🔒 Lock: Paid Voices · Extra Fonts · 1080p · Overlays · >2:30m Video`,
                `━━━━━━━━━━━━━━━━━━━`,
                `⭐ PRO PLAN — 25,000 MMK`,
                `• Paid Studio 1080p · Captions Only (AI Voice မပါ)`,
                `• Dub Video — RECAP LONG (7 မိနစ်ထိ Lock) · 5 Gemini Keys`,
                `━━━━━━━━━━━━━━━━━━━`,
                `👑 PRO MAX — 45,000 MMK`,
                `• Dub Video — RECAP LONG (Video စဆုံး Unlimited)`,
                `• Pro Director Flow · 10 Gemini Keys (Auto-Rotate)`,
                `━━━━━━━━━━━━━━━━━━━`,
                `⚡ Commands: /grantpro <Gmail|UID> · /grantpromax <Gmail|UID>`
              ].join('\n'),
              reply_markup: {
                inline_keyboard: [[{ text: '👑 Admin Panel', callback_data: 'cmd_admin' }]]
              }
            })
          });
          return;
        }

        if (
          data.startsWith('grantpro_') ||
          data.startsWith('grantpromax_') ||
          data.startsWith('grantpaid_')
        ) {
          const isProMaxCb = data.startsWith('grantpromax_');
          const targetId = data.replace(/^(?:grantpromax_|grantpro_|grantpaid_)/, '').trim();
          const resGrant = activateUserPaidMode(
            targetId,
            isProMaxCb ? 'creator-pro-max' : 'creator-pro'
          );
          await answerTelegramCallbackQuery(
            queryId,
            resGrant.ok
              ? `${isProMaxCb ? '👑' : '⭐'} ${resGrant.targetLabel} — ${resGrant.planName} ဖွင့်ပြီးပါပြီ`
              : `❌ ${resGrant.error || 'Failed'}`,
            true
          );
          if (resGrant.ok) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `${isProMaxCb ? '👑 [PRO MAX ACTIVATED]' : '⭐ [PRO PLAN ACTIVATED]'} ${resGrant.targetLabel}\n• Plan: ${resGrant.planName}`
              })
            });
          }
          return;
        }

        if (data.startsWith('revokepaid_') || data.startsWith('deductall_')) {
          const targetId = data.replace(/^(?:revokepaid_|deductall_)/, '').trim();
          const result = deductOrZeroUserCredits(targetId, 'all', 'Telegram Quick Switch to Free Mode', 'Telegram Admin');
          await answerTelegramCallbackQuery(
            queryId,
            result.ok
              ? `🔒 ${result.targetLabel}: FREE MODE သို့ ပြန်ချပြီးပါပြီ`
              : `❌ ${result.error || 'Failed'}`,
            true
          );
          if (result.ok) {
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `🔒 [FREE MODE] ${result.targetLabel}\n• Paid Mode ပိတ်သိမ်းပြီး FREE MODE သို့ ပြန်ချပြီးပါပြီ`
              })
            });
          }
          return;
        }

        if (data.startsWith('ban_')) {
          const targetId = data.slice('ban_'.length).trim();
          const banRes = banUserAccount(targetId, 'Telegram Quick Ban', 'Telegram Admin');
          await answerTelegramCallbackQuery(
            queryId,
            banRes.ok ? `🚫 Banned: ${targetId}` : `❌ ${banRes.error || 'Failed'}`,
            true
          );
          if (banRes.ok && banRes.record) {
            const label = [banRes.record.email, banRes.record.userId].filter(Boolean).join(' · ');
            await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `🚫 [BANNED] ${label}\nအကောင့်အား အပြီးပိတ်ပင်ပြီး Active Session များကို ဖျက်သိမ်းပြီးပါပြီ။`
              })
            });
          }
          return;
        }

        if (data.startsWith('unban_')) {
          const targetId = data.slice('unban_'.length).trim();
          const unbanRes = unbanUserAccount(targetId);
          await answerTelegramCallbackQuery(
            queryId,
            unbanRes.ok ? `✅ Unbanned: ${unbanRes.targetLabel}` : `ℹ️ Ban စာရင်းထဲတွင် မရှိပါ`,
            true
          );
          if (unbanRes.ok) {
            await sendTelegramBanListReport(chatId);
          }
          return;
        }

        if (data.startsWith('approve_')) {
          const id = data.replace('approve_', '');
          const records = loadPayments();
          let target = records.find((r) => r.id === id);

          if (!target) {
            const msgText = String(
              update.callback_query.message?.caption || update.callback_query.message?.text || ''
            );
            const uidMatch = msgText.match(/Website User ID:\s*([^\n\r]+)/i);
            const planMatch = msgText.match(/(?:Paid Plan|Credit Plan|Plan):\s*([^\n\r(]+)/i);
            const amountMatch = msgText.match(/ငွေလွှဲပမာဏ:\s*([^\n\r]+)/i);
            const txnMatch = msgText.match(/\(Txn ID\):\s*([^\n\r]+)/i);
            if (uidMatch) {
              const rawPlanName = planMatch ? planMatch[1].trim() : 'Pro Plan';
              const normPlan = normalizeTelegramPlanSelection(`${rawPlanName} ${amountMatch ? amountMatch[1] : ''}`);
              const reconstructed: PaymentRecord = {
                id,
                userId: uidMatch[1].trim(),
                planName: rawPlanName,
                credits: 999999,
                amountMmk: amountMatch ? amountMatch[1].trim() : normPlan.priceMmk,
                walletType: 'Wave Pay',
                walletAccountName: 'KAUNG HTET',
                walletPhone: '09772350006',
                senderPhone: '',
                txnId: txnMatch ? txnMatch[1].trim() : '000000',
                slipBase64: null,
                status: 'pending',
                createdAt: Date.now(),
                telegramDelivered: true
              };
              records.unshift(reconstructed);
              target = reconstructed;
            }
          }

          if (!target) {
            await answerTelegramCallbackQuery(queryId, '❌ ပြေစာ မတွေ့ရှိပါ', true);
            return;
          }

          if (target.status === 'approved') {
            await answerTelegramCallbackQuery(queryId, 'ℹ️ ဤပြေစာသည် အတည်ပြုပြီးသား ဖြစ်နေပါသည်', true);
            return;
          }

          target.status = 'approved';
          target.approvedAt = Date.now();
          savePayments(records);

          // Auto-activate Pro Plan (25,000 MMK) or Pro Max (45,000 MMK) on the server for this User ID
          const targetUserId = target.userId || 'UID-UNKNOWN';
          const activated = activateUserPaidMode(targetUserId, `${target.planName} ${target.amountMmk}`);

          await answerTelegramCallbackQuery(
            queryId,
            `✅ Auto Approved! User ID: ${targetUserId} အတွက် ${activated.planName} ဖွင့်ပေးပြီးပါပြီ။`,
            true
          );

          // Update Telegram notification message
          const approvedText = [
            `✅ [APPROVED · ${activated.planId === 'creator-pro-max' ? 'PRO MAX' : 'PRO PLAN'}] အောင်မြင်စွာ အတည်ပြုပြီးပါပြီ!`,
            `━━━━━━━━━━━━━━━━━━━`,
            `👤 Website User ID: ${targetUserId}`,
            `📦 Plan: ${activated.planName}`,
            `💰 ပမာဏ: ${target.amountMmk}`,
            `🔢 Txn ID: ${target.txnId}`,
            ...(target.senderPhone ? [`📱 လွှဲသူ: ${target.senderPhone}`] : []),
            `💎 Bot မှ User ID (${targetUserId}) အတွက် ${activated.planName} ကို Auto ဖွင့်ပေးပြီးပါပြီ!`,
            `⏰ အတည်ပြုချိန်: ${new Date().toLocaleString('my-MM')}`
          ].join('\n');

          if (messageId) {
            try {
              await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageCaption`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chat_id: chatId,
                  message_id: messageId,
                  caption: approvedText
                })
              });
            } catch {
              try {
                await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageText`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    chat_id: chatId,
                    message_id: messageId,
                    text: approvedText
                  })
                });
              } catch (e) {
                console.warn('editMessage error:', e);
              }
            }
          }
          return;
        }

        if (data.startsWith('reject_')) {
          const id = data.replace('reject_', '');
          const records = loadPayments();
          const target = records.find((r) => r.id === id);

          if (target) {
            target.status = 'rejected';
            savePayments(records);
            await answerTelegramCallbackQuery(queryId, '❌ ငွေလွှဲအား ငြင်းပယ်ပြီးပါပြီ (Declined)', true);
            const declinedText = [
              `❌ [DECLINED] ငြင်းပယ်ထားပါသည်`,
              `━━━━━━━━━━━━━━━━━━━`,
              `👤 Website User ID: ${target.userId || 'N/A'}`,
              `📦 Plan: ${target.planName}`,
              `🔢 Txn ID: ${target.txnId}`,
              `📱 လွှဲသူ: ${target.senderPhone}`,
              `Status: Declined`
            ].join('\n');

            if (messageId) {
              try {
                await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageCaption`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    chat_id: chatId,
                    message_id: messageId,
                    caption: declinedText
                  })
                });
              } catch {
                try {
                  await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/editMessageText`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      chat_id: chatId,
                      message_id: messageId,
                      text: declinedText
                    })
                  });
                } catch {}
              }
            }
          }
          return;
        }
      }
    } catch (e) {
      console.warn('handleTelegramUpdate error:', e);
    }
  }

  // Optional Webhook Fallback Endpoint (if Telegram webhook is pointed to this server)
  app.post('/api/telegram/webhook', async (req, res) => {
    try {
      await handleTelegramUpdate(req.body);
      res.status(200).json({ ok: true });
    } catch (e: any) {
      res.status(200).json({ ok: false, error: e?.message });
    }
  });

  // Telegram Long Polling Background Loop
  let lastTelegramUpdateId = 0;
  let isTelegramPollingStarted = false;

  async function clearTelegramWebhookForPolling() {
    try {
      await fetch(
        `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/deleteWebhook?drop_pending_updates=false`,
        { signal: AbortSignal.timeout(10000) }
      );
    } catch (e) {
      console.warn('deleteWebhook warning:', e);
    }
  }

  function startTelegramBotPolling() {
    if (isTelegramPollingStarted) return;
    const isAiStudioContainer =
      fs.existsSync('/app/applet') && process.env.ENABLE_TELEGRAM_POLLING !== 'true';
    if (process.env.DISABLE_TELEGRAM_POLLING === 'true' || isAiStudioContainer) {
      console.log('🤖 Telegram Bot polling skipped in AI Studio preview container (active on VPS).');
      return;
    }
    isTelegramPollingStarted = true;

    console.log(`🤖 Telegram Bot polling started for @ttakrecap_bot...`);

    const allowedUpdatesParam = encodeURIComponent(
      JSON.stringify(['message', 'edited_message', 'callback_query'])
    );

    const poll = async () => {
      // Ensure any conflicting external webhook is removed before long-polling
      await clearTelegramWebhookForPolling();

      while (true) {
        try {
          const res = await fetch(
            `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates?offset=${lastTelegramUpdateId + 1}&timeout=10&allowed_updates=${allowedUpdatesParam}`,
            { signal: AbortSignal.timeout(20000) }
          );
          const data = (await res.json()) as any;
          if (data.ok && Array.isArray(data.result)) {
            for (const update of data.result) {
              lastTelegramUpdateId = Math.max(lastTelegramUpdateId, update.update_id);
              await handleTelegramUpdate(update);
            }
          } else if (data.error_code === 409) {
            // If an external webhook was re-attached (409 Conflict), delete it automatically
            console.warn('⚠️ Telegram getUpdates 409 Conflict detected — clearing webhook...');
            await clearTelegramWebhookForPolling();
            await new Promise((r) => setTimeout(r, 2000));
          } else if (!data.ok) {
            await new Promise((r) => setTimeout(r, 2000));
          }
        } catch {
          // Wait briefly before retrying polling
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    };

    poll();
  }

  // Run one-time security remediation on boot & start Telegram bot polling
  runOneTimeCrackRemediation();
  startTelegramBotPolling();

  // User balance & Free Mode daily quota query endpoint (Authenticated & Ban-checked)
  app.get('/api/user/credits', (req, res) => {
    try {
      const authUser = resolveAuthenticatedUser(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'Authentication required' });
      }
      const banRec = isUserBanned(authUser.email, authUser.userId);
      if (banRec) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }

      const requestedUserId = String(req.query.userId || '').trim();
      const targetUserId =
        requestedUserId && isAuthorizedAdmin(req) ? requestedUserId : authUser.userId;
      const targetEmail = targetUserId === authUser.userId ? authUser.email : undefined;
      const rec = getEffectiveUserBalance(targetUserId, targetEmail);
      const freeUsage = getUserFreeUsageSnapshot(targetUserId);

      res.json({
        ok: true,
        userId: targetUserId,
        isPaidMode: Boolean(rec.paidMode),
        unlimited: Boolean(rec.paidMode),
        credits: rec.paidMode ? Math.max(1, rec.credits || 999999) : 0,
        activePlanId: rec.paidMode ? rec.activePlanId || 'creator-pro' : 'free',
        freeRemaining: freeUsage.freeRemaining,
        freeUsedToday: freeUsage.freeUsedToday,
        freeLimit: freeUsage.freeLimit,
        paidVideosToday: freeUsage.paidVideosToday,
        totalPaidVideos: freeUsage.totalPaidVideos
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e) });
    }
  });

  // Record daily Free Mode video usage & notify Admin on Telegram Bot (Authenticated & Ban-checked)
  app.post('/api/user/free-usage', async (req, res) => {
    try {
      const authUser = resolveAuthenticatedUser(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'Authentication required' });
      }
      const banRec = isUserBanned(authUser.email, authUser.userId);
      if (banRec) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။'
        });
      }

      const userId = authUser.userId;
      const usage = recordUserFreeUsage(userId);
      const isTestRequest =
        isSyntheticTestUser(userId, authUser.email) ||
        req.headers['x-test-suppress-telegram'] === '1';

      if (!isTestRequest) {
        const stats = getWebsiteUserStats();
        const msg = [
          `🎬 [FREE MODE] ယနေ့ ဗီဒီယို အသုံးပြုမှု`,
          `━━━━━━━━━━━━━━━━━━━`,
          `🪪 User ID: ${userId}`,
          `📧 Gmail / Email: ${authUser.email || 'Unknown'}`,
          `📊 ယနေ့ FREE MODE သုံးပြီးမှု: ${usage.freeUsedToday} / ${usage.freeLimit} ပုဒ် (ကျန် ${usage.freeRemaining} ပုဒ်)`,
          `🏷️ အခြေအနေ: Daily FREE MODE အသုံးပြုနေသည်`,
          `👥 Users: ${stats.totalUsers} (Free: ${stats.freeUsersCount} | Paid: ${stats.paidUsersCount})`
        ].join('\n');

        notifyTelegramAdmin(msg, null, {
          inline_keyboard: [
            [{ text: '🎬 ယနေ့ FREE သုံးနေသူများ စစ်မည်', callback_data: 'cmd_free_active' }]
          ]
        }).catch(() => {});
      }

      res.json({
        ok: true,
        freeUsedToday: usage.freeUsedToday,
        freeRemaining: usage.freeRemaining,
        freeLimit: usage.freeLimit
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e) });
    }
  });

  // Paid Mode usage recorder (100% Server-Side Unlimited Paid Mode — 0 credits deducted)
  app.post('/api/user/deduct-credits', (req, res) => {
    try {
      const authUser = resolveAuthenticatedUser(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'Authentication required' });
      }
      const banRec = isUserBanned(authUser.email, authUser.userId);
      if (banRec) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။'
        });
      }

      const currentBal = getEffectiveUserBalance(authUser.userId, authUser.email);
      if (!currentBal.paidMode) {
        return res.status(402).json({
          ok: false,
          errorCode: 'PAID_MODE_REQUIRED',
          error: 'Paid Mode (Unlimited) ဖွင့်ထားမှသာ အသုံးပြုနိုင်ပါသည်။',
          isPaidMode: false,
          credits: 0
        });
      }

      const usageAfter = recordUserPaidUsage(authUser.userId);

      const isTestRequest =
        isSyntheticTestUser(authUser.userId, authUser.email) ||
        req.headers['x-test-suppress-telegram'] === '1';
      if (!isTestRequest) {
        notifyPaidModeVideoGenerated({
          userId: authUser.userId,
          email: authUser.email,
          name: authUser.name,
          modeLabel: 'Paid Mode Studio',
          usage: usageAfter
        }).catch(() => {});
      }

      res.json({
        ok: true,
        isPaidMode: true,
        unlimited: true,
        credits: currentBal.credits,
        paidVideosToday: usageAfter.paidVideosToday,
        totalPaidVideos: usageAfter.totalPaidVideos
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(e) });
    }
  });

  // Submit payment slip from Plans modal (Authenticated & Scoped to Caller UID)
  app.post('/api/payments/submit-slip', async (req, res) => {
    try {
      const authUser = resolveAuthenticatedUser(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'အကောင့်ဝင်ရောက်ပြီးမှသာ ငွေလွှဲပြေစာ တင်နိုင်ပါသည်' });
      }
      const banRec = isUserBanned(authUser.email, authUser.userId);
      if (banRec) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။'
        });
      }

      const {
        planName = 'Pro Plan',
        credits = 999999,
        amountMmk = '25,000 MMK',
        walletType = 'Wave Pay (09772350006)',
        senderPhone = '',
        txnId = '',
        slipBase64 = null
      } = req.body as {
        userId?: string;
        planName?: string;
        credits?: number;
        amountMmk?: string;
        walletType?: string;
        senderPhone?: string;
        txnId?: string;
        slipBase64?: string | null;
      };

      const safeCredits = Math.max(1, Math.min(999999, Math.floor(Number(credits) || 999999)));

      const isWave = walletType.toLowerCase().includes('wave');
      const walletAccountName = isWave ? 'KAUNG HTET' : 'Ma Pyone Pyone';
      const walletPhone = isWave ? '09772350006' : '09797407339';
      const cleanWalletName = isWave ? 'Wave Pay' : 'KBZ Pay';

      const cleanUserId = authUser.userId;

      const newRecord: PaymentRecord = {
        id: `txn_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        userId: cleanUserId,
        planName: String(planName).slice(0, 120),
        credits: safeCredits,
        amountMmk: String(amountMmk).slice(0, 60),
        walletType: cleanWalletName,
        walletAccountName,
        walletPhone,
        senderPhone: String(senderPhone || '').slice(0, 40),
        txnId: String(txnId || '').slice(0, 40),
        slipBase64,
        status: 'pending',
        createdAt: Date.now(),
        telegramDelivered: false
      };

      const senderPhoneClean = (newRecord.senderPhone || '').trim();

      const captionLines = [
        `🔔 [TTAK RECAP] PAID MODE ငွေလွှဲအသစ် ရောက်ရှိလာပါသည်!`,
        `━━━━━━━━━━━━━━━━━━━`,
        `👤 Website User ID: ${cleanUserId}`,
        `📧 Gmail: ${authUser.email}`,
        `💎 Paid Plan: ${newRecord.planName} (PAID MODE · Unlimited)`,
        `💰 ငွေလွှဲပမာဏ: ${newRecord.amountMmk}`,
        `🔢 လုပ်ငန်းစဉ်အမှတ် (Txn ID): ${newRecord.txnId}`,
        ...(senderPhoneClean ? [`📱 လွှဲသူဖုန်း: ${senderPhoneClean}`] : []),
        `🏦 လက်ခံ Wallet: ${cleanWalletName} (${walletPhone} · ${walletAccountName})`,
        `⏰ အချိန်: ${new Date().toLocaleString('my-MM')}`,
        `━━━━━━━━━━━━━━━━━━━`,
        `👇 အောက်ပါ ခလုတ်များဖြင့် Approve (PAID MODE ဖွင့်မည်) / Decline ပြုလုပ်နိုင်ပါသည်:`
      ];
      const captionText = captionLines.join('\n');

      const inlineKeyboard = {
        inline_keyboard: [
          [
            {
              text: `✅ Approve (PAID MODE ဖွင့်မည်)`,
              callback_data: `approve_${newRecord.id}`
            },
            {
              text: `❌ Decline`,
              callback_data: `reject_${newRecord.id}`
            }
          ]
        ]
      };

      const tgResult = await notifyTelegramAdmin(captionText, slipBase64, inlineKeyboard);
      newRecord.telegramDelivered = tgResult.success;
      if (!tgResult.success) {
        newRecord.telegramError = tgResult.error;
      }

      const all = loadPayments();
      all.unshift(newRecord);
      savePayments(all);

      res.json({
        ok: true,
        submission: newRecord,
        telegramDelivered: tgResult.success,
        telegramError: tgResult.error
      });
    } catch (error) {
      console.error('Error submitting slip:', error);
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // User Payment History & Live Approval Status (Authenticated & Scoped to Caller UID)
  app.get('/api/user/payments', (req, res) => {
    try {
      const authUser = resolveAuthenticatedUser(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'Authentication required' });
      }
      const banRec = isUserBanned(authUser.email, authUser.userId);
      if (banRec) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }

      const records = loadPayments();
      const userRecords = records
        .filter(
          (r) =>
            r.userId === authUser.userId ||
            r.userId.toLowerCase() === authUser.email.toLowerCase()
        )
        .map((r) => ({
          id: r.id,
          userId: r.userId,
          planName: r.planName,
          credits: r.credits,
          amountMmk: r.amountMmk,
          walletType: r.walletType,
          txnId: r.txnId,
          status: r.status,
          rejectionReason: r.rejectionReason,
          createdAt: r.createdAt,
          approvedAt: r.approvedAt
        }))
        .sort((a, b) => b.createdAt - a.createdAt);

      res.json({ ok: true, payments: userRecords });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // ============================================================================
  // HARDENED DUAL-LAYER ADMIN AUTH (Owner Gmail + Server Passcode/Scrypt + Signed Token)
  // ============================================================================
  interface StoredAdminCredential {
    hashHex: string;
    saltHex: string;
    ownerEmail: string;
    createdAt: number;
  }

  function loadStoredAdminCredential(): StoredAdminCredential | null {
    try {
      if (fs.existsSync(ADMIN_CREDENTIAL_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(ADMIN_CREDENTIAL_FILE, 'utf-8'));
        if (parsed?.hashHex && parsed?.saltHex) return parsed as StoredAdminCredential;
      }
    } catch {}
    return null;
  }

  function getConfiguredEnvAdminPasscode(): string {
    return String(process.env.ADMIN_PASSCODE || '').trim();
  }

  function verifyAdminPasscodeCandidate(candidate: string): boolean {
    const clean = String(candidate || '').trim();
    if (!clean) return false;
    const envPasscode = getConfiguredEnvAdminPasscode();
    if (envPasscode) {
      const a = crypto.createHash('sha256').update(clean).digest();
      const b = crypto.createHash('sha256').update(envPasscode).digest();
      return crypto.timingSafeEqual(a, b);
    }
    const stored = loadStoredAdminCredential();
    if (!stored) return false;
    try {
      const computed = crypto.scryptSync(clean, stored.saltHex, 64);
      const expected = Buffer.from(stored.hashHex, 'hex');
      if (computed.length !== expected.length) return false;
      return crypto.timingSafeEqual(computed, expected);
    } catch {
      return false;
    }
  }

  const adminPinAttemptTracker = new Map<string, { fails: number; blockedUntil: number }>();

  function getClientIpKey(req: express.Request): string {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return fwd || req.ip || 'unknown';
  }

  function signAdminSessionToken(ownerEmail: string): string {
    const payloadObj = {
      role: 'admin',
      email: ownerEmail.toLowerCase(),
      iat: Date.now(),
      exp: Date.now() + 12 * 3600 * 1000 // 12-hour signed admin token
    };
    const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf-8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', ADMIN_SESSION_HMAC_KEY)
      .update(payloadB64)
      .digest('base64url');
    return `ttak_adm1.${payloadB64}.${sigB64}`;
  }

  function verifyAdminSessionToken(token: string): { email: string; exp: number } | null {
    try {
      if (!token || !token.startsWith('ttak_adm1.')) return null;
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [, payloadB64, sigB64] = parts;
      const expectedSig = crypto
        .createHmac('sha256', ADMIN_SESSION_HMAC_KEY)
        .update(payloadB64)
        .digest('base64url');
      const a = Buffer.from(sigB64);
      const b = Buffer.from(expectedSig);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as any;
      if (
        decoded?.role !== 'admin' ||
        String(decoded?.email || '').toLowerCase() !== OWNER_ADMIN_EMAIL ||
        Number(decoded?.exp || 0) < Date.now()
      ) {
        return null;
      }
      return { email: String(decoded.email).toLowerCase(), exp: Number(decoded.exp) };
    } catch {
      return null;
    }
  }

  function isOwnerUserSession(req: express.Request): StoredUserAccount | null {
    const user = resolveAuthenticatedUser(req);
    if (!user) return null;
    if (user.email.trim().toLowerCase() !== OWNER_ADMIN_EMAIL) return null;
    return user;
  }

  function isAuthorizedAdmin(req: express.Request): boolean {
    const ownerUser = isOwnerUserSession(req);
    if (!ownerUser) return false;
    const headerToken = String(req.headers['x-admin-session'] || '').trim();
    if (!headerToken) return false;
    return Boolean(verifyAdminSessionToken(headerToken));
  }

  // Check whether current signed-in user is Owner & whether first-run passcode claim is needed
  app.get('/api/admin/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const authUser = resolveAuthenticatedUser(req);
    const isOwner = Boolean(authUser && authUser.email.trim().toLowerCase() === OWNER_ADMIN_EMAIL);
    if (!isOwner) {
      return res.json({
        ok: true,
        isOwner: false,
        authenticated: Boolean(authUser),
        signedInEmail: authUser?.email || ''
      });
    }
    const hasEnvPasscode = Boolean(getConfiguredEnvAdminPasscode());
    const hasStoredCred = Boolean(loadStoredAdminCredential());
    return res.json({
      ok: true,
      isOwner: true,
      authenticated: true,
      signedInEmail: authUser?.email || '',
      passcodeConfigured: hasEnvPasscode || hasStoredCred,
      needsSetup: !hasEnvPasscode && !hasStoredCred,
      source: hasEnvPasscode ? 'env' : hasStoredCred ? 'claimed' : 'none'
    });
  });

  // One-time inline first-run Admin Password Setup (Owner Gmail ONLY, locks itself once claimed or when ADMIN_PASSCODE env is set)
  app.post('/api/admin/bootstrap-passcode', (req, res) => {
    const owner = isOwnerUserSession(req);
    if (!owner) {
      return res.status(403).json({
        ok: false,
        error: 'Owner Gmail အကောင့်ဖြင့် Sign In ဝင်ထားမှသာ Admin Password သတ်မှတ်နိုင်ပါသည်'
      });
    }
    if (getConfiguredEnvAdminPasscode() || loadStoredAdminCredential()) {
      return res.status(409).json({
        ok: false,
        error: 'Admin Password သတ်မှတ်ပြီးသား ဖြစ်နေပါသည်။ လက်ရှိ Password ဖြင့် Unlock လုပ်ပါ။'
      });
    }
    const passcode = String((req.body as { passcode?: string })?.passcode || '').trim();
    if (passcode.length < 8 || passcode.length > 64) {
      return res.status(400).json({
        ok: false,
        error: 'Admin Password သည် အနည်းဆုံး ၈ လုံး (8–64 characters) ရှိရပါမည်'
      });
    }

    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.scryptSync(passcode, saltHex, 64).toString('hex');
    const cred: StoredAdminCredential = {
      hashHex,
      saltHex,
      ownerEmail: OWNER_ADMIN_EMAIL,
      createdAt: Date.now()
    };
    try {
      fs.writeFileSync(ADMIN_CREDENTIAL_FILE, JSON.stringify(cred, null, 2), {
        encoding: 'utf-8',
        flag: 'wx',
        mode: 0o600
      });
    } catch {
      return res.status(409).json({
        ok: false,
        error: 'Admin Password သတ်မှတ်ပြီးသား ဖြစ်နေပါသည်'
      });
    }

    const adminToken = signAdminSessionToken(owner.email);
    res.json({ ok: true, adminToken });
  });

  // Admin Passcode verification route (Dual-Layer: Owner Gmail Session + Server Passcode + Rate Limit)
  app.post('/api/admin/verify-pin', (req, res) => {
    const owner = isOwnerUserSession(req);
    if (!owner) {
      return res.status(403).json({
        ok: false,
        error: 'Owner Gmail အကောင့်ဖြင့် Sign In ဝင်ထားမှသာ Admin Panel ဖွင့်နိုင်ပါသည်'
      });
    }

    const ipKey = getClientIpKey(req);
    const now = Date.now();
    const tracker = adminPinAttemptTracker.get(ipKey);
    if (tracker && tracker.blockedUntil > now) {
      const waitMin = Math.ceil((tracker.blockedUntil - now) / 60000);
      return res.status(429).json({
        ok: false,
        error: `Admin Password အကြိမ်များစွာ မှားယွင်းနေပါသည်။ ${waitMin} မိနစ်ကြာမှ ထပ်မံကြိုးစားပါ။`
      });
    }

    const hasEnvPasscode = Boolean(getConfiguredEnvAdminPasscode());
    const hasStoredCred = Boolean(loadStoredAdminCredential());
    if (!hasEnvPasscode && !hasStoredCred) {
      return res.status(400).json({
        ok: false,
        needsSetup: true,
        error: 'Admin Password မသတ်မှတ်ရသေးပါ။ ပထမဆုံး Admin Password သတ်မှတ်ပါ။'
      });
    }

    const { pin = '', passcode = '' } = (req.body || {}) as { pin?: string; passcode?: string };
    const candidate = String(passcode || pin || '').trim();
    if (verifyAdminPasscodeCandidate(candidate)) {
      adminPinAttemptTracker.delete(ipKey);
      const adminToken = signAdminSessionToken(owner.email);
      return res.json({ ok: true, adminToken });
    }

    const fails = (tracker?.fails || 0) + 1;
    adminPinAttemptTracker.set(ipKey, {
      fails,
      blockedUntil: fails >= 5 ? now + 15 * 60 * 1000 : 0
    });
    return res.status(401).json({
      ok: false,
      error: 'Admin Password မမှန်ကန်ပါ (Invalid Admin Password)'
    });
  });

  // Get all users, Credit Mode video counts & ban list for Admin Panel
  app.get('/api/admin/users', (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const stats = getWebsiteUserStats();
      res.json({
        ok: true,
        totalUsers: stats.totalUsers,
        paidUsersCount: stats.paidUsersCount,
        bannedUsersCount: stats.bannedUsersCount,
        totalPaidVideosToday: stats.totalPaidVideosToday,
        totalPaidVideosAllTime: stats.totalPaidVideosAllTime,
        users: stats.users.map((u) => ({
          userId: u.userId,
          name: u.name,
          email: u.email,
          credits: u.credits,
          isPaidUser: u.isPaidUser,
          isBanned: u.isBanned,
          banReason: u.banReason,
          paidVideosToday: u.usage.paidVideosToday,
          totalPaidVideos: u.usage.totalPaidVideos,
          freeUsedToday: u.usage.freeUsedToday,
          totalFreeVideos: u.usage.totalFreeVideos,
          createdAt: u.createdAt
        })),
        bannedUsers: stats.bannedUsers
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Revoke Paid Mode -> Free Mode by Admin
  app.post('/api/admin/deduct-credit', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const {
        targetIdentifier = '',
        reason = 'Admin Switched to Free Mode'
      } = (req.body || {}) as {
        targetIdentifier?: string;
        amount?: number | 'all';
        reason?: string;
      };

      const result = deductOrZeroUserCredits(targetIdentifier, 'all', reason, 'Web Admin');
      if (!result.ok) {
        return res.status(400).json({ ok: false, error: result.error });
      }

      await notifyTelegramAdmin(
        `🔒 [TTAK RECAP] Paid Mode Revoked → FREE MODE!\n` +
        `• User: ${result.targetLabel}\n` +
        `• Status: FREE MODE\n` +
        `• Reason: ${reason}`
      );

      res.json({ ok: true, result });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Ban Gmail / UID by Admin
  app.post('/api/admin/ban-user', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const { targetIdentifier = '', reason = 'Admin Permanent Ban' } = (req.body || {}) as {
        targetIdentifier?: string;
        reason?: string;
      };
      const banRes = banUserAccount(targetIdentifier, reason, 'Web Admin');
      if (!banRes.ok || !banRes.record) {
        return res.status(400).json({ ok: false, error: banRes.error || 'Unable to ban user' });
      }

      const label = [banRes.record.email, banRes.record.userId].filter(Boolean).join(' · ');
      await notifyTelegramAdmin(
        `🚫 [TTAK RECAP] User Permanently Banned!\n` +
        `• Target: ${label}\n` +
        `• Reason: ${banRes.record.reason}`
      );

      res.json({ ok: true, record: banRes.record });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Unban Gmail / UID by Admin
  app.post('/api/admin/unban-user', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const { targetIdentifier = '' } = (req.body || {}) as { targetIdentifier?: string };
      const unbanRes = unbanUserAccount(targetIdentifier);
      if (!unbanRes.ok) {
        return res.status(404).json({ ok: false, error: 'Ban စာရင်းထဲတွင် မတွေ့ရှိပါ' });
      }
      await notifyTelegramAdmin(`✅ [TTAK RECAP] User Unbanned: ${unbanRes.targetLabel}`);
      res.json({ ok: true, targetLabel: unbanRes.targetLabel });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Get all payment submissions for Admin Panel
  app.get('/api/admin/payments', (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const records = loadPayments();
      res.json({
        ok: true,
        payments: records,
        config: {
          telegramBot: '@ttakrecap_bot',
          adminChatId: '1981253384',
          wavePay: { phone: '09772350006', name: 'KAUNG HTET' },
          kbzPay: { phone: '09797407339', name: 'Ma Pyone Pyone' }
        }
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Approve a payment submission -> Activate PAID MODE (Unlimited) on server
  app.post('/api/admin/payments/approve', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const { id } = req.body as { id: string };
      const records = loadPayments();
      const target = records.find((r) => r.id === id);
      if (!target) {
        return res.status(404).json({ ok: false, error: 'Payment record not found' });
      }
      if (target.status === 'approved') {
        return res.status(409).json({ ok: false, error: 'Payment record is already approved' });
      }

      target.status = 'approved';
      target.approvedAt = Date.now();
      savePayments(records);

      // Auto-activate PAID MODE (Unlimited) directly on server for this User ID
      const targetUserId = target.userId || 'UID-UNKNOWN';
      activateUserPaidMode(targetUserId, target.planName);

      // Notify Telegram
      await notifyTelegramAdmin(
        `✅ [TTAK RECAP] PAID MODE အတည်ပြုပြီးပါပြီ!\n` +
        `• Website User ID: ${targetUserId}\n` +
        `• Plan: ${target.planName} (PAID MODE · Unlimited)\n` +
        `• ပမာဏ: ${target.amountMmk}\n` +
        `• Txn ID: ${target.txnId}\n` +
        `• 💎 PAID MODE (Unlimited) ကို ဖွင့်ပေးပြီးပါပြီ!`
      );

      res.json({ ok: true, payment: target, isPaidMode: true, newBalance: 999999 });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Reject a payment submission
  app.post('/api/admin/payments/reject', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const { id, reason = 'အချက်အလက် မကိုက်ညီပါ သို့မဟုတ် ငွေလွှဲပြေစာ မမှန်ကန်ပါ' } = req.body as {
        id: string;
        reason?: string;
      };
      const records = loadPayments();
      const target = records.find((r) => r.id === id);
      if (!target) {
        return res.status(404).json({ ok: false, error: 'Payment record not found' });
      }

      target.status = 'rejected';
      target.rejectionReason = reason;
      savePayments(records);

      // Notify Telegram
      await notifyTelegramAdmin(
        `❌ [TTAK RECAP] ငွေလွှဲ ငြင်းပယ်ထားပါသည်\n` +
        `• Txn ID: ${target.txnId}\n` +
        `• လွှဲသူ: ${target.senderPhone}\n` +
        `• အကြောင်းပြချက်: ${reason}`
      );

      res.json({ ok: true, payment: target });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Telegram test ping endpoint for Admin
  app.post('/api/admin/telegram-test', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const pingText =
        `🚀 [TTAK RECAP BOT TEST]\n` +
        `Bot: @ttakrecap_bot\n` +
        `Admin ID: ${TELEGRAM_ADMIN_CHAT_ID}\n` +
        `Status: Active & Connected (FREE & PAID MODE)!\n` +
        `အချိန်: ${new Date().toLocaleString('my-MM')}`;

      const tgResult = await notifyTelegramAdmin(pingText);
      res.json({
        ok: tgResult.success,
        error: tgResult.error,
        botUsername: '@ttakrecap_bot',
        adminChatId: TELEGRAM_ADMIN_CHAT_ID
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Manual PAID MODE Activation by Admin (Unlimited — no per-video credit deduction)
  app.post('/api/admin/manual-credit', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const { targetPhoneOrEmail, reason = 'Paid Mode (Unlimited)' } = req.body as {
        targetPhoneOrEmail: string;
        credits?: number;
        reason?: string;
      };

      const cleanTarget = String(targetPhoneOrEmail || '').trim();
      if (!cleanTarget) {
        return res.status(400).json({ ok: false, error: 'User ID သို့မဟုတ် Gmail ထည့်သွင်းပါ' });
      }

      const resolved = resolveUserAndBalanceKeys(cleanTarget);
      const canonicalUid = resolved.matchedUser?.userId || resolved.canonicalUserId;

      const manualRecord: PaymentRecord = {
        id: `manual_${Date.now()}`,
        userId: canonicalUid,
        planName: `PAID MODE Activated (${String(reason).slice(0, 60)})`,
        credits: 999999,
        amountMmk: '0 MMK (Admin Direct)',
        walletType: 'Admin Direct',
        walletAccountName: 'System Admin',
        walletPhone: 'DIRECT',
        senderPhone: resolved.email || cleanTarget,
        txnId: `ADM${Math.floor(100000 + Math.random() * 900000)}`,
        status: 'approved',
        createdAt: Date.now(),
        approvedAt: Date.now(),
        telegramDelivered: false
      };

      activateUserPaidMode(canonicalUid, reason || 'creator-pro');

      const all = loadPayments();
      all.unshift(manualRecord);
      savePayments(all);

      await notifyTelegramAdmin(
        `💎 [TTAK RECAP] Admin Activated PAID MODE (Unlimited)!\n` +
        `• User: ${resolved.email ? `${canonicalUid} (${resolved.email})` : canonicalUid}\n` +
        `• Status: PAID MODE (Unlimited)\n` +
        `• Note: ${reason}`
      );

      res.json({ ok: true, record: manualRecord, isPaidMode: true, newBalance: 999999 });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // ============================================================================
  // ADMIN CLOUDFLARE R2 DIRECT CONFIGURATION & AUTO-CORS SETUP
  // ============================================================================
  app.get('/api/admin/r2-config', (req, res) => {
    if (!isAuthorizedAdmin(req)) {
      return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
    }
    const cfg = loadR2Config();
    if (!cfg) {
      return res.json({
        ok: true,
        configured: false,
        accountId: '',
        accessKeyIdMasked: '',
        secretAccessKeyMasked: '',
        bucketName: '',
        publicUrl: ''
      });
    }
    res.json({
      ok: true,
      configured: true,
      accountId: cfg.accountId,
      accessKeyIdMasked: maskR2Secret(cfg.accessKeyId),
      secretAccessKeyMasked: maskR2Secret(cfg.secretAccessKey),
      bucketName: cfg.bucketName,
      publicUrl: cfg.publicUrl || '',
      updatedAt: cfg.updatedAt
    });
  });

  app.post('/api/admin/r2-config', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const { accountId, accessKeyId, secretAccessKey, bucketName, publicUrl = '' } = (req.body || {}) as {
        accountId?: string;
        accessKeyId?: string;
        secretAccessKey?: string;
        bucketName?: string;
        publicUrl?: string;
      };
      const existing = loadR2Config();
      const candidate: R2StoredConfig = {
        accountId: (accountId || existing?.accountId || '').trim(),
        accessKeyId: (accessKeyId || existing?.accessKeyId || '').trim(),
        secretAccessKey: (secretAccessKey || existing?.secretAccessKey || '').trim(),
        bucketName: (bucketName || existing?.bucketName || '').trim(),
        publicUrl: publicUrl.trim()
      };
      if (!isValidR2Config(candidate)) {
        return res.status(400).json({
          ok: false,
          error: 'Account ID, Access Key ID, Secret Access Key နှင့် Bucket Name အပြည့်အစုံ ထည့်သွင်းပါ'
        });
      }
      saveR2Config(candidate);
      res.json({
        ok: true,
        configured: true,
        accountId: candidate.accountId,
        accessKeyIdMasked: maskR2Secret(candidate.accessKeyId),
        secretAccessKeyMasked: maskR2Secret(candidate.secretAccessKey),
        bucketName: candidate.bucketName,
        publicUrl: candidate.publicUrl || ''
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.post('/api/admin/r2-test-cors', async (req, res) => {
    try {
      if (!isAuthorizedAdmin(req)) {
        return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
      }
      const { accountId, accessKeyId, secretAccessKey, bucketName, publicUrl = '' } = (req.body || {}) as {
        accountId?: string;
        accessKeyId?: string;
        secretAccessKey?: string;
        bucketName?: string;
        publicUrl?: string;
      };
      const existing = loadR2Config();
      const candidate: R2StoredConfig = {
        accountId: (accountId || existing?.accountId || '').trim(),
        accessKeyId: (accessKeyId || existing?.accessKeyId || '').trim(),
        secretAccessKey: (secretAccessKey || existing?.secretAccessKey || '').trim(),
        bucketName: (bucketName || existing?.bucketName || '').trim(),
        publicUrl: (publicUrl ?? existing?.publicUrl ?? '').trim()
      };
      if (!isValidR2Config(candidate)) {
        return res.status(400).json({
          ok: false,
          error: 'စမ်းသပ်ရန် R2 Credentials အပြည့်အစုံ ထည့်သွင်းပါ'
        });
      }
      await configureR2BucketCors(candidate);
      saveR2Config(candidate);
      res.json({
        ok: true,
        message: `✓ R2 Bucket "${candidate.bucketName}" ချိတ်ဆက်ပြီး Browser Direct Upload CORS ကို Auto-Setup လုပ်ပြီးပါပြီ!`
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'R2 connection or CORS setup failed'
      });
    }
  });

  app.delete('/api/admin/r2-config', (req, res) => {
    if (!isAuthorizedAdmin(req)) {
      return res.status(403).json({ ok: false, error: 'Access Denied: Admin Authorization Required' });
    }
    clearSavedR2Config();
    res.json({ ok: true, configured: false });
  });

  // ============================================================================
  // REAL USER AUTHENTICATION (Sign Up, Sign In, Persistent UID & Sessions)
  // ============================================================================
  const FIREBASE_CONFIG_FILE = path.join(process.cwd(), 'firebase-applet-config.json');
  function getFirebaseAppletConfig(): {
    projectId: string;
    apiKey: string;
    authDomain: string;
    oAuthClientId: string;
  } {
    try {
      if (fs.existsSync(FIREBASE_CONFIG_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_FILE, 'utf-8'));
        return {
          projectId: String(parsed?.projectId || 'brilliant-turbine-fdzcr'),
          apiKey: String(parsed?.apiKey || ''),
          authDomain: String(parsed?.authDomain || 'brilliant-turbine-fdzcr.firebaseapp.com'),
          oAuthClientId: String(
            parsed?.oAuthClientId ||
              '631636882768-gveb2b4oirdu0j1g7fc9kle343q9202h.apps.googleusercontent.com'
          )
        };
      }
    } catch {}
    return {
      projectId: 'brilliant-turbine-fdzcr',
      apiKey: '',
      authDomain: 'brilliant-turbine-fdzcr.firebaseapp.com',
      oAuthClientId: '631636882768-gveb2b4oirdu0j1g7fc9kle343q9202h.apps.googleusercontent.com'
    };
  }

  function getFirebaseApiKey(): string {
    return getFirebaseAppletConfig().apiKey;
  }

  const customDomainRedirectCache = new Map<
    string,
    { ready: boolean; checkedAt: number }
  >();

  async function checkGoogleRedirectUriReady(
    customDomain: string,
    oAuthClientId: string,
    forceRefresh = false
  ): Promise<boolean> {
    if (process.env.FORCE_CUSTOM_AUTH_DOMAIN === 'true') {
      return true;
    }
    const cleanDomain = extractCustomDomainHostname(customDomain);
    if (!cleanDomain || !oAuthClientId) return false;

    const cached = customDomainRedirectCache.get(cleanDomain);
    if (!forceRefresh && cached && Date.now() - cached.checkedAt < 25_000) {
      return cached.ready;
    }

    try {
      const redirectUri = `https://${cleanDomain}/__/auth/handler`;
      const probeUrl =
        `https://accounts.google.com/o/oauth2/auth?response_type=code` +
        `&client_id=${encodeURIComponent(oAuthClientId)}` +
        `&redirect_uri=${encodeURIComponent(redirectUri)}` +
        `&scope=${encodeURIComponent('openid email profile')}`;

      const [oauthResp, handlerResp] = await Promise.all([
        fetch(probeUrl, {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(4500)
        }),
        fetch(redirectUri, {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(4500)
        }).catch(() => null)
      ]);
      const html = await oauthResp.text();
      const handlerHtml = handlerResp ? await handlerResp.text().catch(() => '') : '';
      const handlerProxyReady = handlerHtml.includes('fireauth.oauthhelper.widget.initialize');
      const ready =
        isGoogleRedirectUriAuthorizedHtml(html, oauthResp.status) && handlerProxyReady;
      customDomainRedirectCache.set(cleanDomain, { ready, checkedAt: Date.now() });
      return ready;
    } catch {
      return cached ? cached.ready : false;
    }
  }

  function hashUserPassword(password: string, salt: string): string {
    return crypto.scryptSync(password, salt, 64).toString('hex');
  }

  function generateUniqueUserId(existingUsers: StoredUserAccount[]): string {
    let uid = '';
    do {
      uid = `UID-${Math.floor(10000 + Math.random() * 90000)}`;
    } while (existingUsers.some((u) => u.userId === uid));
    return uid;
  }

  const SESSION_HMAC_KEY = process.env.SESSION_SECRET
    ? crypto.createHash('sha256').update(process.env.SESSION_SECRET).digest()
    : crypto.randomBytes(32);
  const ADMIN_SESSION_HMAC_KEY = crypto
    .createHmac('sha256', SESSION_HMAC_KEY)
    .update('ttak-admin-session-v1')
    .digest();
  const REVOKED_TOKENS_FILE = path.join(JOBS_TEMP_DIR, 'revoked_tokens.json');

  function loadRevokedTokenHashes(): string[] {
    try {
      if (fs.existsSync(REVOKED_TOKENS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(REVOKED_TOKENS_FILE, 'utf-8'));
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch {}
    return [];
  }

  function revokeSessionToken(token: string) {
    try {
      const h = crypto.createHash('sha256').update(token).digest('hex');
      const list = loadRevokedTokenHashes();
      if (!list.includes(h)) {
        list.push(h);
        fs.writeFileSync(REVOKED_TOKENS_FILE, JSON.stringify(list.slice(-500)), 'utf-8');
      }
    } catch {}
  }

  function signUserSessionToken(user: StoredUserAccount): string {
    const payloadObj = {
      userId: user.userId,
      name: user.name,
      email: user.email,
      provider: user.provider,
      photoUrl: user.photoUrl,
      telegramChatId: user.telegramChatId,
      iat: Date.now(),
      exp: Date.now() + 365 * 24 * 3600 * 1000 // 1 year persistent session
    };
    const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf-8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', SESSION_HMAC_KEY)
      .update(payloadB64)
      .digest('base64url');
    return `ttak1.${payloadB64}.${sigB64}`;
  }

  function verifySignedSessionToken(token: string): (StoredUserAccount & { exp: number }) | null {
    try {
      if (!token.startsWith('ttak1.')) return null;
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const [, payloadB64, sigB64] = parts;
      const expectedSig = crypto
        .createHmac('sha256', SESSION_HMAC_KEY)
        .update(payloadB64)
        .digest('base64url');
      const a = Buffer.from(sigB64);
      const b = Buffer.from(expectedSig);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
      const h = crypto.createHash('sha256').update(token).digest('hex');
      if (loadRevokedTokenHashes().includes(h)) return null;
      const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as any;
      if (!decoded?.userId || !decoded?.email || Number(decoded.exp || 0) < Date.now()) {
        return null;
      }
      return {
        userId: String(decoded.userId),
        name: String(decoded.name || 'Creator'),
        email: String(decoded.email),
        provider: decoded.provider || 'google',
        photoUrl: decoded.photoUrl,
        telegramChatId: decoded.telegramChatId,
        createdAt: Number(decoded.iat || Date.now()),
        exp: Number(decoded.exp)
      };
    } catch {
      return null;
    }
  }

  function extractAuthTokenFromReq(req: express.Request): string {
    const authHeader = req.headers.authorization || '';
    const cookieToken = readCookieValueFromReq(req, 'ttak_auth_token');
    return authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : String(req.headers['x-auth-token'] || cookieToken || '').trim();
  }

  function resolveAuthenticatedUser(req: express.Request): StoredUserAccount | null {
    const token = extractAuthTokenFromReq(req);
    if (!token) return null;
    const h = crypto.createHash('sha256').update(token).digest('hex');
    if (loadRevokedTokenHashes().includes(h)) return null;

    const signed = verifySignedSessionToken(token);
    if (signed) {
      const users = loadUsers();
      const found =
        users.find((u) => u.userId === signed.userId) ||
        users.find((u) => u.email.toLowerCase() === signed.email.toLowerCase());
      return found || signed;
    }

    const sessions = loadSessions();
    const sess = sessions[token];
    if (sess && sess.expiresAt >= Date.now()) {
      const users = loadUsers();
      return users.find((u) => u.userId === sess.userId) || null;
    }
    return null;
  }

  function createSessionForUser(userOrId: StoredUserAccount | string): string {
    const users = loadUsers();
    const user =
      typeof userOrId === 'string'
        ? users.find((u) => u.userId === userOrId)
        : userOrId;
    const token = user ? signUserSessionToken(user) : crypto.randomBytes(32).toString('hex');
    const sessions = loadSessions();
    sessions[token] = {
      token,
      userId: user ? user.userId : String(userOrId),
      createdAt: Date.now(),
      expiresAt: Date.now() + 365 * 24 * 3600 * 1000
    };
    saveSessions(sessions);
    return token;
  }

  function setAuthSessionCookies(res: express.Response, token: string, user: StoredUserAccount) {
    try {
      const maxAge = 365 * 24 * 3600;
      const userJson = encodeURIComponent(
        JSON.stringify({
          userId: user.userId,
          name: user.name,
          email: user.email,
          provider: user.provider,
          photoUrl: user.photoUrl
        })
      );
      res.setHeader('Set-Cookie', [
        `ttak_auth_token=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`,
        `ttak_auth_user=${userJson}; Path=/; Max-Age=${maxAge}; SameSite=Lax`
      ]);
    } catch {}
  }

  function clearAuthSessionCookies(res: express.Response) {
    try {
      res.setHeader('Set-Cookie', [
        'ttak_auth_token=; Path=/; Max-Age=0; SameSite=Lax',
        'ttak_auth_user=; Path=/; Max-Age=0; SameSite=Lax'
      ]);
    } catch {}
  }

  function readCookieValueFromReq(req: express.Request, name: string): string {
    const raw = req.headers.cookie;
    if (!raw || typeof raw !== 'string') return '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      if (k === name) {
        try {
          return decodeURIComponent(part.slice(idx + 1).trim());
        } catch {
          return part.slice(idx + 1).trim();
        }
      }
    }
    return '';
  }

  const pendingTelegramOtps = new Map<string, { code: string; chatId: string; expiresAt: number }>();

  // One-Click Google / Gmail Sign-In & Auto Sign-Up (via verified Firebase Auth ID Token)
  app.post('/api/auth/google', async (req, res) => {
    try {
      const { idToken = '' } = req.body as { idToken?: string };
      if (!idToken) {
        return res.status(400).json({ ok: false, error: 'Google ID token is required' });
      }

      const apiKey = getFirebaseApiKey();
      if (!apiKey) {
        return res.status(500).json({ ok: false, error: 'Firebase Auth is not configured on server' });
      }

      const lookupResp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken })
        }
      );
      const lookupData = (await lookupResp.json()) as any;
      const fbUser = lookupData?.users?.[0];
      if (!lookupResp.ok || !fbUser?.email) {
        return res.status(401).json({
          ok: false,
          error: 'Google အကောင့် အတည်ပြု၍ မရပါ။ ထပ်မံကြိုးစားပါ။'
        });
      }

      const cleanEmail = String(fbUser.email).trim().toLowerCase();
      if (isUserBanned(cleanEmail)) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }

      const displayName =
        String(fbUser.displayName || '').trim() || cleanEmail.split('@')[0] || 'Creator';
      const photoUrl = fbUser.photoUrl ? String(fbUser.photoUrl) : undefined;

      const users = loadUsers();
      let user = users.find((u) => u.email === cleanEmail);
      if (!user) {
        user = {
          userId: generateUniqueUserId(users),
          name: displayName,
          email: cleanEmail,
          provider: 'google',
          photoUrl,
          createdAt: Date.now()
        };
        users.push(user);
        saveUsers(users);

        const balances = loadUserBalances();
        if (!balances[user.userId]) {
          balances[user.userId] = { credits: 0, activePlanId: 'free', lastUpdated: Date.now() };
          saveUserBalances(balances);
        }

        notifyNewUserSignup(user).catch(() => {});
      } else {
        if (isUserBanned(user.email, user.userId)) {
          clearAuthSessionCookies(res);
          return res.status(403).json({
            ok: false,
            banned: true,
            error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
          });
        }
        let updated = false;
        if (user.name !== displayName && displayName) {
          user.name = displayName;
          updated = true;
        }
        if (photoUrl && user.photoUrl !== photoUrl) {
          user.photoUrl = photoUrl;
          updated = true;
        }
        if (user.provider !== 'google') {
          user.provider = 'google';
          updated = true;
        }
        if (updated) saveUsers(users);
      }

      const token = createSessionForUser(user);
      setAuthSessionCookies(res, token, user);
      res.json({
        ok: true,
        token,
        user: {
          userId: user.userId,
          name: user.name,
          email: user.email,
          provider: user.provider,
          photoUrl: user.photoUrl
        }
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.post('/api/auth/signup', (req, res) => {
    try {
      const { name = '', email = '', password = '' } = req.body as {
        name?: string;
        email?: string;
        password?: string;
      };

      const cleanEmail = email.trim().toLowerCase();
      const cleanName = name.trim() || cleanEmail.split('@')[0] || 'Creator';

      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ ok: false, error: 'မှန်ကန်သော Email / Gmail လိပ်စာ ထည့်သွင်းပါ' });
      }
      if (isUserBanned(cleanEmail)) {
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }
      if (!password || password.length < 6) {
        return res.status(400).json({ ok: false, error: 'စကားဝှက် (Password) အနည်းဆုံး ၆ လုံး ထည့်သွင်းပါ' });
      }

      const users = loadUsers();
      if (users.some((u) => u.email === cleanEmail)) {
        return res.status(409).json({
          ok: false,
          error: 'ဤ Email ဖြင့် အကောင့်ရှိပြီးသား ဖြစ်ပါသည်။ Sign In မှ ဝင်ရောက်ပါ။'
        });
      }

      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = hashUserPassword(password, salt);
      const newUser: StoredUserAccount = {
        userId: generateUniqueUserId(users),
        name: cleanName,
        email: cleanEmail,
        provider: 'email',
        passwordHash,
        passwordSalt: salt,
        createdAt: Date.now()
      };

      const isSynthetic = isSyntheticTestUser(newUser.userId, newUser.email, newUser.name);
      if (!isSynthetic) {
        users.push(newUser);
        saveUsers(users);

        // Initialize 0-credit balance record for the new user
        const balances = loadUserBalances();
        if (!balances[newUser.userId]) {
          balances[newUser.userId] = { credits: 0, activePlanId: 'free', lastUpdated: Date.now() };
          saveUserBalances(balances);
        }

        notifyNewUserSignup(newUser).catch(() => {});
      }

      const token = createSessionForUser(newUser);
      setAuthSessionCookies(res, token, newUser);
      res.json({
        ok: true,
        token,
        user: {
          userId: newUser.userId,
          name: newUser.name,
          email: newUser.email,
          provider: newUser.provider
        }
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const { email = '', password = '' } = req.body as { email?: string; password?: string };
      const cleanEmail = email.trim().toLowerCase();

      if (!cleanEmail || !password) {
        return res.status(400).json({ ok: false, error: 'Email နှင့် Password နှစ်ခုလုံး ထည့်သွင်းပါ' });
      }
      if (isUserBanned(cleanEmail)) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }

      const users = loadUsers();
      const user = users.find((u) => u.email === cleanEmail && u.provider === 'email');
      if (!user || !user.passwordHash || !user.passwordSalt) {
        return res.status(401).json({
          ok: false,
          error: 'Email သို့မဟုတ် Password မှားယွင်းနေပါသည် (အကောင့်မရှိသေးပါက Sign Up လုပ်ပါ)'
        });
      }
      if (isUserBanned(user.email, user.userId)) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }

      const computedHash = hashUserPassword(password, user.passwordSalt);
      const valid = crypto.timingSafeEqual(
        Buffer.from(computedHash, 'hex'),
        Buffer.from(user.passwordHash, 'hex')
      );
      if (!valid) {
        return res.status(401).json({ ok: false, error: 'Email သို့မဟုတ် Password မှားယွင်းနေပါသည်' });
      }

      const token = createSessionForUser(user);
      setAuthSessionCookies(res, token, user);
      res.json({
        ok: true,
        token,
        user: {
          userId: user.userId,
          name: user.name,
          email: user.email,
          provider: user.provider
        }
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.post('/api/auth/telegram/send-code', async (req, res) => {
    try {
      const { chatId = '' } = req.body as { chatId?: string };
      const cleanChatId = chatId.trim();
      if (!/^\d{5,15}$/.test(cleanChatId)) {
        return res.status(400).json({
          ok: false,
          error: 'Telegram တွင် @ttakrecap_bot ထံ /id ဟု ပို့ပြီး ရရှိသော ဂဏန်း Chat ID ကို ထည့်သွင်းပါ'
        });
      }

      const otpCode = String(Math.floor(100000 + Math.random() * 900000));
      pendingTelegramOtps.set(cleanChatId, {
        code: otpCode,
        chatId: cleanChatId,
        expiresAt: Date.now() + 5 * 60_000
      });

      const tgResp = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cleanChatId,
          text: `🔐 [TTAK RECAP] Login / Sign Up OTP ကုဒ်: ${otpCode}\n\nဤကုဒ်သည် ၅ မိနစ်အတွင်း သက်တမ်းရှိပါသည်။`
        })
      });
      const tgJson = (await tgResp.json()) as any;
      if (!tgJson.ok) {
        return res.status(400).json({
          ok: false,
          error: 'Bot မှ မက်ဆေ့ချ်ပို့၍မရပါ။ ဦးစွာ Telegram တွင် @ttakrecap_bot ကို Start နှိပ်ပေးပါ။'
        });
      }

      res.json({ ok: true, message: 'Telegram Bot မှတစ်ဆင့် OTP ကုဒ် ၆ လုံး ပေးပို့ပြီးပါပြီ' });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.post('/api/auth/telegram/verify-code', (req, res) => {
    try {
      const { chatId = '', code = '', name = '' } = req.body as {
        chatId?: string;
        code?: string;
        name?: string;
      };
      const cleanChatId = chatId.trim();
      const cleanCode = code.trim();

      const pending = pendingTelegramOtps.get(cleanChatId);
      if (!pending || pending.expiresAt < Date.now() || pending.code !== cleanCode) {
        return res.status(401).json({ ok: false, error: 'OTP ကုဒ် မှားယွင်းနေပါသည် သို့မဟုတ် သက်တမ်းကုန်သွားပါပြီ' });
      }
      pendingTelegramOtps.delete(cleanChatId);

      const tgEmail = `tg_${cleanChatId}@telegram.ttak`;
      if (isUserBanned(tgEmail)) {
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }

      const users = loadUsers();
      let user = users.find((u) => u.telegramChatId === cleanChatId);
      if (!user) {
        user = {
          userId: generateUniqueUserId(users),
          name: name.trim() || `TG-${cleanChatId.slice(-4)}`,
          email: tgEmail,
          provider: 'telegram',
          telegramChatId: cleanChatId,
          createdAt: Date.now()
        };
        users.push(user);
        saveUsers(users);

        const balances = loadUserBalances();
        if (!balances[user.userId]) {
          balances[user.userId] = { credits: 0, activePlanId: 'free', lastUpdated: Date.now() };
          saveUserBalances(balances);
        }

        notifyNewUserSignup(user).catch(() => {});
      } else if (isUserBanned(user.email, user.userId)) {
        clearAuthSessionCookies(res);
        return res.status(403).json({
          ok: false,
          banned: true,
          error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
        });
      }

      const token = createSessionForUser(user);
      setAuthSessionCookies(res, token, user);
      res.json({
        ok: true,
        token,
        user: {
          userId: user.userId,
          name: user.name,
          email: user.email,
          provider: user.provider
        }
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.get('/api/auth/me', (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const token = extractAuthTokenFromReq(req);

      if (!token) {
        return res.status(401).json({ ok: false, error: 'Not authenticated' });
      }

      // Check if token was explicitly revoked via Sign Out or Ban
      const h = crypto.createHash('sha256').update(token).digest('hex');
      if (loadRevokedTokenHashes().includes(h)) {
        clearAuthSessionCookies(res);
        return res.status(401).json({ ok: false, error: 'Session signed out' });
      }

      // 1) Fast path: verify durable HMAC-signed session token ONLY (no unsigned cache spoofing!)
      const signedPayload = verifySignedSessionToken(token);
      if (signedPayload) {
        if (isUserBanned(signedPayload.email, signedPayload.userId)) {
          clearAuthSessionCookies(res);
          return res.status(403).json({
            ok: false,
            banned: true,
            error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
          });
        }
        const users = loadUsers();
        let user =
          users.find((u) => u.userId === signedPayload.userId) ||
          users.find((u) => u.email.toLowerCase() === signedPayload.email.toLowerCase());
        if (!user) {
          user = {
            userId: signedPayload.userId,
            name: signedPayload.name,
            email: signedPayload.email,
            provider: signedPayload.provider,
            photoUrl: signedPayload.photoUrl,
            telegramChatId: signedPayload.telegramChatId,
            createdAt: signedPayload.createdAt
          };
          users.push(user);
          saveUsers(users);
          const balances = loadUserBalances();
          if (!balances[user.userId]) {
            balances[user.userId] = { credits: 0, activePlanId: 'free', lastUpdated: Date.now() };
            saveUserBalances(balances);
          }
        }
        setAuthSessionCookies(res, token, user);
        return res.json({
          ok: true,
          token,
          user: {
            userId: user.userId,
            name: user.name,
            email: user.email,
            provider: user.provider,
            photoUrl: user.photoUrl
          }
        });
      }

      // 2) Active server-side session lookup
      const sessions = loadSessions();
      const session = sessions[token];
      if (session && session.expiresAt >= Date.now()) {
        const users = loadUsers();
        const user = users.find((u) => u.userId === session.userId);
        if (user) {
          if (isUserBanned(user.email, user.userId)) {
            clearAuthSessionCookies(res);
            return res.status(403).json({
              ok: false,
              banned: true,
              error: 'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။ Creditများ Crack ထားလို့ အကောက်ကိုအပြီးပိုင်ပိတ်လိုက်ပါပြီး 😎😎😎'
            });
          }
          const upgradedToken = createSessionForUser(user);
          setAuthSessionCookies(res, upgradedToken, user);
          return res.json({
            ok: true,
            token: upgradedToken,
            user: {
              userId: user.userId,
              name: user.name,
              email: user.email,
              provider: user.provider,
              photoUrl: user.photoUrl
            }
          });
        }
      }

      return res.status(401).json({ ok: false, error: 'Session expired' });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    try {
      const authHeader = req.headers.authorization || '';
      const cookieToken = readCookieValueFromReq(req, 'ttak_auth_token');
      const token = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : String(req.headers['x-auth-token'] || cookieToken || '').trim();
      if (token) {
        revokeSessionToken(token);
        const sessions = loadSessions();
        if (sessions[token]) {
          delete sessions[token];
          saveSessions(sessions);
        }
      }
      clearAuthSessionCookies(res);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ ok: false, error: String(error) });
    }
  });

  // Checks custom domain status & whether https://<domain>/__/auth/handler is authorized in Google Cloud Console
  app.get('/api/auth/google-domain-status', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const fbCfg = getFirebaseAppletConfig();
      const queryDomain = typeof req.query.domain === 'string' ? req.query.domain : '';
      const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
      const info = resolveCustomAuthDomainInfo({
        windowHost: queryDomain || forwardedHost,
        envAuthDomain: process.env.FIREBASE_AUTH_DOMAIN || process.env.VITE_FIREBASE_AUTH_DOMAIN,
        appUrl: process.env.APP_URL,
        defaultAuthDomain: fbCfg.authDomain,
        projectId: fbCfg.projectId
      });

      const force = req.query.force === '1' || req.query.force === 'true';
      const customDomainRedirectReady = info.customDomain
        ? await checkGoogleRedirectUriReady(info.customDomain, fbCfg.oAuthClientId, force)
        : false;

      const activeAuthDomain =
        info.customDomain && customDomainRedirectReady
          ? info.customDomain
          : fbCfg.authDomain;

      res.json({
        ok: true,
        customDomain: info.customDomain,
        customDomainRedirectReady,
        activeAuthDomain,
        defaultAuthDomain: fbCfg.authDomain,
        requiredRedirectUri: info.requiredRedirectUri,
        requiredJsOrigin: info.requiredJsOrigin,
        oauthClientId: fbCfg.oAuthClientId,
        gcpCredentialsUrl: info.gcpCredentialsUrl,
        gcpConsentScreenUrl: info.gcpConsentScreenUrl
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: String(err) });
    }
  });

  // Built-in Firebase `/__/auth/*` & `/__/firebase/*` Reverse Proxy so custom domains (e.g. ttakb.site)
  // serve `/__/auth/handler` directly without needing manual Nginx rewrite rules
  app.all(['/__/auth/*', '/__/firebase/*'], async (req, res) => {
    try {
      const fbCfg = getFirebaseAppletConfig();
      const upstreamBase = `https://${fbCfg.authDomain}`;
      const upstreamUrl = `${upstreamBase}${req.originalUrl}`;
      const reqHost = extractCustomDomainHostname(
        String(req.headers['x-forwarded-host'] || req.headers.host || '')
      );

      if (req.path === '/__/firebase/init.json') {
        let initObj: Record<string, any> = {
          projectId: fbCfg.projectId,
          apiKey: fbCfg.apiKey,
          authDomain: reqHost || fbCfg.authDomain
        };
        try {
          if (fs.existsSync(FIREBASE_CONFIG_FILE)) {
            const rawCfg = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_FILE, 'utf-8'));
            initObj = {
              ...rawCfg,
              authDomain: reqHost || rawCfg.authDomain || fbCfg.authDomain
            };
          }
        } catch {}
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json(initObj);
        return;
      }

      const fetchInit: RequestInit = {
        method: req.method,
        headers: {
          'User-Agent': String(req.headers['user-agent'] || 'Mozilla/5.0'),
          Accept: String(req.headers.accept || '*/*')
        },
        signal: AbortSignal.timeout(10000)
      };

      if (req.method !== 'GET' && req.method !== 'HEAD' && req.body) {
        if (typeof req.body === 'string') {
          fetchInit.body = req.body;
        } else if (typeof req.body === 'object') {
          const params = new URLSearchParams();
          for (const [k, v] of Object.entries(req.body)) {
            if (v !== undefined && v !== null) params.set(k, String(v));
          }
          fetchInit.body = params.toString();
          (fetchInit.headers as Record<string, string>)['Content-Type'] =
            'application/x-www-form-urlencoded';
        }
      }

      const upstreamResp = await fetch(upstreamUrl, fetchInit);
      const contentType = upstreamResp.headers.get('content-type');
      if (contentType) {
        res.setHeader('Content-Type', contentType);
      }
      const cacheControl = upstreamResp.headers.get('cache-control');
      if (cacheControl) {
        res.setHeader('Cache-Control', cacheControl);
      }
      const buf = Buffer.from(await upstreamResp.arrayBuffer());
      res.status(upstreamResp.status).send(buf);
    } catch (proxyErr) {
      res.status(502).send(`Firebase Auth Proxy Error: ${String(proxyErr)}`);
    }
  });

  function resolveCallerPlanAndKeys(
    req: express.Request,
    body?: { userGeminiApiKey?: string; userGeminiApiKeys?: string[] }
  ): {
    authUser: ReturnType<typeof resolveAuthenticatedUser>;
    isAdmin: boolean;
    tier: UserPlanTier;
    maxGeminiKeys: number;
    userGeminiKeys: string[];
    paidMode: boolean;
  } {
    const authUser = resolveAuthenticatedUser(req);
    const isAdmin = Boolean(authUser && isOwnerAdminEmail(authUser.email));
    const balSnap = authUser ? getEffectiveUserBalance(authUser.userId, authUser.email) : null;
    const paidMode = isAdmin || Boolean(balSnap?.paidMode);
    const tier: UserPlanTier = isAdmin
      ? 'pro-max'
      : paidMode
        ? normalizePlanIdToTier(balSnap?.activePlanId, true)
        : 'free';
    const maxGeminiKeys = isAdmin ? 10 : getMaxGeminiApiKeysForTier(tier);
    const headerKeyRaw = req.headers['x-user-gemini-api-key'];
    const headerKeys =
      typeof headerKeyRaw === 'string' && headerKeyRaw.trim()
        ? headerKeyRaw.split(/[\r\n,;]+/).map((s) => s.trim())
        : [];
    const userGeminiKeys = sanitizeGeminiApiKeyList(
      [
        ...(Array.isArray(body?.userGeminiApiKeys) ? body.userGeminiApiKeys : []),
        typeof body?.userGeminiApiKey === 'string' ? body.userGeminiApiKey : '',
        ...headerKeys
      ],
      maxGeminiKeys
    );
    return {
      authUser,
      isAdmin,
      tier,
      maxGeminiKeys,
      userGeminiKeys,
      paidMode
    };
  }

  // Isolated Pro Director Flow routes (additive only; zero changes to existing routes)
  app.use(
    '/api/original-recap',
    createOriginalRecapRouter({
      resolveAuthenticatedUser: (req) => resolveAuthenticatedUser(req),
      synthesizeEdgeNeuralMp3: (text, edgeVoiceName, rateStr, pitchStr) =>
        synthesizeEdgeNeuralMp3(text, edgeVoiceName, rateStr || '+8%', pitchStr || '+0Hz'),
      downloadR2VideoToLocal: async (r2ObjectKey, destPath) => {
        const cfg = loadR2Config();
        if (!cfg) return false;
        return await downloadR2ObjectToFile(cfg, r2ObjectKey, destPath);
      },
      authorizeCreditRun: (req, { durationSec }) => {
        const authUser = resolveAuthenticatedUser(req);
        if (!authUser) {
          return {
            ok: false,
            status: 401,
            error: 'Pro Director Flow အသုံးပြုရန် အကောင့်ဝင်ရောက်ပေးပါ (Sign in required).'
          };
        }
        const banRec = isUserBanned(authUser.email, authUser.userId);
        if (banRec) {
          return {
            ok: false,
            status: 403,
            error:
              'ဤ Gmail အကောင့်ကို Admin မှ အပြီးပိတ်ပင်ထားပါသည် (Account Permanently Banned)။'
          };
        }
        const caller = resolveCallerPlanAndKeys(req, {});
        const isFreeTier = !caller.isAdmin && caller.tier === 'free';
        if (isFreeTier) {
          const freeSnap = getUserFreeUsageSnapshot(authUser.userId);
          if (freeSnap.freeRemaining <= 0) {
            return {
              ok: false,
              status: 429,
              requiredCredits: 0,
              currentCredits: 0,
              error: `ယနေ့ Free Mod ကန့်သတ်ချက် (${freeSnap.freeLimit} ပုဒ်) ပြည့်သွားပါပြီ။ Paid Mode သို့ Upgrade လုပ်ပါ။`
            };
          }
          if (typeof durationSec === 'number' && durationSec > FREE_MAX_DURATION_SEC + 2) {
            return {
              ok: false,
              status: 403,
              requiredCredits: 0,
              currentCredits: 0,
              error: `Free Mod တွင် ဗီဒီယို ၁ ပုဒ်လျှင် အများဆုံး 2:30 မိနစ် (${FREE_MAX_DURATION_SEC}s) အထိသာ ရပါသည်။`
            };
          }
          return {
            ok: true,
            userId: authUser.userId,
            email: authUser.email,
            name: authUser.name,
            requiredCredits: 0,
            currentCredits: 0,
            isFreeTier: true,
            tier: 'free',
            freeRemaining: freeSnap.freeRemaining,
            suppressTelegram: true
          };
        }
        const balSnap = getEffectiveUserBalance(authUser.userId, authUser.email);
        const suppressTelegram =
          isSyntheticTestUser(authUser.userId, authUser.email) ||
          req.headers['x-test-suppress-telegram'] === '1';
        return {
          ok: true,
          userId: authUser.userId,
          email: authUser.email,
          name: authUser.name,
          requiredCredits: 0,
          currentCredits: balSnap.credits,
          isFreeTier: false,
          tier: caller.tier,
          suppressTelegram
        };
      },
      chargeCreditRun: ({ userId, email, name, durationSec, suppressTelegram, isFreeTier }) => {
        if (isFreeTier) {
          const freeAfter = recordUserFreeUsage(userId);
          return {
            deducted: 0,
            remainingCredits: 0,
            freeRemainingAfter: freeAfter.freeRemaining
          };
        }
        const balSnap = getEffectiveUserBalance(userId, email);
        const usageAfter = recordUserPaidUsage(userId);
        if (!suppressTelegram) {
          notifyPaidModeVideoGenerated({
            userId,
            email,
            name,
            durationSec,
            modeLabel: 'Pro Director Flow',
            usage: usageAfter
          }).catch(() => {});
        }
        return {
          deducted: 0,
          remainingCredits: balSnap.credits
        };
      }
    })
  );

  // Isolated Dub Video — RECAP LONG (DUB_VIDEO_RECAP) routes (additive only; zero changes to existing routes)
  app.use(
    '/api/dub-video-recap',
    createDubVideoRecapRouter({
      resolveAuthenticatedUser: (req) => resolveAuthenticatedUser(req),
      resolveUserAccess: (req) => {
        const c = resolveCallerPlanAndKeys(req, {});
        return {
          tier: c.tier,
          isAdmin: c.isAdmin,
          maxGeminiKeys: c.maxGeminiKeys
        };
      },
      getFreeUsage: (userId) => getUserFreeUsageSnapshot(userId),
      recordFreeUsage: (userId) => recordUserFreeUsage(userId),
      synthesizeEdgeNeuralMp3: async (text, edgeVoiceName, rateStr, pitchStr) => {
        const buf = await synthesizeEdgeNeuralMp3(
          text,
          edgeVoiceName,
          rateStr || '+0%',
          pitchStr || '+0Hz'
        );
        if (!buf || buf.length === 0) {
          throw new Error('Burmese Edge Neural TTS synthesis returned empty audio.');
        }
        return buf;
      },
      synthesizeGeminiProVoiceWav: async ({ text, geminiVoiceName, userApiKey, userApiKeys, allowAdminPool }) => {
        const tempId = `dubtts_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const userKeys = sanitizeGeminiApiKeyList(
          [...(Array.isArray(userApiKeys) ? userApiKeys : []), userApiKey || ''],
          10
        );
        if (userKeys.length > 0) {
          try {
            const userRes = await executeWithUserGeminiKeys(
              userKeys,
              async (userAi) => {
                return await synthesizeGeminiProVoiceWavBuffer(
                  userAi,
                  text,
                  geminiVoiceName,
                  tempId,
                  undefined,
                  true
                );
              },
              { apiVersion: 'v1beta' }
            );
            if (userRes?.result?.wavBuffer) return userRes.result.wavBuffer;
          } catch (err) {
            console.warn(
              `[Dub Pro TTS:${geminiVoiceName}] User Gemini key pool failed:`,
              err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180)
            );
          }
        }
        if (allowAdminPool === true) {
          try {
            const poolRun = await executeWithGeminiKeyPool(
              async (ai) => {
                return await synthesizeGeminiProVoiceWavBuffer(
                  ai,
                  text,
                  geminiVoiceName,
                  tempId,
                  undefined,
                  true
                );
              },
              { apiVersion: 'v1beta' }
            );
            return poolRun?.result?.wavBuffer || null;
          } catch (err) {
            console.warn(
              `[Dub Pro TTS:${geminiVoiceName}] Admin Gemini key pool failed:`,
              err instanceof Error ? err.message.slice(0, 180) : String(err).slice(0, 180)
            );
            return null;
          }
        }
        return null;
      },
      downloadR2VideoToLocal: async (r2ObjectKey, destPath) => {
        const cfg = loadR2Config();
        if (!cfg) return false;
        return await downloadR2ObjectToFile(cfg, r2ObjectKey, destPath);
      },
      uploadLocalVideoToR2: async (localPath, filenameHint, downloadFilename) => {
        const cfg = loadR2Config();
        if (!cfg || !fs.existsSync(localPath)) return null;
        const outKey = buildR2ObjectKey(filenameHint || 'dub_recap.mp4', 'outputs');
        return await uploadLocalFileToR2(cfg, localPath, outKey, 'video/mp4', downloadFilename);
      },
      signR2VideoDownloadUrl: async (objectKey, downloadFilename) => {
        const cfg = loadR2Config();
        if (!cfg || !objectKey) return null;
        return await signExistingR2DownloadUrl(
          cfg,
          objectKey,
          downloadFilename || 'dub_video_recap.mp4',
          'video/mp4'
        );
      },
      getR2Status: () => {
        const cfg = loadR2Config();
        return {
          configured: Boolean(cfg),
          mode: cfg ? 'r2_direct' : 'local_stream'
        };
      },
      jobsTempDir: JOBS_TEMP_DIR
    })
  );

  // Ensure unknown /api/* routes (including missing video/audio assets) always return JSON 404, never SPA index.html
  app.all('/api/*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({ ok: false, error: 'API endpoint or media file not found' });
  });

  let httpServer: ReturnType<typeof app.listen>;

  if (process.env.NODE_ENV !== 'production') {
    let vitePromise: Promise<Awaited<ReturnType<typeof createViteServer>>> | null = null;
    const getVite = () => {
      if (!vitePromise) {
        vitePromise = createViteServer({
          server: {
            middlewareMode: true,
            allowedHosts: true,
            hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer }
          },
          appType: 'spa'
        });
      }
      return vitePromise;
    };

    app.use((req, res, next) => {
      getVite()
        .then((vite) => vite.middlewares(req, res, next))
        .catch(next);
    });

    httpServer = app.listen(PORT, '0.0.0.0', () => {
      console.log(`TTAK MOVIE RECAP Studio server running on http://localhost:${PORT}`);
      // Warm up Vite right after port 3000 is open
      void getVite().catch((err) => {
        console.error('[Vite] Failed to initialize dev middleware:', err);
      });
    });
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });

    httpServer = app.listen(PORT, '0.0.0.0', () => {
      console.log(`TTAK MOVIE RECAP Studio server running on http://localhost:${PORT}`);
    });
  }
}

startServer();

