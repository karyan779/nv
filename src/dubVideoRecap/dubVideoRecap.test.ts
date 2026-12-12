import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  DUB_VIDEO_RECAP_DISPLAY_NAME,
  DUB_VIDEO_RECAP_FEATURE_ID,
  DUB_PROMPT_VERSIONS,
  DEFAULT_DUB_EDIT_SETTINGS,
  DEFAULT_DUB_VOICE_CONFIG,
  sanitizeDubEditSettingsForTier,
  type DubTranscriptSegment,
  type DubVideoRecapJobRecord
} from './types';
import { resolveDubJobStorageMode, toPublicJobSnapshot } from './dubVideoRecapRouter';
import {
  EXAMPLE_MYANMAR_SRT_SAMPLE,
  MASTER_MYANMAR_SRT_RECAP_PROMPT,
  formatSegmentsBackToSrt,
  parseSrtToDubScriptSegments,
  sanitizeMyanmarTtsSrtText
} from './srtPromptStudio';
import {
  POST_RENDER_RATIO_OPTIONS,
  applyPostRenderAspectRatio,
  applyPostRenderIntroThumbnail,
  buildPostRenderExportBaseName
} from './postRenderSettings';
import {
  buildOriginalRecapResizeExportPlan,
  buildSubtitleAssText,
  clampAssSubtitlePosY,
  resolveVideoEditContentRect,
  wrapSubtitleTextForAss
} from '../originalRecapAutoFlow/promptsAndRules';
import { measureOriginalRecapCueBoxesWithPango } from '../originalRecapAutoFlow/originalRecapService';
import {
  formatDubInputLine,
  formatDubInputLines,
  buildRetellRecapPrompt,
  buildTranslateDubPrompt,
  buildDirectVideoScriptPrompt,
  buildRepairScriptPrompt,
  buildShortenLinePrompt,
  buildScriptReviewPrompt
} from './prompts';
import {
  validateDubScriptJsonResponse,
  mergeScriptPreservingLocked,
  buildTranscriptBatches,
  fillRetellVisualGapSegments,
  salvageUnrepairedScriptLines,
  generateSrtFromScript,
  generateVttFromScript,
  planLongVideoParts,
  LONG_VIDEO_THRESHOLD_MS,
  LONG_VIDEO_PART_DURATION_MS,
  LONG_VIDEO_OVERLAP_MS
} from './validation';
import { DubSecureKeyStore, MAX_GEMINI_POOL_KEYS } from './secureKeyStore';
import {
  normalizeAssemblyAiTranscript,
  resolveAssemblyAiSpeechModels
} from './assemblyAiProvider';
import {
  executeDubGeminiCall,
  getConfiguredDubGeminiModels,
  resolveModelOrder
} from './geminiScriptProvider';
import { DubVideoRecapJobStore } from './jobStore';
import {
  buildAutoCutRecapTimelinePlan,
  computeRatioSafeSubtitleLayout,
  inspectSourceMedia,
  extractAudioTrackForAssemblyAi,
  prependIntroThumbnailToMp4,
  renderDubVideoProject,
  resolveVoiceSyncedScript,
  verifyRenderedMp4
} from './mediaRenderer';
import {
  assembleAlignedMasterNarration,
  createUnifiedDubTtsProvider,
  resolveDubVoiceOption,
  shouldReuseCachedVoiceClip
} from './ttsAndAligner';
import { VOICE_OPTIONS } from '../utils/recapEngine';

const execFileAsync = promisify(execFile);

const SAMPLE_SEGMENTS: DubTranscriptSegment[] = [
  {
    id: 0,
    startMs: 0,
    endMs: 2400,
    durationMs: 2400,
    speaker: 'A',
    text: 'He walks into the dark room.',
    confidence: 0.96,
    words: []
  },
  {
    id: 1,
    startMs: 2400,
    endMs: 5600,
    durationMs: 3200,
    speaker: 'B',
    text: 'Nobody expected the door to lock behind him.',
    confidence: 0.94,
    words: []
  }
];

test('Exact feature display name, ID, and prompt input line format', () => {
  assert.equal(DUB_VIDEO_RECAP_DISPLAY_NAME, 'Dub Video — RECAP LONG');
  assert.equal(DUB_VIDEO_RECAP_FEATURE_ID, 'DUB_VIDEO_RECAP');

  const line0 = formatDubInputLine(SAMPLE_SEGMENTS[0]);
  assert.equal(line0, 'ID: 0 | Duration: 2.4s | Text: "He walks into the dark room."');

  const combined = formatDubInputLines(SAMPLE_SEGMENTS);
  assert.ok(combined.includes('ID: 0 | Duration: 2.4s | Text: "He walks into the dark room."'));
  assert.ok(
    combined.includes('ID: 1 | Duration: 3.2s | Text: "Nobody expected the door to lock behind him."')
  );
});

test('Verbatim SCRIPT PROMPT 1 (RETELL), SCRIPT PROMPT 2 (TRANSLATE), Direct Video, Repair, Shorten, Review', () => {
  const retell = buildRetellRecapPrompt(SAMPLE_SEGMENTS, {
    storyNotes: 'Detective enters basement',
    characterGlossary: 'Min Min = Detective'
  });
  assert.ok(retell.includes('You have watched this whole drama. Now you are telling it to a close friend, SCENE BY SCENE'));
  assert.ok(retell.includes('SCRIPT RULE (HARD rule)'));
  assert.ok(retell.includes('ID: 0 | Duration: 2.4s | Text: "He walks into the dark room."'));
  assert.ok(retell.includes('Detective enters basement'));

  const translate = buildTranslateDubPrompt(SAMPLE_SEGMENTS, {
    sourceLanguage: 'English',
    syllablesPerSecond: 3.0
  });
  assert.ok(translate.includes('You are a professional dubbing translator for movie-recap narration.'));
  assert.ok(translate.includes('Translate English subtitles into natural SPOKEN Burmese.'));
  assert.ok(translate.includes('Use approximately 3 syllables per second.') || translate.includes('Use approximately 3.0 syllables per second.'));

  const directVideo = buildDirectVideoScriptPrompt({
    mode: 'RETELL',
    sourceLanguage: 'en',
    syllablesPerSecond: 3.0,
    inputTimelineSegments: SAMPLE_SEGMENTS
  });
  assert.ok(directVideo.includes('A video file has been uploaded with this request.'));
  assert.ok(directVideo.includes('Dub Video — RECAP LONG'));

  const repair = buildRepairScriptPrompt([SAMPLE_SEGMENTS[0]], '{"translations":[]}');
  assert.ok(repair.includes('Repair only the invalid translation items. Return valid JSON only.'));

  const shorten = buildShortenLinePrompt('သူက အရမ်းရှည်လျားတဲ့ စကားတစ်ခွန်းကို ပြောလိုက်ပါတယ်', 2.5, 3.0);
  assert.ok(shorten.includes('Shorten the Burmese line so it can be spoken within 2.5 seconds'));

  const review = buildScriptReviewPrompt(
    SAMPLE_SEGMENTS.map((s) => ({
      id: s.id,
      startMs: s.startMs,
      endMs: s.endMs,
      durationMs: s.durationMs,
      text: 'သူက အမှောင်ခန်းထဲ ဝင်သွားတယ်'
    })),
    SAMPLE_SEGMENTS
  );
  assert.ok(review.includes('Review the Burmese dubbing script for invented facts, early spoilers'));
});

test('14-Rule Burmese JSON Validator rejects English, digits, markdown, missing/duplicate IDs and preserves locked lines', () => {
  const validRaw = JSON.stringify({
    storyNotes: 'ဇာတ်လမ်းအစ',
    translations: [
      { id: 0, text: 'သူက အမှောင်ခန်းထဲ ဝင်သွားတယ်' },
      { id: 1, text: 'တံခါးပိတ်သွားမယ်လို့ ဘယ်သူမှ မထင်ထားဘူး' }
    ]
  });
  const okRes = validateDubScriptJsonResponse(validRaw, SAMPLE_SEGMENTS);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.validItems.length, 2);
  assert.equal(okRes.invalidIds.length, 0);
  assert.equal(okRes.missingIds.length, 0);

  const badRaw = JSON.stringify({
    translations: [
      { id: 0, text: 'He ဝင်သွားတယ်' },
      { id: 1, text: 'တံခါး 2 ချပ် ပိတ်သွားတယ်' }
    ]
  });
  const badRes = validateDubScriptJsonResponse(badRaw, SAMPLE_SEGMENTS);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.validItems.length, 0);
  assert.equal(badRes.invalidIds.length, 2);

  const existing = [
    {
      id: 0,
      startMs: 0,
      endMs: 2400,
      durationMs: 2400,
      text: 'လော့ခ်ချထားတဲ့ စာကြောင်း',
      locked: true
    }
  ];
  const merged = mergeScriptPreservingLocked(SAMPLE_SEGMENTS, existing, [
    { id: 0, startMs: 0, endMs: 2400, durationMs: 2400, text: 'အသစ်ပြောင်းချင်တဲ့ စာကြောင်း' },
    { id: 1, startMs: 2400, endMs: 5600, durationMs: 3200, text: 'တံခါးပိတ်သွားမယ်လို့ မထင်ထားဘူး' }
  ]);
  assert.equal(merged[0].text, 'လော့ခ်ချထားတဲ့ စာကြောင်း');
  assert.equal(merged[0].locked, true);
  assert.equal(merged[1].text, 'တံခါးပိတ်သွားမယ်လို့ မထင်ထားဘူး');
});

test('AssemblyAI transcript normalization preserves utterances, speakers, timestamps, and word arrays', () => {
  const normalized = normalizeAssemblyAiTranscript({
    id: 'tr_abc_123',
    language_code: 'en',
    audio_duration: 6.5,
    utterances: [
      {
        start: 100,
        end: 2100,
        speaker: 'A',
        text: 'Hello world',
        confidence: 0.95,
        words: [
          { text: 'Hello', start: 100, end: 900, confidence: 0.96, speaker: 'A' },
          { text: 'world', start: 950, end: 2100, confidence: 0.94, speaker: 'A' }
        ]
      }
    ]
  });
  assert.equal(normalized.id, 'tr_abc_123');
  assert.equal(normalized.language, 'en');
  assert.equal(normalized.durationMs, 6500);
  assert.equal(normalized.segments.length, 1);
  assert.equal(normalized.segments[0].id, 0);
  assert.equal(normalized.segments[0].speaker, 'A');
  assert.equal(normalized.segments[0].durationMs, 2000);
  assert.equal(normalized.segments[0].words.length, 2);

  assert.deepEqual(resolveAssemblyAiSpeechModels(undefined), ['universal-2']);
  assert.deepEqual(resolveAssemblyAiSpeechModels('universal'), ['universal-2']);
  assert.deepEqual(resolveAssemblyAiSpeechModels('universal-3-5-pro, universal-2'), [
    'universal-3-5-pro',
    'universal-2'
  ]);

  // Smooth APK-style Retell grouping: tiny 0.5s orphan ("你") & broken mid-sentence split ("听" / "见") merge cleanly
  const grouped = normalizeAssemblyAiTranscript({
    id: 'tr_group_1',
    language_code: 'zh',
    audio_duration: 18,
    utterances: [
      { start: 0, end: 500, speaker: 'A', text: '你', confidence: 0.9, words: [] },
      { start: 550, end: 4800, speaker: 'A', text: '还愣着干什么？把他弄回去。', confidence: 0.94, words: [] },
      { start: 5200, end: 9500, speaker: 'B', text: '哼！洪掌门，今天的事儿出了这条街，我不想再听', confidence: 0.93, words: [] },
      { start: 9650, end: 13200, speaker: 'B', text: '见，一个字都不会传出去。', confidence: 0.95, words: [] }
    ]
  });
  assert.equal(grouped.segments.length, 2);
  assert.ok(grouped.segments[0].text.includes('你') && grouped.segments[0].text.includes('把他弄回去'));
  assert.ok(grouped.segments[1].text.includes('听') && grouped.segments[1].text.includes('见'));
  assert.ok(grouped.segments.every((s) => s.durationMs >= 2000));
});

test('DubSecureKeyStore encrypts keys at rest, rejects empty/duplicate keys, masks output, and caps pool at 10', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_vault_test_'));
  try {
    const vaultPath = path.join(tmpDir, 'vault.enc');
    const store = new DubSecureKeyStore(vaultPath);

    const aaiRaw = 'aai_super_secret_test_key_987654321';
    const pubAai = store.setAssemblyAiKey('user_1', aaiRaw);
    assert.equal(pubAai.hasKey, true);
    assert.notEqual(pubAai.maskedKey, aaiRaw);

    const rawDiskContent = fs.readFileSync(vaultPath, 'utf8');
    assert.equal(rawDiskContent.includes(aaiRaw), false);

    assert.throws(() => store.addGeminiPoolKey('user_1', '   '));
    store.addGeminiPoolKey('user_1', 'AIzaSyTestKey0000000001');
    assert.throws(() => store.addGeminiPoolKey('user_1', 'AIzaSyTestKey0000000001'));

    for (let i = 2; i <= MAX_GEMINI_POOL_KEYS; i++) {
      store.addGeminiPoolKey('user_1', `AIzaSyTestKey000000000${i}`);
    }
    assert.equal(store.getGeminiPoolPublic('user_1').length, MAX_GEMINI_POOL_KEYS);
    assert.throws(() => store.addGeminiPoolKey('user_1', 'AIzaSyTestKeyOverflow11'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Gemini model selector: Manual strictly never switches models; Auto uses configured fallback order', () => {
  const configured = getConfiguredDubGeminiModels();
  assert.ok(configured.length >= 2);
  for (const m of configured) {
    assert.equal(m.id.includes('1.5'), false);
    assert.equal(m.id.includes('2.0'), false);
  }

  const manualOrder = resolveModelOrder('manual', configured[1].id, false);
  assert.deepEqual(manualOrder.models, [configured[1].id]);

  const autoOrder = resolveModelOrder('auto', configured[0].id, false);
  assert.equal(autoOrder.models[0], configured[0].id);
  assert.ok(autoOrder.models.length > 1);
});

test('Long-video part planner (20m threshold, 25m parts, 3s overlap) and SRT/VTT generation', () => {
  const shortParts = planLongVideoParts(15 * 60 * 1000);
  assert.equal(shortParts.length, 1);
  assert.equal(shortParts[0].trimOverlapStartMs, 0);

  const longParts = planLongVideoParts(60 * 60 * 1000);
  assert.ok(60 * 60 * 1000 >= LONG_VIDEO_THRESHOLD_MS);
  assert.equal(longParts.length, 3);
  assert.equal(longParts[0].startMs, 0);
  assert.equal(longParts[0].endMs, LONG_VIDEO_PART_DURATION_MS);
  assert.equal(longParts[1].startMs, LONG_VIDEO_PART_DURATION_MS - LONG_VIDEO_OVERLAP_MS);
  assert.equal(longParts[1].trimOverlapStartMs, LONG_VIDEO_OVERLAP_MS);

  const srt = generateSrtFromScript([
    { id: 0, startMs: 500, endMs: 2500, durationMs: 2000, text: 'မင်္ဂလာပါ' }
  ]);
  assert.ok(srt.includes('00:00:00,500 --> 00:00:02,500'));
  assert.ok(srt.includes('မင်္ဂလာပါ'));

  const vtt = generateVttFromScript([
    { id: 0, startMs: 500, endMs: 2500, durationMs: 2000, text: 'မင်္ဂလာပါ' }
  ]);
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.ok(vtt.includes('00:00:00.500 --> 00:00:02.500'));
});

test('Transcript batching splits long transcripts cleanly', () => {
  const many: DubTranscriptSegment[] = Array.from({ length: 65 }, (_, i) => ({
    id: i,
    startMs: i * 1000,
    endMs: (i + 1) * 1000,
    durationMs: 1000,
    speaker: 'A',
    text: `Line ${i}`,
    confidence: 0.9,
    words: []
  }));
  const batches = buildTranscriptBatches(many, 25);
  assert.equal(batches.length, 3);
  assert.equal(batches[0].length, 25);
  assert.equal(batches[1].length, 25);
  assert.equal(batches[2].length, 15);
});

test('JobStore persists records and recovers RUNNING jobs to PAUSED on restart without losing checkpoints', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_jobstore_test_'));
  try {
    const dbPath = path.join(tmpDir, 'db.json');
    const workRoot = path.join(tmpDir, 'work');
    const store1 = new DubVideoRecapJobStore(dbPath, workRoot);
    const now = Date.now();
    store1.saveJob({
      jobId: 'dvr_test_resume_1',
      userId: 'u1',
      featureId: DUB_VIDEO_RECAP_FEATURE_ID,
      createdAt: now,
      updatedAt: now,
      sourceVideoName: 'movie.mp4',
      sourceVideoPath: '/tmp/movie.mp4',
      status: 'RUNNING',
      currentStage: 'render',
      progress: 55,
      scriptStyle: 'retell',
      executionMode: 'auto',
      sourceLanguage: 'en',
      aiModelMode: 'auto',
      selectedModelId: 'gemini-4-hydrogen',
      activeModelId: 'gemini-4-hydrogen',
      provider: 'gemini',
      promptVersion: DUB_PROMPT_VERSIONS.retell,
      storyNotes: '',
      characterGlossary: '',
      directVideo: { enabled: false, uploadStatus: 'idle' },
      transcriptStatus: 'COMPLETED',
      scriptStatus: 'COMPLETED',
      scriptVersion: 1,
      script: [],
      voiceStatus: 'COMPLETED',
      voiceConfig: { ...DEFAULT_DUB_VOICE_CONFIG },
      voiceClips: [],
      editSettings: { ...DEFAULT_DUB_EDIT_SETTINGS },
      renderStatus: 'RUNNING',
      partPlan: [
        {
          partIndex: 0,
          startMs: 0,
          endMs: 1500000,
          durationMs: 1500000,
          trimOverlapStartMs: 0,
          status: 'COMPLETED',
          verified: true,
          attempts: 1,
          updatedAt: now
        },
        {
          partIndex: 1,
          startMs: 1497000,
          endMs: 3000000,
          durationMs: 1503000,
          trimOverlapStartMs: 3000,
          status: 'RUNNING',
          verified: false,
          attempts: 1,
          updatedAt: now
        }
      ],
      logs: []
    });

    const store2 = new DubVideoRecapJobStore(dbPath, workRoot);
    const recovered = store2.getJobForUser('dvr_test_resume_1', 'u1');
    assert.ok(recovered);
    assert.equal(recovered.status, 'PAUSED');
    assert.equal(recovered.partPlan[0].status, 'COMPLETED');
    assert.equal(recovered.partPlan[0].verified, true);
    assert.equal(recovered.partPlan[1].status, 'PAUSED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FFmpeg media inspection, audio extraction, and MP4 verification work on real media', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_media_test_'));
  try {
    const sampleMp4 = path.join(tmpDir, 'sample.mp4');
    const extractedMp3 = path.join(tmpDir, 'extracted.mp3');

    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-shortest',
      sampleMp4
    ]);

    const info = await inspectSourceMedia(sampleMp4);
    assert.equal(info.width, 320);
    assert.equal(info.height, 180);
    assert.equal(info.hasVideo, true);
    assert.equal(info.hasAudio, true);
    assert.ok(info.durationMs >= 1300 && info.durationMs <= 1800);

    await extractAudioTrackForAssemblyAi(sampleMp4, extractedMp3);
    assert.ok(fs.existsSync(extractedMp3));
    assert.ok(fs.statSync(extractedMp3).size > 500);

    const verified = await verifyRenderedMp4(sampleMp4);
    assert.equal(verified.valid, true);
    assert.equal(verified.hasVideo, true);
    assert.equal(verified.hasAudio, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Unified 20-voice catalog resolves all 12 Free AI + 8 Paid Pro AI voices and legacy Edge IDs', () => {
  assert.equal(VOICE_OPTIONS.length, 20);
  const freeVoices = VOICE_OPTIONS.filter((v) => v.tier === 'free');
  const proVoices = VOICE_OPTIONS.filter((v) => v.tier === 'pro');
  assert.equal(freeVoices.length, 12);
  assert.equal(proVoices.length, 8);

  for (const voice of VOICE_OPTIONS) {
    const resolved = resolveDubVoiceOption(voice.id);
    assert.equal(resolved.id, voice.id);
    assert.equal(resolved.tier, voice.tier);
  }

  const kore = resolveDubVoiceOption('kore');
  assert.equal(kore.tier, 'pro');
  assert.equal(kore.geminiVoice, 'Kore');

  const cinema = resolveDubVoiceOption('free_cinema_male');
  assert.equal(cinema.tier, 'free');
  assert.ok(Boolean(cinema.edgeFfmpegFilter));

  assert.equal(resolveDubVoiceOption('my-MM-NilarNeural').id, 'female');
  assert.equal(resolveDubVoiceOption('my-MM-ThihaNeural').id, 'male');
});

test('DEFAULT_DUB_EDIT_SETTINGS mutes original video audio cleanly by default', () => {
  assert.equal(DEFAULT_DUB_EDIT_SETTINGS.muteOriginalAudio, true);
  assert.equal(DEFAULT_DUB_EDIT_SETTINGS.originalAudioVolume, 0);
});

test('fillRetellVisualGapSegments covers silent intro, middle action gaps, and ending gaps across full video', () => {
  const speech: DubTranscriptSegment[] = [
    {
      id: 0,
      startMs: 6000,
      endMs: 9000,
      durationMs: 3000,
      speaker: 'A',
      text: 'Watch out!',
      confidence: 0.95,
      words: []
    },
    {
      id: 1,
      startMs: 22000,
      endMs: 25000,
      durationMs: 3000,
      speaker: 'B',
      text: 'Let us run.',
      confidence: 0.92,
      words: []
    }
  ];

  const filled = fillRetellVisualGapSegments(speech, 33000);
  assert.ok(filled.length >= 5);
  assert.equal(filled[0].startMs, 0);
  assert.equal(filled[0].speaker, 'SCENE');
  assert.ok(filled.some((s) => s.text === 'Watch out!' && s.startMs === 6000));
  assert.ok(filled.some((s) => s.speaker === 'SCENE' && s.startMs > 9000 && s.endMs < 22000));
  assert.ok(filled.some((s) => s.text === 'Let us run.' && s.startMs === 22000));
  assert.ok(filled[filled.length - 1].endMs === 33000);
  // Sequential IDs and non-decreasing timestamps
  for (let i = 0; i < filled.length; i++) {
    assert.equal(filled[i].id, i);
    if (i > 0) assert.ok(filled[i].startMs >= filled[i - 1].endMs);
  }

  // Empty speech transcript (100% visual video) still covers entire duration
  const silentVideo = fillRetellVisualGapSegments([], 20000);
  assert.ok(silentVideo.length >= 3);
  assert.equal(silentVideo[0].startMs, 0);
  assert.equal(silentVideo[silentVideo.length - 1].endMs, 20000);
});

test('salvageUnrepairedScriptLines rescues digits/overflow lines instead of leaving blank silent slots', () => {
  const slots = [
    { id: 0, startMs: 0, endMs: 1200, durationMs: 1200 },
    { id: 1, startMs: 1200, endMs: 3500, durationMs: 2300 },
    { id: 2, startMs: 3500, endMs: 5500, durationMs: 2000 }
  ];
  const existing = [
    { id: 0, startMs: 0, endMs: 1200, durationMs: 1200, text: 'လော့ခ်ချထားပြီးသား', locked: true },
    { id: 1, startMs: 1200, endMs: 3500, durationMs: 2300, text: '' },
    { id: 2, startMs: 3500, endMs: 5500, durationMs: 2000, text: '' }
  ];
  const raw = JSON.stringify({
    translations: [
      { id: 0, text: 'မပြောင်းရ' },
      { id: 1, text: 'သူက 2 နာရီလောက် အခန်းထဲမှာ တိတ်တဆိတ် စောင့်နေခဲ့တယ်**' },
      { id: 2, text: 'He runs out' } // pure English -> should NOT be accepted as fake Burmese
    ]
  });
  const salvaged = salvageUnrepairedScriptLines([raw], slots, existing);
  assert.equal(salvaged[0].text, 'လော့ခ်ချထားပြီးသား');
  assert.equal(salvaged[1].text, 'သူက ၂ နာရီလောက် အခန်းထဲမှာ တိတ်တဆိတ် စောင့်နေခဲ့တယ်');
  assert.equal(salvaged[2].text, '');
});

test('assembleAlignedMasterNarration mixes clips cleanly with mono format normalization', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_narration_test_'));
  try {
    const clip1 = path.join(tmpDir, 'c1.mp3');
    const clip2 = path.join(tmpDir, 'c2.mp3');
    const masterOut = path.join(tmpDir, 'master.mp3');

    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.0',
      '-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', clip1
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.0',
      '-ar', '44100', '-ac', '2', '-c:a', 'libmp3lame', clip2
    ]);

    const durMs = await assembleAlignedMasterNarration(
      [
        {
          id: 0, startMs: 0, endMs: 1000, targetDurationMs: 1000, actualDurationMs: 1000,
          audioPath: clip1, engine: 'edge_neural', voiceId: 'female', cacheFingerprint: 'a',
          status: 'COMPLETED', speedApplied: 1, paddingMs: 0, alignedStartMs: 0, alignedEndMs: 1000
        },
        {
          id: 1, startMs: 2500, endMs: 3500, targetDurationMs: 1000, actualDurationMs: 1000,
          audioPath: clip2, engine: 'edge_neural', voiceId: 'female', cacheFingerprint: 'b',
          status: 'COMPLETED', speedApplied: 1, paddingMs: 0, alignedStartMs: 2500, alignedEndMs: 3500
        }
      ],
      4000,
      masterOut,
      tmpDir
    );
    assert.ok(fs.existsSync(masterOut));
    assert.ok(durMs >= 3800);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('executeDubGeminiCall switches immediately on 503 high demand in Auto mode and retries transient 503 in Manual mode without switching models', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_gemini_503_'));
  try {
    const store = new DubSecureKeyStore(path.join(tmpDir, 'vault.enc'));
    store.addGeminiPoolKey('u_503', 'AIzaSyTestKey503One0001');
    store.addGeminiPoolKey('u_503', 'AIzaSyTestKey503Two0002');

    // Auto mode: 503 on first model -> switches right away to next model without wasting all keys
    const autoCalls: string[] = [];
    const autoRes = await executeDubGeminiCall({
      keyStore: store,
      userId: 'u_503',
      prompt: 'test',
      aiModelMode: 'auto',
      selectedModelId: 'gemini-4-hydrogen',
      expectJson: true,
      invokeModelFn: async ({ modelId }) => {
        autoCalls.push(modelId);
        if (modelId === 'gemini-4-hydrogen') {
          throw new Error('503 UNAVAILABLE: This model is currently experiencing high demand.');
        }
        return JSON.stringify({ translations: [{ id: 0, text: 'ဟုတ်ကဲ့' }] });
      }
    });
    assert.notEqual(autoRes.activeModelId, 'gemini-4-hydrogen');
    assert.equal(autoCalls.filter((m) => m === 'gemini-4-hydrogen').length, 1);

    // Manual mode: never switches models, retries transient 503 and recovers if transient clears
    let manualAttempts = 0;
    const manualRes = await executeDubGeminiCall({
      keyStore: store,
      userId: 'u_503',
      prompt: 'test',
      aiModelMode: 'manual',
      selectedModelId: 'gemini-4-hydrogen',
      expectJson: false,
      invokeModelFn: async ({ modelId }) => {
        assert.equal(modelId, 'gemini-4-hydrogen');
        manualAttempts++;
        if (manualAttempts <= 2) {
          throw new Error('503 UNAVAILABLE: temporary spike');
        }
        return 'ok';
      }
    });
    assert.equal(manualRes.activeModelId, 'gemini-4-hydrogen');
    assert.equal(manualRes.text, 'ok');
    assert.equal(manualAttempts, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveVoiceSyncedScript locks subtitle timestamps 1:1 to exact placed voice clip timings', () => {
  const script = [
    { id: 0, startMs: 0, endMs: 2000, durationMs: 2000, text: 'ပထမ စာကြောင်း' },
    { id: 1, startMs: 2100, endMs: 4000, durationMs: 1900, text: 'ဒုတိယ စာကြောင်း' }
  ];
  const clips = [
    {
      id: 0, startMs: 0, endMs: 2000, targetDurationMs: 2000, actualDurationMs: 2400,
      audioPath: '/tmp/0.mp3', engine: 'edge_neural', voiceId: 'female', cacheFingerprint: 'a',
      status: 'COMPLETED' as const, speedApplied: 1, paddingMs: 0, alignedStartMs: 0, alignedEndMs: 2400
    },
    {
      id: 1, startMs: 2100, endMs: 4000, targetDurationMs: 1900, actualDurationMs: 1800,
      audioPath: '/tmp/1.mp3', engine: 'edge_neural', voiceId: 'female', cacheFingerprint: 'b',
      status: 'COMPLETED' as const, speedApplied: 1, paddingMs: 0, alignedStartMs: 2425, alignedEndMs: 4225
    }
  ];
  const synced = resolveVoiceSyncedScript(script, clips);
  assert.equal(synced[0].startMs, 0);
  assert.equal(synced[0].endMs, 2400);
  assert.equal(synced[1].startMs, 2425);
  assert.equal(synced[1].endMs, 4225);
});

test('Dub Video Recap R2 storage mode & public snapshot expose r2OutputKey/r2OutputUrl and preserve outputMp4Url fallback', () => {
  assert.equal(resolveDubJobStorageMode({}), 'local_stream');
  assert.equal(resolveDubJobStorageMode({ r2ObjectKey: 'uploads/abc.mp4' }), 'r2_direct');
  assert.equal(resolveDubJobStorageMode({ r2OutputKey: 'outputs/out.mp4' }), 'r2_direct');

  const baseJob: DubVideoRecapJobRecord = {
    jobId: 'dvr_r2_test',
    featureId: DUB_VIDEO_RECAP_FEATURE_ID,
    userId: 'user_r2',
    status: 'COMPLETED',
    currentStage: 'export',
    progress: 100,
    sourceVideoPath: '/tmp/source.mp4',
    sourceVideoName: 'episode1.mp4',
    r2ObjectKey: 'uploads/123_episode1.mp4',
    r2OutputKey: 'outputs/456_dvr_r2_test_dub_recap.mp4',
    r2OutputUrl: 'https://cdn.example.com/outputs/456_dvr_r2_test_dub_recap.mp4',
    transcriptStatus: 'COMPLETED',
    scriptStyle: 'retell',
    executionMode: 'auto',
    sourceLanguage: 'en',
    scriptStatus: 'COMPLETED',
    scriptVersion: 1,
    script: [],
    storyNotes: '',
    characterGlossary: '',
    aiModelMode: 'auto',
    selectedModelId: 'gemini-3.1-flash-lite',
    activeModelId: 'gemini-3.1-flash-lite',
    provider: 'gemini',
    promptVersion: DUB_PROMPT_VERSIONS.retell,
    directVideo: { enabled: false, uploadStatus: 'idle' },
    voiceConfig: DEFAULT_DUB_VOICE_CONFIG,
    voiceStatus: 'COMPLETED',
    voiceClips: [],
    editSettings: DEFAULT_DUB_EDIT_SETTINGS,
    renderStatus: 'COMPLETED',
    partPlan: [],
    logs: [],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  const snap = toPublicJobSnapshot(baseJob);
  assert.equal(snap.storageMode, 'r2_direct');
  assert.equal(snap.r2OutputKey, 'outputs/456_dvr_r2_test_dub_recap.mp4');
  assert.equal(snap.r2OutputUrl, 'https://cdn.example.com/outputs/456_dvr_r2_test_dub_recap.mp4');
  // Even without local outputMp4Path, export/mp4 URL remains available for R2 fallback redirect
  assert.ok(typeof snap.outputMp4Url === 'string' && snap.outputMp4Url.includes('/export/mp4?mt='));
  // Raw local paths remain stripped
  assert.equal(snap.sourceVideoPath, 'stored');
});

test('buildAutoCutRecapTimelinePlan removes silent gaps, clamps smooth speed, and locks subtitles 1:1 to voice duration', () => {
  // Simulates a 44-second source video with 7 spoken Burmese lines totaling ~20.1s of voice
  const script = [
    { id: 0, startMs: 1200, endMs: 4200, durationMs: 3000, text: 'အဖေရေ ကျောက်ခွဲရုံကို ကယ်ဖို့ ဒီက စဖြတ်မယ်' },
    { id: 1, startMs: 7500, endMs: 12800, durationMs: 5300, text: 'ပထမတစ်ချက် ဘာမှမထွက်လို့ ဝိုင်းလှောင်ကြတယ်' },
    { id: 2, startMs: 16000, endMs: 17500, durationMs: 1500, text: 'နောက်တစ်ချက်ဖြတ်ပြီးရင် မရယ်နိုင်တော့ဘူး' },
    { id: 3, startMs: 22000, endMs: 26000, durationMs: 4000, text: 'ကျောက်ဖြတ်တာ ဖရဲသီးခွဲတာလား လှောင်ကြတယ်' },
    { id: 4, startMs: 29000, endMs: 33500, durationMs: 4500, text: 'အရှုံးပေးပြီး ပြန်တော့နှင်ပေမယ့် လက်မလျှော့ဘူး' },
    { id: 5, startMs: 36000, endMs: 39500, durationMs: 3500, text: 'ပျက်ရင် ကိုယ့်တာဝန်ပဲ ဆက်ဖြတ်ခိုင်းတယ်' },
    { id: 6, startMs: 41000, endMs: 43800, durationMs: 2800, text: 'ဒီတစ်ချက် မထွက်ရင် ဘယ်လိုဆင်းမလဲ ခဏနေဦး' }
  ];
  const voiceDurs = [2600, 3100, 2400, 2900, 3200, 2800, 3100]; // 20.1s total speech
  const clips = script.map((s, idx) => ({
    id: s.id,
    startMs: s.startMs,
    endMs: s.endMs,
    targetDurationMs: s.durationMs,
    actualDurationMs: voiceDurs[idx],
    audioPath: `/tmp/clip_${s.id}.mp3`,
    engine: 'edge_neural',
    voiceId: 'female',
    cacheFingerprint: `fp_${s.id}`,
    status: 'COMPLETED' as const,
    speedApplied: 1,
    paddingMs: 0,
    alignedStartMs: s.startMs,
    alignedEndMs: s.startMs + voiceDurs[idx]
  }));

  const plan = buildAutoCutRecapTimelinePlan(script, clips, 44_000, 180);
  assert.equal(plan.cuts.length, 7);
  assert.equal(plan.compactedScript.length, 7);
  // 20,100ms speech + 6*180ms gaps + 150ms tail = 21,330ms (~0:21 from 0:44!)
  assert.equal(plan.totalOutputMs, 21_330);

  for (let i = 0; i < plan.cuts.length; i++) {
    const c = plan.cuts[i];
    const sub = plan.compactedScript[i];
    assert.ok(c.videoSpeedFactor >= 0.72 && c.videoSpeedFactor <= 1.45);
    assert.equal(sub.startMs, c.outputStartMs);
    assert.equal(sub.endMs, c.outputEndMs);
    assert.equal(sub.durationMs, voiceDurs[i]);
    if (i > 0) {
      assert.equal(c.outputStartMs - plan.cuts[i - 1].outputEndMs, 180);
    }
  }
});

test('renderDubVideoProject with autoCutRecap compacts 12s video with silent gaps into ~4.1s locked MP4 & SRT', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_autocut_e2e_'));
  try {
    const srcVideo = path.join(tmpDir, 'source_12s.mp4');
    const masterAudio = path.join(tmpDir, 'master_12s.mp3');
    const clip0 = path.join(tmpDir, 'c0.mp3');
    const clip1 = path.join(tmpDir, 'c1.mp3');
    const clip2 = path.join(tmpDir, 'c2.mp3');

    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=12:size=320x240:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=220:duration=12',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      srcVideo
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '12',
      '-c:a', 'libmp3lame', masterAudio
    ]);
    for (const [p, freq] of [[clip0, 440], [clip1, 550], [clip2, 660]] as const) {
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=1.2`,
        '-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', p
      ]);
    }

    const inspection = await inspectSourceMedia(srcVideo, 'source_12s.mp4');
    const script = [
      { id: 0, startMs: 500, endMs: 2500, durationMs: 2000, text: 'ပထမအခန်း ဇာတ်ကြောင်း' },
      { id: 1, startMs: 5000, endMs: 6800, durationMs: 1800, text: 'ဒုတိယအခန်း ဇာတ်ကြောင်း' },
      { id: 2, startMs: 9200, endMs: 11200, durationMs: 2000, text: 'တတိယအခန်း နိဂုံး' }
    ];
    const voiceClips = [
      {
        id: 0, startMs: 500, endMs: 2500, targetDurationMs: 2000, actualDurationMs: 1200,
        audioPath: clip0, engine: 'edge_neural', voiceId: 'female', cacheFingerprint: 'a',
        status: 'COMPLETED' as const, speedApplied: 1, paddingMs: 0, alignedStartMs: 500, alignedEndMs: 1700
      },
      {
        id: 1, startMs: 5000, endMs: 6800, targetDurationMs: 1800, actualDurationMs: 1200,
        audioPath: clip1, engine: 'edge_neural', voiceId: 'female', cacheFingerprint: 'b',
        status: 'COMPLETED' as const, speedApplied: 1, paddingMs: 0, alignedStartMs: 5000, alignedEndMs: 6200
      },
      {
        id: 2, startMs: 9200, endMs: 11200, targetDurationMs: 2000, actualDurationMs: 1200,
        audioPath: clip2, engine: 'edge_neural', voiceId: 'female', cacheFingerprint: 'c',
        status: 'COMPLETED' as const, speedApplied: 1, paddingMs: 0, alignedStartMs: 9200, alignedEndMs: 10400
      }
    ];

    const rendered = await renderDubVideoProject({
      jobWorkDir: tmpDir,
      sourceVideoPath: srcVideo,
      masterNarrationPath: masterAudio,
      inspection,
      script,
      voiceClips,
      editSettings: {
        ...DEFAULT_DUB_EDIT_SETTINGS,
        burnInSubtitles: false,
        autoCutRecap: true,
        autoCutGapMs: 180
      }
    });

    assert.equal(rendered.verified, true);
    assert.ok(rendered.autoCutSummary?.enabled);
    assert.equal(rendered.autoCutSummary?.cutCount, 3);
    // 12.0s video with huge silent gaps compacted to ~4.1s (3 * 1.2s + 2 * 0.18s + 0.15s = 4.11s)
    assert.ok(rendered.outputDurationMs >= 3700 && rendered.outputDurationMs <= 4600, `Unexpected duration: ${rendered.outputDurationMs}`);

    const check = await verifyRenderedMp4(rendered.outputMp4Path);
    assert.equal(check.valid, true);

    const srtContent = fs.readFileSync(rendered.outputSrtPath, 'utf8');
    // Compacted SRT starts at 00:00:00,000 and ends around 00:00:03,960 (never at 00:00:10,400!)
    assert.ok(srtContent.includes('00:00:00,000 --> 00:00:01,200'));
    assert.ok(!srtContent.includes('00:00:09,'));
    // Temporary autocut base files cleaned up
    assert.equal(fs.existsSync(path.join(tmpDir, 'autocut_source.mp4')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'autocut_narration.mp3')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('shouldReuseCachedVoiceClip never reuses Edge Neural or legacy fallback clips when Pro AI voice is requested', () => {
  const baseClip = {
    id: 0,
    startMs: 0,
    endMs: 2000,
    targetDurationMs: 2000,
    actualDurationMs: 1800,
    audioPath: '/tmp/fake.mp3',
    voiceId: 'kore',
    cacheFingerprint: 'fp_kore_1',
    status: 'COMPLETED' as const,
    speedApplied: 1,
    paddingMs: 200,
    alignedStartMs: 0,
    alignedEndMs: 1800
  };

  // Old fallback or legacy engine MUST NOT be reused for a Pro AI voice
  assert.equal(
    shouldReuseCachedVoiceClip({
      prevClip: { ...baseClip, engine: 'edge_neural' },
      fingerprint: 'fp_kore_1',
      requestedVoiceTier: 'pro',
      isExplicitlyRequested: false,
      audioFileExists: true
    }),
    false
  );
  assert.equal(
    shouldReuseCachedVoiceClip({
      prevClip: { ...baseClip, engine: 'unified_dub_tts' },
      fingerprint: 'fp_kore_1',
      requestedVoiceTier: 'pro',
      isExplicitlyRequested: false,
      audioFileExists: true
    }),
    false
  );

  // Genuine gemini_pro clip IS reused when fingerprint matches
  assert.equal(
    shouldReuseCachedVoiceClip({
      prevClip: { ...baseClip, engine: 'gemini_pro' },
      fingerprint: 'fp_kore_1',
      requestedVoiceTier: 'pro',
      isExplicitlyRequested: false,
      audioFileExists: true
    }),
    true
  );

  // Free voice clip reuses edge_neural cleanly
  assert.equal(
    shouldReuseCachedVoiceClip({
      prevClip: { ...baseClip, voiceId: 'female', engine: 'edge_neural' },
      fingerprint: 'fp_kore_1',
      requestedVoiceTier: 'free',
      isExplicitlyRequested: false,
      audioFileExists: true
    }),
    true
  );
});

test('createUnifiedDubTtsProvider uses Gemini Pro TTS for Kore and reports fallbackReason transparently when unavailable', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_pro_tts_test_'));
  try {
    const sampleWavPath = path.join(tmpDir, 'sample_pro.wav');
    const sampleMp3Path = path.join(tmpDir, 'sample_edge.mp3');
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=520:duration=0.9',
      '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', sampleWavPath
    ]);
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=0.9',
      '-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', sampleMp3Path
    ]);
    const fakeProWav = fs.readFileSync(sampleWavPath);
    const fakeEdgeMp3 = fs.readFileSync(sampleMp3Path);

    let proCalledWithVoice = '';
    let edgeCalledCount = 0;

    const providerSuccess = createUnifiedDubTtsProvider({
      synthesizeGeminiProVoiceWav: async ({ geminiVoiceName }) => {
        proCalledWithVoice = geminiVoiceName;
        return fakeProWav;
      },
      synthesizeEdgeNeuralMp3: async () => {
        edgeCalledCount++;
        return fakeEdgeMp3;
      }
    });

    const proOut = path.join(tmpDir, 'kore_ok.mp3');
    const proRes = await providerSuccess.synthesize({
      text: 'ဒါက စမ်းသပ်အသံပါ',
      voiceId: 'kore',
      ratePct: 0,
      pitchHz: 0,
      outputPath: proOut,
      geminiApiKey: 'AIzaSyFakeTestKey00001'
    });
    assert.equal(proCalledWithVoice, 'Kore');
    assert.equal(edgeCalledCount, 0);
    assert.equal(proRes.actualEngine, 'gemini_pro');
    assert.equal(proRes.fallbackReason, undefined);
    assert.ok(proRes.durationMs > 500);

    // When no Gemini key and no admin pool are provided, fallback is explicit and transparent
    const fallbackOut = path.join(tmpDir, 'kore_fallback.mp3');
    const fallbackRes = await providerSuccess.synthesize({
      text: 'ဒါက စမ်းသပ်အသံပါ',
      voiceId: 'kore',
      ratePct: 0,
      pitchHz: 0,
      outputPath: fallbackOut
    });
    assert.equal(edgeCalledCount, 1);
    assert.equal(fallbackRes.actualEngine, 'edge_neural');
    assert.ok(fallbackRes.fallbackReason && fallbackRes.fallbackReason.includes('Gemini API key'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SRT Prompt Studio: sanitizeMyanmarTtsSrtText enforces mandatory TTS spelling and punctuation', () => {
  assert.equal(
    sanitizeMyanmarTtsSrtText('[M] **ယောက်ျား** က သူဌေး ဆီသွားတယ်'),
    'ယောက်ကျား က သဌေး ဆီသွားတယ်။'
  );
  assert.equal(
    sanitizeMyanmarTtsSrtText('[Female] သူဌေးက မေးလိုက်ပါတယ်?'),
    'သဌေးက မေးလိုက်ပါတယ်?'
  );
  assert.ok(MASTER_MYANMAR_SRT_RECAP_PROMPT.includes('STEP 1: SILENT VIDEO & CHARACTER CONTINUITY ANALYSIS'));
  assert.ok(MASTER_MYANMAR_SRT_RECAP_PROMPT.includes('Always write "ယောက်ျား" as **"ယောက်ကျား"**'));
  assert.ok(MASTER_MYANMAR_SRT_RECAP_PROMPT.includes('Always write "သူဌေး" as **"သဌေး"**'));
});

test('SRT Prompt Studio: parseSrtToDubScriptSegments parses Gemini fenced .srt and round-trips cleanly', () => {
  const fenced = `Here is your SRT:\n\`\`\`srt\n${EXAMPLE_MYANMAR_SRT_SAMPLE}\n\`\`\``;
  const parsed = parseSrtToDubScriptSegments(fenced, { sanitizeForTts: true });
  assert.equal(parsed.segments.length, 8);
  assert.equal(parsed.segments[0].startMs, 500);
  assert.equal(parsed.segments[0].endMs, 5200);
  assert.equal(parsed.segments[7].endMs, 42250);
  assert.equal(parsed.foreignCharLineIds.length, 0);
  assert.equal(parsed.totalDurationMs, 42250);

  const roundTrip = formatSegmentsBackToSrt(parsed.segments);
  const reparsed = parseSrtToDubScriptSegments(roundTrip, { sanitizeForTts: false });
  assert.equal(reparsed.segments.length, 8);
  assert.equal(reparsed.segments[3].text, parsed.segments[3].text);

  // Detects foreign characters (English/Chinese) with warning
  const withForeign = `1\n00:00:00,000 --> 00:00:03,000\nLi Wei က ယောက်ျား တစ်ယောက်ပါ`;
  const foreignRes = parseSrtToDubScriptSegments(withForeign, { sanitizeForTts: true });
  assert.equal(foreignRes.segments.length, 1);
  assert.ok(foreignRes.segments[0].text.includes('ယောက်ကျား'));
  assert.deepEqual(foreignRes.foreignCharLineIds, [1]);
  assert.ok(foreignRes.warnings.length > 0);
});

test('16:9 Subtitle Overflow Fix: wrapSubtitleTextForAss, clampAssSubtitlePosY, and buildSubtitleAssText keep Burmese subtitles inside 16:9 frame', () => {
  const longBurmese =
    'ကောင်လေးက သူတို့အိမ်ရဲ့ ဈေးကွက်ကို ကယ်တင်ဖို့ ဒီနေရာကနေ ပထမဆုံး ဓားချက် စမယ်လို့ သူ့အဖေကို ပြောလိုက်ပါတယ်။';
  const wrapped = wrapSubtitleTextForAss(longBurmese, 28, 3);
  assert.ok(wrapped.length >= 2 && wrapped.length <= 3);

  // Bottom clamping keeps multi-line boxes safely inside 720p landscape height
  const clampedY = clampAssSubtitlePosY(710, 140, 720, 20);
  assert.ok(clampedY + 70 <= 700, `Expected bottom edge <= 700, got ${clampedY + 70}`);

  const ass = buildSubtitleAssText(
    [{ sentenceIndex: 1, startSec: 0.5, endSec: 5.2, text: longBurmese }],
    1280,
    720,
    'Burmese',
    {
      fontSize: 48,
      positionY: 92,
      style: 'box_black'
    }
  );
  const bgLines = ass.split('\n').filter((l) => l.includes(',BoxBg,,'));
  const textLines = ass.split('\n').filter((l) => l.includes(',Default,,'));
  assert.ok(bgLines.length >= 1 && textLines.length === bgLines.length, 'Expected matching BoxBg and Default dialogue lines');

  // Verify every emitted box stays strictly within 16:9 vertical bounds [30..690]
  for (const bgLine of bgLines) {
    const posMatch = bgLine.match(/\\pos\((\d+),(\d+)\)/);
    assert.ok(posMatch, 'Background box must contain \\pos(x,y)');
    const posY = Number(posMatch![2]);
    assert.ok(posY <= 690 && posY >= 30, `Expected clamped 16:9 posY within frame, got ${posY}`);
  }

  // Verify 9:16 -> 16:9 crop resize preserves bottom-band subtitles instead of cutting them off
  const resizePlan = buildOriginalRecapResizeExportPlan({
    srcW: 720,
    srcH: 1280,
    aspectRatio: '16:9',
    fitMode: 'crop',
    outputHD: false
  });
  assert.ok(resizePlan.filterComplex.includes('crop=1280:720:'));
  assert.ok(resizePlan.filterComplex.includes('ih*0.84'), 'Portrait->Landscape crop should preserve lower subtitle band');
});

test('computeRatioSafeSubtitleLayout calibrates fontSize, safe Y, and 90-92% width cleanly across 16:9, 9:16, 1:1, and 4:5 ratios', () => {
  const landscape = computeRatioSafeSubtitleLayout(1920, 1080, 56, 88);
  assert.equal(landscape.ratioBucket, 'landscape');
  assert.equal(landscape.maxWidthPct, 92);
  assert.ok(landscape.fontSize <= 48, 'Landscape fontSize capped to prevent border overflow');
  assert.ok(landscape.positionY <= 82, 'Landscape positionY clamped inside safe bottom band');

  const portrait = computeRatioSafeSubtitleLayout(1080, 1920, 44, 82);
  assert.equal(portrait.ratioBucket, 'portrait');
  assert.equal(portrait.maxWidthPct, 90);
  assert.equal(portrait.fontSize, 44);
  assert.equal(portrait.positionY, 82);

  const square = computeRatioSafeSubtitleLayout(1080, 1080, 54, 85);
  assert.equal(square.ratioBucket, 'square');
  assert.equal(square.maxWidthPct, 92);
  assert.ok(square.fontSize <= 50);
  assert.ok(square.positionY <= 82);

  // Verify buildSubtitleAssText stays strictly inside frame bounds on 16:9, 1:1, 4:5, and 9:16
  const sampleText = 'ဒီဇာတ်လမ်းထဲမှာ ကောင်လေးက သူ့အဖေရဲ့ ကျောက်ခွဲရုံကို ကယ်တင်ဖို့ အစွမ်းကုန် ကြိုးစားနေပါတယ်။';
  for (const [w, h] of [
    [1280, 720],
    [1080, 1080],
    [1080, 1350],
    [720, 1280]
  ] as const) {
    const layout = computeRatioSafeSubtitleLayout(w, h, 46, 86);
    const ass = buildSubtitleAssText(
      [{ sentenceIndex: 1, startSec: 0, endSec: 4, text: sampleText }],
      w,
      h,
      'Burmese',
      { fontSize: layout.fontSize, positionY: layout.positionY, style: 'box_black' }
    );
    const bgLine = ass.split('\n').find((l) => l.includes(',BoxBg,,'));
    assert.ok(bgLine, `Expected BoxBg line for ${w}x${h}`);
    const posMatch = bgLine!.match(/\\pos\((\d+),(\d+)\)/);
    assert.ok(posMatch);
    const posX = Number(posMatch![1]);
    const posY = Number(posMatch![2]);
    assert.equal(posX, Math.round(w / 2));
    assert.ok(posY >= 30 && posY <= h - 24, `posY ${posY} must stay inside ${w}x${h}`);
  }
});

test('prependIntroThumbnailToMp4 prepends uploaded cover thumbnail at 0:00 and extends verified MP4 cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_intro_thumb_test_'));
  try {
    const mainVideo = path.join(tmpDir, 'main_2s.mp4');
    const thumbPng = path.join(tmpDir, 'cover.png');
    const outputMp4 = path.join(tmpDir, 'with_thumb.mp4');

    // Generate a 2.0s 640x360 test MP4 with audio
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=640x360:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '96k',
      mainVideo
    ]);

    // Generate a real 640x360 PNG thumbnail via FFmpeg
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=0xF59E0B:s=640x360:d=0.1',
      '-frames:v', '1',
      thumbPng
    ]);
    const thumbDataUrl = `data:image/png;base64,${fs.readFileSync(thumbPng).toString('base64')}`;

    const res = await prependIntroThumbnailToMp4({
      workDir: tmpDir,
      mainVideoPath: mainVideo,
      outputMp4Path: outputMp4,
      introThumbnail: {
        enabled: true,
        dataUrl: thumbDataUrl,
        durationSec: 1.5,
        fitMode: 'cover'
      },
      outW: 640,
      outH: 360
    });

    assert.equal(res.durationSec, 1.5);
    const check = await verifyRenderedMp4(outputMp4);
    assert.equal(check.valid, true, check.error || 'Output MP4 with intro thumbnail must be valid');
    // Total duration should be ~3.5s (1.5s thumbnail + 2.0s main video)
    assert.ok(
      (check.durationMs || 0) >= 3100 && (check.durationMs || 0) <= 3950,
      `Expected ~3500ms total duration, got ${check.durationMs}ms`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Post-render ratio & cover thumbnail helpers preserve Paid Mod edits and build distinct export filenames', () => {
  assert.equal(POST_RENDER_RATIO_OPTIONS.length, 5);

  const base = {
    ...DEFAULT_DUB_EDIT_SETTINGS,
    aspectRatio: '9:16' as const,
    blurEnabled: true,
    colorShift: true,
    autoCutRecap: true,
    subtitleFontSize: 52,
    subtitlePositionX: 35,
    subtitlePositionY: 92
  };

  // Switch 9:16 -> 16:9 after rendering: preserves Paid Mod edits, enables Blur BG pad, and clamps subtitle safely
  const landscape = applyPostRenderAspectRatio(base, '16:9');
  assert.equal(landscape.aspectRatio, '16:9');
  assert.equal(landscape.fitMode, 'pad');
  assert.equal(landscape.blurEnabled, true);
  assert.equal(landscape.colorShift, true);
  assert.equal(landscape.autoCutRecap, true);
  assert.equal(landscape.subtitlePositionX, 50);
  assert.ok(landscape.subtitleFontSize <= 44 && landscape.subtitleFontSize >= 22);
  assert.ok(landscape.subtitlePositionY <= 82);

  // Add Cover Thumbnail at 0:00 with out-of-range duration clamped safely
  const withCover = applyPostRenderIntroThumbnail(landscape, {
    enabled: true,
    dataUrl: 'data:image/jpeg;base64,AAAA',
    durationSec: 12,
    fitMode: 'contain'
  });
  assert.equal(withCover.introThumbnail?.enabled, true);
  assert.equal(withCover.introThumbnail?.durationSec, 5);
  assert.equal(withCover.introThumbnail?.fitMode, 'contain');
  assert.equal(withCover.aspectRatio, '16:9');

  // Export base filename distinguishes updated ratio & cover thumbnail from original render
  assert.equal(
    buildPostRenderExportBaseName('1000109186.mp4', DEFAULT_DUB_EDIT_SETTINGS),
    '1000109186_srt_dub'
  );
  assert.equal(
    buildPostRenderExportBaseName('1000109186.mp4', withCover),
    '1000109186_srt_dub_16x9_cover'
  );
});

test('Padded 9:16 -> 16:9 / 1:1 / 4:5 subtitles stay strictly inside foreground video bounds without spilling onto blurred borders', async () => {
  // 1) resolveVideoEditContentRect accurately detects narrow foreground regions in pad mode
  const rect16x9 = resolveVideoEditContentRect(
    720,
    1280,
    { aspectRatio: '16:9', fitMode: 'pad' },
    1280,
    720
  );
  assert.deepEqual(rect16x9, { x: 437, y: 0, width: 406, height: 720 });

  const rect1x1 = resolveVideoEditContentRect(
    720,
    1280,
    { aspectRatio: '1:1', fitMode: 'pad' },
    720,
    720
  );
  assert.deepEqual(rect1x1, { x: 157, y: 0, width: 406, height: 720 });

  const rect4x5 = resolveVideoEditContentRect(
    720,
    1280,
    { aspectRatio: '4:5', fitMode: 'pad' },
    720,
    900
  );
  assert.deepEqual(rect4x5, { x: 107, y: 0, width: 506, height: 900 });

  assert.equal(
    resolveVideoEditContentRect(1280, 720, { aspectRatio: '9:16', fitMode: 'pad' }, 720, 1280),
    undefined
  );
  assert.equal(
    resolveVideoEditContentRect(720, 1280, { aspectRatio: '16:9', fitMode: 'crop' }, 1280, 720),
    undefined
  );

  // 2) Exact Burmese subtitle from user bug report wraps cleanly inside 406px center foreground box
  const userCue = 'ကျောက်တုံးထားခဲ့ရင် စရန် ချက်ချင်း ချေမယ်လို့ ပြောပါတယ်';
  const ass = buildSubtitleAssText(
    [{ sentenceIndex: 1, startSec: 0, endSec: 4.0, text: userCue }],
    1280,
    720,
    'Burmese',
    {
      fontSize: 40,
      positionY: 82,
      style: 'box_black',
      contentRect: rect16x9,
      measureBoxes: measureOriginalRecapCueBoxesWithPango
    }
  );

  const bgLine = ass.split('\n').find((l) => l.includes(',BoxBg,,'));
  const defLine = ass.split('\n').find((l) => l.includes(',Default,,'));
  assert.ok(bgLine && defLine, 'Expected BoxBg and Default ASS dialogue lines');
  assert.ok(defLine!.includes('\\N'), `Expected multi-line wrap inside narrow 9:16->16:9 foreground: ${defLine}`);

  const posMatch = bgLine!.match(/\\pos\((\d+),(\d+)\)/);
  assert.ok(posMatch, 'Expected \\pos(x,y) on BoxBg pill');
  assert.equal(Number(posMatch![1]), 640);

  // Parse pill path width (`l <w> <y>`) to prove BoxBg never touches blurred sidebars [0..436] or [844..1280]
  const pathWidthMatch = bgLine!.match(/l (\d+) 0 b/);
  assert.ok(pathWidthMatch, `Expected rounded box width in BoxBg path: ${bgLine}`);
  const boxWidthPx = Number(pathWidthMatch![1]);
  assert.ok(
    boxWidthPx <= Math.round(406 * 0.90),
    `Expected BoxBg width (${boxWidthPx}px) <= 90% of 406px center video (${Math.round(406 * 0.90)}px)`
  );
  const boxLeftEdge = 640 - boxWidthPx / 2;
  const boxRightEdge = 640 + boxWidthPx / 2;
  assert.ok(
    boxLeftEdge >= 437 && boxRightEdge <= 843,
    `BoxBg edges [${boxLeftEdge}, ${boxRightEdge}] must stay strictly inside sharp 9:16 video [437, 843]`
  );

  // 3) Real FFmpeg render pixel check: 9:16 bright-cyan video -> 16:9 Blur BG pad with Burmese pill
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dub_pad_sub_bounds_'));
  try {
    const srcMp4 = path.join(tmpDir, 'src_9x16.mp4');
    const narMp3 = path.join(tmpDir, 'nar.mp3');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=0x77DDEE:s=720x1280:d=1.5:r=30',
      '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100:d=1.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '64k',
      srcMp4
    ]);
    await execFileAsync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5',
      '-c:a', 'libmp3lame', '-b:a', '64k',
      narMp3
    ]);

    const inspection = await inspectSourceMedia(srcMp4, 'src_9x16.mp4');
    const rendered = await renderDubVideoProject({
      jobWorkDir: tmpDir,
      sourceVideoPath: srcMp4,
      masterNarrationPath: narMp3,
      inspection,
      script: [
        {
          id: 1,
          startMs: 0,
          endMs: 1400,
          durationMs: 1400,
          text: userCue
        }
      ],
      editSettings: {
        ...DEFAULT_DUB_EDIT_SETTINGS,
        aspectRatio: '16:9',
        fitMode: 'pad',
        burnInSubtitles: true,
        subtitleStyle: 'box_black',
        subtitleBoxColor: '#000000',
        subtitleTextColor: '#FDE047',
        subtitleFontSize: 40,
        subtitlePositionY: 80
      }
    });

    assert.equal(rendered.verified, true);
    const frameRaw = path.join(tmpDir, 'frame_rgb.raw');
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss', '0.5',
      '-i', rendered.outputMp4Path,
      '-frames:v', '1',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      frameRaw
    ]);
    const rgb = fs.readFileSync(frameRaw);
    assert.equal(rgb.length, 1280 * 720 * 3);

    const sampleBrightness = (x: number, y: number) => {
      const idx = (y * 1280 + x) * 3;
      return (rgb[idx] + rgb[idx + 1] + rgb[idx + 2]) / 3;
    };

    // Around posY = 80% of 720 = y=576: center (x=640) must contain dark subtitle pill,
    // while left/right blur sidebars (x=360 and x=920) must have NO dark subtitle pill spillover!
    let centerDarkRows = 0;
    let sidebarDarkPixels = 0;
    for (let y = 530; y <= 625; y++) {
      if (sampleBrightness(640, y) < 40) centerDarkRows++;
      if (sampleBrightness(360, y) < 45) sidebarDarkPixels++;
      if (sampleBrightness(920, y) < 45) sidebarDarkPixels++;
    }
    assert.ok(centerDarkRows >= 15, `Expected dark subtitle pill rows at x=640, got ${centerDarkRows}`);
    assert.equal(
      sidebarDarkPixels,
      0,
      `Expected ZERO subtitle pill pixels in left/right blurred borders (x=360/920), got ${sidebarDarkPixels}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sanitizeDubEditSettingsForTier strips Paid-only edits for Free tier and preserves Paid tier edits', () => {
  const paidSettings = {
    ...DEFAULT_DUB_EDIT_SETTINGS,
    outputHD: true,
    zoom: true,
    mirror: true,
    crop: true,
    grain: true,
    colorShift: true,
    subtitleFontStyle: 'Pyidaungsu' as const,
    watermarkEnabled: true,
    watermarkText: '@PaidChannel',
    watermarkConfig: {
      enabled: true,
      text: '@PaidChannel',
      sizePx: 22,
      opacity: 90,
      pos: 'tr' as const,
      moving: true
    },
    brandLogo: {
      enabled: true,
      dataUrl: 'data:image/png;base64,AAA',
      sizePx: 64,
      opacity: 95,
      pos: 'tl' as const
    },
    introThumbnail: {
      enabled: true,
      dataUrl: 'data:image/jpeg;base64,BBB',
      durationSec: 2,
      fitMode: 'cover' as const
    },
    timedBlurs: [{ id: 'tb1', startMs: 0, endMs: 5000, xPct: 10, yPct: 10, widthPct: 20, heightPct: 10, blurStrength: 24 }],
    timedTexts: [{ id: 'tt1', startMs: 0, endMs: 5000, text: 'Hi', xPct: 50, yPct: 20, fontSize: 28, color: '#FFFFFF', bgColor: '#000000' }]
  };

  const freeSanitized = sanitizeDubEditSettingsForTier(paidSettings, true);
  assert.equal(freeSanitized.outputHD, false);
  assert.equal(freeSanitized.zoom, false);
  assert.equal(freeSanitized.mirror, true);
  assert.equal(freeSanitized.crop, true);
  assert.equal(freeSanitized.grain, true);
  assert.equal(freeSanitized.colorShift, true);
  assert.equal(freeSanitized.subtitleFontStyle, 'Yati_Round');
  assert.equal(freeSanitized.watermarkEnabled, false);
  assert.equal(freeSanitized.watermarkText, '');
  assert.equal(freeSanitized.watermarkConfig?.enabled, false);
  assert.equal(freeSanitized.brandLogo?.enabled, false);
  assert.equal(freeSanitized.brandLogo?.dataUrl, undefined);
  assert.equal(freeSanitized.introThumbnail?.enabled, false);
  assert.equal(freeSanitized.introThumbnail?.dataUrl, undefined);
  assert.deepEqual(freeSanitized.timedBlurs, []);
  assert.deepEqual(freeSanitized.timedTexts, []);

  const paidPreserved = sanitizeDubEditSettingsForTier(paidSettings, false);
  assert.equal(paidPreserved.outputHD, true);
  assert.equal(paidPreserved.zoom, true);
  assert.equal(paidPreserved.subtitleFontStyle, 'Pyidaungsu');
  assert.equal(paidPreserved.watermarkConfig?.enabled, true);
  assert.equal(paidPreserved.brandLogo?.enabled, true);
  assert.equal(paidPreserved.introThumbnail?.enabled, true);
  assert.equal(paidPreserved.timedBlurs?.length, 1);
  assert.equal(paidPreserved.timedTexts?.length, 1);
});
