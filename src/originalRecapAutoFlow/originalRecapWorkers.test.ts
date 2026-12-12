import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WorkerManager,
  WorkerNonRetryableError,
  DEFAULT_WORKER_CONFIG,
  EDGE_TTS_MAX_WORKERS,
  WORKER_CONTROL_BOUNDS,
  WORKER_SPEED_PRESETS,
  sanitizeWorkerUiOverrides,
  detectWorkerSpeedPreset,
  resolveWorkerConfig,
  isRetryableWorkerError,
  computeRetryDelayMs
} from './workerManager';
import {
  runOriginalRecapWorkers,
  validateVoiceConfigForWorker,
  createOriginalRecapWorkerController,
  parseFfmpegProgressLine,
  formatRenderClockMmSs,
  runFfmpegWithProgress
} from './originalRecapWorkers';
import { createOriginalRecapRouter } from './originalRecapRouter';
import { sliceGeminiBatchWavBySilence } from './originalRecapService';
import {
  PRO_DIRECTOR_ADMIN_POOL_EMAIL,
  isProDirectorAdminPoolEmail,
  isModelFallbackEligibleError,
  executeOriginalRecapWithGeminiKeyPool,
  clearPerModelKeyQuotaCooldowns,
  isKeyCoolingDownForModel
} from './geminiKeyPoolRotator';
import {
  resolveSentenceBounds,
  resolveUploadedVideoTargetPlan,
  buildOriginalRecapResizeExportPlan,
  buildSeriesContinuityFromCompletedResult,
  sanitizeSeriesContinuityContext,
  buildSeriesContinuityPromptBlock,
  buildStage1SceneObserverPrompt,
  buildStage2MasterArchitectPrompt,
  buildStage4LeadScriptwriterPrompt,
  planStage4ScriptChunks,
  buildStage4ChunkScriptwriterPrompt,
  mergeStage4ChunkSentences,
  buildStage5SentenceEditorPrompt,
  isOriginalTargetLength,
  buildOriginalFullDurationPlan,
  buildOriginalClipTimingFilter,
  buildStage3SpokenScriptRules,
  stripExcessiveBurmesePoliteFillers,
  sanitizeSpokenSentenceText,
  batchSentencesForGeminiTts,
  parseFfmpegSilenceIntervals,
  computeBatchSentenceSplitPoints,
  buildOriginalContiguousSceneMatches,
  buildAudioMixFilterGraph,
  countVisualSubtitleChars,
  computeMaxVisualCharsForFrame,
  enforceNonOverlappingSubtitleTimeline,
  buildSubtitleTimeline,
  splitSubtitleTimelineItems,
  buildSubtitleAssText,
  buildOriginalRecapVideoEditFilters,
  resolveFfmpegRenderSpeedProfile,
  buildDirectContiguousVideoFilter,
  resolveOriginalRecapVoiceSpec,
  sanitizeTextForTtsRetry,
  extractBase64AudioFromGeminiResponse,
  validateSceneMatchCandidate,
  sanitizeOriginalRecapInputForTier
} from './promptsAndRules';
import {
  ORIGINAL_RECAP_WORK_DIR,
  generateOriginalRecap,
  createDefaultOriginalRecapAdapters
} from './originalRecapService';

test('resolveWorkerConfig enforces defaults, Edge cap (<=30), autoRenderWorkers, and lower device/provider limits', () => {
  assert.deepEqual(DEFAULT_WORKER_CONFIG, {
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
  });
  assert.equal(EDGE_TTS_MAX_WORKERS, 30);

  // Edge TTS cannot exceed 30 even if caller asks for 80
  const capped = resolveWorkerConfig(
    { edgeTtsWorkers: 80, analysisWorkers: 6 },
    { autoRenderWorkers: 4, maxAnalysisWorkers: 2, deviceMaxWorkers: 12 }
  );
  assert.equal(capped.edgeTtsWorkers, 12); // clamped to lower deviceMaxWorkers=12
  assert.equal(capped.analysisWorkers, 2); // clamped to maxAnalysisWorkers=2
  assert.equal(capped.renderWorkers, 4); // uses existing autoRenderWorkers=4

  const edgeMaxOnly = resolveWorkerConfig({ edgeTtsWorkers: 45 });
  assert.equal(edgeMaxOnly.edgeTtsWorkers, 30);
});

test('WorkerManager bounds concurrency, prevents duplicate tasks, supports pause/resume, cancel, and exponential backoff retries', async () => {
  assert.equal(computeRetryDelayMs(1, 1500, true), 1500);
  assert.equal(computeRetryDelayMs(2, 1500, true), 3000);
  assert.equal(computeRetryDelayMs(3, 1500, true), 6000);

  // Error classification: transient vs non-retryable
  assert.equal(isRetryableWorkerError(new Error('429 rate limit exceeded')), true);
  assert.equal(isRetryableWorkerError(new Error('Network ETIMEDOUT timeout')), true);
  assert.equal(isRetryableWorkerError(new Error('503 temporary unavailable')), true);
  assert.equal(isRetryableWorkerError(new Error('corrupted temporary file')), true);

  assert.equal(isRetryableWorkerError(new Error('Invalid API key provided (401)')), false);
  assert.equal(isRetryableWorkerError(new Error('Unsupported voice ID xyz')), false);
  assert.equal(isRetryableWorkerError(new Error('Invalid request schema: bad payload')), false);
  assert.equal(isRetryableWorkerError(new Error('Missing required text for TTS')), false);
  assert.equal(isRetryableWorkerError(new Error('Invalid timestamp: start >= end')), false);
  assert.equal(isRetryableWorkerError(new Error('Permanent permission failure (403)')), false);
  assert.equal(isRetryableWorkerError(new Error('Invalid JSON returned')), false);

  let active = 0;
  let peak = 0;
  const progressEvents: Array<{ queued: number; running: number; completed: number; total: number }> = [];

  const mgr = new WorkerManager({
    concurrencyLimit: 3,
    stage: 'SENTENCE_EDITOR',
    maxRetries: 2,
    retryDelayMs: 15,
    onProgress: (snap) => {
      progressEvents.push({
        queued: snap.queued,
        running: snap.running,
        completed: snap.completed,
        total: snap.total
      });
    }
  });

  // Duplicate guard: submitting duplicate taskId or dedupeKey returns same work without running twice
  let runCount = 0;
  const tasks = Array.from({ length: 10 }, (_, idx) => ({
    taskId: `sentence-editor-${idx + 1}`,
    stage: 'SENTENCE_EDITOR' as const,
    index: idx + 1,
    dedupeKey: `s-${idx + 1}`,
    payload: { index: idx + 1 },
    execute: async () => {
      runCount += 1;
      active += 1;
      if (active > peak) peak = active;
      await new Promise((r) => setTimeout(r, 12));
      active -= 1;
      return { edited: idx + 1 };
    }
  }));

  const batchPromise = mgr.submitAll(tasks);

  // Submit duplicate of index 1 after task #1 is already queued/running
  const dupPromise = mgr.submit({
    taskId: 'sentence-editor-dup',
    stage: 'SENTENCE_EDITOR',
    index: 1,
    dedupeKey: 's-1',
    payload: { index: 1 },
    execute: async () => {
      runCount += 100;
      return { edited: 999 };
    }
  });

  const allRes = await Promise.all([batchPromise, dupPromise]);
  assert.equal(allRes[0].length, 10);
  assert.equal(allRes[0].every((t) => t.status === 'SUCCESS'), true);
  assert.equal(runCount, 10, 'Duplicate dedupeKey must not execute twice');
  assert.ok(peak <= 3 && peak >= 1, `Expected bounded peak <= 3, got ${peak}`);
  assert.equal(mgr.getCompletedCount(), 10);
  assert.equal(mgr.getFailedCount(), 0);
  assert.equal(mgr.getActiveWorkerCount(), 0);
  assert.equal(mgr.getQueueSize(), 0);
  assert.ok(progressEvents.length > 0);

  // Transient retry + non-retryable fatal check + manual retry
  let transientAttempts = 0;
  let permanentAttempts = 0;
  let fixPermanent = false;

  const retryMgr = new WorkerManager({
    concurrencyLimit: 2,
    stage: 'TTS',
    maxRetries: 2,
    retryDelayMs: 15
  });

  const transientTask = await retryMgr.submit({
    taskId: 'tts-transient',
    stage: 'TTS',
    index: 1,
    payload: {},
    execute: async () => {
      transientAttempts += 1;
      if (transientAttempts < 2) {
        throw new Error('429 rate limit');
      }
      return 'ok-after-retry';
    }
  });
  assert.equal(transientTask.status, 'SUCCESS');
  assert.equal(transientTask.attempt, 2);

  const permTask = await retryMgr.submit({
    taskId: 'tts-perm',
    stage: 'TTS',
    index: 2,
    payload: {},
    execute: async () => {
      permanentAttempts += 1;
      if (!fixPermanent) {
        throw new WorkerNonRetryableError('UNSUPPORTED_VOICE', 'Unsupported voice ID badVoice');
      }
      return 'manual-retry-ok';
    }
  });
  assert.equal(permTask.status, 'FAILED');
  assert.equal(permTask.attempt, 1, 'Non-retryable error must NOT auto-retry');
  assert.equal(permanentAttempts, 1);

  fixPermanent = true;
  const retriedPerm = await retryMgr.retry('tts-perm');
  assert.equal(retriedPerm.status, 'SUCCESS');
  assert.equal(retriedPerm.result, 'manual-retry-ok');

  // Pause & Resume + Cancel test
  const ctrlMgr = new WorkerManager({ concurrencyLimit: 1, stage: 'VIDEO_RENDER', retryDelayMs: 10 });
  ctrlMgr.pause();
  const p1 = ctrlMgr.submit({
    taskId: 'render-1',
    stage: 'VIDEO_RENDER',
    index: 1,
    payload: {},
    execute: async () => 'seg-1'
  });
  const p2 = ctrlMgr.submit({
    taskId: 'render-2',
    stage: 'VIDEO_RENDER',
    index: 2,
    payload: {},
    execute: async () => 'seg-2'
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctrlMgr.getActiveWorkerCount(), 0, 'Paused manager must not dispatch queued tasks');
  assert.equal(ctrlMgr.getQueueSize(), 2);

  ctrlMgr.resume();
  const r1 = await p1;
  const r2 = await p2;
  assert.equal(r1.status, 'SUCCESS');
  assert.equal(r2.status, 'SUCCESS');

  // Cancel queued task and shutdown
  ctrlMgr.pause();
  const p3 = ctrlMgr.submit({
    taskId: 'render-3',
    stage: 'VIDEO_RENDER',
    index: 3,
    payload: {},
    execute: async () => 'seg-3'
  });
  assert.equal(ctrlMgr.cancelTask('render-3'), true);
  const r3 = await p3;
  assert.equal(r3.status, 'CANCELLED');

  await ctrlMgr.shutdown();
  await assert.rejects(() =>
    ctrlMgr.submit({
      taskId: 'after-shutdown',
      stage: 'VIDEO_RENDER',
      index: 4,
      payload: {},
      execute: async () => 'never'
    })
  );
});

test('validateVoiceConfigForWorker enforces engine/voice compatibility and rejects unknown or cross-engine voices', () => {
  const edgeOk = validateVoiceConfigForWorker({ voiceId: 'male', ttsEngine: 'EDGE_TTS' }, 'Burmese');
  assert.equal(edgeOk.ttsEngine, 'EDGE_TTS');
  assert.equal(edgeOk.voiceName, 'my-MM-ThihaNeural');

  const gemOk = validateVoiceConfigForWorker(
    { voiceId: 'Algenib', ttsEngine: 'GEMINI_LIVE_TTS', voiceSpeed: 1.1 },
    'Burmese'
  );
  assert.equal(gemOk.ttsEngine, 'GEMINI_LIVE_TTS');
  assert.equal(gemOk.voiceName, 'Algenib');
  assert.equal(gemOk.voiceSpeed, 1.1);

  assert.throws(
    () => validateVoiceConfigForWorker({ voiceId: 'Kore', ttsEngine: 'EDGE_TTS' }, 'Burmese'),
    (err: unknown) => err instanceof WorkerNonRetryableError && err.code === 'UNSUPPORTED_VOICE'
  );
  assert.throws(
    () =>
      validateVoiceConfigForWorker(
        { voiceId: 'male', ttsEngine: 'GEMINI_STANDARD_TTS' },
        'Burmese'
      ),
    (err: unknown) => err instanceof WorkerNonRetryableError && err.code === 'UNSUPPORTED_VOICE'
  );
  assert.throws(
    () => validateVoiceConfigForWorker({ voiceId: 'non_existent_voice_xyz' }, 'Burmese'),
    (err: unknown) => err instanceof WorkerNonRetryableError && err.code === 'UNSUPPORTED_VOICE'
  );
});

test('runOriginalRecapWorkers orchestrates all 8 stages with bounded concurrency, strict index sorting, non-overlapping scene matching, and recovery warnings', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig_wk_test_'));
  const fakeVideoPath = path.join(tmpDir, 'source.mp4');
  fs.writeFileSync(fakeVideoPath, Buffer.alloc(1024, 1));

  const progressLog: string[] = [];
  const callOrder: string[] = [];
  let maxConcurrentObserver = 0;
  let activeObserver = 0;
  let maxConcurrentEditor = 0;
  let activeEditor = 0;
  let maxConcurrentTts = 0;
  let activeTts = 0;
  let maxConcurrentRender = 0;
  let activeRender = 0;
  let sceneMatchCallCount = 0;

  try {
    const out = await runOriginalRecapWorkers({
      jobId: 'test_wk_full',
      videoInput: fakeVideoPath,
      analysisWindows: [
        { chunkIndex: 0, windowStartSec: 0, windowEndSec: 90, videoPath: fakeVideoPath },
        { chunkIndex: 1, windowStartSec: 85, windowEndSec: 175, videoPath: fakeVideoPath },
        { chunkIndex: 2, windowStartSec: 170, windowEndSec: 220, videoPath: fakeVideoPath }
      ],
      category: 'Mystery / Thriller / True Crime',
      targetLanguage: 'Burmese',
      scriptStyle: 'Storytelling',
      narrationTone: 'Dramatic',
      targetLength: 'Short',
      voiceConfig: {
        voiceId: 'Algenib',
        ttsEngine: 'GEMINI_STANDARD_TTS',
        voiceSpeed: 1.0
      },
      audioConfig: {
        useOriginalAudio: false,
        backgroundMusicVolume: 0.12
      },
      renderConfig: {
        autoRenderWorkers: 3,
        subtitlesEnabled: true
      },
      workerConfig: {
        analysisWorkers: 2,
        sentenceEditorWorkers: 3,
        sceneMatchWorkers: 2,
        geminiTtsWorkers: 2,
        retryDelayMs: 10
      },
      onProgress: (snap) => {
        progressLog.push(snap.message);
      },
      adapters: {
        resolveVideoPath: async (p) => p,
        probeVideo: async () => ({
          width: 1280,
          height: 720,
          durationSec: 220,
          fps: 30,
          hasAudio: true
        }),
        extractVideoWindow: async (_src, _w, dest) => dest,
        detectShotCuts: async (_src, w) => [0, 8, 16, 24, w.clipDurationSec],
        generateJsonWithVideo: async (prompt, _clip) => {
          if (prompt.includes('Scene Observer Agent')) {
            activeObserver += 1;
            if (activeObserver > maxConcurrentObserver) maxConcurrentObserver = activeObserver;

            const isWindow1 = prompt.includes('Agent #1 ');
            const isWindow2 = prompt.includes('Agent #2 ');
            const isWindow3 = prompt.includes('Agent #3 ');
            // Stagger finish order so Window 2 finishes before Window 1!
            await new Promise((r) => setTimeout(r, isWindow1 ? 30 : isWindow2 ? 5 : 15));
            activeObserver -= 1;

            if (isWindow3) {
              // Simulate permanent failure on Window 3 to verify incomplete-window handling (no invented beats)
              throw new WorkerNonRetryableError('INVALID_SCHEMA', 'Window 3 unreadable');
            }
            callOrder.push(isWindow1 ? 'obs_0' : 'obs_1');
            return JSON.stringify({
              summary: isWindow1 ? 'Opening discovery' : 'Midnight pursuit',
              beats: [
                {
                  relStartSec: 4,
                  relEndSec: 12,
                  visualAction: isWindow1 ? 'Detective inspects locked door' : 'Suspect flees alley',
                  dialogueOrSound: 'Footsteps',
                  importance: 'high'
                },
                {
                  relStartSec: 0,
                  relEndSec: 3,
                  visualAction: 'Channel intro logo slate',
                  dialogueOrSound: 'Jingle',
                  importance: 'low'
                }
              ]
            });
          }

          // Stage 5 Scene Match: return an overlapping range on first call to verify rejection + retry
          sceneMatchCallCount += 1;
          if (sceneMatchCallCount === 1) {
            return JSON.stringify({
              matches: [
                { sentenceIndex: 1, relStartSec: 4, relEndSec: 10, reason: 'Lock pick' },
                { sentenceIndex: 2, relStartSec: 6, relEndSec: 12, reason: 'Intentional overlap test' }
              ]
            });
          }
          return JSON.stringify({
            matches: [
              { sentenceIndex: 1, relStartSec: 4, relEndSec: 10, reason: 'Lock pick' },
              { sentenceIndex: 2, relStartSec: 18, relEndSec: 25, reason: 'Clean corridor shot' },
              { sentenceIndex: 3, relStartSec: 12, relEndSec: 18, reason: 'Alley chase' },
              { sentenceIndex: 4, relStartSec: 30, relEndSec: 36, reason: 'Evidence found' }
            ]
          });
        },
        generateJsonText: async (prompt) => {
          if (prompt.includes('Master Story Architect Agent')) {
            assert.ok(callOrder.includes('obs_0') && callOrder.includes('obs_1'));
            callOrder.push('master_story');
            return JSON.stringify({
              suggestedTitle: 'ညသန်းခေါင် လျှို့ဝှက်ချက်',
              masterSummary: 'Detective investigates locked door at 4s and chases suspect at 90s.'
            });
          }
          if (prompt.includes('Lead Recap Scriptwriter Agent')) {
            assert.ok(callOrder.includes('master_story'));
            callOrder.push('scriptwriter');
            return JSON.stringify({
              sentences: [
                { index: 1, text: 'ပထမဆုံး စုံထောက်က တံခါးကို စစ်ဆေးပါတယ်။', refSec: 6, visualHint: 'Locked door' },
                { index: 2, text: 'အခန်းထဲမှာ သံသယဖြစ်စရာ သဲလွန်စ တွေ့လိုက်ရပါတယ်။', refSec: 20, visualHint: 'Room clue' },
                { index: 3, text: 'ညသန်းခေါင်မှာ သံသယရှိသူက ထွက်ပြေးသွားပါတယ်။', refSec: 100, visualHint: 'Suspect running' },
                { index: 4, text: 'နောက်ဆုံးမှာ အမှုမှန် ပေါ်ပေါက်သွားခဲ့ပါတယ်။', refSec: 130, visualHint: 'Case solved' }
              ]
            });
          }
          // Stage 4 Sentence Editor: fail sentence #2 permanently to verify fallback to Stage 3 sentence
          activeEditor += 1;
          if (activeEditor > maxConcurrentEditor) maxConcurrentEditor = activeEditor;
          await new Promise((r) => setTimeout(r, 10));
          activeEditor -= 1;

          if (prompt.includes('သဲလွန်စ')) {
            throw new WorkerNonRetryableError('MISSING_TEXT', 'Empty text');
          }
          const matchLine = prompt.match(/CURRENT SPOKEN SENTENCE:\n([\s\S]+)$/);
          return JSON.stringify({
            text: `ပြင်ဆင်ပြီး: ${(matchLine?.[1] || '').trim()}`
          });
        },
        synthesizeSentenceVoiceover: async ({ text, destWavPath }) => {
          activeTts += 1;
          if (activeTts > maxConcurrentTts) maxConcurrentTts = activeTts;
          // Reverse delay: sentence 4 finishes faster than sentence 1 to verify strict sort
          const idxNum = destWavPath.match(/_(\d+)\.wav$/)?.[1] || '1';
          await new Promise((r) => setTimeout(r, (5 - Number(idxNum)) * 6));
          activeTts -= 1;
          fs.writeFileSync(destWavPath, Buffer.alloc(64, 2));
          return { wavPath: destWavPath, durationSec: text.length > 5 ? 4.2 : 3.5 };
        },
        applyTempoToAudio: async (inWav, outWav) => {
          fs.writeFileSync(outWav, Buffer.alloc(64, 3));
          return { wavPath: outWav, durationSec: 4.5 };
        },
        assembleVoiceoverMaster: async (clipPaths, destWav) => {
          // Must strictly arrive in order 1, 2, 3, 4!
          const indices = clipPaths.map((p) => Number(p.match(/_(\d+)\.wav$/)?.[1]));
          assert.deepEqual(indices, [1, 2, 3, 4]);
          fs.writeFileSync(destWav, Buffer.alloc(128, 4));
          return { wavPath: destWav, durationSec: 18.0 };
        },
        renderSegment: async ({ sentenceIndex, destSegmentPath }) => {
          activeRender += 1;
          if (activeRender > maxConcurrentRender) maxConcurrentRender = activeRender;
          await new Promise((r) => setTimeout(r, (5 - sentenceIndex) * 5));
          activeRender -= 1;
          fs.writeFileSync(destSegmentPath, Buffer.alloc(128, 5));
          return destSegmentPath;
        },
        concatRenderedSegments: async ({ segmentPaths, outputVideoPath }) => {
          const segIndices = segmentPaths.map((p) => Number(p.match(/_seg_(\d+)\.mp4$/)?.[1]));
          assert.deepEqual(segIndices, [1, 2, 3, 4]);
          fs.writeFileSync(outputVideoPath, Buffer.alloc(512, 6));
          return outputVideoPath;
        }
      }
    });

    assert.equal(out.success, true);
    assert.equal(out.errors.length, 0);
    assert.ok(out.outputVideo.endsWith('_final.mp4'));
    assert.ok(fs.existsSync(out.outputVideo));

    // Peak concurrency respected configured limits
    assert.ok(maxConcurrentObserver <= 2, `Observer peak ${maxConcurrentObserver} exceeded 2`);
    assert.ok(maxConcurrentEditor <= 3, `Editor peak ${maxConcurrentEditor} exceeded 3`);
    assert.ok(maxConcurrentTts <= 2, `TTS peak ${maxConcurrentTts} exceeded 2`);
    assert.ok(maxConcurrentRender <= 3, `Render peak ${maxConcurrentRender} exceeded autoRenderWorkers=3`);
    assert.equal(out.workerStats.render.concurrencyLimit, 3);

    // Incomplete Window #3 warning & kept original sentence #2 warning
    assert.ok(out.warnings.some((w) => w.includes('window #2 marked incomplete')));
    assert.ok(out.warnings.some((w) => w.includes('Sentence #2 polish failed')));

    // Sorted sentences, preserved refSec & original sentence #2
    assert.deepEqual(
      out.sentences.map((s) => s.index),
      [1, 2, 3, 4]
    );
    assert.equal(out.sentences[1].text, 'အခန်းထဲမှာ သံသယဖြစ်စရာ သဲလွန်စ တွေ့လိုက်ရပါတယ်။');
    assert.equal(out.sentences[0].refSec, 6);

    // Non-overlapping scene matches sorted strictly by sentenceIndex
    const accepted = out.sceneMatches.filter((m): m is Extract<typeof m, { absStartSec: number }> => !m.needsFallback);
    assert.equal(accepted.length, 4);
    for (let i = 0; i < accepted.length; i++) {
      for (let j = i + 1; j < accepted.length; j++) {
        const overlap =
          Math.min(accepted[i].absEndSec, accepted[j].absEndSec) -
          Math.max(accepted[i].absStartSec, accepted[j].absStartSec);
        assert.ok(overlap <= 0.01, `Found unexpected overlap between ${accepted[i].sentenceIndex} and ${accepted[j].sentenceIndex}`);
      }
    }

    // Voiceover timeline sorted strictly by sentenceIndex 1..4
    assert.deepEqual(
      out.voiceoverTimeline.map((v) => v.sentenceIndex),
      [1, 2, 3, 4]
    );
    assert.ok(progressLog.some((m) => m.includes('Scene Observer:')));
    assert.ok(progressLog.some((m) => m.includes('TTS:')));
    assert.ok(progressLog.some((m) => m.includes('Render:')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Isolated /workers/* router routes support run, status, pause, resume, and cancel alongside existing routes', async () => {
  const express = (await import('express')).default;
  const http = await import('http');

  const app = express();
  app.use(express.json());
  app.use(
    '/api/original-recap',
    createOriginalRecapRouter({
      workerAdapters: {
        resolveVideoPath: async (p) => p,
        probeVideo: async () => ({
          width: 1280,
          height: 720,
          durationSec: 40,
          fps: 30,
          hasAudio: false
        }),
        extractVideoWindow: async (_s, _w, d) => {
          await new Promise((r) => setTimeout(r, 80));
          return d;
        }
      }
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    // Existing /demo-sample route still works completely unchanged
    const sampleRes = await fetch(`http://127.0.0.1:${port}/api/original-recap/demo-sample`);
    assert.equal(sampleRes.status, 200);

    // Start new isolated worker job
    const startRes = await fetch(`http://127.0.0.1:${port}/api/original-recap/workers/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoInput: '/tmp/dummy.mp4',
        voiceConfig: { voiceId: 'Kore', ttsEngine: 'GEMINI_STANDARD_TTS' }
      })
    });
    assert.equal(startRes.status, 202);
    const startJson = (await startRes.json()) as { ok: boolean; jobId: string; status: string };
    assert.equal(startJson.ok, true);
    assert.ok(startJson.jobId.startsWith('orig_wk_'));

    const pauseRes = await fetch(
      `http://127.0.0.1:${port}/api/original-recap/workers/${startJson.jobId}/pause`,
      { method: 'POST' }
    );
    assert.equal(pauseRes.status, 200);

    const cancelRes = await fetch(
      `http://127.0.0.1:${port}/api/original-recap/workers/${startJson.jobId}/cancel`,
      { method: 'POST' }
    );
    assert.equal(cancelRes.status, 200);
    const cancelJson = (await cancelRes.json()) as { ok: boolean; status: string };
    assert.equal(cancelJson.status, 'cancelled');

    const statusRes = await fetch(
      `http://127.0.0.1:${port}/api/original-recap/workers/status/${startJson.jobId}`
    );
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { ok: boolean; status: string };
    assert.equal(statusJson.status, 'cancelled');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('runOriginalRecapWorkers controller cancels active pipeline cleanly without corrupting partial state', async () => {
  const controller = createOriginalRecapWorkerController();
  const resPromise = runOriginalRecapWorkers({
    videoInput: 'dummy.mp4',
    category: 'Movie / Series',
    targetLanguage: 'Burmese',
    scriptStyle: 'Natural Flow',
    narrationTone: 'Natural',
    targetLength: 'Short',
    voiceConfig: { voiceId: 'Kore' },
    controller,
    adapters: {
      resolveVideoPath: async (p) => p,
      probeVideo: async () => ({
        width: 1280,
        height: 720,
        durationSec: 60,
        fps: 30,
        hasAudio: false
      }),
      extractVideoWindow: async (_s, _w, d) => d,
      generateJsonWithVideo: async () => {
        await new Promise((r) => setTimeout(r, 100));
        return JSON.stringify({ summary: 'x', beats: [] });
      }
    }
  });

  setTimeout(() => controller.cancel(), 25);
  const res = await resPromise;
  assert.equal(res.success, false);
  assert.ok(res.errors.some((e) => e.toLowerCase().includes('cancel')));
});

test('POST /api/original-recap/run supports useWorkers: true with live workerProgress, pause/resume/cancel, and sync worker output', async () => {
  const express = (await import('express')).default;
  const http = await import('http');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig_run_wk_'));
  const fakeVideoPath = path.join(tmpDir, 'input.mp4');
  fs.writeFileSync(fakeVideoPath, Buffer.alloc(1024, 1));

  const app = express();
  app.use(express.json());
  app.use(
    '/api/original-recap',
    createOriginalRecapRouter({
      workerAdapters: {
        resolveVideoPath: async () => fakeVideoPath,
        probeVideo: async () => ({
          width: 1280,
          height: 720,
          durationSec: 45,
          fps: 30,
          hasAudio: true
        }),
        extractVideoWindow: async (_s, _w, d) => {
          await new Promise((r) => setTimeout(r, 40));
          return d;
        },
        detectShotCuts: async () => [0, 10, 20, 30, 45],
        generateJsonWithVideo: async (prompt) => {
          if (prompt.includes('Scene Observer Agent')) {
            return JSON.stringify({
              summary: 'Opening scene',
              beats: [
                {
                  relStartSec: 2,
                  relEndSec: 12,
                  visualAction: 'Hero enters room',
                  dialogueOrSound: 'Door creak',
                  importance: 'high'
                }
              ]
            });
          }
          return JSON.stringify({
            matches: [
              { sentenceIndex: 1, relStartSec: 2, relEndSec: 8, reason: 'Hero enters room' },
              { sentenceIndex: 2, relStartSec: 14, relEndSec: 20, reason: 'Room search' }
            ]
          });
        },
        generateJsonText: async (prompt) => {
          if (prompt.includes('Master Story Architect Agent')) {
            return JSON.stringify({
              suggestedTitle: 'Hero Investigation',
              masterSummary: 'Hero enters the room at [2.0s] and searches for clues.'
            });
          }
          if (prompt.includes('Lead Recap Scriptwriter Agent')) {
            return JSON.stringify({
              sentences: [
                { index: 1, text: 'သူရဲကောင်းက အခန်းထဲကို ဝင်လာပါတယ်။', refSec: 4, visualHint: 'Door' },
                { index: 2, text: 'အခန်းထဲမှာ သဲလွန်စတွေကို စတင်ရှာဖွေပါတယ်။', refSec: 16, visualHint: 'Search' }
              ]
            });
          }
          return JSON.stringify({ text: 'အခန်းထဲကို တိတ်တဆိတ် ဝင်လာပါတယ်။' });
        },
        synthesizeSentenceVoiceover: async ({ destWavPath }) => {
          fs.writeFileSync(destWavPath, Buffer.alloc(64, 2));
          return { wavPath: destWavPath, durationSec: 4.0 };
        },
        applyTempoToAudio: async (_inWav, outWav) => {
          fs.writeFileSync(outWav, Buffer.alloc(64, 3));
          return { wavPath: outWav, durationSec: 4.0 };
        },
        assembleVoiceoverMaster: async (_clips, destWav) => {
          fs.writeFileSync(destWav, Buffer.alloc(128, 4));
          return { wavPath: destWav, durationSec: 8.0 };
        },
        renderSegment: async ({ destSegmentPath }) => {
          fs.writeFileSync(destSegmentPath, Buffer.alloc(64, 5));
          return destSegmentPath;
        },
        concatRenderedSegments: async ({ outputVideoPath }) => {
          fs.writeFileSync(outputVideoPath, Buffer.alloc(256, 6));
          return outputVideoPath;
        }
      }
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    // 1. Synchronous run with useWorkers: true produces full result + workerStats
    const syncRes = await fetch(`http://127.0.0.1:${port}/api/original-recap/run?sync=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoInput: fakeVideoPath,
        useWorkers: true,
        useOriginalAudio: true,
        voiceId: 'Kore',
        category: 'Movie / Series',
        targetLanguage: 'Burmese',
        targetLength: 'Short'
      })
    });
    assert.equal(syncRes.status, 200);
    const syncJson = (await syncRes.json()) as {
      ok: boolean;
      jobId: string;
      status: string;
      outputVideoUrl?: string;
      workerStats?: { tts: { completed: number }; render: { completed: number } };
      result?: { success: boolean; audioMix?: { useOriginalAudio: boolean } };
    };
    assert.equal(syncJson.ok, true);
    assert.equal(syncJson.status, 'completed');
    assert.ok(syncJson.outputVideoUrl?.startsWith('/api/original-recap/video/orig_'));
    assert.equal(syncJson.result?.success, true);
    assert.equal(syncJson.result?.audioMix?.useOriginalAudio, true);
    assert.equal(syncJson.workerStats?.tts.completed, 2);
    assert.equal(syncJson.workerStats?.render.completed, 2);

    // 2. Async run with useWorkers: true supports pause -> resume -> cancel
    const asyncRes = await fetch(`http://127.0.0.1:${port}/api/original-recap/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoInput: fakeVideoPath,
        useWorkers: true,
        voiceId: 'Kore'
      })
    });
    assert.equal(asyncRes.status, 202);
    const asyncJson = (await asyncRes.json()) as {
      ok: boolean;
      jobId: string;
      useWorkers?: boolean;
    };
    assert.equal(asyncJson.ok, true);
    assert.equal(asyncJson.useWorkers, true);

    const pauseRes = await fetch(
      `http://127.0.0.1:${port}/api/original-recap/pause/${asyncJson.jobId}`,
      { method: 'POST' }
    );
    assert.equal(pauseRes.status, 200);
    assert.equal(((await pauseRes.json()) as { status: string }).status, 'paused');

    const resumeRes = await fetch(
      `http://127.0.0.1:${port}/api/original-recap/resume/${asyncJson.jobId}`,
      { method: 'POST' }
    );
    assert.equal(resumeRes.status, 200);
    assert.equal(((await resumeRes.json()) as { status: string }).status, 'running');

    const cancelRes = await fetch(
      `http://127.0.0.1:${port}/api/original-recap/cancel/${asyncJson.jobId}`,
      { method: 'POST' }
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(((await cancelRes.json()) as { status: string }).status, 'cancelled');

    const statusRes = await fetch(
      `http://127.0.0.1:${port}/api/original-recap/status/${asyncJson.jobId}`
    );
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { ok: boolean; status: string; useWorkers?: boolean };
    assert.equal(statusJson.status, 'cancelled');
    assert.equal(statusJson.useWorkers, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pro Director subtitles match Original Recap 74-char cue sizing and 150s targets yield >= 40 sentences', () => {
  // Natural Original Recap-length Burmese cue (~66 chars) stays intact as 1 single full line (never over-chopped)
  const originalRecapCue =
    'ကောင်လေးက ဟိုနားမှာရှိနေတယ်လို့ လက်ညှိုးထိုးပြလိုက်တဲ့အချိန်မှာပဲ';
  const intactBuilt = buildSubtitleTimeline(
    [
      {
        sentenceIndex: 1,
        text: originalRecapCue,
        voiceStartSec: 0,
        voiceEndSec: 4.2,
        voiceDurationSec: 4.2,
        visualStartSec: 0,
        visualEndSec: 4.2,
        visualDurationSec: 4.2
      }
    ],
    { maxCharsPerCue: 74 }
  );
  assert.equal(intactBuilt.length, 1, 'Expected 66-char Original Recap cue to stay as 1 intact line');
  assert.equal(intactBuilt[0].text, originalRecapCue);

  // Overly long 100-char sentence splits cleanly into 2 balanced Original Recap-sized cues
  const longSentence =
    'နောက်ဆုံးမှာတော့ တာအိုဆရာက ငွေပိုတောင်းပြီး ဒီပြဿနာကို ဖြေရှင်းဖို့ တိုက်ခန်းထဲကို လိုက်သွားခဲ့ပါတယ်။';
  const built = buildSubtitleTimeline(
    [
      {
        sentenceIndex: 1,
        text: longSentence,
        voiceStartSec: 0,
        voiceEndSec: 6.0,
        voiceDurationSec: 6.0,
        visualStartSec: 0,
        visualEndSec: 6.0,
        visualDurationSec: 6.0
      }
    ],
    { maxCharsPerCue: 74 }
  );
  assert.equal(built.length, 2, `Expected 100-char Burmese line to split into 2 balanced cues, got ${built.length}`);
  assert.equal(built[0].startSec, 0);
  assert.equal(built[built.length - 1].endSec, 6);
  for (let i = 0; i < built.length; i++) {
    assert.ok(
      built[i].text.length >= 25 && built[i].text.length <= 78,
      `Expected balanced cue length 25..78, got ${built[i].text.length}: ${built[i].text}`
    );
    if (i > 0) {
      const gapSec = built[i].startSec - built[i - 1].endSec;
      assert.ok(gapSec >= 0 && gapSec <= 0.06, `Expected sequential phrase gap 0..0.06s, got ${gapSec}`);
    }
  }

  // Portrait ASS matches Original Recap: keeps 66-char cue intact (1 Dialogue) and splits 100-char sentence into 2 Dialogues
  const intactPortraitAss = buildSubtitleAssText(
    [{ sentenceIndex: 1, text: originalRecapCue, startSec: 0, endSec: 4.2 }],
    720,
    1280,
    'Burmese'
  );
  const intactDialogues = intactPortraitAss.split('\n').filter((l) => l.includes(',Default,,'));
  assert.equal(intactDialogues.length, 1);
  assert.ok(intactPortraitAss.includes(',47,'), 'Expected default 720x1280 fontSize=47 matching computeAssSubtitleFontSize(40, 720, 1280)');

  const portraitAss = buildSubtitleAssText(
    [{ sentenceIndex: 1, text: longSentence, startSec: 0, endSec: 6.0 }],
    720,
    1280,
    'Burmese'
  );
  const dialogueLines = portraitAss.split('\n').filter((l) => l.includes(',Default,,'));
  assert.equal(dialogueLines.length, 2, `Expected 2 balanced cues on 9:16 portrait, got ${dialogueLines.length}`);

  // Short sentence remains single cue
  const shortOnly = splitSubtitleTimelineItems(
    [{ sentenceIndex: 1, text: 'စက်ဘီးဟောင်းကို စတင်ပြုပြင်ပါတယ်။', startSec: 0, endSec: 4.5 }],
    74
  );
  assert.equal(shortOnly.length, 1);

  // 2:30 (150s) target duration yields ~29..36 sentences so real Burmese TTS (~4.5s/sentence) lands tightly on ~130-162s (not 4+ min)
  const bounds150 = resolveSentenceBounds({
    targetLength: 'Medium',
    targetDurationSec: 150,
    sourceDurationSec: 150
  });
  assert.equal(bounds150.targetDurationSec, 150);
  assert.ok(bounds150.minSentences >= 26 && bounds150.minSentences <= 32, `Expected minSentences 26..32 for 150s video, got ${bounds150.minSentences}`);
  assert.ok(bounds150.maxSentences >= 33 && bounds150.maxSentences <= 38, `Expected maxSentences 33..38 for 150s video, got ${bounds150.maxSentences}`);
});

test('Worker speed presets and sanitizeWorkerUiOverrides enforce bounds and preset detection', () => {
  assert.equal(detectWorkerSpeedPreset(WORKER_SPEED_PRESETS.balanced.config), 'balanced');
  assert.equal(detectWorkerSpeedPreset(WORKER_SPEED_PRESETS.vps_safe.config), 'vps_safe');
  assert.equal(detectWorkerSpeedPreset(WORKER_SPEED_PRESETS.turbo.config), 'turbo');

  const clamped = sanitizeWorkerUiOverrides({
    analysisWorkers: 99,
    sentenceEditorWorkers: 0,
    sceneMatchWorkers: 5,
    edgeTtsWorkers: 99,
    geminiTtsWorkers: Number.NaN,
    renderWorkers: -2
  });
  assert.equal(clamped.analysisWorkers, WORKER_CONTROL_BOUNDS.analysisWorkers.max);
  assert.equal(clamped.sentenceEditorWorkers, WORKER_CONTROL_BOUNDS.sentenceEditorWorkers.min);
  assert.equal(clamped.sceneMatchWorkers, 5);
  assert.equal(clamped.edgeTtsWorkers, EDGE_TTS_MAX_WORKERS);
  assert.equal(clamped.geminiTtsWorkers, WORKER_CONTROL_BOUNDS.geminiTtsWorkers.defaultVal);
  assert.equal(clamped.renderWorkers, WORKER_CONTROL_BOUNDS.renderWorkers.min);
  assert.equal(detectWorkerSpeedPreset(clamped), 'custom');
});

test('buildOriginalRecapVideoEditFilters clamps thin Watermark Blur boxblur chroma radius to valid YUV420P bounds', () => {
  // Reproduces thin horizontal blur bar (blurHeight=5% on 720x1280 => bh=64px, max FFmpeg chroma radius=16)
  const thinPlan = buildOriginalRecapVideoEditFilters(1280, 720, {
    aspectRatio: '9:16',
    fitMode: 'pad',
    blurWatermark: true,
    blurX: 0,
    blurY: 61,
    blurWidth: 100,
    blurHeight: 5
  });
  const thinGraph = thinPlan.filterGraphParts.join(';');
  const m = thinGraph.match(/\[vblur_src\]crop=(\d+):(\d+):(\d+):(\d+),boxblur=(\d+):2:(\d+):2\[vblur_box\]/);
  assert.ok(m, `Expected clamped watermark boxblur filter, got: ${thinGraph}`);
  const [, bwStr, bhStr, bxStr, byStr, lumaRStr, chromaRStr] = m!;
  const bw = Number(bwStr);
  const bh = Number(bhStr);
  const bx = Number(bxStr);
  const by = Number(byStr);
  const lumaR = Number(lumaRStr);
  const chromaR = Number(chromaRStr);
  assert.equal(bw % 2, 0);
  assert.equal(bh % 2, 0);
  assert.equal(bx % 2, 0);
  assert.equal(by % 2, 0);
  assert.ok(bx + bw <= thinPlan.outW);
  assert.ok(by + bh <= thinPlan.outH);
  assert.ok(lumaR >= 1 && lumaR <= Math.floor(Math.min(bw, bh) / 2));
  assert.ok(chromaR >= 1 && chromaR <= Math.floor(Math.min(bw, bh) / 4), `chromaR=${chromaR} must be <= ${Math.floor(Math.min(bw, bh) / 4)}`);

  // Ultra-thin 3% height bar on 720x1280 (bh=38px => chroma radius <= 9)
  const ultraThin = buildOriginalRecapVideoEditFilters(1280, 720, {
    aspectRatio: '9:16',
    fitMode: 'pad',
    blurWatermark: true,
    blurX: 0,
    blurY: 95,
    blurWidth: 100,
    blurHeight: 3
  });
  const m2 = ultraThin.filterGraphParts
    .join(';')
    .match(/\[vblur_src\]crop=(\d+):(\d+):(\d+):(\d+),boxblur=(\d+):2:(\d+):2\[vblur_box\]/);
  assert.ok(m2);
  const bw2 = Number(m2![1]);
  const bh2 = Number(m2![2]);
  const chromaR2 = Number(m2![6]);
  assert.ok(chromaR2 >= 1 && chromaR2 <= Math.floor(Math.min(bw2, bh2) / 4));
});

test('Pro Director subtitles prevent overlapping ASS timestamps and 2-line visual wrapping on 9:16 portrait', () => {
  const parseAssTimeToCs = (t: string): number => {
    const [h, m, sAndCs] = t.split(':');
    const [s, cs] = sAndCs.split('.');
    return Number(h) * 360000 + Number(m) * 6000 + Number(s) * 100 + Number(cs);
  };

  // 1) Touching and overlapping consecutive sentences must emit strictly non-overlapping ASS Dialogue intervals
  const overlappingVoiceover = [
    {
      sentenceIndex: 1,
      text: 'အဲ့ဒီကလေးတစ္ဆေလေးရဲ့ မျက်လုံးတွေက အမည်းရောင်ကြီးဖြစ်နေပြီး',
      voiceStartSec: 0.0,
      voiceEndSec: 4.5,
      voiceDurationSec: 4.5,
      visualStartSec: 0,
      visualEndSec: 4.5,
      visualDurationSec: 4.5
    },
    {
      sentenceIndex: 2,
      text: 'ကောင်လေးက ဟိုနားမှာရှိနေတယ်လို့ လက်ညှိုးထိုးပြလိုက်တဲ့အချိန်မှာပဲ',
      voiceStartSec: 4.5, // touches previous endSec exactly
      voiceEndSec: 8.8,
      voiceDurationSec: 4.3,
      visualStartSec: 4.5,
      visualEndSec: 8.8,
      visualDurationSec: 4.3
    },
    {
      sentenceIndex: 3,
      text: 'နောက်ဆုံးမှာတော့ တာအိုဆရာက ငွေပိုတောင်းပြီး ဒီပြဿနာကို ဖြေရှင်းဖို့ တိုက်ခန်းထဲကို လိုက်သွားခဲ့ပါတယ်။',
      voiceStartSec: 8.6, // intentionally overlaps previous by 200ms
      voiceEndSec: 13.4,
      voiceDurationSec: 4.8,
      visualStartSec: 8.6,
      visualEndSec: 13.4,
      visualDurationSec: 4.8
    },
    {
      sentenceIndex: 4,
      text: 'အဲ့ဒီနောက်မှာတော့ မိန်းကလေးက ကြောက်လန့်တကြားနဲ့ အခန်းထဲကနေ အမြန်ဆုံး ပြေးထွက်သွားခဲ့ပါတော့တယ်။',
      voiceStartSec: 13.4,
      voiceEndSec: 17.9,
      voiceDurationSec: 4.5,
      visualStartSec: 13.4,
      visualEndSec: 17.9,
      visualDurationSec: 4.5
    }
  ];

  const maxVisPortrait = computeMaxVisualCharsForFrame(720, 1280, 47, 43, true);
  assert.equal(maxVisPortrait, 40, 'Expected 720x1280 box_black visual char budget of 40');

  const timeline = buildSubtitleTimeline(overlappingVoiceover, {
    maxCharsPerCue: 74,
    maxVisualChars: maxVisPortrait
  });
  // First two cues (visual=40 and visual=39) stay intact; 3rd & 4th split cleanly into 1-line phrases
  assert.ok(timeline.length >= 6, `Expected >= 6 clean single-line cues, got ${timeline.length}`);
  for (let i = 0; i < timeline.length; i++) {
    assert.ok(
      countVisualSubtitleChars(timeline[i].text) <= maxVisPortrait,
      `Cue #${i} exceeds portrait single-line visual limit (${countVisualSubtitleChars(timeline[i].text)} > ${maxVisPortrait}): ${timeline[i].text}`
    );
    if (i > 0) {
      assert.ok(
        timeline[i].startSec >= timeline[i - 1].endSec + 0.025,
        `Timeline cue #${i} overlaps or touches previous cue: prevEnd=${timeline[i - 1].endSec}, start=${timeline[i].startSec}`
      );
    }
  }

  const assText = buildSubtitleAssText(timeline, 720, 1280, 'Burmese', {
    style: 'box_black',
    fontSize: 40
  });
  const dialogues = assText
    .split('\n')
    .filter((line) => line.includes(',Default,,'))
    .map((line) => {
      const parts = line.split(',');
      return {
        startCs: parseAssTimeToCs(parts[1]),
        endCs: parseAssTimeToCs(parts[2]),
        text: parts.slice(9).join(',')
      };
    });

  assert.equal(dialogues.length, timeline.length);
  for (let i = 0; i < dialogues.length; i++) {
    assert.ok(dialogues[i].endCs > dialogues[i].startCs, `Dialogue #${i} has non-positive duration`);
    assert.ok(!dialogues[i].text.includes('\\N'), `Dialogue #${i} must stay single-line`);
    if (i > 0) {
      assert.ok(
        dialogues[i].startCs > dialogues[i - 1].endCs,
        `ASS Dialogue #${i} overlaps previous Dialogue (causes top/bottom stacking): prevEndCs=${dialogues[i - 1].endCs}, startCs=${dialogues[i].startCs}`
      );
    }
  }

  // 2) Short parent sentence split into multiple cues never overshoots into the next sentence
  const tightSplit = splitSubtitleTimelineItems(
    [
      {
        sentenceIndex: 1,
        text: 'ဒီအချိန်မှာတော့ ကောင်လေးက ကြောက်လန့်ပြီး တံခါးနောက်မှာ ပုန်းနေလိုက်ပါတော့တယ်။',
        startSec: 1.0,
        endSec: 1.55
      },
      {
        sentenceIndex: 2,
        text: 'အခန်းထဲက မီးတွေ ရုတ်တရက် မှိတ်သွားပါတယ်။',
        startSec: 1.55,
        endSec: 4.0
      }
    ],
    74,
    { maxVisualChars: 40 }
  );
  assert.ok(tightSplit.length >= 3);
  for (let i = 1; i < tightSplit.length; i++) {
    assert.ok(
      tightSplit[i].startSec >= tightSplit[i - 1].endSec + 0.025,
      `Tight split cue #${i} overlapped previous cue`
    );
  }

  // 3) Visual-wide Burmese sentence (len=68 <= 74, but visual=46 > 40) splits to stay 1-line on 9:16 portrait
  const wideLine = 'အဲ့ဒီအခန်းထဲမှာ ထူးဆန်းတဲ့ အရိပ်မည်းကြီးတစ်ခု ရုတ်တရက် ပေါ်ထွက်လာပါတယ်။';
  assert.ok(wideLine.length <= 74);
  assert.ok(countVisualSubtitleChars(wideLine) > 40);
  const wideAss = buildSubtitleAssText(
    [{ sentenceIndex: 1, text: wideLine, startSec: 0, endSec: 4.4 }],
    720,
    1280,
    'Burmese',
    { style: 'box_black', fontSize: 40 }
  );
  const wideDialogues = wideAss.split('\n').filter((l) => l.includes(',Default,,'));
  assert.equal(wideDialogues.length, 2, 'Expected 46-visual-char cue to split into 2 single-line cues on portrait');

  // 4) Larger user fontSize (e.g. 52) tightens the visual char budget so lines still stay single-line
  const largeFontAss = buildSubtitleAssText(
    [
      {
        sentenceIndex: 1,
        text: 'အဲ့ဒီကလေးတစ္ဆေလေးရဲ့ မျက်လုံးတွေက အမည်းရောင်ကြီးဖြစ်နေပြီး',
        startSec: 0,
        endSec: 4.0
      }
    ],
    720,
    1280,
    'Burmese',
    { style: 'box_black', fontSize: 52 }
  );
  const largeFontDialogues = largeFontAss.split('\n').filter((l) => l.includes(',Default,,'));
  assert.equal(largeFontDialogues.length, 2, 'Expected larger fontSize=52 to tighten visual limit and split 40-visual-char cue');

  // 5) Direct enforceNonOverlappingSubtitleTimeline handles unsorted & colliding intervals
  const cleaned = enforceNonOverlappingSubtitleTimeline([
    { sentenceIndex: 2, text: 'Second', startSec: 2.0, endSec: 4.0 },
    { sentenceIndex: 1, text: 'First', startSec: 0.0, endSec: 2.3 }
  ]);
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0].text, 'First');
  assert.ok(cleaned[0].endSec <= cleaned[1].startSec - 0.03);
});

test('POST /api/original-recap/run respects useWorkers=false sequential mode toggle', async () => {
  const express = (await import('express')).default;
  const app = express();
  app.use(express.json());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker_toggle_test_'));
  const fakeVideoPath = path.join(tmpDir, 'sample.mp4');
  fs.writeFileSync(fakeVideoPath, Buffer.alloc(128, 1));

  app.use(
    '/api/original-recap',
    createOriginalRecapRouter({
      workerAdapters: {
        probeVideo: async () => {
          throw new Error('WORKER_POOL_SHOULD_NOT_BE_CALLED_WHEN_OFF');
        }
      }
    })
  );

  const server = await new Promise<import('http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/original-recap/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoInput: fakeVideoPath,
        useWorkers: false,
        category: 'Movie / Series',
        targetLanguage: 'Burmese',
        scriptStyle: 'Fast Recap',
        narrationTone: 'Dramatic',
        targetLength: 'Short',
        voiceId: 'Kore'
      })
    });
    assert.equal(res.status, 202);
    const json = (await res.json()) as { ok: boolean; jobId: string; useWorkers?: boolean };
    assert.equal(json.ok, true);
    assert.equal(json.useWorkers, false);

    const statusRes = await fetch(
      `http://127.0.0.1:${addr.port}/api/original-recap/status/${json.jobId}`
    );
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { useWorkers?: boolean; logs?: string[] };
    assert.equal(statusJson.useWorkers, false);
    assert.ok(
      !(statusJson.logs || []).some((l) => l.includes('Workers Enabled')),
      'Sequential mode must not log Workers Enabled'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pro Director Flow restricts Admin Panel API Key Pool strictly to aungkyawbk96@gmail.com and isolates non-admin users to own keys', async () => {
  // 1) Pure allowlist check
  assert.equal(PRO_DIRECTOR_ADMIN_POOL_EMAIL, 'aungkyawbk96@gmail.com');
  assert.equal(isProDirectorAdminPoolEmail('aungkyawbk96@gmail.com'), true);
  assert.equal(isProDirectorAdminPoolEmail('  AungKyawBK96@Gmail.com  '), true);
  assert.equal(isProDirectorAdminPoolEmail('someoneelse@gmail.com'), false);
  assert.equal(isProDirectorAdminPoolEmail(''), false);
  assert.equal(isProDirectorAdminPoolEmail(null), false);

  // 2) Defense-in-depth inside executeOriginalRecapWithGeminiKeyPool when allowAdminPool=false
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin_pool_lock_test_'));
  const poolFile = path.join(tmpDir, 'pool.json');
  const seedPool = {
    keys: [
      {
        id: 'admin_key_1',
        provider: 'gemini',
        label: 'Admin Secret Key #1',
        apiKey: 'AIzaSyAdminSecretPoolKey00001',
        maskedKey: 'AIza...0001',
        enabled: true,
        status: 'healthy',
        cooldownUntil: 0,
        usageCount: 0,
        dailyUsageCount: 0,
        dailyDateKey: '2026-11-30',
        failoverCount: 0,
        addedAt: Date.now()
      }
    ],
    geminiCursor: 0,
    groqCursor: 0,
    totalFailovers: 0
  };
  fs.writeFileSync(poolFile, JSON.stringify(seedPool), 'utf8');

  try {
    // 2a) Non-admin without own key must fail immediately and NEVER touch Admin Pool or env key
    let runnerCalled = false;
    await assert.rejects(
      () =>
        executeOriginalRecapWithGeminiKeyPool(
          async () => {
            runnerCalled = true;
            return 'should-not-run';
          },
          {
            poolFilePath: poolFile,
            envGeminiApiKey: 'AIzaSyServerEnvSecretKey00001',
            allowAdminPool: false
          }
        ),
      /Settings/i
    );
    assert.equal(runnerCalled, false);

    // 2b) Non-admin with own key that hits 429 must NEVER fail over into Admin Pool or env key
    const attemptedKeys: string[] = [];
    await assert.rejects(
      () =>
        executeOriginalRecapWithGeminiKeyPool(
          async (_ai, keyRec) => {
            attemptedKeys.push(keyRec.apiKey);
            throw new Error('429 RESOURCE_EXHAUSTED quota exceeded');
          },
          {
            poolFilePath: poolFile,
            envGeminiApiKey: 'AIzaSyServerEnvSecretKey00001',
            userGeminiApiKeys: ['AIzaSyPublicUserOwnKey123456'],
            allowAdminPool: false,
            maxTransientRetriesPerKey: 0
          }
        ),
      /429/
    );
    assert.deepEqual(attemptedKeys, ['AIzaSyPublicUserOwnKey123456']);

    // 2c) Non-admin with working own key uses ONLY own key and does not mutate admin pool file
    const ownKeyRes = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => keyRec.apiKey,
      {
        poolFilePath: poolFile,
        envGeminiApiKey: 'AIzaSyServerEnvSecretKey00001',
        userGeminiApiKeys: ['AIzaSyPublicUserOwnKey123456'],
        allowAdminPool: false
      }
    );
    assert.equal(ownKeyRes.result, 'AIzaSyPublicUserOwnKey123456');
    const poolAfterNonAdmin = JSON.parse(fs.readFileSync(poolFile, 'utf8'));
    assert.equal(poolAfterNonAdmin.keys[0].usageCount, 0);

    // 2d) Admin (allowAdminPool=true) uses and rotates Admin Panel pool keys without needing own key
    const adminPoolRes = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => keyRec.apiKey,
      {
        poolFilePath: poolFile,
        allowAdminPool: true
      }
    );
    assert.equal(adminPoolRes.result, 'AIzaSyAdminSecretPoolKey00001');

    // 3) Router server-side session enforcement across /key-access, /run, /workers/run, /tts-preview
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    const fakeVideoPath = path.join(tmpDir, 'sample.mp4');
    fs.writeFileSync(fakeVideoPath, Buffer.alloc(128, 1));

    app.use(
      '/api/original-recap',
      createOriginalRecapRouter({
        resolveAuthenticatedUser: (req) => {
          const tok = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
          if (tok === 'admin-token') {
            return { userId: 'u_admin', email: 'aungkyawbk96@gmail.com', name: 'Admin Owner' };
          }
          if (tok === 'public-token') {
            return { userId: 'u_pub', email: 'publicuser@gmail.com', name: 'Public User' };
          }
          return null;
        }
      })
    );

    const server = await new Promise<import('http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const { port } = server.address() as { port: number };
      const base = `http://127.0.0.1:${port}/api/original-recap`;

      // 3a) /key-access check
      const adminAccess = (await (
        await fetch(`${base}/key-access`, { headers: { Authorization: 'Bearer admin-token' } })
      ).json()) as { canUseAdminPool: boolean; requiresOwnApiKey: boolean };
      assert.equal(adminAccess.canUseAdminPool, true);
      assert.equal(adminAccess.requiresOwnApiKey, false);

      const pubAccess = (await (
        await fetch(`${base}/key-access`, { headers: { Authorization: 'Bearer public-token' } })
      ).json()) as { canUseAdminPool: boolean; requiresOwnApiKey: boolean };
      assert.equal(pubAccess.canUseAdminPool, false);
      assert.equal(pubAccess.requiresOwnApiKey, true);

      const anonAccess = (await (await fetch(`${base}/key-access`)).json()) as {
        canUseAdminPool: boolean;
      };
      assert.equal(anonAccess.canUseAdminPool, false);

      // 3b) Public user WITHOUT own key -> HTTP 403 on /run, /workers/run, and Gemini /tts-preview
      const pubRunDenied = await fetch(`${base}/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer public-token'
        },
        body: JSON.stringify({
          videoInput: fakeVideoPath,
          email: 'aungkyawbk96@gmail.com', // forged body field must be ignored!
          billingMode: 'credit' // forged credit mode must also not grant pool access
        })
      });
      assert.equal(pubRunDenied.status, 403);
      assert.equal(((await pubRunDenied.json()) as { code?: string }).code, 'OWN_API_KEY_REQUIRED');

      const pubWorkersDenied = await fetch(`${base}/workers/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer public-token'
        },
        body: JSON.stringify({ videoInput: fakeVideoPath })
      });
      assert.equal(pubWorkersDenied.status, 403);

      const pubTtsDenied = await fetch(`${base}/tts-preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer public-token'
        },
        body: JSON.stringify({ voiceId: 'Kore', targetLanguage: 'Burmese' })
      });
      assert.equal(pubTtsDenied.status, 403);

      // 3c) Public user WITH own Gemini API key -> accepted (202) in Own Key mode
      const pubRunAllowed = await fetch(`${base}/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer public-token',
          'x-user-gemini-api-key': 'AIzaSyPublicUserOwnKey123456'
        },
        body: JSON.stringify({ videoInput: fakeVideoPath, useWorkers: false })
      });
      assert.equal(pubRunAllowed.status, 202);

      // 3d) Admin Gmail (aungkyawbk96@gmail.com) WITHOUT own key -> accepted (202) with Admin Pool Auto-Rotate
      const adminRunAllowed = await fetch(`${base}/run`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token'
        },
        body: JSON.stringify({ videoInput: fakeVideoPath, useWorkers: false })
      });
      assert.equal(adminRunAllowed.status, 202);
      const adminRunJson = (await adminRunAllowed.json()) as { jobId: string };
      const adminStatus = (await (await fetch(`${base}/status/${adminRunJson.jobId}`)).json()) as {
        logs?: string[];
      };
      assert.ok(
        (adminStatus.logs || []).some((l) => l.includes('Admin Pool Auto-Rotate')),
        'Admin Gmail run must log Admin Pool Auto-Rotate mode'
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pro Director subtitles default to black rounded pill box and align center 1:1 on top of Blur bar', async () => {
  const { computeAlignedSubtitlePosY } = await import('./promptsAndRules.ts');
  const { measureOriginalRecapCueBoxesWithPango } = await import('./originalRecapService.ts');

  // 1) Exact 1:1 Y alignment with Live Preview (Blur bar at y=61%, h=5% => center 63.5% => 813px on 1280px height)
  assert.equal(computeAlignedSubtitlePosY(63.5, 1280), 813);
  assert.equal(computeAlignedSubtitlePosY(undefined, 1280), Math.round(0.74 * 1280));
  assert.equal(computeAlignedSubtitlePosY(90, 1280), Math.round(0.82 * 1280));

  // 2) Default buildSubtitleAssText uses black #000000 smooth rounded pill (BoxBg Layer 0 + Default Layer 1, never BorderStyle=3)
  const sampleCue = 'အဲ့ဒီကလေးတစ္ဆေလေးရဲ့ မျက်လုံးတွေက အမည်းရောင်ကြီးဖြစ်နေပြီး';
  const assWithPango = buildSubtitleAssText(
    [{ sentenceIndex: 1, text: sampleCue, startSec: 0, endSec: 4.0 }],
    720,
    1280,
    'Burmese',
    {
      positionY: 63.5,
      measureBoxes: measureOriginalRecapCueBoxesWithPango
    }
  );
  assert.ok(assWithPango.includes('Style: BoxBg,Arial,20,&H28000000,'), 'Expected default black box color #000000');
  assert.ok(!assWithPango.includes(',3,10,0,2,'), 'Must not emit legacy sharp square BorderStyle=3 box');
  assert.ok(
    assWithPango.includes('Dialogue: 0,0:00:00.00,0:00:04.00,BoxBg,,0,0,0,,{\\an5\\pos(360,813)\\p1}'),
    'Expected rounded Bezier pill path on Layer 0 centered exactly at (360,813)'
  );
  assert.ok(
    assWithPango.includes('Dialogue: 1,0:00:00.00,0:00:04.00,Default,,0,0,0,,{\\an5\\pos(360,813)\\q0}'),
    'Expected subtitle text on Layer 1 centered identically at (360,813)'
  );

  // 3) Outline mode explicitly suppresses BoxBg dialogues
  const outlineAss = buildSubtitleAssText(
    [{ sentenceIndex: 1, text: sampleCue, startSec: 0, endSec: 4.0 }],
    720,
    1280,
    'Burmese',
    { style: 'outline_black', positionY: 63.5 }
  );
  assert.ok(!outlineAss.includes(',BoxBg,,'), 'Outline mode must not emit BoxBg pill dialogues');
  assert.ok(outlineAss.includes('{\\an5\\pos(360,813)\\q0}'), 'Outline mode must still center on (360,813)');

  // 4) Real PangoCairo measurement returns tight positive pixel dimensions fitting within portrait width
  const measured = measureOriginalRecapCueBoxesWithPango([sampleCue], 33, 634, 'Padauk Bold');
  assert.equal(measured.length, 1);
  assert.ok(measured[0].w > 120 && measured[0].w <= 650, `Expected compact Pango width, got ${measured[0].w}`);
  assert.ok(measured[0].h >= 36 && measured[0].h <= 110, `Expected single-line Pango height, got ${measured[0].h}`);
});

test('Target Length enforcement keeps Short/Medium/Long accurately bounded across upload, script, and voiceover assembly', async () => {
  const {
    resolveUploadedVideoTargetPlan,
    enforceTargetSentenceBudget,
    computeTargetDurationPaceFactor,
    estimateSpeechDurationSec
  } = await import('./promptsAndRules.ts');
  const { generateOriginalRecap } = await import('./originalRecapService.ts');

  // 1) Uploading a 10-minute (600s) movie while Medium (150s) is selected MUST keep Medium (150s), NOT hijack to 600s Long
  const keepMedium = resolveUploadedVideoTargetPlan({
    sourceDurationSec: 600,
    currentTargetLength: 'Medium',
    currentTargetDurationSec: 150
  });
  assert.equal(keepMedium.targetLength, 'Medium');
  assert.equal(keepMedium.targetDurationSec, 150);

  // Uploading a 5-minute movie while Short (60s) is selected keeps Short (60s)
  const keepShort = resolveUploadedVideoTargetPlan({
    sourceDurationSec: 300,
    currentTargetLength: 'Short',
    currentTargetDurationSec: 60
  });
  assert.equal(keepShort.targetLength, 'Short');
  assert.equal(keepShort.targetDurationSec, 60);

  // Uploading a 45s clip while Medium (150s) is selected clamps cleanly to 45s
  const clampShortClip = resolveUploadedVideoTargetPlan({
    sourceDurationSec: 45,
    currentTargetLength: 'Medium',
    currentTargetDurationSec: 150
  });
  assert.equal(clampShortClip.targetDurationSec, 45);
  assert.equal(clampShortClip.targetLength, 'Short');

  // 2) Sentence bounds calibrate Short(60s), Medium(150s), Long(300s) to realistic ~4.5s/sentence pace
  const bShort = resolveSentenceBounds({ targetLength: 'Short', sourceDurationSec: 600 });
  const bMed = resolveSentenceBounds({ targetLength: 'Medium', sourceDurationSec: 600 });
  const bLong = resolveSentenceBounds({ targetLength: 'Long', sourceDurationSec: 600 });
  assert.equal(bShort.targetDurationSec, 60);
  assert.equal(bMed.targetDurationSec, 150);
  assert.equal(bLong.targetDurationSec, 300);
  assert.ok(bShort.maxSentences <= 16, `Short maxSentences too high: ${bShort.maxSentences}`);
  assert.ok(bMed.maxSentences <= 38, `Medium maxSentences too high: ${bMed.maxSentences}`);
  assert.ok(bLong.maxSentences <= 76, `Long maxSentences too high: ${bLong.maxSentences}`);

  // 3) enforceTargetSentenceBudget trims bloated 58-sentence draft (~280s) for Medium (150s) while preserving opening & ending
  const bloatedDraft = Array.from({ length: 58 }, (_, i) => ({
    index: i + 1,
    text: `အခန်း ${i + 1} မှာတော့ ဇာတ်ကောင်က လျှို့ဝှက်ချက်ကြီးတစ်ခုကို စတင်ရှာဖွေတွေ့ရှိလိုက်ပြီး ချက်ချင်းလှုပ်ရှားလိုက်ပါတယ်။`,
    refSec: Number((i * 10 + 2).toFixed(2)),
    visualHint: `Scene beat ${i + 1}`
  }));
  const trimmedMed = enforceTargetSentenceBudget(bloatedDraft, bMed, 'Burmese');
  assert.equal(trimmedMed.trimmed, true);
  assert.ok(trimmedMed.sentences.length <= bMed.maxSentences, `Expected <= ${bMed.maxSentences} sentences, got ${trimmedMed.sentences.length}`);
  assert.ok(trimmedMed.estimatedSecAfter <= bMed.targetDurationSec * 1.12, `Expected <= ${bMed.targetDurationSec * 1.12}s, got ${trimmedMed.estimatedSecAfter}s`);
  assert.equal(trimmedMed.sentences[0].text, bloatedDraft[0].text, 'Must preserve opening sentence');
  assert.equal(
    trimmedMed.sentences[trimmedMed.sentences.length - 1].text,
    bloatedDraft[bloatedDraft.length - 1].text,
    'Must preserve ending sentence'
  );
  // Strictly chronological & sequentially re-indexed 1..N
  for (let i = 0; i < trimmedMed.sentences.length; i++) {
    assert.equal(trimmedMed.sentences[i].index, i + 1);
    if (i > 0) {
      assert.ok(trimmedMed.sentences[i].refSec > trimmedMed.sentences[i - 1].refSec);
    }
  }

  // 4) computeTargetDurationPaceFactor leaves <=8% excess untouched (1.0x) and gently paces larger overruns (<=1.22x)
  assert.equal(computeTargetDurationPaceFactor(158, 150), 1.0);
  assert.equal(computeTargetDurationPaceFactor(174, 150), 1.16);
  assert.equal(computeTargetDurationPaceFactor(220, 150), 1.22);

  // 5) End-to-end generateOriginalRecap enforces Short (60s) Target Length even when AI returns 30 verbose sentences
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'target-len-e2e-'));
  try {
    const fakeVideo = path.join(tmpDir, 'movie_5min.mp4');
    fs.writeFileSync(fakeVideo, 'fake');
    let stage4Calls = 0;

    const res = await generateOriginalRecap(
      {
        videoInput: fakeVideo,
        category: 'Movie / Series',
        narrationTone: 'Dramatic',
        scriptStyle: 'Fast Recap',
        targetLength: 'Short',
        targetDurationSec: 60,
        targetLanguage: 'Burmese',
        voiceId: 'my-MM-ThihaNeural'
      },
      {
        jobId: 'target_len_test_1',
        adapters: {
          resolveVideoPath: async () => fakeVideo,
          resolveOptionalAudioPath: async () => null,
          probeVideo: async () => ({ width: 1280, height: 720, durationSec: 300, fps: 25, hasAudio: true }),
          extractVideoWindow: async (_src, _w, dest) => {
            fs.writeFileSync(dest, 'win');
            return dest;
          },
          detectShotCuts: async () => [0, 15, 30, 45, 60, 75, 90],
          generateJsonWithVideo: async (prompt) => {
            if (prompt.includes('Scene Observer')) {
              return JSON.stringify({
                summary: 'Window events.',
                beats: [
                  { relStartSec: 2, relEndSec: 20, visualAction: 'Opening scene', dialogueOrSound: 'ambient', importance: 'high' },
                  { relStartSec: 25, relEndSec: 55, visualAction: 'Middle conflict', dialogueOrSound: 'tense', importance: 'high' },
                  { relStartSec: 60, relEndSec: 85, visualAction: 'Climax reveal', dialogueOrSound: 'dramatic', importance: 'high' }
                ]
              });
            }
            return JSON.stringify({ matches: [] });
          },
          generateJsonText: async (prompt) => {
            if (prompt.includes('Master Story Architect')) {
              return JSON.stringify({
                suggestedTitle: 'စမ်းသပ်ဇာတ်ကား',
                masterSummary: 'Full movie arc from start to finish.'
              });
            }
            if (prompt.includes('Lead Recap Scriptwriter')) {
              stage4Calls++;
              // Intentionally return bloated 30-sentence script (~145s) on first try AND still slightly long on condense
              const count = stage4Calls === 1 ? 30 : 22;
              return JSON.stringify({
                sentences: Array.from({ length: count }, (_, i) => ({
                  index: i + 1,
                  text: `ဇာတ်ဝင်ခန်း ${i + 1} မှာတော့ အဓိကဇာတ်ကောင်က အန္တရာယ်ကြားထဲကနေ ဉာဏ်ပညာနဲ့ ဖြတ်ကျော်သွားခဲ့ပါတယ်။`,
                  refSec: Number((5 + i * (285 / count)).toFixed(2)),
                  visualHint: `Action beat ${i + 1}`
                }))
              });
            }
            if (prompt.includes('Original Recap Script Editor')) {
              // Intentionally try to bloat sentence to verify anti-bloat guard keeps concise text
              return JSON.stringify({
                text: 'ဒီအခန်းထဲမှာတော့ ဇာတ်ကောင်က အရမ်းကို ကြောက်မက်ဖွယ်ကောင်းတဲ့ အဖြစ်အပျက်ကြီးတွေနဲ့ ရင်ဆိုင်ကြုံတွေ့နေရပြီးတော့ နောက်ဆုံးမှာ အသက်လုပြေးရမယ့် အခြေအနေထိ ရောက်ရှိသွားခဲ့ရပါတော့တယ်ဗျာ။'
              });
            }
            return JSON.stringify({ matches: [] });
          },
          synthesizeSentenceVoiceover: async ({ text, destWavPath }) => {
            fs.writeFileSync(destWavPath, 'wav');
            return {
              wavPath: destWavPath,
              durationSec: estimateSpeechDurationSec(text, 'Burmese')
            };
          },
          applyTempoToAudio: async (_inWav, outWav, filter) => {
            fs.writeFileSync(outWav, 'wav');
            const m = filter.match(/atempo=([0-9.]+)/);
            const ratio = m ? Number(m[1]) : 1.0;
            return { wavPath: outWav, durationSec: Number((4.8 / ratio).toFixed(3)) };
          },
          assembleVoiceoverMaster: async (clips, outWav) => {
            fs.writeFileSync(outWav, 'master');
            return { wavPath: outWav, durationSec: clips.length * 4.5 };
          },
          renderFinalVideo: async ({ outputVideoPath }) => {
            fs.writeFileSync(outputVideoPath, 'mp4');
            return outputVideoPath;
          }
        }
      }
    );

    assert.equal(res.success, true, `Expected pipeline success, got error: ${res.error}`);
    assert.ok(res.outputVideo, 'Expected outputVideo path');
    assert.ok(stage4Calls >= 2, 'Expected AI condense revision pass when draft exceeded Target Length');
    assert.ok(
      res.sentences.length <= bShort.maxSentences,
      `Expected final sentence count <= ${bShort.maxSentences} for Short (60s), got ${res.sentences.length}`
    );
    const totalTimelineSec = res.voiceoverTimeline.reduce((sum, item) => sum + item.voiceDurationSec, 0);
    assert.ok(
      totalTimelineSec <= 70,
      `Expected Short (60s) final voiceover timeline <= 70s, got ${totalTimelineSec.toFixed(1)}s`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Target Length Original (မူရင်းအတိုင်း) matches exact uploaded video duration for short and long videos', () => {
  const shortPlan = resolveUploadedVideoTargetPlan({
    sourceDurationSec: 42,
    currentTargetLength: 'Original',
    currentTargetDurationSec: 150
  });
  assert.equal(shortPlan.targetLength, 'Original');
  assert.equal(shortPlan.targetDurationSec, 42);
  assert.ok(shortPlan.badgeLabel.includes('Original:'), `Expected Original badge, got ${shortPlan.badgeLabel}`);

  const longPlan = resolveUploadedVideoTargetPlan({
    sourceDurationSec: 620,
    currentTargetLength: 'Original',
    currentTargetDurationSec: 150
  });
  assert.equal(longPlan.targetLength, 'Original');
  assert.equal(longPlan.targetDurationSec, 620);

  const bounds = resolveSentenceBounds({
    targetLength: 'Original',
    sourceDurationSec: 420
  });
  assert.equal(bounds.targetDurationSec, 420);
  assert.ok(bounds.minSentences >= 70, `Expected proportional minSentences for 420s Original, got ${bounds.minSentences}`);
  assert.ok(bounds.maxSentences >= bounds.minSentences, 'Expected maxSentences >= minSentences');
});

test('buildOriginalRecapResizeExportPlan computes accurate output dimensions, FFmpeg filters, and deterministic cache tags', () => {
  const pad16x9 = buildOriginalRecapResizeExportPlan({
    srcW: 720,
    srcH: 1280,
    aspectRatio: '16:9',
    fitMode: 'pad',
    outputHD: false
  });
  assert.equal(pad16x9.outW, 1280);
  assert.equal(pad16x9.outH, 720);
  assert.equal(pad16x9.tag, '16x9_pad_720p');
  assert.ok(pad16x9.filterComplex.includes('boxblur='), 'Expected blur-pad filter for pad mode');
  assert.ok(pad16x9.filterComplex.includes('1280:720'), 'Expected 1280x720 dimensions in filter');

  const crop16x9Hd = buildOriginalRecapResizeExportPlan({
    srcW: 720,
    srcH: 1280,
    aspectRatio: '16:9',
    fitMode: 'crop',
    outputHD: true
  });
  assert.equal(crop16x9Hd.outW, 1920);
  assert.equal(crop16x9Hd.outH, 1080);
  assert.equal(crop16x9Hd.tag, '16x9_crop_1080p');
  assert.ok(crop16x9Hd.filterComplex.includes('crop=1920:1080'), 'Expected crop filter for crop mode');

  const square = buildOriginalRecapResizeExportPlan({
    srcW: 720,
    srcH: 1280,
    aspectRatio: '1:1',
    fitMode: 'pad',
    outputHD: false
  });
  assert.equal(square.outW, 720);
  assert.equal(square.outH, 720);
  assert.equal(square.tag, '1x1_pad_720p');

  const origHd = buildOriginalRecapResizeExportPlan({
    srcW: 720,
    srcH: 1280,
    aspectRatio: 'original',
    fitMode: 'pad',
    outputHD: true
  });
  assert.equal(origHd.outW, 1080);
  assert.equal(origHd.outH, 1920);
  assert.equal(origHd.tag, 'original_pad_1080p');
});

test('POST /api/original-recap/export-size enforces allowlists/path-safety and re-frames real MP4 via FFmpeg with caching', async () => {
  const express = (await import('express')).default;
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  const app = express();
  app.use(express.json());
  app.use('/api/original-recap', createOriginalRecapRouter());

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
  const rand = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const masterFilename = `orig_test_resize_${rand}.mp4`;
  const masterPath = path.join(ORIGINAL_RECAP_WORK_DIR, masterFilename);
  const createdFiles = [masterPath];

  try {
    // 1. Reject invalid aspectRatio
    const badRatioRes = await fetch(`${baseUrl}/api/original-recap/export-size`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: masterFilename, aspectRatio: '99:1', fitMode: 'pad', outputHD: false })
    });
    assert.equal(badRatioRes.status, 400);

    // 2. Reject path traversal & non-orig filenames
    for (const badName of ['../etc/passwd', 'foo/bar.mp4', 'not_orig_video.mp4', 'orig_bad;rm.mp4']) {
      const badRes = await fetch(`${baseUrl}/api/original-recap/export-size`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: badName, aspectRatio: '16:9', fitMode: 'pad', outputHD: false })
      });
      assert.equal(badRes.status, 400, `Expected 400 for unsafe filename: ${badName}`);
    }

    // 3. Return 404 for nonexistent orig_ file
    const missingRes = await fetch(`${baseUrl}/api/original-recap/export-size`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: `orig_missing_${rand}.mp4`, aspectRatio: '16:9', fitMode: 'pad', outputHD: false })
    });
    assert.equal(missingRes.status, 404);

    // 4. Generate a real 0.4s 720x1280 test MP4 with audio
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=navy:s=720x1280:d=0.4:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      masterPath
    ]);

    // 5. Convert 9:16 master -> 16:9 Blur Pad 720p
    const convRes = await fetch(`${baseUrl}/api/original-recap/export-size`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: masterFilename, aspectRatio: '16:9', fitMode: 'pad', outputHD: false })
    });
    assert.equal(convRes.status, 200);
    const convJson = (await convRes.json()) as {
      ok: boolean;
      outputVideoUrl: string;
      outW: number;
      outH: number;
      cached: boolean;
    };
    assert.equal(convJson.ok, true);
    assert.equal(convJson.outW, 1280);
    assert.equal(convJson.outH, 720);
    assert.equal(convJson.cached, false);
    const convertedName = path.basename(convJson.outputVideoUrl);
    assert.equal(convertedName, `orig_test_resize_${rand}_size_16x9_pad_720p.mp4`);
    const convertedPath = path.join(ORIGINAL_RECAP_WORK_DIR, convertedName);
    createdFiles.push(convertedPath);
    assert.ok(fs.existsSync(convertedPath), 'Expected converted MP4 on disk');

    // Verify real ffprobe dimensions + audio preservation
    const { stdout: probeOut } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,width,height',
      '-of', 'json',
      convertedPath
    ]);
    const probeJson = JSON.parse(probeOut) as { streams: Array<{ codec_type: string; width?: number; height?: number }> };
    const vStream = probeJson.streams.find((s) => s.codec_type === 'video');
    const aStream = probeJson.streams.find((s) => s.codec_type === 'audio');
    assert.equal(vStream?.width, 1280);
    assert.equal(vStream?.height, 720);
    assert.ok(aStream, 'Expected audio stream to be preserved via -c:a copy');

    // 6. Second identical request hits disk cache immediately
    const cachedRes = await fetch(`${baseUrl}/api/original-recap/export-size`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: masterFilename, aspectRatio: '16:9', fitMode: 'pad', outputHD: false })
    });
    assert.equal(cachedRes.status, 200);
    const cachedJson = (await cachedRes.json()) as { cached: boolean; outputVideoUrl: string };
    assert.equal(cachedJson.cached, true);
    assert.equal(cachedJson.outputVideoUrl, convJson.outputVideoUrl);

    // 7. Re-exporting from an already-resized filename strips _size_ suffix cleanly (no double-encoding chain)
    const squareRes = await fetch(`${baseUrl}/api/original-recap/export-size`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: convertedName, aspectRatio: '1:1', fitMode: 'crop', outputHD: false })
    });
    assert.equal(squareRes.status, 200);
    const squareJson = (await squareRes.json()) as { outputVideoUrl: string; outW: number; outH: number };
    assert.equal(squareJson.outW, 720);
    assert.equal(squareJson.outH, 720);
    const squareName = path.basename(squareJson.outputVideoUrl);
    assert.equal(squareName, `orig_test_resize_${rand}_size_1x1_crop_720p.mp4`);
    createdFiles.push(path.join(ORIGINAL_RECAP_WORK_DIR, squareName));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const f of createdFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
  }
});

test('Series Continuity (Part 1 -> Part 2 -> Part 3) preserves exact Burmese speaking phrasing, character names, and blocks brand-new-movie intros across Stage 2, 4, and 5', async () => {
  // 1. Standalone Part 1 with no continuity context emits ZERO series continuity text
  assert.equal(sanitizeSeriesContinuityContext({ partNumber: 1 }), undefined);
  assert.equal(buildSeriesContinuityPromptBlock(undefined, 'Burmese', 'scriptwriter'), '');

  // 2. Capture Part 1 -> Part 2 handoff from a completed Part 1 recap
  const part1Result = {
    title: 'မုန်တိုင်းကြားက သူရဲကောင်း - Part 1',
    masterSummary: 'လီမင်က ဦးလေးချန်ရဲ့ စက်ရုံမှာ အလုပ်လုပ်ရင်း လျှို့ဝှက်စာချုပ်ကို တွေ့သွားခဲ့တယ်။',
    sentences: [
      { index: 1, text: 'ဒီဇာတ်ကားမှာတော့ လီမင်ဆိုတဲ့ ကောင်လေးက စက်ရုံမှာ ကြိုးစားအလုပ်လုပ်နေတာဗျ။', refSec: 5, visualHint: 'Factory intro' },
      { index: 2, text: 'ဦးလေးချန်က သူ့ကို အမြဲတမ်း မျက်စိဒေါက်ထောက် ကြည့်နေခဲ့ပါတယ်။', refSec: 25, visualHint: 'Uncle Chen watching' },
      { index: 3, text: 'ညဘက်ရောက်တော့ လီမင်က ရုံးခန်းထဲမှာ လျှို့ဝှက်စာအိတ်တစ်အိတ်ကို တွေ့သွားခဲ့တာနော်။', refSec: 50, visualHint: 'Secret envelope' },
      { index: 4, text: 'အဲ့ဒီအချိန်မှာပဲ တံခါးဝကနေ ခြေသံတွေကြားလိုက်ရပြီး လီမင်တစ်ယောက် ထိတ်လန့်သွားခဲ့ပါတော့တယ်။', refSec: 80, visualHint: 'Footsteps at door' }
    ]
  };

  const part2Ctx = buildSeriesContinuityFromCompletedResult({
    result: part1Result,
    completedPartNumber: 1,
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    voiceId: 'thiha',
    characterGlossary: 'လီမင် = အဓိကမင်းသား, ဦးလေးချန် = စက်ရုံသူဌေး'
  });

  assert.equal(part2Ctx.partNumber, 2);
  assert.equal(part2Ctx.seriesTitle, 'မုန်တိုင်းကြားက သူရဲကောင်း');
  assert.equal(part2Ctx.lockedVoiceId, 'thiha');
  assert.equal(part2Ctx.lockedScriptStyle, 'Storytelling');
  assert.equal(part2Ctx.lockedNarrationTone, 'Dramatic');
  assert.ok(part2Ctx.previousPartTailLines?.some((l) => l.includes('ထိတ်လန့်သွားခဲ့ပါတော့တယ်။')));
  assert.ok(part2Ctx.previousPartStyleSamples?.some((l) => l.includes('လီမင်ဆိုတဲ့ ကောင်လေး')));

  // 3. Verify Stage 2, Stage 4, and Stage 5 prompts all embed strict Burmese continuity & character lock
  const s2Prompt = buildStage2MasterArchitectPrompt({
    category: 'Movie / Series',
    sourceDurationSec: 120,
    targetLanguage: 'Burmese',
    observedBeatLogs: '[0.0s - 10.0s] (high) Visual: Door opens | Audio: none',
    seriesContinuity: part2Ctx
  });
  assert.ok(s2Prompt.includes('SERIES CONTINUATION MODE — PART 2 (CONTINUING FROM PART 1)'));
  assert.ok(s2Prompt.includes('လီမင် = အဓိကမင်းသား'));

  const s4Prompt = buildStage4LeadScriptwriterPrompt({
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    targetLength: 'Short',
    minSentences: 8,
    maxSentences: 14,
    targetDurationSec: 60,
    targetLanguage: 'Burmese',
    sourceDurationSec: 120,
    masterSummary: 'Part 2 continues right after footsteps at the door.',
    chronologicalVisualBeats: '[0.0s - 10.0s] (high) Visual: Uncle Chen enters | Audio: none',
    seriesContinuity: part2Ctx
  });
  assert.ok(s4Prompt.includes('SERIES CONTINUATION MODE — PART 2 (CONTINUING FROM PART 1)'));
  assert.ok(s4Prompt.includes('ဗီဒီယိုအသစ်တစ်ပုဒ်လို လုံးဝမစရ'));
  assert.ok(s4Prompt.includes('မြန်မာစကားပြောဟန် တစ်ထပ်တည်းတူရမည်'));
  assert.ok(s4Prompt.includes('ထိတ်လန့်သွားခဲ့ပါတော့တယ်။'));

  const s5Prompt = buildStage5SentenceEditorPrompt({
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    targetLanguage: 'Burmese',
    masterSummary: 'Part 2 summary',
    visualHint: 'Uncle Chen enters office',
    currentSentence: 'တံခါးပွင့်လာချိန်မှာတော့ ဦးလေးချန်က ဝင်လာခဲ့ပါတယ်။',
    seriesContinuity: part2Ctx
  });
  assert.ok(s5Prompt.includes('SERIES CONTINUITY LOCK (PART 2 · CONTINUING PART 1)'));
  assert.ok(s5Prompt.includes('လီမင် = အဓိကမင်းသား'));

  // 4. Verify Part 2 -> Part 3 keeps Part 1 original style samples locked while rolling summary + Part 2 ending
  const part3Ctx = buildSeriesContinuityFromCompletedResult({
    result: {
      title: 'မုန်တိုင်းကြားက သူရဲကောင်း - Part 2',
      masterSummary: 'ဦးလေးချန်နဲ့ လီမင် ထိပ်တိုက်တွေ့ပြီး လီမင် ထွက်ပြေးလွတ်မြောက်သွားခဲ့တယ်။',
      sentences: [
        { index: 1, text: 'ရှေ့အပိုင်းအဆက် ဦးလေးချန် ဝင်လာတော့ လီမင် ပြတင်းပေါက်ကနေ ခုန်ချပြေးသွားခဲ့ပါတယ်။', refSec: 8, visualHint: 'Window escape' }
      ]
    },
    completedPartNumber: 2,
    previousContext: part2Ctx,
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    voiceId: 'thiha'
  });
  assert.equal(part3Ctx.partNumber, 3);
  assert.equal(part3Ctx.seriesTitle, 'မုန်တိုင်းကြားက သူရဲကောင်း');
  assert.ok(part3Ctx.previousPartSummary?.includes('Part 1:'));
  assert.ok(part3Ctx.previousPartSummary?.includes('Part 2:'));
  assert.ok(part3Ctx.previousPartStyleSamples?.some((l) => l.includes('လီမင်ဆိုတဲ့ ကောင်လေး')));
  assert.ok(part3Ctx.previousPartTailLines?.some((l) => l.includes('ခုန်ချပြေးသွားခဲ့ပါတယ်။')));

  // 5. Verify sequential generateOriginalRecap forwards seriesContinuity into Stage 2, 4, and 5 prompts
  const { generateOriginalRecap } = await import('./originalRecapService');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig-series-test-'));
  const fakeSrc = path.join(tmpDir, 'part2.mp4');
  fs.writeFileSync(fakeSrc, 'fake-mp4');
  const seenPrompts: string[] = [];

  try {
    const seqRes = await generateOriginalRecap(
      {
        videoInput: fakeSrc,
        category: 'Movie / Series',
        targetLanguage: 'Burmese',
        scriptStyle: 'Storytelling',
        narrationTone: 'Dramatic',
        targetLength: 'Short',
        targetDurationSec: 20,
        voiceId: 'thiha',
        seriesContinuity: part2Ctx
      },
      {
        adapters: {
          resolveVideoPath: async () => fakeSrc,
          resolveOptionalAudioPath: async () => null,
          probeVideo: async () => ({
            durationSec: 40,
            width: 720,
            height: 1280,
            fps: 24,
            hasAudio: true
          }),
          extractVideoWindow: async (_src, _w, dest) => {
            fs.writeFileSync(dest, 'clip');
            return dest;
          },
          detectShotCuts: async () => [0, 10, 20, 30],
          generateJsonWithVideo: async (prompt) => {
            if (prompt.includes('Scene Observer')) {
              return JSON.stringify({
                summary: 'Part 2 clip',
                beats: [
                  { relStartSec: 0, relEndSec: 15, visualAction: 'Uncle Chen opens office door', dialogueOrSound: 'none', importance: 'high' },
                  { relStartSec: 15, relEndSec: 38, visualAction: 'Li Ming escapes through window', dialogueOrSound: 'none', importance: 'high' }
                ]
              });
            }
            return JSON.stringify({ matches: [] });
          },
          generateJsonText: async (prompt) => {
            seenPrompts.push(prompt);
            if (prompt.includes('Master Story Architect')) {
              return JSON.stringify({
                suggestedTitle: 'မုန်တိုင်းကြားက သူရဲကောင်း - Part 2',
                masterSummary: 'Part 2 escape arc.'
              });
            }
            if (prompt.includes('Lead Recap Scriptwriter')) {
              return JSON.stringify({
                sentences: [
                  { index: 1, text: 'ရှေ့အပိုင်းအဆက် တံခါးပွင့်လာချိန်မှာ ဦးလေးချန် ဝင်လာခဲ့ပါတယ်။', refSec: 5, visualHint: 'Door opens' },
                  { index: 2, text: 'လီမင်လည်း စာအိတ်ကိုယူပြီး ပြတင်းပေါက်ကနေ ခုန်ချပြေးသွားခဲ့တာဗျ။', refSec: 22, visualHint: 'Window escape' }
                ]
              });
            }
            if (prompt.includes('Original Recap Script Editor')) {
              return JSON.stringify({
                text: 'လီမင်က စာအိတ်ကိုကိုင်ပြီး ပြတင်းပေါက်ကနေ အမြန်ခုန်ချပြေးသွားခဲ့တာဗျ။'
              });
            }
            return JSON.stringify({ matches: [] });
          },
          synthesizeSentenceVoiceover: async ({ destWavPath }) => {
            fs.writeFileSync(destWavPath, 'wav');
            return { wavPath: destWavPath, durationSec: 4.5 };
          },
          applyTempoToAudio: async (_inWav, outWav) => {
            fs.writeFileSync(outWav, 'wav');
            return { wavPath: outWav, durationSec: 4.5 };
          },
          assembleVoiceoverMaster: async (_clips, outWav) => {
            fs.writeFileSync(outWav, 'master');
            return { wavPath: outWav, durationSec: 9.0 };
          },
          renderFinalVideo: async ({ outputVideoPath }) => {
            fs.writeFileSync(outputVideoPath, 'mp4');
            return outputVideoPath;
          }
        }
      }
    );

    assert.equal(seqRes.success, true, `Expected sequential Part 2 success, got ${seqRes.error}`);
    const architectPrompt = seenPrompts.find((p) => p.includes('Master Story Architect')) || '';
    const writerPrompt = seenPrompts.find((p) => p.includes('Lead Recap Scriptwriter')) || '';
    const editorPrompt = seenPrompts.find((p) => p.includes('Original Recap Script Editor')) || '';
    assert.ok(architectPrompt.includes('SERIES CONTINUATION MODE — PART 2'), 'Stage 2 missing series continuity');
    assert.ok(writerPrompt.includes('SERIES CONTINUATION MODE — PART 2'), 'Stage 4 missing series continuity');
    assert.ok(editorPrompt.includes('SERIES CONTINUITY LOCK (PART 2'), 'Stage 5 missing series continuity');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Original (မူရင်းအတိုင်း) full-duration helpers lock 45s source -> exact 45s timeline even when TTS totals 35s or 52s', () => {
  assert.equal(isOriginalTargetLength('Original'), true);
  assert.equal(isOriginalTargetLength('original'), true);
  assert.equal(isOriginalTargetLength('Short'), false);
  assert.equal(isOriginalTargetLength('Medium'), false);
  assert.equal(isOriginalTargetLength('Long'), false);

  // Stale client targetDurationSec (e.g. 30 or 150) MUST be ignored when targetLength === 'Original'
  const origBounds = resolveSentenceBounds({
    targetLength: 'Original',
    targetDurationSec: 30,
    sourceDurationSec: 45
  });
  assert.equal(origBounds.targetDurationSec, 45);
  assert.ok(origBounds.minSentences >= 9, `Expected >= 9 minSentences for 45s Original, got ${origBounds.minSentences}`);

  const stage4OrigPrompt = buildStage4LeadScriptwriterPrompt({
    category: 'Movie / Series',
    narrationTone: 'Natural',
    scriptStyle: 'Storytelling',
    targetLength: 'Original',
    minSentences: origBounds.minSentences,
    maxSentences: origBounds.maxSentences,
    targetDurationSec: origBounds.targetDurationSec,
    targetLanguage: 'Burmese',
    sourceDurationSec: 45,
    masterSummary: 'Full 45s story',
    chronologicalVisualBeats: '0s-45s visual beats'
  });
  assert.ok(stage4OrigPrompt.includes('ORIGINAL FULL-DURATION MODE'));

  // Case A: 45.0s video with 10 sentences totaling only 35.0s raw TTS (the exact 0:45 -> 0:35 user bug!)
  const tenSentences = Array.from({ length: 10 }, (_, idx) => ({
    index: idx + 1,
    text: `စာကြောင်းအမှတ် ${idx + 1} ဖြစ်ပါတယ်။`,
    refSec: Number(((idx + 0.5) * 4.5).toFixed(2)),
    visualHint: `Scene ${idx + 1}`
  }));
  const shortVoiceDurs = Array(10).fill(3.5); // 35.0s total speech on a 45.0s video

  const planShort = buildOriginalFullDurationPlan({
    sentences: tenSentences,
    rawVoiceDurationsSec: shortVoiceDurs,
    sourceDurationSec: 45.0
  });
  assert.equal(planShort.totalRawVoiceSec, 35.0);
  assert.equal(planShort.uniformTempoRatio, 1.0, 'Must NOT slow-down/stretch voice speed');
  assert.equal(planShort.totalSlotDurationSec, 45.0, 'Total timeline MUST equal exact 45.0s');
  assert.equal(planShort.slots.length, 10);
  assert.equal(planShort.slots[0].visualStartSec, 0);
  assert.equal(planShort.slots[9].visualEndSec, 45.0);
  for (let i = 0; i < planShort.slots.length; i++) {
    const slot = planShort.slots[i];
    assert.equal(slot.tempoRatio, 1.0);
    assert.ok(slot.voiceStartSec >= slot.visualStartSec, 'Spoken start inside slot');
    assert.ok(slot.voiceEndSec <= slot.visualEndSec, 'Spoken end inside slot');
    assert.ok(Math.abs(slot.spokenDurationSec - 3.5) <= 0.01, 'Voice stays at natural 3.5s');
    const filterStr = buildOriginalClipTimingFilter(slot);
    assert.ok(filterStr && filterStr.includes('apad=whole_dur='), `Expected apad filter, got ${filterStr}`);
    if (i > 0) {
      assert.equal(slot.visualStartSec, planShort.slots[i - 1].visualEndSec, 'Contiguous visual slots');
      assert.ok(slot.voiceStartSec >= planShort.slots[i - 1].voiceEndSec, 'Zero subtitle overlap');
    }
  }

  // Case B: 45.0s video with 52.0s raw TTS -> gently paces into exact 45.0s
  const longVoiceDurs = Array(10).fill(5.2);
  const planLong = buildOriginalFullDurationPlan({
    sentences: tenSentences,
    rawVoiceDurationsSec: longVoiceDurs,
    sourceDurationSec: 45.0
  });
  assert.equal(planLong.totalSlotDurationSec, 45.0);
  assert.ok(planLong.uniformTempoRatio > 1.1 && planLong.uniformTempoRatio <= 1.2);
  assert.equal(planLong.slots[0].visualStartSec, 0);
  assert.equal(planLong.slots[9].visualEndSec, 45.0);
  const longFilter = buildOriginalClipTimingFilter(planLong.slots[0]);
  assert.ok(longFilter && longFilter.includes('atempo='), `Expected atempo filter, got ${longFilter}`);

  // Contiguous matches cover [0, 45.0] with zero dropped sentences
  const contiguous = buildOriginalContiguousSceneMatches(tenSentences, 45.0);
  assert.equal(contiguous.length, 10);
  assert.equal(contiguous[0].absStartSec, 0);
  assert.equal(contiguous[9].absEndSec, 45.0);
  assert.ok(contiguous.every((m) => m.needsFallback === false));
});

test('Original (မူရင်းအတိုင်း) preserves exact 45s full video duration in BOTH Sequential and Worker pipelines even with 35s TTS', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig-full-dur-test-'));
  const fakeVideo = path.join(tmpDir, 'source45s.mp4');
  fs.writeFileSync(fakeVideo, 'fake45s');

  const tenSentencesPayload = JSON.stringify({
    sentences: Array.from({ length: 10 }, (_, idx) => ({
      index: idx + 1,
      text: `မူရင်းဗီဒီယို အခန်း ${idx + 1} မှာ ဇာတ်ကောင်က ရှေ့ဆက်လှုပ်ရှားနေပါတယ်။`,
      refSec: Number(((idx + 0.5) * 4.5).toFixed(2)),
      visualHint: `Shot ${idx + 1}`
    }))
  });

  const makeMockAi = () => async (prompt: string) => {
    if (prompt.includes('Scene Observer')) {
      return JSON.stringify({
        windowSummary: 'Full 45s sequence.',
        beats: [
          { relStartSec: 0, relEndSec: 15, visualAction: 'Opening action', importance: 'high' },
          { relStartSec: 15, relEndSec: 30, visualAction: 'Middle action', importance: 'high' },
          { relStartSec: 30, relEndSec: 45, visualAction: 'Ending action', importance: 'high' }
        ]
      });
    }
    if (prompt.includes('Master Story Architect')) {
      return JSON.stringify({
        title: '45s Original Recap',
        masterSummary: 'Full 45 second visual progression.',
        openingHook: 'Opening',
        climax: 'Middle',
        ending: 'Ending',
        toneGuide: 'Natural'
      });
    }
    if (prompt.includes('Lead Recap Scriptwriter')) {
      return tenSentencesPayload;
    }
    if (prompt.includes('Original Recap Script Editor')) {
      return JSON.stringify({ text: 'မူရင်းဗီဒီယို အခန်းတစ်ခုချင်းစီကို အတိအကျ ပြောပြနေပါတယ်။' });
    }
    return JSON.stringify({ matches: [] });
  };

  // Helper to simulate FFmpeg apad=whole_dur=X in mock applyTempoToAudio
  const mockApplyTiming = async (_inWav: string, outWav: string, filter: string) => {
    fs.writeFileSync(outWav, filter);
    const wholeMatch = /whole_dur=([0-9.]+)/.exec(filter);
    const dur = wholeMatch ? Number(wholeMatch[1]) : 3.5;
    return { wavPath: outWav, durationSec: dur };
  };

  try {
    // 1. Sequential pipeline (generateOriginalRecap)
    let seqRenderedMatchedItems: Array<{ match: { absStartSec: number; absEndSec: number }; voiceItem: { voiceDurationSec: number; voiceStartSec: number; voiceEndSec: number } }> = [];
    const seqRes = await generateOriginalRecap(
      {
        videoInput: fakeVideo,
        category: 'Movie / Series',
        targetLanguage: 'Burmese',
        scriptStyle: 'Storytelling',
        narrationTone: 'Natural',
        targetLength: 'Original',
        targetDurationSec: 30, // stale smaller value MUST be ignored in Original mode
        voiceId: 'my-MM-NilarNeural'
      },
      {
        adapters: {
          probeVideo: async () => ({
            durationSec: 45.0,
            width: 720,
            height: 1280,
            fps: 24,
            hasAudio: true
          }),
          extractVideoWindow: async (_src, _w, outPath) => {
            fs.writeFileSync(outPath, 'win');
            return outPath;
          },
          detectShotCuts: async () => [0, 15, 30, 45],
          generateJsonWithVideo: makeMockAi(),
          generateJsonText: makeMockAi(),
          synthesizeSentenceVoiceover: async ({ destWavPath }) => {
            fs.writeFileSync(destWavPath, 'raw3.5');
            return { wavPath: destWavPath, durationSec: 3.5 }; // 10 * 3.5 = 35.0s raw TTS
          },
          applyTempoToAudio: mockApplyTiming,
          assembleVoiceoverMaster: async (clips, outWav) => {
            fs.writeFileSync(outWav, `master:${clips.length}`);
            return { wavPath: outWav, durationSec: 45.0 };
          },
          renderFinalVideo: async ({ matchedItems, outputVideoPath }) => {
            seqRenderedMatchedItems = matchedItems;
            fs.writeFileSync(outputVideoPath, 'mp4');
            return outputVideoPath;
          }
        }
      }
    );

    assert.equal(seqRes.success, true, `Sequential Original failed: ${seqRes.error}`);
    assert.equal(seqRes.voiceoverTimeline.length, 10, 'Zero sentences may be dropped in Original mode');
    const seqTotalSlotSec = Number(
      seqRes.voiceoverTimeline.reduce((s, item) => s + item.voiceDurationSec, 0).toFixed(3)
    );
    assert.equal(seqTotalSlotSec, 45.0, `Expected 45.0s sequential timeline, got ${seqTotalSlotSec}s`);
    assert.equal(seqRenderedMatchedItems[0].match.absStartSec, 0);
    assert.equal(seqRenderedMatchedItems[9].match.absEndSec, 45.0);
    assert.equal(seqRes.subtitleTimeline.length, 10);

    // 2. Worker pipeline (runOriginalRecapWorkers)
    const renderedSegments: Array<{ visualStartSec: number; visualEndSec: number; voiceoverDurationSec: number }> = [];
    const workerRes = await runOriginalRecapWorkers({
      videoInput: fakeVideo,
      category: 'Movie / Series',
      targetLanguage: 'Burmese',
      scriptStyle: 'Storytelling',
      narrationTone: 'Natural',
      targetLength: 'Original',
      targetDurationSec: 30, // stale value MUST be ignored
      voiceConfig: { voiceId: 'my-MM-NilarNeural' },
      adapters: {
        probeVideo: async () => ({
          durationSec: 45.0,
          width: 720,
          height: 1280,
          fps: 24,
          hasAudio: true
        }),
        extractVideoWindow: async (_src, _w, outPath) => {
          fs.writeFileSync(outPath, 'win');
          return outPath;
        },
        detectShotCuts: async () => [0, 15, 30, 45],
        generateJsonWithVideo: makeMockAi(),
        generateJsonText: makeMockAi(),
        synthesizeSentenceVoiceover: async ({ destWavPath }) => {
          fs.writeFileSync(destWavPath, 'raw3.5');
          return { wavPath: destWavPath, durationSec: 3.5 }; // 35.0s total raw TTS on 45.0s video
        },
        applyTempoToAudio: mockApplyTiming,
        assembleVoiceoverMaster: async (clips, outWav) => {
          fs.writeFileSync(outWav, `master:${clips.length}`);
          return { wavPath: outWav, durationSec: 45.0 };
        },
        renderSegment: async ({ visualStartSec, visualEndSec, voiceoverDurationSec, destSegmentPath }) => {
          renderedSegments.push({ visualStartSec, visualEndSec, voiceoverDurationSec });
          fs.writeFileSync(destSegmentPath, 'seg');
          return destSegmentPath;
        },
        concatRenderedSegments: async ({ outputVideoPath }) => {
          fs.writeFileSync(outputVideoPath, 'mp4');
          return outputVideoPath;
        }
      }
    });

    assert.equal(workerRes.success, true, `Worker Original failed: ${workerRes.errors.join('; ')}`);
    assert.equal(workerRes.voiceoverTimeline.length, 10);
    const workerTotalSlotSec = Number(
      workerRes.voiceoverTimeline.reduce((s, item) => s + item.voiceDurationSec, 0).toFixed(3)
    );
    assert.equal(workerTotalSlotSec, 45.0, `Expected 45.0s worker timeline, got ${workerTotalSlotSec}s`);
    assert.equal(renderedSegments.length, 10);
    const workerVisualSum = Number(
      renderedSegments.reduce((s, seg) => s + seg.voiceoverDurationSec, 0).toFixed(3)
    );
    assert.equal(workerVisualSum, 45.0);
    assert.equal(renderedSegments[0].visualStartSec, 0);
    assert.equal(renderedSegments[9].visualEndSec, 45.0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Real FFmpeg Original mode render preserves exact 4.50s video duration when raw TTS clips total 3.50s', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig-real-ffmpeg-'));
  const sourceMp4 = path.join(tmpDir, 'source_4_5s.mp4');
  const outMp4 = path.join(tmpDir, 'out_orig.mp4');

  try {
    // 1. Create a real 4.50s MP4 (10:1 miniature of 45.0s video) with audio
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24:duration=4.5',
      '-f', 'lavfi', '-i', 'sine=frequency=220:duration=4.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      sourceMp4
    ]);

    // 2. Create 2 real spoken WAV clips totaling 3.50s (1.75s each) — miniature of 35s TTS on 45s video
    const defaultAdapters = createDefaultOriginalRecapAdapters({});
    const rawWav1 = path.join(tmpDir, 'raw1.wav');
    const rawWav2 = path.join(tmpDir, 'raw2.wav');
    for (const [wav, freq] of [[rawWav1, 440], [rawWav2, 520]] as const) {
      await execFileAsync('ffmpeg', [
        '-y',
        '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=1.75`,
        '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le',
        wav
      ]);
    }

    const sentences = [
      { index: 1, text: 'ပထမအပိုင်း ဇာတ်ဝင်ခန်း ဖြစ်ပါတယ်။', refSec: 1.0, visualHint: 'First half' },
      { index: 2, text: 'ဒုတိယအပိုင်း ဇာတ်ဝင်ခန်း ဖြစ်ပါတယ်။', refSec: 3.5, visualHint: 'Second half' }
    ];
    const plan = buildOriginalFullDurationPlan({
      sentences,
      rawVoiceDurationsSec: [1.75, 1.75],
      sourceDurationSec: 4.5
    });
    assert.equal(plan.totalSlotDurationSec, 4.5);

    const paddedClips: string[] = [];
    const matchedItems: Array<{ match: any; voiceItem: any }> = [];
    for (let i = 0; i < plan.slots.length; i++) {
      const slot = plan.slots[i];
      const filter = buildOriginalClipTimingFilter(slot);
      assert.ok(filter, 'Expected silence-pad filter for 3.5s TTS on 4.5s video');
      const paddedPath = path.join(tmpDir, `padded_${i + 1}.wav`);
      const adj = await defaultAdapters.applyTempoToAudio(i === 0 ? rawWav1 : rawWav2, paddedPath, filter);
      assert.ok(Math.abs(adj.durationSec - slot.slotDurationSec) <= 0.05, `Expected padded clip ~${slot.slotDurationSec}s, got ${adj.durationSec}s`);
      paddedClips.push(adj.wavPath);
      matchedItems.push({
        match: {
          sentenceIndex: slot.sentenceIndex,
          relStartSec: slot.visualStartSec,
          relEndSec: slot.visualEndSec,
          absStartSec: slot.visualStartSec,
          absEndSec: slot.visualEndSec,
          reason: 'Original slot',
          needsFallback: false
        },
        voiceItem: {
          sentenceIndex: slot.sentenceIndex,
          text: sentences[i].text,
          voiceStartSec: slot.voiceStartSec,
          voiceEndSec: slot.voiceEndSec,
          voiceDurationSec: slot.slotDurationSec,
          visualStartSec: slot.visualStartSec,
          visualEndSec: slot.visualEndSec,
          visualDurationSec: slot.slotDurationSec,
          tempoRatio: slot.tempoRatio,
          rawVoiceDurationSec: slot.rawVoiceDurationSec
        }
      });
    }

    const masterWav = path.join(tmpDir, 'master.wav');
    const assembled = await defaultAdapters.assembleVoiceoverMaster(paddedClips, masterWav);
    assert.ok(Math.abs(assembled.durationSec - 4.5) <= 0.08, `Expected master WAV ~4.50s, got ${assembled.durationSec}s`);

    const probe = await defaultAdapters.probeVideo(sourceMp4);
    await defaultAdapters.renderFinalVideo({
      jobId: 'test_orig_real',
      sourcePath: sourceMp4,
      probe,
      matchedItems,
      masterVoicePath: assembled.wavPath,
      bgmPath: null,
      sfxPath: null,
      audioMix: buildAudioMixFilterGraph({
        useOriginalAudio: false,
        hasSourceAudio: probe.hasAudio,
        hasBgm: false,
        hasSfx: false
      }),
      assFilePath: null,
      outputVideoPath: outMp4
    });

    const outProbe = await defaultAdapters.probeVideo(outMp4);
    assert.ok(
      Math.abs(outProbe.durationSec - 4.5) <= 0.15,
      `Expected final rendered MP4 duration ~4.50s (matching original), got ${outProbe.durationSec}s`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('POST /api/original-recap/export-size asyncMode returns 202 and completes via GET /export-size-status/:resizeJobId without blocking HTTP', async () => {
  const express = (await import('express')).default;
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  const app = express();
  app.use(express.json());
  app.use('/api/original-recap', createOriginalRecapRouter());

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  fs.mkdirSync(ORIGINAL_RECAP_WORK_DIR, { recursive: true });
  const rand = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const masterFilename = `orig_async_resize_${rand}.mp4`;
  const masterPath = path.join(ORIGINAL_RECAP_WORK_DIR, masterFilename);
  const createdFiles = [masterPath];

  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=darkred:s=720x1280:d=0.4:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=0.4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      masterPath
    ]);

    const startRes = await fetch(`${baseUrl}/api/original-recap/export-size`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: masterFilename,
        aspectRatio: '16:9',
        fitMode: 'pad',
        outputHD: false,
        asyncMode: true
      })
    });
    assert.equal(startRes.status, 202);
    const startJson = (await startRes.json()) as {
      ok: boolean;
      async: boolean;
      resizeJobId: string;
      status: string;
    };
    assert.equal(startJson.ok, true);
    assert.equal(startJson.async, true);
    assert.ok(startJson.resizeJobId.startsWith('resize_'));
    createdFiles.push(path.join(ORIGINAL_RECAP_WORK_DIR, `${startJson.resizeJobId}.resize.json`));

    // Poll until completed
    let finalJson: { ok: boolean; status: string; outputVideoUrl?: string; outW?: number; outH?: number } | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const pollRes = await fetch(
        `${baseUrl}/api/original-recap/export-size-status/${encodeURIComponent(startJson.resizeJobId)}`
      );
      assert.equal(pollRes.status, 200);
      const body = (await pollRes.json()) as {
        ok: boolean;
        status: string;
        outputVideoUrl?: string;
        outW?: number;
        outH?: number;
      };
      if (body.status === 'completed' || body.status === 'failed') {
        finalJson = body;
        break;
      }
    }

    assert.ok(finalJson, 'Expected async resize job to finish');
    assert.equal(finalJson.status, 'completed');
    assert.equal(finalJson.outW, 1280);
    assert.equal(finalJson.outH, 720);
    assert.ok(finalJson.outputVideoUrl);
    const outName = path.basename(finalJson.outputVideoUrl);
    const outPath = path.join(ORIGINAL_RECAP_WORK_DIR, outName);
    createdFiles.push(outPath);
    assert.ok(fs.existsSync(outPath) && fs.statSync(outPath).size > 1024);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const f of createdFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {}
    }
  }
});

test('Step 12 render optimizer detects contiguous Original timeline, caps 4K/60fps safely, and renders fast single-pass MP4 via real FFmpeg', async () => {
  const {
    isContiguousFullSourceTimeline,
    resolveSafeRenderOutputFps,
    resolveSafeWorkingDimensions,
    buildOriginalRecapVideoEditFilters
  } = await import('./promptsAndRules.ts');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  // 1. 60fps phone video caps cleanly to 30fps; 24fps stays 24fps
  assert.equal(resolveSafeRenderOutputFps(60), 30);
  assert.equal(resolveSafeRenderOutputFps(24), 24);
  assert.equal(resolveSafeRenderOutputFps(undefined), 30);

  // 2. 4K vertical phone upload (2160x3840) caps to 720x1280 standard / 1080x1920 HD
  const stdDims = resolveSafeWorkingDimensions(2160, 3840, { outputHD: false });
  assert.equal(stdDims.width, 720);
  assert.equal(stdDims.height, 1280);
  const hdDims = resolveSafeWorkingDimensions(2160, 3840, { outputHD: true });
  assert.equal(hdDims.width, 1080);
  assert.equal(hdDims.height, 1920);

  // 3. Downscaled 4x blur-pad filter in buildOriginalRecapVideoEditFilters uses fast boxblur=6:2
  const editPlan = buildOriginalRecapVideoEditFilters(1920, 1080, {
    aspectRatio: '9:16',
    fitMode: 'pad',
    outputHD: false
  });
  const graphStr = editPlan.filterGraphParts.join(';');
  assert.ok(graphStr.includes('boxblur=6:2'), 'Expected fast downscaled boxblur=6:2');
  assert.ok(!graphStr.includes('boxblur=22:2'), 'Should not use slow full-res boxblur=22:2');

  // 4. Contiguous Original mode timeline (simulating 72 segments across 360s = 6:00 video) -> single-pass!
  const original6MinPairs = Array.from({ length: 72 }, (_, i) => ({
    match: { absStartSec: i * 5, absEndSec: (i + 1) * 5 },
    voiceItem: { voiceDurationSec: 5 }
  }));
  const contig = isContiguousFullSourceTimeline(original6MinPairs, 360);
  assert.equal(contig.contiguous, true);
  assert.equal(contig.startSec, 0);
  assert.equal(contig.endSec, 360);
  assert.equal(contig.targetDurationSec, 360);

  // 5. Non-contiguous trimmed recap clips -> stays false (uses fast -ss segment path)
  const trimmedPairs = [
    { match: { absStartSec: 4, absEndSec: 9 }, voiceItem: { voiceDurationSec: 5 } },
    { match: { absStartSec: 42, absEndSec: 47 }, voiceItem: { voiceDurationSec: 5 } }
  ];
  assert.equal(isContiguousFullSourceTimeline(trimmedPairs, 360).contiguous, false);

  // 6. Real FFmpeg fast single-pass render on a 4s 60fps source with blur-pad 9:16 finishes rapidly with exact duration
  const tmpDir = fs.mkdtempSync(path.join(ORIGINAL_RECAP_WORK_DIR, 'fast_orig_'));
  const srcMp4 = path.join(tmpDir, 'src60.mp4');
  const voiceWav = path.join(tmpDir, 'voice.wav');
  const outMp4 = path.join(tmpDir, 'out_fast.mp4');
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=4:r=60',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      srcMp4
    ]);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=4',
      '-ar', '44100', '-ac', '2',
      voiceWav
    ]);
    const defaultAdapters = createDefaultOriginalRecapAdapters();
    const probe = await defaultAdapters.probeVideo(srcMp4);
    const t0 = Date.now();
    await defaultAdapters.renderFinalVideo({
      jobId: 'fast_single_pass_test',
      sourcePath: srcMp4,
      probe,
      matchedItems: [
        {
          match: { sentenceIndex: 1, relStartSec: 0, relEndSec: 2, absStartSec: 0, absEndSec: 2, reason: 'orig', needsFallback: false },
          voiceItem: { sentenceIndex: 1, text: 'a', voiceStartSec: 0, voiceEndSec: 2, voiceDurationSec: 2, visualStartSec: 0, visualEndSec: 2, visualDurationSec: 2, tempoRatio: 1, rawVoiceDurationSec: 2 }
        },
        {
          match: { sentenceIndex: 2, relStartSec: 2, relEndSec: 4, absStartSec: 2, absEndSec: 4, reason: 'orig', needsFallback: false },
          voiceItem: { sentenceIndex: 2, text: 'b', voiceStartSec: 2, voiceEndSec: 4, voiceDurationSec: 2, visualStartSec: 2, visualEndSec: 4, visualDurationSec: 2, tempoRatio: 1, rawVoiceDurationSec: 2 }
        }
      ],
      masterVoicePath: voiceWav,
      bgmPath: null,
      sfxPath: null,
      audioMix: buildAudioMixFilterGraph({
        useOriginalAudio: false,
        hasSourceAudio: probe.hasAudio,
        hasBgm: false,
        hasSfx: false
      }),
      assFilePath: null,
      editSettings: { aspectRatio: '9:16', fitMode: 'pad', outputHD: false },
      outputVideoPath: outMp4
    });
    const elapsedMs = Date.now() - t0;
    const outProbe = await defaultAdapters.probeVideo(outMp4);
    assert.ok(outProbe.durationSec >= 3.85 && outProbe.durationSec <= 4.15, `Expected ~4.0s output, got ${outProbe.durationSec}s`);
    assert.ok(outProbe.fps <= 30.5, `Expected output fps capped <= 30, got ${outProbe.fps}`);
    assert.ok(elapsedMs < 20_000, `Expected fast single-pass render <20s, took ${elapsedMs}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Gemini TTS empty-audio resilience: model fallback eligibility, text sanitization, candidate extraction, and gender-matched Edge fallback', () => {
  // 1. Empty audio TTS errors must trigger automatic model-chain fallback without invalidating healthy keys
  assert.equal(
    isModelFallbackEligibleError(new Error('TTS returned no audio data (model=gemini-3.8-flash-lite-tts, finishReason=OTHER).')),
    true
  );
  assert.equal(
    isModelFallbackEligibleError(new Error('Synthesized voiceover WAV has invalid or zero duration.')),
    true
  );
  assert.equal(
    isModelFallbackEligibleError(new Error('API_KEY_INVALID: bad api key')),
    false
  );

  // 2. Gemini voices still use gemini-tts primary engine, while carrying gender-matched Edge Neural fallback
  const koreSpec = resolveOriginalRecapVoiceSpec('Kore', 'Burmese');
  assert.equal(koreSpec.engine, 'gemini-tts');
  assert.equal(koreSpec.geminiVoiceName, 'Kore');
  assert.equal(koreSpec.edgeVoiceName, 'my-MM-ThihaNeural');

  const aoedeSpec = resolveOriginalRecapVoiceSpec('Aoede', 'Burmese');
  assert.equal(aoedeSpec.engine, 'gemini-tts');
  assert.equal(aoedeSpec.geminiVoiceName, 'Aoede');
  assert.equal(aoedeSpec.edgeVoiceName, 'my-MM-NilarNeural');

  const enFemaleSpec = resolveOriginalRecapVoiceSpec('Leda', 'English');
  assert.equal(enFemaleSpec.edgeVoiceName, 'en-US-AvaNeural');

  // 3. Sanitizer strips markdown/quotes/control chars cleanly for retry
  assert.equal(
    sanitizeTextForTtsRetry('  "မင်း **သတိထား**!"\n\t[အရေးကြီး]  '),
    'မင်း သတိထား ! အရေးကြီး'
  );

  // 4. Candidate extractor scans all candidates/parts and reports finishReason when empty
  assert.deepEqual(
    extractBase64AudioFromGeminiResponse({
      candidates: [
        { finishReason: 'OTHER', content: { parts: [{ inlineData: { data: '' } }] } },
        { finishReason: 'STOP', content: { parts: [{ inlineData: { data: 'UklGRg==' } }] } }
      ]
    }),
    { base64Audio: 'UklGRg==', finishReason: 'OTHER' }
  );
  assert.deepEqual(
    extractBase64AudioFromGeminiResponse({
      candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }]
    }),
    { base64Audio: null, finishReason: 'SAFETY' }
  );
});

test('Admin key rotator isolates TTS 10/day quota per-model without poisoning text keys and rotates past 24 keys', async () => {
  clearPerModelKeyQuotaCooldowns();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts_quota_iso_test_'));
  const poolFile = path.join(tmpDir, 'pool.json');

  const keys = Array.from({ length: 30 }, (_, idx) => ({
    id: `admin_key_${idx + 1}`,
    provider: 'gemini' as const,
    label: `Admin Key #${idx + 1}`,
    apiKey: `AIzaSyAdminRotateKeyTest_${String(idx + 1).padStart(4, '0')}`,
    maskedKey: `AIza...${String(idx + 1).padStart(4, '0')}`,
    enabled: true,
    status: 'healthy' as const,
    cooldownUntil: 0,
    usageCount: 0,
    dailyUsageCount: 0,
    dailyDateKey: '2026-12-06',
    failoverCount: 0,
    addedAt: Date.now()
  }));
  fs.writeFileSync(
    poolFile,
    JSON.stringify({ keys, geminiCursor: 0, groqCursor: 0, totalFailovers: 0 }),
    'utf8'
  );

  try {
    // 1. Keys #1..#27 hit Gemini TTS 10/day Free Tier quota; rotator must reach key #28 (>24)
    const triedForTts1: string[] = [];
    const res1 = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => {
        triedForTts1.push(keyRec.id);
        if (keyRec.id !== 'admin_key_28') {
          throw new Error(
            '429 RESOURCE_EXHAUSTED: Generate content requests per day limit exceeded on Free Tier. model: gemini-2.5-flash-tts, quotaValue: 10'
          );
        }
        return keyRec.id;
      },
      {
        poolFilePath: poolFile,
        allowAdminPool: true,
        skipPoolCooldownOnQuota: true,
        modelName: 'gemini-2.5-flash-preview-tts',
        maxTransientRetriesPerKey: 0
      }
    );
    assert.equal(res1.result, 'admin_key_28');
    assert.ok(triedForTts1.length > 24, `Expected rotation past 24 keys, got ${triedForTts1.length}`);
    const exhaustedIds = new Set(triedForTts1.slice(0, -1));
    assert.equal(isKeyCoolingDownForModel('gemini-2.5-flash-preview-tts', 'admin_key_1'), true);

    // 2. Subsequent TTS call for the same TTS model skips all exhausted keys immediately
    const triedForTts2: string[] = [];
    const res2 = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => {
        triedForTts2.push(keyRec.id);
        return keyRec.id;
      },
      {
        poolFilePath: poolFile,
        allowAdminPool: true,
        skipPoolCooldownOnQuota: true,
        modelName: 'gemini-2.5-flash-preview-tts',
        maxTransientRetriesPerKey: 0
      }
    );
    assert.equal(triedForTts2.length, 1);
    assert.equal(exhaustedIds.has(res2.result), false);

    // 3. Admin Pool JSON still keeps admin_key_1 healthy for Stage 1-7 text/video models!
    const savedPool = JSON.parse(fs.readFileSync(poolFile, 'utf8'));
    const key1Saved = savedPool.keys.find((k: { id: string }) => k.id === 'admin_key_1');
    assert.equal(key1Saved.status, 'healthy');
    assert.equal(isKeyCoolingDownForModel('gemini-4-hydrogen', 'admin_key_1'), false);
  } finally {
    clearPerModelKeyQuotaCooldowns();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 1 dense dialogue capture + Chunked Stage 4 planner, prompt builder, and merger cover 6-minute (360s) videos without skipping middle scenes', () => {
  // 1) Upgraded Stage 1 prompt demands dense 3-8s beats and explicit spoken dialogue/subtitle capture
  const s1Prompt = buildStage1SceneObserverPrompt({
    category: 'Movie / Series',
    agentNumber: 2,
    totalAgents: 4,
    clipDurationSec: 90
  });
  assert.ok(s1Prompt.includes('3 to 8 seconds'), 'Stage 1 should enforce dense 3-8s beats');
  assert.ok(s1Prompt.includes('DIALOGUE & SUBTITLE CAPTURE'), 'Stage 1 should enforce dialogue/subtitle capture');

  // 2) Short/medium videos (< 165s) remain on crisp single-pass Stage 4
  const shortBeats = Array.from({ length: 15 }, (_, i) => ({
    relStartSec: i * 6,
    relEndSec: (i + 1) * 6,
    absStartSec: i * 6,
    absEndSec: (i + 1) * 6,
    visualAction: `Short beat ${i + 1}`,
    dialogueOrSound: `Dialogue line ${i + 1}`,
    importance: 'high' as const,
    agentNumber: 1
  }));
  const shortChunks = planStage4ScriptChunks({
    sourceDurationSec: 90,
    targetDurationSec: 90,
    minSentences: 18,
    maxSentences: 24,
    beats: shortBeats
  });
  assert.equal(shortChunks.length, 0, '90s video must stay single-pass');

  // 3) 6-minute (360s) video with 60 dense beats splits into 4 chronological chunks covering 100% of beats
  const bounds360 = resolveSentenceBounds({
    targetLength: 'Original',
    sourceDurationSec: 360
  });
  const beats360 = Array.from({ length: 60 }, (_, i) => ({
    relStartSec: (i * 6) % 90,
    relEndSec: ((i * 6) % 90) + 6,
    absStartSec: i * 6,
    absEndSec: (i + 1) * 6,
    visualAction: `Scene action at ${i * 6}s`,
    dialogueOrSound: `Character speaks important reveal #${i + 1}`,
    importance: 'high' as const,
    agentNumber: Math.floor(i / 15) + 1
  }));
  const chunks = planStage4ScriptChunks({
    sourceDurationSec: 360,
    targetDurationSec: bounds360.targetDurationSec,
    minSentences: bounds360.minSentences,
    maxSentences: bounds360.maxSentences,
    beats: beats360
  });
  assert.equal(chunks.length, 4, `Expected 4 focused chunks for 360s video, got ${chunks.length}`);
  assert.equal(chunks[0].startSec, 0);
  assert.equal(chunks[chunks.length - 1].endSec, 360);
  assert.equal(
    chunks.reduce((sum, c) => sum + c.beats.length, 0),
    60,
    'Every observed beat must be assigned to a chunk'
  );
  const sumMin = chunks.reduce((sum, c) => sum + c.minSentences, 0);
  const sumMax = chunks.reduce((sum, c) => sum + c.maxSentences, 0);
  assert.equal(sumMin, bounds360.minSentences);
  assert.equal(sumMax, bounds360.maxSentences);

  // 4) Chunk prompts enforce rolling tail continuity on Chunk 2+ without re-intro
  const p1 = buildStage4ChunkScriptwriterPrompt({
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    targetLength: 'Original',
    targetLanguage: 'Burmese',
    sourceDurationSec: 360,
    masterSummary: 'Full 6-minute thriller plot.',
    chunk: chunks[0]
  });
  assert.ok(p1.includes('CHUNK 1/4'));
  assert.ok(!p1.includes('PREVIOUS CHUNK ENDING LINES'));

  const p2 = buildStage4ChunkScriptwriterPrompt({
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    targetLength: 'Original',
    targetLanguage: 'Burmese',
    sourceDurationSec: 360,
    masterSummary: 'Full 6-minute thriller plot.',
    chunk: chunks[1],
    previousChunkTailSentences: ['မင်းသားက အခန်းတံခါးကို ဆွဲဖွင့်လိုက်ပါတယ်။']
  });
  assert.ok(p2.includes('CHUNK 2/4'));
  assert.ok(p2.includes('PREVIOUS CHUNK ENDING LINES'));
  assert.ok(p2.includes('မင်းသားက အခန်းတံခါးကို ဆွဲဖွင့်လိုက်ပါတယ်။'));
  assert.ok(p2.includes('ZERO re-intro'));

  // 5) mergeStage4ChunkSentences re-indexes 1..N, clamps refSec inside chunk bounds, and dedups boundary repeats
  const merged = mergeStage4ChunkSentences(
    [
      {
        chunk: chunks[0],
        sentences: [
          { index: 1, text: 'အပိုင်းတစ် စတင်လိုက်ပါတယ်။', refSec: 5, visualHint: 'Intro' },
          { index: 2, text: 'တံခါးဖွင့်လိုက်ပါတယ်။', refSec: 88, visualHint: 'Door' }
        ]
      },
      {
        chunk: chunks[1],
        sentences: [
          // Duplicate boundary repeat should be removed
          { index: 1, text: 'တံခါးဖွင့်လိုက်ပါတယ်။', refSec: 91, visualHint: 'Door dup' },
          // Out-of-bounds refSec (50s < 90s) should clamp to chunk startSec (90s)
          { index: 2, text: 'အခန်းထဲက လျှို့ဝှက်ချက်ကို တွေ့သွားပါတယ်။', refSec: 50, visualHint: 'Reveal' }
        ]
      }
    ],
    360
  );
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((s) => s.index),
    [1, 2, 3]
  );
  assert.equal(merged[2].refSec, chunks[1].startSec);
});

test('End-to-end 6-minute (360s) Original worker pipeline runs Chunked Stage 4 sequentially with rolling tail continuity and full middle-scene coverage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttak-chunked-stage4-e2e-'));
  const fakeVideo = path.join(tmpDir, 'movie_6min.mp4');
  fs.writeFileSync(fakeVideo, 'fake-6min-mp4');

  const seenChunkPrompts: string[] = [];
  const stage5Logs: string[] = [];

  try {
    const res = await runOriginalRecapWorkers({
      jobId: 'chunked_stage4_6min_test',
      videoInput: fakeVideo,
      category: 'Movie / Series',
      narrationTone: 'Dramatic',
      scriptStyle: 'Storytelling',
      targetLength: 'Original',
      targetDurationSec: 360,
      targetLanguage: 'Burmese',
      voiceConfig: {
        voiceId: 'my-MM-ThihaNeural',
        ttsEngine: 'EDGE_TTS'
      },
      onStagesProgress: (stages) => {
        const s5 = stages[4];
        if (s5?.detail) stage5Logs.push(s5.detail);
      },
      adapters: {
        resolveVideoPath: async () => fakeVideo,
        resolveOptionalAudioPath: async () => null,
        probeVideo: async () => ({
          durationSec: 360,
          width: 720,
          height: 1280,
          fps: 24,
          hasAudio: true
        }),
        extractVideoWindow: async (_src, _w, dest) => {
          fs.writeFileSync(dest, 'win');
          return dest;
        },
        detectShotCuts: async () => [0, 15, 30, 45, 60, 75, 90],
        generateJsonWithVideo: async (prompt) => {
          if (prompt.includes('Scene Observer')) {
            // Return 15 dense 6s dialogue-rich beats per 90s window (60 beats total)
            return JSON.stringify({
              summary: 'Dense dialogue window.',
              beats: Array.from({ length: 15 }, (_, i) => ({
                relStartSec: i * 6,
                relEndSec: (i + 1) * 6,
                visualAction: `Action shot #${i + 1}`,
                dialogueOrSound: `Character reveals clue #${i + 1} during conversation`,
                importance: 'high'
              }))
            });
          }
          return JSON.stringify({ matches: [] });
        },
        generateJsonText: async (prompt) => {
          if (prompt.includes('Master Story Architect')) {
            return JSON.stringify({
              suggestedTitle: '၆ မိနစ် ဇာတ်လမ်းအပြည့်',
              masterSummary: 'Complete 6-minute thriller with tense middle confrontations.'
            });
          }
          const chunkMatch = prompt.match(/writing CHUNK (\d+)\/(\d+)/);
          if (chunkMatch) {
            seenChunkPrompts.push(prompt);
            const chunkIdx = Number(chunkMatch[1]);
            const winMatch = prompt.match(/CHUNK WINDOW:\s*([0-9.]+)s to ([0-9.]+)s/);
            const winStart = winMatch ? Number(winMatch[1]) : (chunkIdx - 1) * 90;
            const winEnd = winMatch ? Number(winMatch[2]) : chunkIdx * 90;
            const count = 19; // 4 * 19 = 76 sentences cleanly inside 360s bounds
            const span = Math.max(1, winEnd - winStart);
            return JSON.stringify({
              sentences: Array.from({ length: count }, (_, i) => ({
                index: i + 1,
                text: `အပိုင်း ${chunkIdx} စကားပြော ${i + 1} မှာ ဇာတ်ကောင်က အရေးကြီးအချက်ကို ပြောပြလိုက်ပါတယ်။`,
                refSec: Number((winStart + ((i + 0.5) * span) / count).toFixed(2)),
                visualHint: `Chunk ${chunkIdx} beat ${i + 1}`
              }))
            });
          }
          if (prompt.includes('Original Recap Script Editor')) {
            const curMatch = prompt.match(/CURRENT SENTENCE:\s*\n"([^"]+)"/);
            return JSON.stringify({
              text: curMatch ? curMatch[1] : 'ဇာတ်ကောင်က ရှေ့ဆက်လှုပ်ရှားသွားပါတယ်။'
            });
          }
          return JSON.stringify({ matches: [] });
        },
        synthesizeSentenceVoiceover: async ({ destWavPath }) => {
          fs.writeFileSync(destWavPath, 'wav');
          return { wavPath: destWavPath, durationSec: 4.5 };
        },
        applyTempoToAudio: async (_inWav, outWav) => {
          fs.writeFileSync(outWav, 'wav');
          return { wavPath: outWav, durationSec: 4.7 };
        },
        assembleVoiceoverMaster: async (_clips, outWav) => {
          fs.writeFileSync(outWav, 'master');
          return { wavPath: outWav, durationSec: 360 };
        },
        renderFinalVideo: async ({ outputVideoPath }) => {
          fs.writeFileSync(outputVideoPath, 'mp4');
          return outputVideoPath;
        }
      }
    });

    assert.equal(res.success, true, `Expected 6-minute worker pipeline success, got error: ${res.errors.join('; ')}`);
    assert.equal(seenChunkPrompts.length, 4, `Expected 4 sequential Stage 4 chunk prompts, got ${seenChunkPrompts.length}`);

    // Verify rolling tail continuity: Chunk 2 gets Chunk 1's last sentence, Chunk 3 gets Chunk 2's, Chunk 4 gets Chunk 3's
    assert.ok(seenChunkPrompts[1].includes('အပိုင်း 1 စကားပြော 19'), 'Chunk 2 must bridge from Chunk 1 last sentence');
    assert.ok(seenChunkPrompts[2].includes('အပိုင်း 2 စကားပြော 19'), 'Chunk 3 must bridge from Chunk 2 last sentence');
    assert.ok(seenChunkPrompts[3].includes('အပိုင်း 3 စကားပြော 19'), 'Chunk 4 must bridge from Chunk 3 last sentence');

    // Verify full beginning-to-end coverage with dense middle coverage (90s..270s)
    assert.ok(res.sentences.length >= 65, `Expected full 6-minute script (>=65 sentences), got ${res.sentences.length}`);
    assert.ok(res.sentences[0].refSec < 15, `Opening should start near 0s, got ${res.sentences[0].refSec}s`);
    assert.ok(
      res.sentences[res.sentences.length - 1].refSec > 345,
      `Ending should reach near 360s, got ${res.sentences[res.sentences.length - 1].refSec}s`
    );
    const middleCount = res.sentences.filter((s) => s.refSec >= 90 && s.refSec <= 270).length;
    assert.ok(middleCount >= 30, `Middle 90s-270s must not be skipped (got ${middleCount} sentences)`);
    assert.ok(
      stage5Logs.some((log) => log.includes('across 4 focused chunks')),
      `Expected Stage 5 completion log to report 4 focused chunks, saw: ${stage5Logs.join(' | ')}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('All 12 Free No-API-Key voices route to EDGE_TTS in validateVoiceConfigForWorker with gender-matched Edge voices', () => {
  const freeIds = [
    'male',
    'female',
    'free_cinema_male',
    'free_action_male',
    'free_youth_male',
    'free_doc_male',
    'free_horror_male',
    'free_drama_female',
    'free_bright_female',
    'free_story_female',
    'free_anime_female',
    'free_news_female'
  ];
  for (const id of freeIds) {
    const res = validateVoiceConfigForWorker({ voiceId: id }, 'Burmese');
    assert.equal(res.ttsEngine, 'EDGE_TTS', `Expected ${id} to route to EDGE_TTS`);
    assert.ok(
      res.voiceName === 'my-MM-ThihaNeural' || res.voiceName === 'my-MM-NilarNeural',
      `Unexpected Edge voiceName for ${id}: ${res.voiceName}`
    );
  }
});

test('parseFfmpegProgressLine & formatRenderClockMmSs parse live FFmpeg stderr progress accurately', () => {
  assert.equal(formatRenderClockMmSs(0), '0:00');
  assert.equal(formatRenderClockMmSs(65), '1:05');
  assert.equal(formatRenderClockMmSs(363.1), '6:03');

  // Returns null for non-progress banners or N/A timestamps
  assert.equal(parseFfmpegProgressLine('ffmpeg version 6.1 Copyright (c) 2000-2023', 360), null);
  assert.equal(parseFfmpegProgressLine('frame= 0 fps=0.0 q=0.0 size= 0kB time=N/A bitrate=N/A', 360), null);

  // Parses standard progress line with speed
  const p1 = parseFfmpegProgressLine(
    'frame= 4500 fps= 28 q=24.0 size= 15360kB time=00:03:01.50 bitrate= 692.1kbits/s speed=1.18x',
    363.1
  );
  assert.ok(p1);
  assert.equal(Math.round(p1.currentSec), 182);
  assert.equal(p1.percent, 50);
  assert.equal(p1.speed, '1.18x');

  // When a stderr chunk contains multiple lines, uses the latest timestamp and caps at 99% until process exits
  const p2 = parseFfmpegProgressLine(
    'time=00:01:00.00 speed=0.90x\rframe= 9900 time=00:06:04.00 speed=1.05x',
    363.1
  );
  assert.ok(p2);
  assert.equal(p2.percent, 99);
  assert.equal(p2.speed, '1.05x');
});

test('runFfmpegWithProgress streams live progress updates during real FFmpeg encode', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttak-ffmpeg-prog-'));
  const outMp4 = path.join(tmpDir, 'out.mp4');
  const seen: Array<{ percent: number; currentSec: number }> = [];
  try {
    await runFfmpegWithProgress(
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=2:size=160x90:rate=15',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        outMp4
      ],
      {
        totalDurationSec: 2,
        throttleMs: 100,
        onProgress: (info) => {
          seen.push({ percent: info.percent, currentSec: info.currentSec });
        }
      }
    );
    assert.equal(fs.existsSync(outMp4), true);
    assert.ok(fs.statSync(outMp4).size > 0);
    assert.ok(seen.length >= 1, `Expected at least 1 live progress event, got ${seen.length}`);
    assert.ok(seen[seen.length - 1].currentSec > 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Burmese script prompt rules & sanitizer eliminate repetitive ခင်ဗျာ/ခဗျာ/ဗျာ fillers without harming real words', () => {
  const rules = buildStage3SpokenScriptRules('Burmese');
  assert.ok(rules.includes('ခင်ဗျာ'));
  assert.ok(rules.includes('STRICT ANTI-FILLER RULE'));

  assert.equal(
    sanitizeSpokenSentenceText('သူရဲကောင်းက အခန်းထဲကို ဝင်လာပါတယ် ခင်ဗျာ။', 'Burmese'),
    'သူရဲကောင်းက အခန်းထဲကို ဝင်လာပါတယ်။'
  );
  assert.equal(
    sanitizeSpokenSentenceText('မင်းသားက ချက်ချင်း ထွက်ပြေးသွားတယ်ခဗျာ။', 'Burmese'),
    'မင်းသားက ချက်ချင်း ထွက်ပြေးသွားတယ်။'
  );
  assert.equal(
    sanitizeSpokenSentenceText('အဲဒီနောက် ကြီးမားတဲ့ ပြဿနာဖြစ်သွားပါတယ်ဗျာ။', 'Burmese'),
    'အဲဒီနောက် ကြီးမားတဲ့ ပြဿနာဖြစ်သွားပါတယ်။'
  );
  // Preserve legitimate Burmese words like ကဗျာ (poem)
  assert.equal(
    stripExcessiveBurmesePoliteFillers('ဒီဇာတ်ကားက ကဗျာဆန်ပြီး လှပပါတယ်။'),
    'ဒီဇာတ်ကားက ကဗျာဆန်ပြီး လှပပါတယ်။'
  );
});

test('Gemini Pro TTS batching cuts 72 sentences to ~15 batches and slices real FFmpeg silence-valley WAV cleanly', async () => {
  const sentences72 = Array.from({ length: 72 }, (_, i) => ({
    index: i + 1,
    text: `ဇာတ်ကွက်အမှတ် ${i + 1} မှာ သူရဲကောင်းက အခန်းထဲကို ဝင်လာပြီး သဲလွန်စတွေကို ရှာဖွေနေပါတယ်။`
  }));
  const batches = batchSentencesForGeminiTts(sentences72, 5, 360);
  assert.ok(batches.length <= 20, `Expected <= 20 batches for 72 sentences, got ${batches.length}`);
  assert.equal(
    batches.reduce((sum, b) => sum + b.length, 0),
    72
  );

  // Verify silence parser + splitter logic directly
  const parsedSil = parseFfmpegSilenceIntervals(
    '[silencedetect] silence_start: 1.40\n[silencedetect] silence_end: 1.90 | silence_duration: 0.50\n[silencedetect] silence_start: 3.30\n[silencedetect] silence_end: 3.80 | silence_duration: 0.50\n'
  );
  assert.equal(parsedSil.length, 2);
  const splits = computeBatchSentenceSplitPoints(
    ['ပထမဝါကျဖြစ်ပါတယ်။', 'ဒုတိယဝါကျဖြစ်ပါတယ်။', 'တတိယဝါကျဖြစ်ပါတယ်။'],
    5.2,
    parsedSil
  );
  assert.deepEqual(splits, [1.65, 3.55]);

  // Ambiguous audio with zero inner silence must return null so caller falls back per-sentence safely
  assert.equal(
    computeBatchSentenceSplitPoints(['တစ်', 'နှစ်', 'သုံး'], 5.0, []),
    null
  );

  // Real FFmpeg end-to-end test: synthesize 3 tones separated by 0.45s silence valleys and slice into 3 WAVs
  const { execFileSync } = await import('node:child_process');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttak-gemini-batch-'));
  const rawBatchWav = path.join(tmpDir, 'batch_raw.wav');
  try {
    execFileSync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.45',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=1.2',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.45',
      '-f', 'lavfi', '-i', 'sine=frequency=600:duration=1.2',
      '-filter_complex', '[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[aout]',
      '-map', '[aout]',
      '-ar', '24000',
      '-ac', '1',
      '-c:a', 'pcm_s16le',
      rawBatchWav
    ]);

    const items = [1, 2, 3].map((idx) => ({
      sentenceIndex: idx,
      text: `ဝါကျအမှတ် ${idx} ကို သဘာဝကျကျ ပြောပြနေပါတယ်။`,
      destWavPath: path.join(tmpDir, `sent_${idx}.wav`)
    }));

    const sliced = await sliceGeminiBatchWavBySilence({
      rawBatchWavPath: rawBatchWav,
      items,
      applyRecapPace: true
    });
    assert.ok(sliced, 'Expected clean silence-valley split on 3-tone synthetic batch WAV');
    assert.equal(sliced.length, 3);
    for (const clip of sliced) {
      assert.equal(fs.existsSync(clip.wavPath), true);
      assert.ok(clip.durationSec > 0.7 && clip.durationSec < 1.8, `Unexpected clip duration ${clip.durationSec}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Gemini Pro TTS key rotator distinguishes short RPM burst vs daily RPD and recovers after short wait', async () => {
  clearPerModelKeyQuotaCooldowns();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttak-rpm-wait-'));
  const poolFile = path.join(tmpDir, 'admin_pool.json');
  const now = Date.now();
  fs.writeFileSync(
    poolFile,
    JSON.stringify({
      keys: [
        {
          id: 'admin_rpm_1',
          provider: 'gemini',
          label: 'Admin Key #1',
          apiKey: 'AIzaSyRpmTestKey0000000001',
          maskedKey: 'AIza...0001',
          enabled: true,
          status: 'healthy',
          cooldownUntil: 0,
          usageCount: 0,
          dailyUsageCount: 0,
          dailyDateKey: '2026-12-06',
          failoverCount: 0,
          addedAt: now,
          isEnvDefault: false
        }
      ],
      geminiCursor: 0,
      groqCursor: 0,
      totalFailovers: 0
    })
  );

  try {
    let fakeClock = now;
    let calls = 0;
    let waitedMs = 0;
    // First call hits a PerMinute (RPM) 429; key rotator marks short RPM cooldown (~22s) and with
    // waitForShortRpmCooldownMs enabled recovers on the same Gemini Pro model instead of giving up.
    const res = await executeOriginalRecapWithGeminiKeyPool(
      async () => {
        calls++;
        if (calls === 1) {
          throw new Error('429 Too Many Requests: GenerateRequestsPerMinutePerProjectPerModel exceeded');
        }
        return 'GEMINI_PRO_OK';
      },
      {
        poolFilePath: poolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        allowAdminPool: true,
        skipPoolCooldownOnQuota: true,
        modelName: 'gemini-2.5-flash-preview-tts',
        waitForShortRpmCooldownMs: 25_000,
        maxTransientRetriesPerKey: 0,
        nowMs: () => fakeClock,
        sleepFn: async (ms) => {
          waitedMs += ms;
          fakeClock += ms;
        }
      }
    );
    assert.equal(res.result, 'GEMINI_PRO_OK');
    assert.equal(calls, 2);
    assert.ok(waitedMs >= 22_000 && waitedMs <= 25_000, `Expected ~22s RPM wait, got ${waitedMs}ms`);
  } finally {
    clearPerModelKeyQuotaCooldowns();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 1 dense dialogue capture + Chunked Stage 4 planner, prompt builder, and merger cover 6-minute (360s) videos without skipping middle scenes', () => {
  // 1) Upgraded Stage 1 prompt demands dense 3-8s beats and explicit spoken dialogue/subtitle capture
  const s1Prompt = buildStage1SceneObserverPrompt({
    category: 'Movie / Series',
    agentNumber: 2,
    totalAgents: 4,
    clipDurationSec: 90
  });
  assert.ok(s1Prompt.includes('3 to 8 seconds'), 'Stage 1 should enforce dense 3-8s beats');
  assert.ok(s1Prompt.includes('DIALOGUE & SUBTITLE CAPTURE'), 'Stage 1 should enforce dialogue/subtitle capture');

  // 2) Short/medium videos (< 165s) remain on crisp single-pass Stage 4
  const shortBeats = Array.from({ length: 15 }, (_, i) => ({
    relStartSec: i * 6,
    relEndSec: (i + 1) * 6,
    absStartSec: i * 6,
    absEndSec: (i + 1) * 6,
    visualAction: `Short beat ${i + 1}`,
    dialogueOrSound: `Dialogue line ${i + 1}`,
    importance: 'high' as const,
    agentNumber: 1
  }));
  const shortChunks = planStage4ScriptChunks({
    sourceDurationSec: 90,
    targetDurationSec: 90,
    minSentences: 18,
    maxSentences: 24,
    beats: shortBeats
  });
  assert.equal(shortChunks.length, 0, '90s video must stay single-pass');

  // 3) 6-minute (360s) video with 60 dense beats splits into 4 chronological chunks covering 100% of beats
  const bounds360 = resolveSentenceBounds({
    targetLength: 'Original',
    sourceDurationSec: 360
  });
  const beats360 = Array.from({ length: 60 }, (_, i) => ({
    relStartSec: (i * 6) % 90,
    relEndSec: ((i * 6) % 90) + 6,
    absStartSec: i * 6,
    absEndSec: (i + 1) * 6,
    visualAction: `Scene action at ${i * 6}s`,
    dialogueOrSound: `Character speaks important reveal #${i + 1}`,
    importance: 'high' as const,
    agentNumber: Math.floor(i / 15) + 1
  }));
  const chunks = planStage4ScriptChunks({
    sourceDurationSec: 360,
    targetDurationSec: bounds360.targetDurationSec,
    minSentences: bounds360.minSentences,
    maxSentences: bounds360.maxSentences,
    beats: beats360
  });
  assert.equal(chunks.length, 4, `Expected 4 focused chunks for 360s video, got ${chunks.length}`);
  assert.equal(chunks[0].startSec, 0);
  assert.equal(chunks[chunks.length - 1].endSec, 360);
  assert.equal(
    chunks.reduce((sum, c) => sum + c.beats.length, 0),
    60,
    'Every observed beat must be assigned to a chunk'
  );
  const sumMin = chunks.reduce((sum, c) => sum + c.minSentences, 0);
  const sumMax = chunks.reduce((sum, c) => sum + c.maxSentences, 0);
  assert.equal(sumMin, bounds360.minSentences);
  assert.equal(sumMax, bounds360.maxSentences);

  // 4) Chunk prompts enforce rolling tail continuity on Chunk 2+ without re-intro
  const p1 = buildStage4ChunkScriptwriterPrompt({
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    targetLength: 'Original',
    targetLanguage: 'Burmese',
    sourceDurationSec: 360,
    masterSummary: 'Full 6-minute thriller plot.',
    chunk: chunks[0]
  });
  assert.ok(p1.includes('CHUNK 1/4'));
  assert.ok(!p1.includes('PREVIOUS CHUNK ENDING LINES'));

  const p2 = buildStage4ChunkScriptwriterPrompt({
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Storytelling',
    targetLength: 'Original',
    targetLanguage: 'Burmese',
    sourceDurationSec: 360,
    masterSummary: 'Full 6-minute thriller plot.',
    chunk: chunks[1],
    previousChunkTailSentences: ['မင်းသားက အခန်းတံခါးကို ဆွဲဖွင့်လိုက်ပါတယ်။']
  });
  assert.ok(p2.includes('CHUNK 2/4'));
  assert.ok(p2.includes('PREVIOUS CHUNK ENDING LINES'));
  assert.ok(p2.includes('မင်းသားက အခန်းတံခါးကို ဆွဲဖွင့်လိုက်ပါတယ်။'));
  assert.ok(p2.includes('ZERO re-intro'));

  // 5) mergeStage4ChunkSentences re-indexes 1..N, clamps refSec inside chunk bounds, and dedups boundary repeats
  const merged = mergeStage4ChunkSentences(
    [
      {
        chunk: chunks[0],
        sentences: [
          { index: 1, text: 'အပိုင်းတစ် စတင်လိုက်ပါတယ်။', refSec: 5, visualHint: 'Intro' },
          { index: 2, text: 'တံခါးဖွင့်လိုက်ပါတယ်။', refSec: 88, visualHint: 'Door' }
        ]
      },
      {
        chunk: chunks[1],
        sentences: [
          // Duplicate boundary repeat should be removed
          { index: 1, text: 'တံခါးဖွင့်လိုက်ပါတယ်။', refSec: 91, visualHint: 'Door dup' },
          // Out-of-bounds refSec (50s < 90s) should clamp to chunk startSec (90s)
          { index: 2, text: 'အခန်းထဲက လျှို့ဝှက်ချက်ကို တွေ့သွားပါတယ်။', refSec: 50, visualHint: 'Reveal' }
        ]
      }
    ],
    360
  );
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((s) => s.index),
    [1, 2, 3]
  );
  assert.equal(merged[2].refSec, chunks[1].startSec);
});

test('End-to-end 6-minute (360s) Original worker pipeline runs Chunked Stage 4 sequentially with rolling tail continuity and full middle-scene coverage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttak-chunked-stage4-e2e-'));
  const fakeVideo = path.join(tmpDir, 'movie_6min.mp4');
  fs.writeFileSync(fakeVideo, 'fake-6min-mp4');

  const seenChunkPrompts: string[] = [];
  const stage5Logs: string[] = [];

  try {
    const res = await runOriginalRecapWorkers({
      jobId: 'chunked_stage4_6min_test',
      videoInput: fakeVideo,
      category: 'Movie / Series',
      narrationTone: 'Dramatic',
      scriptStyle: 'Storytelling',
      targetLength: 'Original',
      targetDurationSec: 360,
      targetLanguage: 'Burmese',
      voiceConfig: {
        voiceId: 'my-MM-ThihaNeural',
        ttsEngine: 'EDGE_TTS'
      },
      onStagesProgress: (stages) => {
        const s5 = stages[4];
        if (s5?.detail) stage5Logs.push(s5.detail);
      },
      adapters: {
        resolveVideoPath: async () => fakeVideo,
        resolveOptionalAudioPath: async () => null,
        probeVideo: async () => ({
          durationSec: 360,
          width: 720,
          height: 1280,
          fps: 24,
          hasAudio: true
        }),
        extractVideoWindow: async (_src, _w, dest) => {
          fs.writeFileSync(dest, 'win');
          return dest;
        },
        detectShotCuts: async () => [0, 15, 30, 45, 60, 75, 90],
        generateJsonWithVideo: async (prompt) => {
          if (prompt.includes('Scene Observer')) {
            // Return 15 dense 6s dialogue-rich beats per 90s window (60 beats total)
            return JSON.stringify({
              summary: 'Dense dialogue window.',
              beats: Array.from({ length: 15 }, (_, i) => ({
                relStartSec: i * 6,
                relEndSec: (i + 1) * 6,
                visualAction: `Action shot #${i + 1}`,
                dialogueOrSound: `Character reveals clue #${i + 1} during conversation`,
                importance: 'high'
              }))
            });
          }
          return JSON.stringify({ matches: [] });
        },
        generateJsonText: async (prompt) => {
          if (prompt.includes('Master Story Architect')) {
            return JSON.stringify({
              suggestedTitle: '၆ မိနစ် ဇာတ်လမ်းအပြည့်',
              masterSummary: 'Complete 6-minute thriller with tense middle confrontations.'
            });
          }
          const chunkMatch = prompt.match(/writing CHUNK (\d+)\/(\d+)/);
          if (chunkMatch) {
            seenChunkPrompts.push(prompt);
            const chunkIdx = Number(chunkMatch[1]);
            const winMatch = prompt.match(/CHUNK WINDOW:\s*([0-9.]+)s to ([0-9.]+)s/);
            const winStart = winMatch ? Number(winMatch[1]) : (chunkIdx - 1) * 90;
            const winEnd = winMatch ? Number(winMatch[2]) : chunkIdx * 90;
            const count = 19; // 4 * 19 = 76 sentences cleanly inside 360s bounds
            const span = Math.max(1, winEnd - winStart);
            return JSON.stringify({
              sentences: Array.from({ length: count }, (_, i) => ({
                index: i + 1,
                text: `အပိုင်း ${chunkIdx} စကားပြော ${i + 1} မှာ ဇာတ်ကောင်က အရေးကြီးအချက်ကို ပြောပြလိုက်ပါတယ်။`,
                refSec: Number((winStart + ((i + 0.5) * span) / count).toFixed(2)),
                visualHint: `Chunk ${chunkIdx} beat ${i + 1}`
              }))
            });
          }
          if (prompt.includes('Original Recap Script Editor')) {
            const curMatch = prompt.match(/CURRENT SENTENCE:\s*\n"([^"]+)"/);
            return JSON.stringify({
              text: curMatch ? curMatch[1] : 'ဇာတ်ကောင်က ရှေ့ဆက်လှုပ်ရှားသွားပါတယ်။'
            });
          }
          return JSON.stringify({ matches: [] });
        },
        synthesizeSentenceVoiceover: async ({ destWavPath }) => {
          fs.writeFileSync(destWavPath, 'wav');
          return { wavPath: destWavPath, durationSec: 4.5 };
        },
        applyTempoToAudio: async (_inWav, outWav) => {
          fs.writeFileSync(outWav, 'wav');
          return { wavPath: outWav, durationSec: 4.7 };
        },
        assembleVoiceoverMaster: async (_clips, outWav) => {
          fs.writeFileSync(outWav, 'master');
          return { wavPath: outWav, durationSec: 360 };
        },
        renderFinalVideo: async ({ outputVideoPath }) => {
          fs.writeFileSync(outputVideoPath, 'mp4');
          return outputVideoPath;
        }
      }
    });

    assert.equal(res.success, true, `Expected 6-minute worker pipeline success, got error: ${res.errors.join('; ')}`);
    assert.equal(seenChunkPrompts.length, 4, `Expected 4 sequential Stage 4 chunk prompts, got ${seenChunkPrompts.length}`);

    // Verify rolling tail continuity: Chunk 2 gets Chunk 1's last sentence, Chunk 3 gets Chunk 2's, Chunk 4 gets Chunk 3's
    assert.ok(seenChunkPrompts[1].includes('အပိုင်း 1 စကားပြော 19'), 'Chunk 2 must bridge from Chunk 1 last sentence');
    assert.ok(seenChunkPrompts[2].includes('အပိုင်း 2 စကားပြော 19'), 'Chunk 3 must bridge from Chunk 2 last sentence');
    assert.ok(seenChunkPrompts[3].includes('အပိုင်း 3 စကားပြော 19'), 'Chunk 4 must bridge from Chunk 3 last sentence');

    // Verify full beginning-to-end coverage with dense middle coverage (90s..270s)
    assert.ok(res.sentences.length >= 65, `Expected full 6-minute script (>=65 sentences), got ${res.sentences.length}`);
    assert.ok(res.sentences[0].refSec < 15, `Opening should start near 0s, got ${res.sentences[0].refSec}s`);
    assert.ok(
      res.sentences[res.sentences.length - 1].refSec > 345,
      `Ending should reach near 360s, got ${res.sentences[res.sentences.length - 1].refSec}s`
    );
    const middleCount = res.sentences.filter((s) => s.refSec >= 90 && s.refSec <= 270).length;
    assert.ok(middleCount >= 30, `Middle 90s-270s must not be skipped (got ${middleCount} sentences)`);
    assert.ok(
      stage5Logs.some((log) => log.includes('across 4 focused chunks')),
      `Expected Stage 5 completion log to report 4 focused chunks, saw: ${stage5Logs.join(' | ')}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveFfmpegRenderSpeedProfile & buildDirectContiguousVideoFilter safely accelerate real FFmpeg renders without errors', async () => {
  // 1) Multi-core safe thread scaling (caps single_pass at 8, splits parallel_segment cleanly)
  const sp4 = resolveFfmpegRenderSpeedProfile({ mode: 'single_pass', cpuCount: 4 });
  assert.equal(sp4.threads, 4);
  assert.equal(sp4.filterThreads, 4);
  assert.equal(sp4.preset, 'superfast');

  const sp32 = resolveFfmpegRenderSpeedProfile({ mode: 'single_pass', cpuCount: 32, outputHD: true });
  assert.equal(sp32.threads, 8, 'Must cap threads at 8 to prevent libx264 OOM on huge hosts');
  assert.equal(sp32.filterThreads, 4);
  assert.equal(sp32.maxrate, '7M');

  const seg4 = resolveFfmpegRenderSpeedProfile({ mode: 'parallel_segment', cpuCount: 4 });
  assert.equal(seg4.threads, 2);
  assert.equal(seg4.preset, 'ultrafast');

  const seg8 = resolveFfmpegRenderSpeedProfile({ mode: 'parallel_segment', cpuCount: 8 });
  assert.equal(seg8.threads, 4);
  assert.equal(seg8.preset, 'ultrafast');

  // 2) Direct contiguous filter skips redundant scale+pad when source matches workDims
  const sameSizeFilter = buildDirectContiguousVideoFilter({
    safeFps: 24,
    targetDurationSec: 120,
    probeWidth: 720,
    probeHeight: 1280,
    workWidth: 720,
    workHeight: 1280,
    outputLabel: '[vdirect]'
  });
  assert.ok(!sameSizeFilter.includes(',scale='), 'Same-size source must skip redundant scale filter');
  assert.ok(!sameSizeFilter.includes(',pad='), 'Same-size source must skip redundant pad filter');

  const downscaleFilter = buildDirectContiguousVideoFilter({
    safeFps: 24,
    targetDurationSec: 120,
    probeWidth: 1080,
    probeHeight: 1920,
    workWidth: 720,
    workHeight: 1280,
    outputLabel: '[vdirect]'
  });
  assert.ok(downscaleFilter.includes('scale=720:1280:force_original_aspect_ratio=decrease:flags=fast_bilinear'));

  // 3) Real FFmpeg execution test with optimized flags + direct contiguous filter + blur-pad edit filter
  const { execFileSync } = await import('node:child_process');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttak-fast-render-'));
  const srcMp4 = path.join(tmpDir, 'src.mp4');
  const outMp4 = path.join(tmpDir, 'out.mp4');
  try {
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1.5:size=720x1280:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest',
      srcMp4
    ]);

    const directFilter = buildDirectContiguousVideoFilter({
      safeFps: 24,
      targetDurationSec: 1.5,
      probeWidth: 720,
      probeHeight: 1280,
      workWidth: 720,
      workHeight: 1280,
      outputLabel: '[vdirect]'
    });
    const editPlan = buildOriginalRecapVideoEditFilters(
      720,
      1280,
      { aspectRatio: '9:16', fitMode: 'pad' },
      '[vdirect]'
    );
    const speed = resolveFfmpegRenderSpeedProfile({
      mode: 'single_pass',
      cpuCount: os.cpus().length
    });
    const fullFilter = [directFilter, ...editPlan.filterGraphParts].join(';');

    await runFfmpegWithProgress(
      [
        '-y',
        '-threads', String(speed.threads),
        '-filter_complex_threads', String(speed.filterThreads),
        '-i', srcMp4,
        '-filter_complex', fullFilter,
        '-map', editPlan.outputLabel,
        '-map', '0:a',
        '-c:v', 'libx264',
        '-preset', speed.preset,
        '-crf', speed.crf,
        '-maxrate', speed.maxrate,
        '-bufsize', speed.bufsize,
        '-pix_fmt', 'yuv420p',
        '-threads', String(speed.threads),
        '-c:a', 'aac', '-b:a', '160k',
        '-movflags', '+faststart',
        '-shortest',
        outMp4
      ],
      { totalDurationSec: 1.5 }
    );

    assert.equal(fs.existsSync(outMp4), true);
    assert.ok(fs.statSync(outMp4).size > 2048, 'Expected valid non-empty fast-rendered MP4');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pro Director A/V sync locks Original timeline to refSec without drift, enforces exact slot pad/trim, resets non-zero video PTS, and blocks out-of-order Scene Match', () => {
  // 1) Uneven 6-minute (360s) movie: sparse 0:00-1:30 action, dense 1:30-3:00 dialogue, medium 3:00-6:00 ending
  const refSecs: number[] = [
    // Sparse opening (0:00 - 1:30)
    8, 35, 68,
    // Dense middle dialogue cluster (1:30 - 3:00)
    91, 96, 101, 106, 111, 116, 121, 126, 131, 136, 141, 146, 151, 156, 161, 166, 171, 176,
    // Medium closing (3:00 - 6:00)
    195, 212, 230, 248, 266, 284, 302, 320, 336, 350
  ];
  const sentences = refSecs.map((refSec, idx) => ({
    index: idx + 1,
    text: `ဇာတ်ဝင်ခန်းအမှတ် ${idx + 1} ဖြစ်ပါတယ်။`,
    refSec,
    visualHint: `Scene at ${refSec}s`
  }));
  // Each spoken sentence is ~4.5s naturally (total raw ~139.5s across a 360s movie)
  const rawVoiceDurationsSec = refSecs.map(() => 4.5);

  const plan = buildOriginalFullDurationPlan({
    sentences,
    rawVoiceDurationsSec,
    sourceDurationSec: 360.0
  });

  assert.equal(plan.slots.length, sentences.length);
  assert.ok(
    Math.abs(plan.totalSlotDurationSec - 360.0) <= 0.01,
    `Expected exact 360.0s total slot duration, got ${plan.totalSlotDurationSec}s`
  );
  assert.equal(plan.slots[0].visualStartSec, 0);
  assert.ok(
    Math.abs(plan.slots[plan.slots.length - 1].visualEndSec - 360.0) <= 0.01,
    `Last slot must reach exact 360.0s, got ${plan.slots[plan.slots.length - 1].visualEndSec}s`
  );

  // Verify contiguous slots with zero gaps/overlaps and tight refSec locking across the entire 6-minute movie
  for (let i = 0; i < plan.slots.length; i++) {
    const slot = plan.slots[i];
    if (i > 0) {
      const prev = plan.slots[i - 1];
      assert.ok(
        Math.abs(slot.visualStartSec - prev.visualEndSec) <= 0.002,
        `Slot #${i + 1} must be contiguous with slot #${i}: prevEnd=${prev.visualEndSec}, start=${slot.visualStartSec}`
      );
    }
    assert.ok(slot.voiceStartSec >= slot.visualStartSec - 0.002);
    assert.ok(slot.voiceEndSec <= slot.visualEndSec + 0.002);
    const refSec = refSecs[i];
    const voiceMid = (slot.voiceStartSec + slot.voiceEndSec) / 2;
    assert.ok(
      Math.abs(voiceMid - refSec) <= 6.0,
      `Sentence #${i + 1} (refSec=${refSec}s) drifted off scene! voice=${slot.voiceStartSec}..${slot.voiceEndSec}s (mid=${voiceMid.toFixed(1)}s)`
    );
  }

  // Spot check the 1:31 transition (index 3, refSec=91s) — old naive algorithm drifted this to ~0:20!
  const burstStartSlot = plan.slots[3];
  assert.ok(
    burstStartSlot.voiceStartSec >= 85 && burstStartSlot.voiceStartSec <= 94,
    `Expected 1:31 (91s) dialogue burst to start right around 85-94s, got ${burstStartSlot.voiceStartSec}s`
  );

  // Spot check the 5:50 climax (last sentence, refSec=350s)
  const finalSlot = plan.slots[plan.slots.length - 1];
  assert.ok(
    finalSlot.voiceStartSec >= 344 && finalSlot.voiceStartSec <= 354,
    `Expected 5:50 (350s) climax to speak near 344-354s, got ${finalSlot.voiceStartSec}s`
  );

  // 2) buildOriginalClipTimingFilter MUST ALWAYS emit sample-exact apad=whole_dur + atrim=0 even when tempo=1 & zero silence
  const exactFilter = buildOriginalClipTimingFilter({
    sentenceIndex: 1,
    visualStartSec: 0,
    visualEndSec: 5.0,
    slotDurationSec: 5.0,
    voiceStartSec: 0,
    voiceEndSec: 5.0,
    spokenDurationSec: 5.0,
    rawVoiceDurationSec: 5.0,
    tempoRatio: 1.0,
    preSilenceSec: 0,
    postSilenceSec: 0
  });
  assert.ok(exactFilter, 'Must never return null so every concatenated WAV clip is sample-exact');
  assert.ok(exactFilter.includes('apad=whole_dur=5.000'), `Expected apad=whole_dur=5.000, got ${exactFilter}`);
  assert.ok(exactFilter.includes('atrim=0:5.000'), `Expected atrim=0:5.000, got ${exactFilter}`);
  assert.ok(exactFilter.includes('asetpts=PTS-STARTPTS'), `Expected asetpts=PTS-STARTPTS, got ${exactFilter}`);

  // 3) buildDirectContiguousVideoFilter MUST reset non-zero video PTS BEFORE tpad and fps
  const directVf = buildDirectContiguousVideoFilter({
    safeFps: 24,
    targetDurationSec: 360,
    probeWidth: 720,
    probeHeight: 1280,
    workWidth: 720,
    workHeight: 1280,
    outputLabel: '[vdirect]'
  });
  assert.ok(
    directVf.startsWith('[0:v]setpts=PTS-STARTPTS,tpad='),
    `Direct contiguous filter must reset PTS before tpad/fps to prevent non-zero start_time shift: ${directVf}`
  );

  // 4) validateSceneMatchCandidate rejects backwards jumps and wildly off-anchor AI scene matches
  const clipDurationSec = 180;
  // Valid chronological match anchored near refSec=60s
  const validCandidate = validateSceneMatchCandidate({
    sentenceIndex: 5,
    relStartSec: 57,
    relEndSec: 63,
    windowStartSec: 0,
    clipDurationSec,
    alreadyUsedAbsRanges: [],
    batchUsedAbsRanges: [],
    lowImportanceAbsRanges: [],
    requiredDurationSec: 5.0,
    refSec: 60.0,
    minChronologicalAbsStartSec: 52.0
  });
  assert.equal(validCandidate.valid, true, 'Expected valid chronological anchored match');

  // Backwards jump (earlier than previous accepted scene 52s -> e.g. 30s) must be rejected
  const backwardsCandidate = validateSceneMatchCandidate({
    sentenceIndex: 6,
    relStartSec: 30,
    relEndSec: 36,
    windowStartSec: 0,
    clipDurationSec,
    alreadyUsedAbsRanges: [],
    batchUsedAbsRanges: [],
    lowImportanceAbsRanges: [],
    requiredDurationSec: 5.0,
    refSec: 60.0,
    minChronologicalAbsStartSec: 52.0
  });
  assert.equal(backwardsCandidate.valid, false, 'Must reject backwards chronological scene jump');

  // Wildly off-anchor jump (refSec=60s but AI picked 125s -> 65s drift!) must be rejected
  const driftedCandidate = validateSceneMatchCandidate({
    sentenceIndex: 7,
    relStartSec: 125,
    relEndSec: 131,
    windowStartSec: 0,
    clipDurationSec,
    alreadyUsedAbsRanges: [],
    batchUsedAbsRanges: [],
    lowImportanceAbsRanges: [],
    requiredDurationSec: 5.0,
    refSec: 60.0,
    minChronologicalAbsStartSec: 52.0
  });
  assert.equal(driftedCandidate.valid, false, 'Must reject wildly off-anchor AI scene match (>18s from refSec)');
});

test('sanitizeOriginalRecapInputForTier coerces Free tier inputs while leaving Paid inputs intact', () => {
  const paidInput = {
    videoInput: '/tmp/v.mp4',
    category: 'Movie / Series' as const,
    targetLanguage: 'English',
    subtitleLanguage: 'Thai',
    scriptStyle: 'Fast Recap' as const,
    narrationTone: 'Dramatic' as const,
    targetLength: 'Long' as const,
    targetDurationSec: 360,
    voiceId: 'kore',
    watermarkImagePath: '/tmp/logo.png',
    seriesContinuity: {
      partNumber: 2,
      seriesTitle: 'Part 2 Movie',
      previousPartSummary: 'Prev summary'
    },
    editSettings: {
      aspectRatio: '9:16' as const,
      fitMode: 'pad' as const,
      outputHD: true,
      zoom: true,
      mirror: true,
      crop: true,
      grain: true,
      subtitleFontStyle: 'Pyidaungsu' as const,
      watermarkText: {
        enabled: true,
        text: '@Channel',
        sizePx: 20,
        opacity: 80,
        pos: 'tr' as const,
        moving: false
      },
      brandLogo: {
        enabled: true,
        dataUrl: 'data:image/png;base64,ABC',
        sizePx: 60,
        opacity: 90,
        pos: 'tl' as const
      },
      timedBlurs: [{ id: 'b1', startSec: 0, endSec: 5, x: 10, y: 10, width: 20, height: 10, blurStrength: 20 }],
      timedTexts: [{ id: 't1', startSec: 0, endSec: 5, text: 'Txt', x: 50, y: 20, fontSize: 24, color: '#FFFFFF', bgColor: '#000000' }]
    }
  };

  const freeClean = sanitizeOriginalRecapInputForTier(paidInput, true);
  assert.equal(freeClean.targetLanguage, 'Burmese');
  assert.equal(freeClean.subtitleLanguage, 'Burmese');
  assert.equal(freeClean.targetLength, 'Medium');
  assert.equal(freeClean.targetDurationSec, 150);
  assert.equal(freeClean.voiceId, 'male');
  assert.equal(freeClean.watermarkImagePath, undefined);
  assert.equal(freeClean.seriesContinuity, undefined);
  assert.equal(freeClean.editSettings?.outputHD, false);
  assert.equal(freeClean.editSettings?.zoom, false);
  assert.equal(freeClean.editSettings?.mirror, true);
  assert.equal(freeClean.editSettings?.subtitleFontStyle, 'Yati_Round');
  assert.equal(freeClean.editSettings?.watermarkText?.enabled, false);
  assert.equal(freeClean.editSettings?.brandLogo?.enabled, false);
  assert.deepEqual(freeClean.editSettings?.timedBlurs, []);
  assert.deepEqual(freeClean.editSettings?.timedTexts, []);

  const paidClean = sanitizeOriginalRecapInputForTier(paidInput, false);
  assert.equal(paidClean.targetLanguage, 'English');
  assert.equal(paidClean.targetLength, 'Long');
  assert.equal(paidClean.targetDurationSec, 360);
  assert.equal(paidClean.voiceId, 'kore');
  assert.equal(paidClean.seriesContinuity?.partNumber, 2);
  assert.equal(paidClean.editSettings?.outputHD, true);
  assert.equal(paidClean.editSettings?.zoom, true);
});
