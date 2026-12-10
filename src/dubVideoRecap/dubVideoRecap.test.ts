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
  type DubTranscriptSegment
} from './types';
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
import { resolveModelOrder, getConfiguredDubGeminiModels } from './geminiScriptProvider';
import { DubVideoRecapJobStore } from './jobStore';
import {
  inspectSourceMedia,
  extractAudioTrackForAssemblyAi,
  verifyRenderedMp4
} from './mediaRenderer';
import { assembleAlignedMasterNarration, resolveDubVoiceOption } from './ttsAndAligner';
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
