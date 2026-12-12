import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ORIGINAL_RECAP_FLOW_STAGES,
  INVALID_JSON_RETRY_PROMPT,
  getCategoryPrompt,
  getNarrationTonePrompt,
  getScriptStylePrompt,
  buildStage1SceneObserverPrompt,
  buildStage2MasterArchitectPrompt,
  buildStage3SpokenScriptRules,
  buildStage4LeadScriptwriterPrompt,
  buildStage5SentenceEditorPrompt,
  buildStage6SceneMatchPrompt,
  splitSourceVideoIntoWindows,
  parseStrictJsonResponse,
  convertWindowBeatsToAbsolute,
  mergeChronologicalBeatLogs,
  validateGeneratedSentences,
  validateSceneMatchCandidate,
  normalizeAiSceneMatchCandidate,
  findNonOverlappingFallbackVisualRange,
  isLowImportanceOrFillerBeat,
  createSceneMatchFallback,
  computeVoiceoverTempoMatch,
  computeVisualClipSyncPlan,
  buildAudioMixFilterGraph,
  buildSubtitleTimeline,
  buildSubtitleAssText,
  buildSubtitleSrtText,
  computeAutoTargetDurationFromSource,
  formatDurationMinSec,
  ORIGINAL_RECAP_AI_MODEL_OPTIONS,
  ORIGINAL_RECAP_FALLBACK_MODEL_CHAIN,
  isSupportedOriginalRecapAiModel,
  resolveOriginalRecapModelChain,
  SHORT_FLOW_STAGE_LABELS,
  computeFlowProgressPercent,
  resolveOriginalRecapVoiceSpec,
  buildOriginalRecapVideoEditFilters,
  estimateSpeechDurationSec,
  STORY_COMBO_PRESETS,
  SUBTITLE_BOX_COLOR_PRESETS,
  PRO_DIRECTOR_EXTRA_VOICES,
  PRO_DIRECTOR_VOICE_OPTIONS,
  buildStage11SubtitleTranslatePrompt
} from './promptsAndRules';
import { appendMp4DownloadQuery } from '../utils/mp4Download';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseMp4DurationSecFromBuffer,
  parseWebmDurationSecFromBuffer
} from './videoDurationParser';
import {
  loadOriginalRecapGeminiPoolState,
  executeOriginalRecapWithGeminiKeyPool,
  isModelFallbackEligibleError
} from './geminiKeyPoolRotator';
import { generateOriginalRecap } from './originalRecapService';

test('all 7 category prompts, 3 narration tones, and 7 script styles match specification', () => {
  assert.ok(getCategoryPrompt('Movie / Series').includes('Movie / Series Story Recap'));
  assert.ok(getCategoryPrompt('Animal / Wildlife').includes('National Geographic style'));
  assert.ok(getCategoryPrompt('Science / History').includes('Science / History Documentary'));
  assert.ok(
    getCategoryPrompt('Crafting / DIY / Cooking / Restoration').includes(
      'step-by-step craftsmanship transformations'
    )
  );
  assert.ok(getCategoryPrompt('Mystery / Thriller / True Crime').includes('clues, timeline'));
  assert.ok(getCategoryPrompt('Anime / Animation').includes('Anime / Animation Recap'));
  assert.equal(
    getCategoryPrompt('Custom Topic', 'Vintage Watch Repair'),
    'CATEGORY: Custom Topic — "Vintage Watch Repair". Stay 100% faithful to actual visual events.'
  );

  assert.equal(
    getNarrationTonePrompt('Documentary'),
    'NARRATION TONE: Deep, authoritative, insightful documentary narrator.'
  );
  assert.equal(
    getNarrationTonePrompt('Natural'),
    'NARRATION TONE: Warm, natural, conversational storyteller.'
  );
  assert.equal(
    getNarrationTonePrompt('Dramatic'),
    'NARRATION TONE: High-retention dramatic recap narrator! Open with a strong hook and maintain crisp pacing.'
  );

  const styles = [
    'Fast Recap',
    'Natural Flow',
    'Hybrid Dialogue',
    'Storytelling',
    'Gen Z',
    'News',
    'Documentary'
  ] as const;
  for (const s of styles) {
    assert.ok(getScriptStylePrompt(s).length > 40, `Style ${s} should have prompt text`);
  }
});

test('Stage 3 Burmese vs non-Burmese spoken script rules are exact', () => {
  const myRules = buildStage3SpokenScriptRules('Burmese');
  assert.ok(myRules.includes('CRITICAL BURMESE SPOKEN SCRIPT RULES:'));
  assert.ok(myRules.includes('EVERY SINGLE SENTENCE MUST END WITH THE BURMESE FULL STOP "။"'));
  assert.ok(myRules.includes('NEVER use literary "သည်၊ ၏၊ ၌"'));

  const enRules = buildStage3SpokenScriptRules('English');
  assert.ok(enRules.includes('CRITICAL SPOKEN SCRIPT RULES:'));
  assert.ok(enRules.includes('Write in natural spoken English for voiceover narration.'));
  assert.ok(enRules.includes('Every sentence must end with ".", "!", or "?".'));
});

test('Stage 1, 2, 4, 5, 6 prompt builders interpolate runtime values faithfully', () => {
  const s1 = buildStage1SceneObserverPrompt({
    agentNumber: 2,
    totalAgents: 4,
    category: 'Animal / Wildlife',
    clipDurationSec: 45
  });
  assert.ok(s1.includes('Scene Observer Agent #2 of 4'));
  assert.ok(s1.includes('0.0s to 45s'));

  const s2 = buildStage2MasterArchitectPrompt({
    category: 'Science / History',
    sourceDurationSec: 180,
    targetLanguage: 'Burmese',
    observedBeatLogs: '[0.0s - 10.0s] (high) Visual: Rocket launch | Audio: countdown'
  });
  assert.ok(s2.includes('SOURCE VIDEO DURATION: 180 seconds.'));
  assert.ok(s2.includes('TARGET LANGUAGE: Burmese'));
  assert.ok(s2.includes('Rocket launch'));

  const s4 = buildStage4LeadScriptwriterPrompt({
    category: 'Movie / Series',
    narrationTone: 'Dramatic',
    scriptStyle: 'Fast Recap',
    targetLength: 'Short',
    minSentences: 6,
    maxSentences: 10,
    targetLanguage: 'Burmese',
    sourceDurationSec: 120,
    masterSummary: 'Hero escapes at [14.5s].',
    chronologicalVisualBeats: '[10.0s - 18.0s] Hero runs'
  });
  assert.ok(s4.includes('Write between 6 and 10 spoken sentences in Burmese'));
  assert.ok(s4.includes('CRITICAL BURMESE SPOKEN SCRIPT RULES:'));
  assert.ok(s4.includes('119.9'));

  const s5 = buildStage5SentenceEditorPrompt({
    category: 'Movie / Series',
    narrationTone: 'Natural',
    targetLanguage: 'English',
    masterSummary: 'Blueprint text',
    visualHint: 'Hero opens the vault door',
    currentSentence: 'He opened the vault.'
  });
  assert.ok(s5.includes('SCENE VISUAL ANCHOR: Hero opens the vault door'));
  assert.ok(s5.includes('"He opened the vault."'));
  assert.ok(s5.includes('1. Rewrite only one sentence.'));
  assert.ok(s5.includes('9. Return JSON only.'));
  assert.equal(isLowImportanceOrFillerBeat({ importance: 'medium', visualAction: 'Black screen fade before intro' }), true);
  assert.equal(isLowImportanceOrFillerBeat({ importance: 'high', visualAction: 'Hero leaps across rooftop' }), false);

  const s6 = buildStage6SceneMatchPrompt({
    category: 'Movie / Series',
    clipDurationSec: 60,
    shotCutBoundaries: [0, 8.2, 16.5, 60],
    alreadyUsedRanges: [{ startSec: 0, endSec: 5.5 }],
    sentencesToMatch: [
      {
        index: 1,
        sentenceText: 'He ran down the hall.',
        requiredDurationSec: 4.8,
        refSec: 12.0,
        visualHint: 'Running down hallway'
      }
    ]
  });
  assert.ok(s6.includes('Shot-cut boundaries (clip-relative seconds): [0, 8.2, 16.5, 60]'));
  assert.ok(s6.includes('ALREADY USED RANGES (DO NOT OVERLAP!): [[0.00, 5.50]]'));
  assert.ok(s6.includes('Required Duration: 4.80 seconds'));
  assert.ok(s6.includes('Reference Time: 12.00 seconds'));
});

test('splitSourceVideoIntoWindows handles short videos, multi-windows, and empty video errors', () => {
  assert.throws(() => splitSourceVideoIntoWindows(0), /greater than 0/);
  assert.throws(() => splitSourceVideoIntoWindows(-5), /greater than 0/);

  // Video shorter than 90s analysis window -> 1 full window
  const shortWins = splitSourceVideoIntoWindows(32.5, 90, 5);
  assert.equal(shortWins.length, 1);
  assert.equal(shortWins[0].startSec, 0);
  assert.equal(shortWins[0].endSec, 32.5);
  assert.equal(shortWins[0].agentNumber, 1);
  assert.equal(shortWins[0].totalAgents, 1);

  // Longer video -> overlapping chronological windows
  const multiWins = splitSourceVideoIntoWindows(200, 90, 5);
  assert.equal(multiWins.length, 3);
  assert.equal(multiWins[0].startSec, 0);
  assert.equal(multiWins[0].endSec, 90);
  assert.equal(multiWins[1].startSec, 85);
  assert.equal(multiWins[1].endSec, 175);
  assert.equal(multiWins[2].startSec, 170);
  assert.equal(multiWins[2].endSec, 200);
});

test('computeAutoTargetDurationFromSource auto-matches uploaded video duration and length tier', () => {
  const shortClip = computeAutoTargetDurationFromSource(8.4);
  assert.equal(shortClip.targetDurationSec, 8);
  assert.equal(shortClip.targetLength, 'Short');
  assert.equal(shortClip.formattedDuration, '8s');

  const medClip = computeAutoTargetDurationFromSource(157.4);
  assert.equal(medClip.targetDurationSec, 157);
  assert.equal(medClip.targetLength, 'Medium');
  assert.equal(medClip.formattedDuration, '2m 37s');

  const longClip = computeAutoTargetDurationFromSource(600);
  assert.equal(longClip.targetDurationSec, 600);
  assert.equal(longClip.targetLength, 'Long');
  assert.equal(formatDurationMinSec(600), '10m 00s');
});

test('parseMp4DurationSecFromBuffer extracts duration from MP4 v0, v1, and tail-moov slices', () => {
  // Build minimal ftyp + moov(mvhd v0: timescale=1000, duration=95000 => 95.0s)
  const mvhdV0 = new Uint8Array(108);
  const v0 = new DataView(mvhdV0.buffer);
  v0.setUint32(0, 108, false);
  mvhdV0.set([0x6d, 0x76, 0x68, 0x64], 4); // 'mvhd'
  mvhdV0[8] = 0; // version 0
  v0.setUint32(20, 1000, false); // timescale
  v0.setUint32(24, 95000, false); // duration = 95s
  v0.setUint32(28, 0x00010000, false); // rate 1.0

  const moov = new Uint8Array(8 + mvhdV0.length);
  const moovView = new DataView(moov.buffer);
  moovView.setUint32(0, moov.length, false);
  moov.set([0x6d, 0x6f, 0x6f, 0x76], 4); // 'moov'
  moov.set(mvhdV0, 8);

  assert.equal(parseMp4DurationSecFromBuffer(moov), 95);

  // Tail-slice simulation: arbitrary mid-mdat bytes followed by moov/mvhd
  const tailSlice = new Uint8Array(43 + moov.length);
  tailSlice.fill(0xab, 0, 43);
  tailSlice.set(moov, 43);
  assert.equal(parseMp4DurationSecFromBuffer(tailSlice), 95);

  // Version 1 64-bit mvhd (timescale=1000, duration=245500 => 245.5s)
  const mvhdV1 = new Uint8Array(120);
  const v1 = new DataView(mvhdV1.buffer);
  v1.setUint32(0, 120, false);
  mvhdV1.set([0x6d, 0x76, 0x68, 0x64], 4);
  mvhdV1[8] = 1; // version 1
  v1.setUint32(28, 1000, false); // timescale
  v1.setUint32(32, 0, false); // duration high
  v1.setUint32(36, 245500, false); // duration low
  v1.setUint32(40, 0x00010000, false); // rate 1.0

  const moovV1 = new Uint8Array(8 + mvhdV1.length);
  new DataView(moovV1.buffer).setUint32(0, moovV1.length, false);
  moovV1.set([0x6d, 0x6f, 0x6f, 0x76], 4);
  moovV1.set(mvhdV1, 8);
  assert.equal(parseMp4DurationSecFromBuffer(moovV1), 245.5);
});

test('parseWebmDurationSecFromBuffer extracts duration from EBML Segment Info', () => {
  // Minimal EBML header + Segment + Info(TimestampScale=1000000, Duration=95000.0 float64 => 95s)
  const durationBytes = new Uint8Array(8);
  new DataView(durationBytes.buffer).setFloat64(0, 95000.0, false);

  const infoPayload = new Uint8Array([
    0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40, // TimestampScale = 1,000,000 (3 bytes)
    0x44, 0x89, 0x88, ...durationBytes // Duration = 95000.0 (float64)
  ]);
  const infoElem = new Uint8Array([0x15, 0x49, 0xa9, 0x66, 0x80 | infoPayload.length, ...infoPayload]);
  const segmentElem = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x80 | infoElem.length, ...infoElem]);
  const ebmlHeader = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80]); // empty EBML header

  const webm = new Uint8Array(ebmlHeader.length + segmentElem.length);
  webm.set(ebmlHeader, 0);
  webm.set(segmentElem, ebmlHeader.length);

  assert.equal(parseWebmDurationSecFromBuffer(webm), 95);
});

test('parseStrictJsonResponse rejects markdown fences and accepts strict JSON', () => {
  assert.throws(
    () => parseStrictJsonResponse('```json\n{"ok":true}\n```'),
    /Markdown code fences/
  );
  assert.throws(() => parseStrictJsonResponse('not json'), /Invalid JSON/);
  const parsed = parseStrictJsonResponse<{ text: string }>('{"text":"Hello."}');
  assert.equal(parsed.text, 'Hello.');
});

test('convertWindowBeatsToAbsolute and mergeChronologicalBeatLogs preserve chronological order', () => {
  const [w1, w2] = splitSourceVideoIntoWindows(120, 70, 10);
  const c1 = convertWindowBeatsToAbsolute(w1, {
    summary: 'Part 1',
    beats: [
      {
        relStartSec: 0,
        relEndSec: 5,
        visualAction: 'Studio logo',
        dialogueOrSound: 'music',
        importance: 'low'
      },
      {
        relStartSec: 60,
        relEndSec: 69,
        visualAction: 'Door opens',
        dialogueOrSound: 'creak',
        importance: 'high'
      }
    ]
  });
  const c2 = convertWindowBeatsToAbsolute(w2, {
    summary: 'Part 2',
    beats: [
      {
        relStartSec: 0,
        relEndSec: 9,
        visualAction: 'Door opens slowly into room',
        dialogueOrSound: 'creak',
        importance: 'high'
      },
      {
        relStartSec: 20,
        relEndSec: 35,
        visualAction: 'Final discovery',
        dialogueOrSound: 'gasp',
        importance: 'high'
      }
    ]
  });
  const merged = mergeChronologicalBeatLogs([c1.beats, c2.beats]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].absStartSec, 0);
  assert.equal(merged[1].absStartSec, 60);
  assert.equal(merged[2].absStartSec, 80);
});

test('validateSceneMatchCandidate rejects overlaps, out-of-bounds, and filler segments', () => {
  const used = [{ startSec: 10, endSec: 16 }];
  const low = [{ startSec: 0, endSec: 5 }];

  // Overlapping with already used
  const overlapRes = validateSceneMatchCandidate({
    sentenceIndex: 2,
    relStartSec: 14,
    relEndSec: 20,
    windowStartSec: 0,
    clipDurationSec: 60,
    alreadyUsedAbsRanges: used,
    batchUsedAbsRanges: [],
    lowImportanceAbsRanges: low
  });
  assert.equal(overlapRes.valid, false);

  // Inside low-importance logo/credits filler
  const fillerRes = validateSceneMatchCandidate({
    sentenceIndex: 1,
    relStartSec: 0.5,
    relEndSec: 4.5,
    windowStartSec: 0,
    clipDurationSec: 60,
    alreadyUsedAbsRanges: [],
    batchUsedAbsRanges: [],
    lowImportanceAbsRanges: low
  });
  assert.equal(fillerRes.valid, false);

  // Valid non-overlapping range
  const okRes = validateSceneMatchCandidate({
    sentenceIndex: 2,
    relStartSec: 18,
    relEndSec: 23.5,
    reason: 'Matches action',
    windowStartSec: 0,
    clipDurationSec: 60,
    alreadyUsedAbsRanges: used,
    batchUsedAbsRanges: [],
    lowImportanceAbsRanges: low
  });
  assert.equal(okRes.valid, true);
  if (okRes.valid) {
    assert.equal(okRes.match.absStartSec, 18);
    assert.equal(okRes.match.absEndSec, 23.5);
  }

  // Fallback format matches exact specification
  const fb = createSceneMatchFallback(3);
  assert.equal(fb.needsFallback, true);
  assert.equal(fb.reason, 'No suitable non-overlapping visual range found');
});

test('computeVoiceoverTempoMatch keeps narrator pace steady (0.95x-1.08x) and computeVisualClipSyncPlan aligns video cleanly', () => {
  const gentle = computeVoiceoverTempoMatch(5.2, 5.0);
  assert.equal(gentle.needsTempoAdjust, true);
  assert.equal(gentle.tempoRatio, 1.04);
  assert.ok(gentle.atempoFilter.startsWith('atempo=1.0400'));

  const fastClamped = computeVoiceoverTempoMatch(12.0, 4.0);
  assert.equal(fastClamped.tempoRatio, 1.08);
  assert.ok(Boolean(fastClamped.warning));

  const slowClamped = computeVoiceoverTempoMatch(3.0, 6.0);
  assert.equal(slowClamped.tempoRatio, 0.95);
  assert.ok(Boolean(slowClamped.warning));

  // Visual longer than voice -> trims cleanly at crisp 1.0x speed
  const trimmed = computeVisualClipSyncPlan(10.0, 18.0, 5.0);
  assert.equal(trimmed.effectiveStartSec, 10.0);
  assert.equal(trimmed.effectiveEndSec, 15.0);
  assert.equal(trimmed.ptsScale, 1.0);
  assert.equal(trimmed.tailPadSec, 0);
  assert.equal(trimmed.renderedDurationSec, 5.0);

  // Close match -> gentle setpts without tail pad
  const scaled = computeVisualClipSyncPlan(20.0, 25.0, 6.0);
  assert.equal(scaled.ptsScale, 1.2);
  assert.equal(scaled.tailPadSec, 0);
  assert.equal(scaled.renderedDurationSec, 6.0);

  // Voice significantly longer than clip -> gentle 1.35x slow-mo + exact tail pad (zero A/V drift)
  const padded = computeVisualClipSyncPlan(30.0, 34.0, 6.8);
  assert.equal(padded.ptsScale, 1.35);
  assert.equal(padded.tailPadSec, 1.4);
  assert.equal(padded.renderedDurationSec, 6.8);
});

test('buildAudioMixFilterGraph generates exact 44.1kHz stereo amix without loudnorm or sidechain', () => {
  const mix4 = buildAudioMixFilterGraph({
    useOriginalAudio: true,
    hasSourceAudio: true,
    originalAudioVolume: 0.1,
    hasBgm: true,
    backgroundMusicVolume: 0.15,
    hasSfx: true,
    sfxVolume: 0.3,
    sfxDelayMs: 450
  });
  assert.equal(mix4.sampleRateHz, 44100);
  assert.equal(mix4.channels, 2);
  assert.equal(mix4.codec, 'aac');
  assert.equal(mix4.bitrate, '192k');
  assert.ok(mix4.filterComplex.includes('[original]aresample=44100,aformat=channel_layouts=stereo,volume=0.100[aorig]'));
  assert.ok(mix4.filterComplex.includes('[voice]aresample=44100,aformat=channel_layouts=stereo[avoice]'));
  assert.ok(mix4.filterComplex.includes('[bgm]aresample=44100,aformat=channel_layouts=stereo,volume=0.150[abgm]'));
  assert.ok(mix4.filterComplex.includes('[sfx]aresample=44100,aformat=channel_layouts=stereo,volume=0.300,adelay=450|450[asfx]'));
  assert.ok(mix4.filterComplex.includes('[aorig][avoice][abgm][asfx]amix=inputs=4:duration=first:dropout_transition=0:normalize=0[aout]'));
  assert.equal(mix4.filterComplex.includes('loudnorm'), false);
  assert.equal(mix4.filterComplex.includes('sidechain'), false);

  // Video with no audio automatically mutes original track
  const noAudioMix = buildAudioMixFilterGraph({
    useOriginalAudio: true,
    hasSourceAudio: false,
    originalAudioVolume: 0.2,
    hasBgm: false,
    hasSfx: false
  });
  assert.equal(noAudioMix.useOriginalAudio, false);
  assert.equal(noAudioMix.originalAudioVolume, 0);
  assert.ok(noAudioMix.filterComplex.includes('[avoice]anull[aout]'));
});

test('buildSubtitleTimeline, ASS and SRT generation strip technical timestamps', () => {
  const timeline = buildSubtitleTimeline([
    {
      sentenceIndex: 1,
      text: '[4.0s] စက်ဘီးဟောင်းကို စတင်ပြုပြင်ပါတယ်။',
      voiceStartSec: 0,
      voiceEndSec: 4.5,
      voiceDurationSec: 4.5,
      visualStartSec: 4.0,
      visualEndSec: 8.5,
      visualDurationSec: 4.5
    }
  ]);
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].text, 'စက်ဘီးဟောင်းကို စတင်ပြုပြင်ပါတယ်။');
  const ass = buildSubtitleAssText(timeline, 1280, 720, 'Burmese');
  assert.ok(ass.includes('Style: BoxBg,Arial,20,&H28000000,'), 'Expected default black rounded BoxBg style');
  assert.ok(
    ass.includes('Dialogue: 1,0:00:00.00,0:00:04.50,Default,,0,0,0,,{\\an5\\pos(640,533)\\q0}စက်ဘီးဟောင်းကို စတင်ပြုပြင်ပါတယ်။')
  );
  const srt = buildSubtitleSrtText(timeline);
  assert.ok(srt.includes('00:00:00,000 --> 00:00:04,500'));
});

test('validateGeneratedSentences enforces Burmese full stop and missing refSec error', () => {
  assert.throws(
    () =>
      validateGeneratedSentences(
        { sentences: [{ index: 1, text: 'No ref sec sentence.' }] },
        60,
        'English'
      ),
    /missing a valid numeric refSec/
  );
  const res = validateGeneratedSentences(
    {
      sentences: [
        {
          index: 1,
          text: 'လူငယ်က တံခါးဖွင့်လိုက်ပါတယ်',
          refSec: 12.5,
          visualHint: 'Youth opening door'
        }
      ]
    },
    60,
    'Burmese'
  );
  assert.equal(res.sentences[0].text.endsWith('။'), true);
});

test('generateOriginalRecap executes all 12 stages in order with JSON retry recovery and exact return schema', async () => {
  let stage1Calls = 0;
  const stageOrderObserved: number[] = [];

  const result = await generateOriginalRecap(
    {
      videoInput: 'mock_source.mp4',
      category: 'Crafting / DIY / Cooking / Restoration',
      targetLanguage: 'Burmese',
      scriptStyle: 'Natural Flow',
      narrationTone: 'Natural',
      targetLength: 'Short',
      targetDurationSec: 15,
      originalAudioVolume: 0.1,
      backgroundMusicVolume: 0.12,
      sfxVolume: 0.25,
      voiceId: 'Kore',
      subtitlesEnabled: true,
      useOriginalAudio: true
    },
    {
      jobId: 'test_orig_job',
      onProgress: (stages) => {
        for (const st of stages) {
          if (st.status === 'completed' && !stageOrderObserved.includes(st.step)) {
            stageOrderObserved.push(st.step);
          }
        }
      },
      adapters: {
        resolveVideoPath: async () => '/tmp/mock_source.mp4',
        resolveOptionalAudioPath: async () => null,
        probeVideo: async () => ({
          width: 1280,
          height: 720,
          durationSec: 40,
          fps: 30,
          hasAudio: true
        }),
        extractVideoWindow: async (_src, _w, dest) => dest,
        detectShotCuts: async () => [0, 4, 10, 18, 26, 35, 40],
        generateJsonWithVideo: async (prompt) => {
          stage1Calls++;
          if (stage1Calls === 1) {
            // Simulate invalid JSON with markdown fences on first attempt to verify retry prompt!
            return '```json\n{"broken": true}\n```';
          }
          assert.ok(prompt.includes(INVALID_JSON_RETRY_PROMPT));
          return JSON.stringify({
            summary: 'A craftsperson restores a wooden chair.',
            beats: [
              {
                relStartSec: 0,
                relEndSec: 3.5,
                visualAction: 'Channel intro logo',
                dialogueOrSound: 'jingle',
                importance: 'low'
              },
              {
                relStartSec: 4,
                relEndSec: 14,
                visualAction: 'Sanding the weathered wooden chair legs',
                dialogueOrSound: 'sanding noise',
                importance: 'high'
              },
              {
                relStartSec: 18,
                relEndSec: 32,
                visualAction: 'Applying warm oil finish to reveal wood grain',
                dialogueOrSound: 'brush strokes',
                importance: 'high'
              }
            ]
          });
        },
        generateJsonText: async (prompt) => {
          if (prompt.includes('Master Story Architect Agent')) {
            return JSON.stringify({
              suggestedTitle: 'သစ်သားကုလားထိုင်ဟောင်း ပြန်လည်ပြုပြင်ခြင်း',
              masterSummary: 'Premise [4.0s] sanding chair, finish [18.0s] oil coat.'
            });
          }
          if (prompt.includes('Lead Recap Scriptwriter Agent')) {
            return JSON.stringify({
              sentences: [
                {
                  index: 1,
                  text: 'လက်သမားက သစ်သားကုလားထိုင်ဟောင်းကို ကော်ပတ်တိုက်နေပါတယ်။',
                  refSec: 6.5,
                  visualHint: 'Sanding wooden chair legs'
                },
                {
                  index: 2,
                  text: 'ပြီးတော့ သစ်သားမျက်နှာပြင်ပေါ်ကို အရောင်တင်ဆီ သုတ်လိမ်းလိုက်ပါတယ်။',
                  refSec: 22.0,
                  visualHint: 'Applying warm oil finish'
                }
              ]
            });
          }
          if (prompt.includes('Original Recap Script Editor')) {
            if (prompt.includes('ကော်ပတ်တိုက်နေပါတယ်')) {
              return JSON.stringify({
                text: 'လက်သမားက ဟောင်းနွမ်းနေတဲ့ သစ်သားကုလားထိုင်ကို သေချာကော်ပတ်တိုက်ပြီး သန့်စင်လိုက်ပါတယ်။'
              });
            }
            return JSON.stringify({
              text: 'နောက်တစ်ဆင့်မှာတော့ သစ်သားအကြောတွေ ပြန်လည်တောက်ပလာအောင် အရောင်တင်ဆီကို ညီညီညာညာ သုတ်လိမ်းပေးလိုက်ပါတယ်။'
            });
          }
          if (prompt.includes('Overlapping-Window Visual Director Agent')) {
            return JSON.stringify({
              matches: [
                {
                  sentenceIndex: 1,
                  relStartSec: 4.0,
                  relEndSec: 9.8,
                  reason: 'Matches sanding shot boundary'
                },
                {
                  sentenceIndex: 2,
                  relStartSec: 18.0,
                  relEndSec: 24.0,
                  reason: 'Matches oil finish reveal'
                }
              ]
            });
          }
          throw new Error('Unexpected prompt in test');
        },
        synthesizeSentenceVoiceover: async ({ destWavPath }) => ({
          wavPath: destWavPath,
          durationSec: 5.5
        }),
        applyTempoToAudio: async (_in, out) => ({
          wavPath: out,
          durationSec: 5.8
        }),
        assembleVoiceoverMaster: async (_clips, dest) => ({
          wavPath: dest,
          durationSec: 11.6
        }),
        renderFinalVideo: async ({ outputVideoPath }) => outputVideoPath
      }
    }
  );

  assert.equal(result.success, true);
  assert.equal(stageOrderObserved.length, ORIGINAL_RECAP_FLOW_STAGES.length);
  assert.deepEqual(stageOrderObserved, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(stage1Calls, 2); // Retried after invalid JSON
  assert.equal(result.title, 'သစ်သားကုလားထိုင်ဟောင်း ပြန်လည်ပြုပြင်ခြင်း');
  assert.equal(result.sentences.length, 2);
  assert.equal(result.sceneMatches.length, 2);
  assert.equal(result.voiceoverTimeline.length, 2);
  assert.equal(result.subtitleTimeline.length, 2);
  assert.ok(result.outputVideo.endsWith('test_orig_job_final.mp4'));
  assert.ok(result.warnings.some((w) => w.includes('retrying strictly')));
});

test('executeOriginalRecapWithGeminiKeyPool prioritizes Admin Panel keys, auto-rotates on 429/401, persists cooldowns, and auto-restores after cooldown', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig-recap-pool-'));
  const poolFile = path.join(tmpDir, 'admin_api_key_pool.json');
  let clockMs = 1_700_000_000_000;

  try {
    const initialPool = {
      geminiCursor: 0,
      groqCursor: 0,
      totalFailovers: 0,
      keys: [
        {
          id: 'env_gemini_1',
          provider: 'gemini',
          label: 'Env Free Key',
          apiKey: 'AIzaSyEnvFreeKey00000001',
          maskedKey: 'AIza...0001',
          enabled: true,
          status: 'healthy',
          cooldownUntil: 0,
          usageCount: 0,
          dailyUsageCount: 0,
          dailyDateKey: '2026-11-27',
          failoverCount: 0,
          addedAt: clockMs,
          isEnvDefault: true
        },
        {
          id: 'admin_gem_1',
          provider: 'gemini',
          label: 'Admin Key #1',
          apiKey: 'AIzaSyAdminKeyOne0000001',
          maskedKey: 'AIza...0001',
          enabled: true,
          status: 'healthy',
          cooldownUntil: 0,
          usageCount: 0,
          dailyUsageCount: 0,
          dailyDateKey: '2026-11-27',
          failoverCount: 0,
          addedAt: clockMs,
          isEnvDefault: false
        },
        {
          id: 'admin_gem_2',
          provider: 'gemini',
          label: 'Admin Key #2',
          apiKey: 'AIzaSyAdminKeyTwo0000002',
          maskedKey: 'AIza...0002',
          enabled: true,
          status: 'healthy',
          cooldownUntil: 0,
          usageCount: 0,
          dailyUsageCount: 0,
          dailyDateKey: '2026-11-27',
          failoverCount: 0,
          addedAt: clockMs,
          isEnvDefault: false
        },
        {
          id: 'admin_groq_1',
          provider: 'groq',
          label: 'Groq Key #1',
          apiKey: 'gsk_preservedGroqKey123456',
          maskedKey: 'gsk_...3456',
          enabled: true,
          status: 'healthy',
          cooldownUntil: 0,
          usageCount: 5,
          dailyUsageCount: 2,
          dailyDateKey: '2026-11-27',
          failoverCount: 0,
          addedAt: clockMs,
          isEnvDefault: false
        }
      ]
    };
    fs.writeFileSync(poolFile, JSON.stringify(initialPool, null, 2), 'utf-8');

    const triedOrder: string[] = [];
    const rotatedEvents: string[] = [];

    // Admin Key #1 hits 429 daily quota -> auto-rotates to Admin Key #2 (NOT Env Free Key)
    const call1 = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => {
        triedOrder.push(keyRec.id);
        if (keyRec.id === 'admin_gem_1') {
          throw new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"Generate content requests per day limit exceeded on Free Tier"}}');
        }
        return `ok:${keyRec.id}`;
      },
      {
        poolFilePath: poolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        nowMs: () => clockMs,
        onRotate: (info) => rotatedEvents.push(`${info.failedLabel}->${info.nextLabel}`)
      }
    );

    assert.equal(call1.result, 'ok:admin_gem_2');
    assert.deepEqual(triedOrder, ['admin_gem_1', 'admin_gem_2']);
    assert.deepEqual(rotatedEvents, ['Admin Key #1->Admin Key #2']);

    // Verify persisted state: admin_gem_1 in 24h cooldown, admin_gem_2 usage incremented, groq preserved
    const persisted = loadOriginalRecapGeminiPoolState({
      poolFilePath: poolFile,
      envGeminiApiKey: '',
      envGeminiApiKeys: '',
      nowMs: () => clockMs
    });
    assert.equal(persisted.totalFailovers, 1);
    const k1 = persisted.keys.find((k) => k.id === 'admin_gem_1');
    const k2 = persisted.keys.find((k) => k.id === 'admin_gem_2');
    const groq = persisted.keys.find((k) => k.id === 'admin_groq_1');
    assert.equal(k1?.status, 'cooldown');
    assert.ok((k1?.cooldownUntil || 0) > clockMs + 23 * 3600 * 1000);
    assert.equal(k2?.usageCount, 1);
    assert.equal(groq?.usageCount, 5);

    // If Admin Key #2 hits 401 invalid, seamlessly fails over to Env Free Key
    const call2 = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => {
        if (keyRec.id === 'admin_gem_2') {
          throw new Error('401 API_KEY_INVALID');
        }
        return `fallback:${keyRec.id}`;
      },
      {
        poolFilePath: poolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        nowMs: () => clockMs
      }
    );
    assert.equal(call2.result, 'fallback:env_gemini_1');

    // Advance clock past 24h cooldown -> Admin Key #1 auto-restores to healthy and is picked first again
    clockMs += 25 * 3600 * 1000;
    const call3 = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => `restored:${keyRec.id}`,
      {
        poolFilePath: poolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        nowMs: () => clockMs
      }
    );
    assert.equal(call3.result, 'restored:admin_gem_1');

    // Tier 2 Settings key test: when only an exhausted env default exists, Settings key runs immediately & is not written to admin pool
    const previewPoolFile = path.join(tmpDir, 'preview_pool.json');
    fs.writeFileSync(
      previewPoolFile,
      JSON.stringify(
        {
          geminiCursor: 0,
          groqCursor: 0,
          totalFailovers: 0,
          keys: [
            {
              id: 'env_gemini_1',
              provider: 'gemini',
              label: 'Env Free Key',
              apiKey: 'AIzaSyEnvExhausted000001',
              maskedKey: 'AIza...0001',
              enabled: true,
              status: 'cooldown',
              cooldownUntil: clockMs + 3_600_000,
              usageCount: 1,
              dailyUsageCount: 1,
              dailyDateKey: '2026-11-27',
              failoverCount: 1,
              addedAt: clockMs,
              isEnvDefault: true
            }
          ]
        },
        null,
        2
      ),
      'utf-8'
    );
    const settingsCall = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => `settings_used:${keyRec.id}:${keyRec.apiKey}`,
      {
        poolFilePath: previewPoolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        userGeminiApiKeys: ['AIzaSyUserFreshSettingsKey99'],
        nowMs: () => clockMs
      }
    );
    assert.equal(settingsCall.result, 'settings_used:user_settings_gemini_1:AIzaSyUserFreshSettingsKey99');
    const savedPreview = JSON.parse(fs.readFileSync(previewPoolFile, 'utf-8'));
    assert.equal(
      savedPreview.keys.some((k: any) => k.apiKey === 'AIzaSyUserFreshSettingsKey99'),
      false
    );

    // Transient 503 recovery test: healthy Settings key retries with backoff instead of immediately rotating into an exhausted env key
    let transientAttempts = 0;
    const transientCall = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => {
        transientAttempts++;
        if (transientAttempts === 1) {
          throw new Error('503 Service Unavailable: model overloaded');
        }
        return `recovered:${keyRec.id}:try${transientAttempts}`;
      },
      {
        poolFilePath: previewPoolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        userGeminiApiKeys: ['AIzaSyUserFreshSettingsKey99'],
        maxTransientRetriesPerKey: 2,
        transientRetryDelayMs: 0,
        nowMs: () => clockMs
      }
    );
    assert.equal(transientCall.result, 'recovered:user_settings_gemini_1:try2');
    assert.equal(transientAttempts, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('normalizeAiSceneMatchCandidate converts absolute timestamps and findNonOverlappingFallbackVisualRange allocates non-overlapping non-filler ranges', () => {
  // Absolute timestamps returned for Window #2 (windowStartSec=85, clipDurationSec=72) convert cleanly to clip-relative
  const normalized = normalizeAiSceneMatchCandidate(
    { index: 12, startSec: 95.0, endSec: 100.5, reason: 'Action beat' },
    85,
    72
  );
  assert.ok(normalized);
  assert.equal(normalized.sentenceIndex, 12);
  assert.equal(normalized.relStartSec, 10.0);
  assert.equal(normalized.relEndSec, 15.5);

  // Fallback avoids already-used [10, 18] and filler [0, 5], snapping near shot cut at 18.0s
  const used = [{ startSec: 10, endSec: 18 }];
  const low = [{ startSec: 0, endSec: 5 }];
  const fb = findNonOverlappingFallbackVisualRange({
    sentenceIndex: 4,
    refSec: 18.2,
    requiredDurationSec: 5.0,
    sourceDurationSec: 157,
    windowStartSec: 0,
    clipDurationSec: 90,
    shotCutsAbsSec: [0, 5.0, 10.0, 18.0, 26.0],
    alreadyUsedAbsRanges: used,
    lowImportanceAbsRanges: low
  });
  assert.ok(fb);
  assert.equal(fb.absStartSec, 18);
  assert.equal(fb.absEndSec, 23);
  // Strictly zero overlap with used or low-importance ranges
  assert.ok(fb.absStartSec >= 18);
  assert.ok(fb.absStartSec >= 5);
});

test('resolveOriginalRecapModelChain supports requested models, orders preferred model first, and blocks deprecated models', () => {
  const autoChain = resolveOriginalRecapModelChain('auto');
  assert.deepEqual(autoChain, [...ORIGINAL_RECAP_FALLBACK_MODEL_CHAIN]);
  assert.ok(autoChain.includes('gemini-4-hydrogen'));
  assert.ok(autoChain.includes('gemini-3.1-flash-lite'));
  assert.ok(autoChain.includes('gemini-2.5-flash'));
  assert.ok(autoChain.includes('gemini-3.5-flash-lite'));

  const flash25Chain = resolveOriginalRecapModelChain('gemini-2.5-flash');
  assert.equal(flash25Chain[0], 'gemini-2.5-flash');
  assert.equal(new Set(flash25Chain).size, flash25Chain.length);

  const lite35Chain = resolveOriginalRecapModelChain('gemini-3.5-flash-lite');
  assert.equal(lite35Chain[0], 'gemini-3.5-flash-lite');
  assert.equal(lite35Chain.length, ORIGINAL_RECAP_FALLBACK_MODEL_CHAIN.length);

  const lite31Chain = resolveOriginalRecapModelChain('gemini-3.1-flash-lite');
  assert.equal(lite31Chain[0], 'gemini-3.1-flash-lite');

  const deprecatedId = `gemini-${'2.0'}-flash`;
  assert.equal(isSupportedOriginalRecapAiModel(deprecatedId), false);
  assert.deepEqual(resolveOriginalRecapModelChain(deprecatedId), [...ORIGINAL_RECAP_FALLBACK_MODEL_CHAIN]);
  assert.equal(
    ORIGINAL_RECAP_AI_MODEL_OPTIONS.some((o) => o.id === deprecatedId),
    false
  );
});

test('isModelFallbackEligibleError and skipPoolCooldownOnQuota allow per-model fallback on same healthy key without resting it', async () => {
  assert.equal(
    isModelFallbackEligibleError(new Error('429 RESOURCE_EXHAUSTED: Generate content requests per day limit exceeded')),
    true
  );
  assert.equal(
    isModelFallbackEligibleError(new Error('404 NOT_FOUND: models/gemini-3.5-flash-lite is not found for API version')),
    true
  );
  assert.equal(
    isModelFallbackEligibleError(new Error('503 Service Unavailable: overloaded')),
    true
  );
  assert.equal(
    isModelFallbackEligibleError(new Error('401 API_KEY_INVALID: API key not valid')),
    false
  );
  assert.equal(isModelFallbackEligibleError(new Error('Unexpected token in JSON')), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orig-recap-model-fallback-'));
  const poolFile = path.join(tmpDir, 'admin_api_key_pool.json');
  const clockMs = 1_760_000_000_000;

  try {
    fs.writeFileSync(
      poolFile,
      JSON.stringify({
        keys: [
          {
            id: 'adm_key_single',
            provider: 'gemini',
            label: 'Admin Key #1',
            apiKey: 'AIzaSySingleHealthyKey0001',
            maskedKey: 'AIza...0001',
            enabled: true,
            status: 'healthy',
            cooldownUntil: 0,
            usageCount: 0,
            dailyUsageCount: 0,
            dailyDateKey: '2026-11-27',
            failoverCount: 0,
            addedAt: clockMs,
            isEnvDefault: false
          }
        ],
        geminiCursor: 0,
        groqCursor: 0,
        totalFailovers: 0
      }),
      'utf-8'
    );

    // Model #1 hits 429 with skipPoolCooldownOnQuota: true -> pool key stays healthy for Model #2
    await assert.rejects(
      executeOriginalRecapWithGeminiKeyPool(
        async () => {
          throw new Error('429 RESOURCE_EXHAUSTED: quota exceeded for model gemini-4-hydrogen');
        },
        {
          poolFilePath: poolFile,
          envGeminiApiKey: '',
          envGeminiApiKeys: '',
          skipPoolCooldownOnQuota: true,
          nowMs: () => clockMs
        }
      ),
      /quota/i
    );

    const afterModel1 = loadOriginalRecapGeminiPoolState({
      poolFilePath: poolFile,
      envGeminiApiKey: '',
      envGeminiApiKeys: '',
      nowMs: () => clockMs
    });
    assert.equal(afterModel1.keys[0].status, 'healthy');
    assert.equal(afterModel1.keys[0].cooldownUntil, 0);

    // Model #2 succeeds immediately using the exact same healthy key
    const model2Call = await executeOriginalRecapWithGeminiKeyPool(
      async (_ai, keyRec) => `ok_fallback_model:${keyRec.id}`,
      {
        poolFilePath: poolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        skipPoolCooldownOnQuota: false,
        nowMs: () => clockMs
      }
    );
    assert.equal(model2Call.result, 'ok_fallback_model:adm_key_single');

    // Invalid key (401) is STILL immediately persisted even when skipPoolCooldownOnQuota is true
    await assert.rejects(
      executeOriginalRecapWithGeminiKeyPool(
        async () => {
          throw new Error('401 API_KEY_INVALID: API key not valid');
        },
        {
          poolFilePath: poolFile,
          envGeminiApiKey: '',
          envGeminiApiKeys: '',
          skipPoolCooldownOnQuota: true,
          nowMs: () => clockMs
        }
      )
    );
    const afterInvalid = loadOriginalRecapGeminiPoolState({
      poolFilePath: poolFile,
      envGeminiApiKey: '',
      envGeminiApiKeys: '',
      nowMs: () => clockMs
    });
    assert.equal(afterInvalid.keys[0].status, 'invalid');

    // fastFallbackOnTransientOverload: 503 fails immediately on first try so next model runs on same Settings key
    let fastAttempts = 0;
    await assert.rejects(
      executeOriginalRecapWithGeminiKeyPool(
        async () => {
          fastAttempts++;
          throw new Error('503 Service Unavailable: overloaded');
        },
        {
          poolFilePath: poolFile,
          envGeminiApiKey: '',
          envGeminiApiKeys: '',
          userGeminiApiKeys: ['AIzaSyUserFastFallbackKey01'],
          fastFallbackOnTransientOverload: true,
          maxTransientRetriesPerKey: 2,
          transientRetryDelayMs: 0,
          nowMs: () => clockMs
        }
      ),
      /503/
    );
    assert.equal(fastAttempts, 1);

    // apiVersion override: TTS calls pass 'v1beta' so speechConfig/speechMetadata are accepted instead of SDK default 'v1'
    let capturedApiVersion = '';
    await executeOriginalRecapWithGeminiKeyPool(
      async (ai) => {
        capturedApiVersion = (ai as any).apiClient?.getApiVersion?.() || '';
        return 'ok_v1beta';
      },
      {
        poolFilePath: poolFile,
        envGeminiApiKey: '',
        envGeminiApiKeys: '',
        userGeminiApiKeys: ['AIzaSyUserFastFallbackKey01'],
        apiVersion: 'v1beta',
        nowMs: () => clockMs
      }
    );
    assert.equal(capturedApiVersion, 'v1beta');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Pro Director Flow merges all 10 Recap Studio voices, aspect/copyright filters, Burmese font ASS subtitles, and short progress labels', () => {
  // 1) All 12 stages have concise short labels and accurate 0-100% progress computation
  for (const st of ORIGINAL_RECAP_FLOW_STAGES) {
    const short = SHORT_FLOW_STAGE_LABELS[st.key];
    assert.ok(short && short.en.length > 0 && short.en.length <= 24, `Expected short EN label for ${st.key}`);
    assert.ok(short && short.my.length > 0, `Expected short MY label for ${st.key}`);
  }
  const pendingStages = ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'pending' as const }));
  assert.equal(computeFlowProgressPercent(pendingStages), 0);

  const midStages = ORIGINAL_RECAP_FLOW_STAGES.map((s, idx) => ({
    ...s,
    status: (idx < 6 ? 'completed' : idx === 6 ? 'running' : 'pending') as
      | 'completed'
      | 'running'
      | 'pending'
  }));
  const midPct = computeFlowProgressPercent(midStages);
  assert.ok(midPct >= 50 && midPct <= 58, `Expected mid progress ~54%, got ${midPct}%`);

  const doneStages = ORIGINAL_RECAP_FLOW_STAGES.map((s) => ({ ...s, status: 'completed' as const }));
  assert.equal(computeFlowProgressPercent(doneStages), 100);

  // 2) Voice resolver supports Thiha (male) + Nilar (female) Edge Neural voices AND all 8 Gemini Studio Pro voices
  const thiha = resolveOriginalRecapVoiceSpec('male', 'Burmese');
  assert.equal(thiha.engine, 'edge-neural');
  assert.equal(thiha.edgeVoiceName, 'my-MM-ThihaNeural');
  assert.equal(thiha.voiceGender, 'male');

  const nilar = resolveOriginalRecapVoiceSpec('female', 'Burmese');
  assert.equal(nilar.engine, 'edge-neural');
  assert.equal(nilar.edgeVoiceName, 'my-MM-NilarNeural');
  assert.equal(nilar.voiceGender, 'female');

  const nilarEn = resolveOriginalRecapVoiceSpec('female', 'English');
  assert.equal(nilarEn.edgeVoiceName, 'en-US-AvaNeural');

  for (const gemVoice of ['Kore', 'Aoede', 'Charon', 'Leda', 'Fenrir', 'Puck', 'Orus', 'Zephyr']) {
    const resolved = resolveOriginalRecapVoiceSpec(gemVoice.toLowerCase(), 'Burmese');
    assert.equal(resolved.engine, 'gemini-tts');
    assert.equal(resolved.geminiVoiceName, gemVoice);
  }

  // 3) Video editing filter builder applies 9:16 blur pad, crop fill, HD 1080p, Mirror, Zoom, Crop, Color Shift, Grain, and Watermark Blur
  const padPlan = buildOriginalRecapVideoEditFilters(1280, 720, {
    aspectRatio: '9:16',
    fitMode: 'pad',
    outputHD: true,
    mirror: true,
    zoom: true,
    crop: true,
    grain: true,
    colorShift: true,
    colorShiftPreset: 'cinema_teal',
    blurWatermark: true,
    blurX: 70,
    blurY: 5,
    blurWidth: 25,
    blurHeight: 10
  });
  assert.equal(padPlan.outW, 720);
  assert.equal(padPlan.outH, 1280);
  const padGraph = padPlan.filterGraphParts.join(';');
  assert.ok(padGraph.includes('hflip'));
  assert.ok(padGraph.includes('noise=alls=7'));
  assert.ok(padGraph.includes('boxblur=6:2'));
  assert.ok(padGraph.includes('boxblur=18:2'));
  assert.equal(padPlan.outputLabel, '[vblurred]');

  const cropPlan = buildOriginalRecapVideoEditFilters(720, 1280, {
    aspectRatio: '16:9',
    fitMode: 'crop'
  });
  assert.equal(cropPlan.outW, 1280);
  assert.equal(cropPlan.outH, 720);
  assert.ok(cropPlan.filterGraphParts.join(';').includes('force_original_aspect_ratio=increase,crop=1280:720'));

  // 4) buildSubtitleAssText honors Burmese stylish fonts (Pyidaungsu, Padauk_Bold, Noto_Serif_Bold), Box vs Outline, size & position
  const sampleTimeline = [{ sentenceIndex: 1, text: 'မင်္ဂလာပါ စမ်းသပ်စာတန်း။', startSec: 0, endSec: 4.5 }];
  const styledAss = buildSubtitleAssText(sampleTimeline, 720, 1280, 'Burmese', {
    fontStyle: 'Noto_Serif_Bold',
    style: 'box_black',
    fontSize: 44,
    positionY: 82
  });
  assert.ok(styledAss.includes('Style: BoxBg,Arial,20,&H28000000,'));
  assert.ok(styledAss.includes('Style: Default,Noto Serif Myanmar,'));
  assert.ok(styledAss.includes(',1,2.1,0,5,'), 'Expected BorderStyle=1 + Alignment=5 on Default text layer');
  assert.ok(styledAss.includes('Dialogue: 0,0:00:00.00,0:00:04.50,BoxBg,,0,0,0,,{\\an5\\pos(360,1050)\\p1}'));
  assert.ok(styledAss.includes('Dialogue: 1,0:00:00.00,0:00:04.50,Default,,0,0,0,,{\\an5\\pos(360,1050)\\q0}'));
  assert.ok(styledAss.includes('PlayResX: 720'));
  assert.ok(styledAss.includes('PlayResY: 1280'));
});

test('Pro Director Flow router enforces Credit Mode authorization (402) and accepts r2ObjectKey direct uploads', async () => {
  const express = (await import('express')).default;
  const http = await import('http');
  const { createOriginalRecapRouter } = await import('./originalRecapRouter');

  let r2DownloadRequestedKey = '';
  const app = express();
  app.use(express.json());
  app.use(
    '/api/original-recap',
    createOriginalRecapRouter({
      authorizeCreditRun: (_req, { durationSec }) => {
        if (durationSec > 100) {
          return {
            ok: false,
            status: 402,
            requiredCredits: 3,
            currentCredits: 1,
            error: 'Insufficient credits'
          };
        }
        return {
          ok: true,
          userId: 'usr_credit_test',
          email: 'credit@test.local',
          name: 'Credit Tester',
          requiredCredits: 1,
          currentCredits: 10,
          suppressTelegram: true
        };
      },
      downloadR2VideoToLocal: async (key) => {
        r2DownloadRequestedKey = key;
        return false; // fail cleanly inside background job without invoking real FFmpeg/Gemini
      }
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    // 1) Insufficient credits in Credit Mode must return HTTP 402 immediately
    const deniedRes = await fetch(`http://127.0.0.1:${port}/api/original-recap/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        r2ObjectKey: 'uploads/2026-11-28/demo_clip.mp4',
        billingMode: 'credit',
        sourceDurationSec: 180
      })
    });
    assert.equal(deniedRes.status, 402);
    const deniedJson = (await deniedRes.json()) as { ok: boolean; requiredCredits?: number };
    assert.equal(deniedJson.ok, false);
    assert.equal(deniedJson.requiredCredits, 3);

    // 2) Sufficient credits + r2ObjectKey returns 202 with storageMode='r2_direct' and triggers R2 download
    const okRes = await fetch(`http://127.0.0.1:${port}/api/original-recap/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        r2ObjectKey: 'uploads/2026-11-28/fast_r2_clip.mp4',
        billingMode: 'credit',
        sourceDurationSec: 45
      })
    });
    assert.equal(okRes.status, 202);
    const okJson = (await okRes.json()) as { ok: boolean; storageMode?: string; jobId?: string };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.storageMode, 'r2_direct');
    assert.ok(okJson.jobId);

    // Wait briefly for background adapter to invoke downloadR2VideoToLocal
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(r2DownloadRequestedKey, 'uploads/2026-11-28/fast_r2_clip.mp4');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('estimateSpeechDurationSec reflects crisp +8% recap narration speed and Free Mode runs without credit check', async () => {
  // Burmese ~14.5 chars/sec -> 72 chars ~ 4.97s
  const myDur = estimateSpeechDurationSec(
    'လူငယ်က ဟောင်းနွမ်းနေတဲ့ သစ်သားကုလားထိုင်ကို သေချာကော်ပတ်တိုက်ပြီး သန့်စင်လိုက်ပါတယ်။',
    'Burmese'
  );
  assert.ok(myDur >= 5.0 && myDur <= 7.0, `Expected crisp Burmese estimate, got ${myDur}`);

  // Short Burmese sentence floors cleanly at 3.2s
  assert.equal(estimateSpeechDurationSec('တံခါးဖွင့်လိုက်ပါတယ်။', 'Burmese'), 3.2);

  // English ~2.85 words/sec -> 14 words ~ 4.91s
  const enDur = estimateSpeechDurationSec(
    'The mechanic strips every rusted bolt from the frame before painting it bright blue.',
    'English'
  );
  assert.ok(enDur >= 4.5 && enDur <= 5.5, `Expected crisp English estimate, got ${enDur}`);

  const express = (await import('express')).default;
  const http = await import('http');
  const { createOriginalRecapRouter } = await import('./originalRecapRouter');

  let creditAuthCalled = false;
  const app = express();
  app.use(express.json());
  app.use(
    '/api/original-recap',
    createOriginalRecapRouter({
      authorizeCreditRun: (_req, { durationSec }) => {
        creditAuthCalled = true;
        if (durationSec > 152) {
          return { ok: false, status: 403, isFreeTier: true, tier: 'free', error: 'Duration > 2:30' };
        }
        return {
          ok: true,
          userId: 'free_tester',
          email: 'free@test.local',
          name: 'Free Tester',
          requiredCredits: 0,
          currentCredits: 0,
          isFreeTier: true,
          tier: 'free',
          freeRemaining: 5,
          suppressTelegram: true
        };
      }
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/original-recap/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localUploadId: 'free_mode_test_clip.mp4',
        billingMode: 'free',
        sourceDurationSec: 45
      })
    });
    assert.equal(res.status, 202);
    const json = (await res.json()) as { ok: boolean; jobId?: string };
    assert.equal(json.ok, true);
    assert.ok(json.jobId);
    assert.equal(creditAuthCalled, true);

    const overDurRes = await fetch(`http://127.0.0.1:${port}/api/original-recap/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localUploadId: 'free_mode_long_clip.mp4',
        billingMode: 'free',
        sourceDurationSec: 200
      })
    });
    assert.equal(overDurRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Pro Director Flow upgrades: Story Combos, 22 AI Voices, Subtitle Language & Box/Text Colors, Brand Watermark, Timed Blur/Text, and MP4 query helper', () => {
  // 1) Story Combo presets (Horror & Mystery, Action, Drama, Anime, Wildlife, DIY, Science, Viral)
  assert.equal(STORY_COMBO_PRESETS.length, 8);
  const horrorCombo = STORY_COMBO_PRESETS.find((c) => c.id === 'horror_mystery');
  assert.ok(horrorCombo);
  assert.equal(horrorCombo.category, 'Mystery / Thriller / True Crime');
  assert.equal(horrorCombo.scriptStyle, 'Storytelling');
  assert.equal(horrorCombo.narrationTone, 'Dramatic');

  // 2) Expanded 32 AI Voices (12 Free No-API-Key Edge Neural + 20 Pro Studio voices)
  assert.equal(PRO_DIRECTOR_EXTRA_VOICES.length, 12);
  assert.equal(PRO_DIRECTOR_VOICE_OPTIONS.length, 32);
  const freeDirectorVoices = PRO_DIRECTOR_VOICE_OPTIONS.filter((v) => v.tier === 'free');
  assert.equal(freeDirectorVoices.length, 12);
  for (const fv of freeDirectorVoices) {
    const spec = resolveOriginalRecapVoiceSpec(fv.id, 'Burmese');
    assert.equal(spec.engine, 'edge-neural', `Expected ${fv.id} to use edge-neural (no API key)`);
    assert.ok(spec.edgeVoiceName === 'my-MM-ThihaNeural' || spec.edgeVoiceName === 'my-MM-NilarNeural');
    assert.ok(spec.edgeRate && spec.edgePitch);
  }
  assert.equal(resolveOriginalRecapVoiceSpec('free_cinema_male', 'Burmese').edgePitch, '-12Hz');
  assert.equal(resolveOriginalRecapVoiceSpec('free_anime_female', 'Burmese').edgePitch, '+16Hz');
  assert.equal(resolveOriginalRecapVoiceSpec('algenib', 'Burmese').geminiVoiceName, 'Algenib');
  assert.equal(resolveOriginalRecapVoiceSpec('achernar', 'English').geminiVoiceName, 'Achernar');
  assert.equal(resolveOriginalRecapVoiceSpec('despina', 'Thai').geminiVoiceName, 'Despina');
  assert.equal(resolveOriginalRecapVoiceSpec('zubenelgenubi', 'Burmese').geminiVoiceName, 'Zubenelgenubi');
  assert.equal(resolveOriginalRecapVoiceSpec('gacrux', 'Burmese').engine, 'gemini-tts');

  // 3) Subtitle Box Color presets, custom text color, watermark text, timed text & multilingual font in ASS
  assert.ok(SUBTITLE_BOX_COLOR_PRESETS.length >= 8);
  const redBox = SUBTITLE_BOX_COLOR_PRESETS.find((p) => p.id === 'crimson');
  assert.equal(redBox?.hex, '#B91C1C');

  const timeline = [{ sentenceIndex: 1, text: 'บทสรุปเรื่องราวลึกลับนี้เริ่มต้นขึ้นแล้ว', startSec: 0, endSec: 4.0 }];
  const thaiBoxAss = buildSubtitleAssText(timeline, 720, 1280, 'Thai', {
    subtitlesEnabled: true,
    style: 'box_black',
    boxColor: '#B91C1C',
    textColor: '#FFE600',
    fontSize: 42,
    positionY: 85,
    watermarkText: {
      enabled: true,
      text: '@ProChannel',
      pos: 'tr',
      sizePx: 20,
      opacity: 80,
      moving: false
    },
    timedTexts: [
      {
        id: 'tt-1',
        text: 'Watch Part 2',
        startSec: 1.5,
        endSec: 4.5,
        x: 50,
        y: 24,
        fontSize: 32,
        color: '#FFFFFF',
        bgColor: '#0F172A'
      }
    ],
    totalDurationSec: 20
  });
  // Crimson (#B91C1C -> BGR 1C1CB9) + Yellow (#FFE600 -> BGR 00E6FF)
  assert.ok(thaiBoxAss.includes('&H281C1CB9'), 'Expected crimson box color in ASS');
  assert.ok(thaiBoxAss.includes('&H0000E6FF'), 'Expected yellow text color in ASS');
  assert.ok(thaiBoxAss.includes('Style: Default,Noto Sans Thai,'), 'Expected Thai subtitle font');
  assert.ok(thaiBoxAss.includes('@ProChannel'), 'Expected Watermark Dialogue event');
  assert.ok(thaiBoxAss.includes('Watch Part 2'), 'Expected TimedText Dialogue event');

  // Moving watermark generates multiple \\move keyframes
  const movingWmAss = buildSubtitleAssText([], 720, 1280, 'English', {
    subtitlesEnabled: false,
    watermarkText: {
      enabled: true,
      text: 'NO REUPLOAD',
      pos: 'mc',
      sizePx: 18,
      opacity: 70,
      moving: true
    },
    totalDurationSec: 18
  });
  assert.ok(movingWmAss.includes('\\move('), 'Expected moving watermark keyframes');
  assert.ok(!movingWmAss.includes(',Default,,'), 'Expected no subtitle dialogue when subtitlesEnabled=false');
  assert.ok(!movingWmAss.includes(',BoxBg,,'), 'Expected no subtitle box dialogue when subtitlesEnabled=false');

  // Stage 11 Subtitle Translation prompt
  const transPrompt = buildStage11SubtitleTranslatePrompt({
    sourceLanguage: 'Burmese',
    subtitleLanguage: 'English',
    lines: [{ sentenceIndex: 1, text: 'တံခါးနောက်ကွယ်က လျှို့ဝှက်ချက်' }]
  });
  assert.ok(transPrompt.includes('Burmese') && transPrompt.includes('English'));
  assert.ok(transPrompt.includes('"sentenceIndex": 1'));

  // 4) Timed Blur FFmpeg filter generation
  const timedBlurPlan = buildOriginalRecapVideoEditFilters(1280, 720, {
    aspectRatio: '9:16',
    fitMode: 'pad',
    timedBlurs: [
      { id: 'tb-1', startSec: 2.0, endSec: 6.5, x: 10, y: 15, width: 35, height: 14, blurStrength: 24 }
    ]
  });
  const timedGraph = timedBlurPlan.filterGraphParts.join(';');
  assert.ok(timedGraph.includes("enable='between(t,2.00,6.50)'"), 'Expected FFmpeg timed blur enable expression');
  assert.ok(timedGraph.includes('boxblur='), 'Expected FFmpeg boxblur for timed blur');

  // 5) appendMp4DownloadQuery for Pro Director Flow /api/original-recap/video/... prevents __cookie_check.html downloads
  const directDlUrl = appendMp4DownloadQuery(
    '/api/original-recap/video/orig_1777_final.mp4',
    'My_Horror_Recap_2026.mp4'
  );
  assert.equal(
    directDlUrl,
    '/api/original-recap/video/orig_1777_final.mp4?dl=1&name=My_Horror_Recap_2026.mp4'
  );
  assert.equal(
    appendMp4DownloadQuery('https://r2.example.com/file.mp4', 'test.mp4'),
    'https://r2.example.com/file.mp4'
  );
});




