import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  toMyanmarNumeral,
  formatPartBadgeLabel,
  stripPartSuffixFromTitle,
  formatSeriesTitleWithPart,
  wrapBurmeseHeadlineLines,
  balancePosterHeadlineLines,
  extractLocalFallbackTitles,
  buildThumbnailImagePromptTemplate,
  buildGeminiAppQuickPrompt,
  buildCleanPosterArtworkPrompt,
  buildSceneTransformPosterPrompt,
  selectBestFramesByIndices,
  normalizeDirectorAnalysisResult,
  buildThumbnailCandidates,
  buildPart2ContinuationCandidates,
  resolveThumbnailDimensions,
  resolveThumbnailFontOption,
  resolveThumbnailColorPreset,
  buildGeminiThumbnailPromptSuite,
  sanitizeBurmeseTitle,
  parseSafeLocalVideoFilename,
  clampThumbnailIntroDuration,
  resolveThumbnailPrependDimensions,
  buildThumbnailPrependFfmpegFilter,
  THUMBNAIL_FONT_OPTIONS,
  THUMBNAIL_COLOR_PRESETS,
  POSTER_THEME_SPECS,
  type SavedSeriesPreset
} from './thumbnailStudio';

test('toMyanmarNumeral and formatPartBadgeLabel format Part 1 and Part 2 accurately', () => {
  assert.equal(toMyanmarNumeral(1), '၁');
  assert.equal(toMyanmarNumeral(2), '၂');
  assert.equal(toMyanmarNumeral(12), '၁၂');
  assert.equal(formatPartBadgeLabel(1), 'အပိုင်း (၁)');
  assert.equal(formatPartBadgeLabel(2), 'အပိုင်း (၂)');
  assert.equal(formatPartBadgeLabel(null), '');
});

test('stripPartSuffixFromTitle and formatSeriesTitleWithPart cleanly transition Part 1 to Part 2', () => {
  assert.equal(
    stripPartSuffixFromTitle('မြွေစကားနားလည်တဲ့ကောင်လေး — အပိုင်း (၁)'),
    'မြွေစကားနားလည်တဲ့ကောင်လေး'
  );
  assert.equal(stripPartSuffixFromTitle('Shadow Hero Part 1'), 'Shadow Hero');
  assert.equal(
    formatSeriesTitleWithPart('မြွေစကားနားလည်တဲ့ကောင်လေး — အပိုင်း (၁)', 2),
    'မြွေစကားနားလည်တဲ့ကောင်လေး — အပိုင်း (၂)'
  );
  assert.equal(
    formatSeriesTitleWithPart('မြွေစကားနားလည်တဲ့ကောင်လေး', null),
    'မြွေစကားနားလည်တဲ့ကောင်လေး'
  );
});

test('wrapBurmeseHeadlineLines and balancePosterHeadlineLines create symmetrical poster lockups without splitting marks', () => {
  const headline = 'မထင်မှတ်ထားတဲ့ ဇာတ်သိမ်းပိုင်းမှာ အားလုံးအံ့ဩသွားရတဲ့အဖြစ်';
  const lines = wrapBurmeseHeadlineLines(headline, 18, 3);
  assert.ok(lines.length >= 2 && lines.length <= 3);
  for (const line of lines) {
    const firstCp = line.codePointAt(0) || 0;
    assert.ok(
      !(firstCp >= 0x102b && firstCp <= 0x103f),
      `Line started with orphan combining mark: "${line}"`
    );
  }

  const balanced = balancePosterHeadlineLines('ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ', false);
  assert.deepEqual(balanced, ['ကျောကုန်းပေါ်က', 'သွေးစာလုံး ကျိန်စာ']);

  const mmPrompt = buildGeminiAppQuickPrompt({
    selectedTitle: 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ',
    partNumber: 1,
    aspectRatio: '9:16'
  });
  assert.ok(mmPrompt.includes('ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ'));
  assert.ok(mmPrompt.includes('အပိုင်း (၁)'));
  assert.ok(mmPrompt.includes('9:16'));
});

test('extractLocalFallbackTitles derives video-matched titles from cues and script without slicing mid-syllable', () => {
  const titles = extractLocalFallbackTitles({
    rawTitle: 'SaveTik.co_7673413291896605967.mp4',
    cues: [
      { text: 'မထင်မှတ်ထားတဲ့ လျှို့ဝှက်အခန်းထဲက ဇာတ်လမ်းအစ' },
      { text: 'သတို့သမီးရဲ့ လက်ထပ်ပွဲကို ဖျက်ဆီးဖို့ ကြိုးစားချိန်' },
      { text: 'နောက်ဆုံးမှာ အမှန်တရား ပေါ်ထွက်သွားပါတယ်' }
    ]
  });
  assert.ok(titles.length >= 3);
  assert.equal(titles[0], 'မထင်မှတ်ထားတဲ့ လျှို့ဝှက်အခန်းထဲက ဇာတ်လမ်းအစ');
});

test('buildThumbnailImagePromptTemplate and normalizeDirectorAnalysisResult follow exact movie poster director spec', () => {
  const prompt = buildThumbnailImagePromptTemplate({
    sceneDescriptionEn: 'a scarred man in a dim hallway with glowing crimson runes on his back',
    selectedTitle: 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ',
    partNumber: 1,
    aspectRatio: '9:16'
  });
  assert.ok(prompt.startsWith('Flat front-facing full-bleed ultra-photorealistic 8K live-action cinematic movie recap poster photograph for a vertical 9:16 video thumbnail'));
  assert.ok(prompt.includes("reading 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ'"));
  assert.ok(prompt.includes("a sleek red badge with the text 'အပိုင်း (၁)'"));
  assert.ok(prompt.includes('NO cartoon, NO anime, NO illustration'));
  assert.ok(prompt.includes('Do not add any other words, Chinese/English text, watermarks, or borders.'));

  const cleanArtPrompt = buildCleanPosterArtworkPrompt({
    sceneDescriptionEn: 'two rivals standing inside a dimly lit hallway with tense expressions',
    aspectRatio: '9:16',
    styleVariant: 'dark_mystery'
  });
  assert.ok(cleanArtPrompt.includes('Ultra-photorealistic 8K live-action'));
  assert.ok(cleanArtPrompt.includes('NO cartoon, NO anime'));
  assert.ok(cleanArtPrompt.includes('NO text, NO letters'));

  const normalized = normalizeDirectorAnalysisResult({
    raw: {
      original_title: '《怨尸》 (Yuàn Shī)',
      detected_genre_burmese: 'သရဲ / ကျိန်စာ',
      best_frame_indices: [1, 3, 5, 3],
      summary_burmese: 'ပထမစာကြောင်း။ ဒုတိယစာကြောင်း။',
      suggested_titles: ['ခေါင်းစဉ် ၁', 'ခေါင်းစဉ် ၂', 'ခေါင်းစဉ် ၃', 'ခေါင်းစဉ် ၄', 'ခေါင်းစဉ် ၅'],
      selected_title: 'ခေါင်းစဉ် ၁',
      scene_descriptions_en: ['scene 1', 'scene 2', 'scene 3']
    },
    partNumber: 2,
    aspectRatio: '9:16'
  });
  assert.equal(normalized.suggested_titles.length, 5);
  assert.equal(normalized.original_title, '《怨尸》 (Yuàn Shī)');
  assert.equal(normalized.detected_genre_burmese, 'သရဲ / ကျိန်စာ');
  assert.deepEqual(normalized.best_frame_indices, [1, 3, 5]);
  assert.ok(normalized.thumbnail_image_prompt.includes("reading 'ခေါင်းစဉ် ၁'"));
  assert.ok(normalized.thumbnail_image_prompt.includes("'အပိုင်း (၂)'"));
});

test('buildSceneTransformPosterPrompt preserves real video character & selectBestFramesByIndices picks AI hero scenes', () => {
  const cleanTransform = buildSceneTransformPosterPrompt({
    sceneDescriptionEn: 'man seen from behind in dark corridor with cracked veins and glowing red characters on his back',
    aspectRatio: '9:16',
    styleVariant: 'crimson_corridor',
    directPromptWithText: false
  });
  assert.ok(cleanTransform.includes('attached real live-action video frame as the exact character and scene reference'));
  assert.ok(cleanTransform.includes('do NOT replace them with a different person'));
  assert.ok(cleanTransform.includes('NO cartoon, NO anime'));
  assert.ok(cleanTransform.includes('Strictly NO added text'));

  const directTextTransform = buildSceneTransformPosterPrompt({
    sceneDescriptionEn: 'man seen from behind in dark corridor with cracked veins',
    aspectRatio: '9:16',
    directPromptWithText: true,
    selectedTitle: 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ',
    partNumber: 1
  });
  assert.ok(directTextTransform.includes("reading 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ'"));
  assert.ok(directTextTransform.includes("reading 'အပိုင်း (၁)'"));

  const sixFrames = [0, 1, 2, 3, 4, 5].map((i) => ({
    id: `f-${i}`,
    label: `Frame ${i}`,
    timeSec: i * 10,
    dataUrl: `data:image/jpeg;base64,FRAME_${i}`
  }));
  const picked = selectBestFramesByIndices(sixFrames, [2, 5, 1]);
  assert.equal(picked.length, 3);
  assert.equal(picked[0].id, 'f-2');
  assert.equal(picked[1].id, 'f-5');
  assert.equal(picked[2].id, 'f-1');
});

test('buildPart2ContinuationCandidates preserves Part 1 poster + Title and auto-applies Part 2 across 3 thumbnails', () => {
  const part1Preset: SavedSeriesPreset = {
    id: 'series_1',
    baseTitle: 'မြွေစကားနားလည်တဲ့ကောင်လေး',
    partNumber: 1,
    layoutId: 'poster_gold_3d',
    frameDataUrl: 'data:image/jpeg;base64,PART1_SAVED_IMAGE',
    aspectRatio: '9:16',
    savedAt: Date.now()
  };

  const part2Result = buildPart2ContinuationCandidates({
    preset: part1Preset,
    currentVideoFrames: [
      { id: 'f1', label: 'Opening', timeSec: 4, dataUrl: 'data:image/jpeg;base64,P2_FRAME_1' },
      { id: 'f2', label: 'Middle', timeSec: 22, dataUrl: 'data:image/jpeg;base64,P2_FRAME_2' },
      { id: 'f3', label: 'Climax', timeSec: 48, dataUrl: 'data:image/jpeg;base64,P2_FRAME_3' }
    ],
    targetPartNumber: 2
  });

  assert.equal(part2Result.baseTitle, 'မြွေစကားနားလည်တဲ့ကောင်လေး');
  assert.equal(part2Result.partNumber, 2);
  assert.equal(part2Result.candidates.length, 3);
  assert.equal(part2Result.candidates[0].frameDataUrl, 'data:image/jpeg;base64,PART1_SAVED_IMAGE');
  assert.equal(part2Result.candidates[0].isReusedPart1Image, true);
  assert.equal(part2Result.candidates[0].layoutId, 'poster_gold_3d');
  assert.equal(part2Result.candidates[1].frameDataUrl, 'data:image/jpeg;base64,P2_FRAME_2');
  assert.equal(part2Result.candidates[2].frameDataUrl, 'data:image/jpeg;base64,P2_FRAME_3');

  const normalThree = buildThumbnailCandidates({
    frames: [
      { id: 'f1', label: 'Opening', timeSec: 3, dataUrl: 'data:image/jpeg;base64,F1' },
      { id: 'f2', label: 'Middle', timeSec: 15, dataUrl: 'data:image/jpeg;base64,F2' },
      { id: 'f3', label: 'Climax', timeSec: 28, dataUrl: 'data:image/jpeg;base64,F3' }
    ],
    partNumber: 1
  });
  assert.equal(normalThree.length, 3);
  assert.equal(normalThree[0].layoutId, 'poster_gold_3d');
  assert.equal(normalThree[1].layoutId, 'cinema_hook');
  assert.equal(normalThree[2].layoutId, 'viral_split');
});

test('resolveThumbnailDimensions maps aspect ratios and POSTER_THEME_SPECS defines all 3 poster styles', () => {
  assert.deepEqual(resolveThumbnailDimensions('9:16'), { width: 1080, height: 1920, cssAspect: '9 / 16' });
  assert.deepEqual(resolveThumbnailDimensions('16:9'), { width: 1280, height: 720, cssAspect: '16 / 9' });
  assert.deepEqual(resolveThumbnailDimensions('1:1'), { width: 1080, height: 1080, cssAspect: '1 / 1' });

  (['poster_gold_3d', 'cinema_hook', 'viral_split', 'dramatic_spotlight'] as const).forEach((id) => {
    const spec = POSTER_THEME_SPECS[id];
    assert.equal(spec.badgeStyle, 'crimson_gold_ribbon');
    assert.equal(spec.gradientStops.length, 4);
    assert.ok(spec.glowColor.length > 0);
  });
});

test('THUMBNAIL_FONT_OPTIONS (4 fonts) and THUMBNAIL_COLOR_PRESETS (6 3D colors) resolve cleanly and persist into Part 2', () => {
  assert.equal(THUMBNAIL_FONT_OPTIONS.length, 4);
  assert.equal(THUMBNAIL_COLOR_PRESETS.length, 6);

  assert.equal(resolveThumbnailFontOption('noto_serif').id, 'noto_serif');
  assert.equal(resolveThumbnailFontOption('unknown_font').id, 'noto_sans');
  assert.equal(resolveThumbnailColorPreset('electric_cyan').id, 'electric_cyan');
  assert.equal(resolveThumbnailColorPreset('unknown_color').id, 'molten_gold');

  for (const preset of THUMBNAIL_COLOR_PRESETS) {
    assert.equal(preset.gradientStops.length, 4);
    assert.ok(preset.swatchCss.includes('linear-gradient'));
    assert.ok(preset.outlineColor.startsWith('#'));
  }

  const savedPart1: SavedSeriesPreset = {
    id: 'series_styled',
    baseTitle: 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ',
    partNumber: 1,
    layoutId: 'poster_gold_3d',
    titleFontId: 'noto_serif',
    titleColorId: 'inferno_crimson',
    frameDataUrl: 'data:image/jpeg;base64,PART1_IMG',
    aspectRatio: '9:16',
    savedAt: Date.now()
  };

  const part2 = buildPart2ContinuationCandidates({
    preset: savedPart1,
    currentVideoFrames: [
      { id: 'f1', label: 'Hero', timeSec: 5, dataUrl: 'data:image/jpeg;base64,F1' }
    ]
  });
  assert.equal(part2.titleFontId, 'noto_serif');
  assert.equal(part2.titleColorId, 'inferno_crimson');
});

test('buildGeminiThumbnailPromptSuite generates all 6 Gemini App prompts with synced Title, Part, and Aspect Ratio', () => {
  const suitePart2 = buildGeminiThumbnailPromptSuite({
    selectedTitle: 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ — အပိုင်း (၁)',
    partNumber: 2,
    aspectRatio: '16:9',
    storySummary: 'လူငယ်တစ်ယောက်ရဲ့ ကျောပေါ်မှာ ထူးဆန်းတဲ့ သွေးစာလုံးတွေ ပေါ်လာပြီး ကျိန်စာစတင်ခဲ့ပါတယ်။'
  });

  assert.equal(suitePart2.length, 6);
  const ids = suitePart2.map((p) => p.id);
  assert.deepEqual(ids, [
    'gemini_video_my',
    'gemini_video_en_cinema',
    'gemini_video_thriller',
    'gemini_video_drama',
    'gemini_video_split',
    'gemini_video_clean'
  ]);

  // First 5 styles MUST include clean Burmese title, Part 2 (အပိုင်း (၂)), and 16:9 ratio,
  // and MUST NEVER inject generic corridor/hallway boilerplate even if a fallback sceneHint is passed!
  const poisonedSuite = buildGeminiThumbnailPromptSuite({
    selectedTitle: 'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ — အပိုင်း (၁)',
    partNumber: 2,
    aspectRatio: '16:9',
    sceneHint: 'shocked Asian protagonist standing inside a dimly lit eerie corridor under cold fluorescent shadows'
  });
  const uniquePromptTexts = new Set(poisonedSuite.map((p) => p.prompt));
  assert.equal(uniquePromptTexts.size, 6, 'All 6 Gemini prompts must be distinct');

  for (const item of poisonedSuite.slice(0, 5)) {
    assert.ok(
      item.prompt.includes('ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ'),
      `${item.id} missing clean title`
    );
    assert.ok(item.prompt.includes('အပိုင်း (၂)'), `${item.id} missing Part 2 badge`);
    assert.ok(item.prompt.includes('16:9'), `${item.id} missing 16:9 aspect ratio`);
    assert.ok(
      !item.prompt.includes('dimly lit eerie corridor') && !item.prompt.includes('cold fluorescent'),
      `${item.id} must NEVER inject generic corridor fallback text`
    );
  }

  // Clean artwork style must enforce zero text and real video fidelity
  const cleanArt = suitePart2[5];
  assert.ok(cleanArt.prompt.includes('STRICTLY ZERO TEXT'));
  assert.ok(cleanArt.prompt.includes('16:9'));
  assert.ok(!cleanArt.prompt.includes('dimly lit eerie corridor'));

  // Part null omits part badge cleanly
  const suiteNoPart = buildGeminiThumbnailPromptSuite({
    selectedTitle: 'နောက်ဆုံးအခန်းက လျှို့ဝှက်ချက်',
    partNumber: null,
    aspectRatio: '9:16'
  });
  assert.ok(suiteNoPart[0].prompt.includes('နောက်ဆုံးအခန်းက လျှို့ဝှက်ချက်'));
  assert.ok(!suiteNoPart[0].prompt.includes('အပိုင်း ('));
  assert.ok(suiteNoPart[0].prompt.includes('9:16'));
});

test('parseSafeLocalVideoFilename, clampThumbnailIntroDuration, and resolveThumbnailPrependDimensions validate safely', () => {
  assert.equal(parseSafeLocalVideoFilename('/api/recap/video/recap_123.mp4'), 'recap_123.mp4');
  assert.equal(
    parseSafeLocalVideoFilename('/api/original-recap/video/orig_456.mp4?dl=1&name=test.mp4'),
    'orig_456.mp4'
  );
  assert.equal(parseSafeLocalVideoFilename('clip-ok_1.mp4'), 'clip-ok_1.mp4');
  assert.equal(parseSafeLocalVideoFilename('../secret.mp4'), null);
  assert.equal(parseSafeLocalVideoFilename('/api/recap/video/sub/dir.mp4'), null);
  assert.equal(parseSafeLocalVideoFilename('/api/recap/video/file.mkv'), null);
  assert.equal(parseSafeLocalVideoFilename('https://evil.example/video.mp4'), null);

  assert.equal(clampThumbnailIntroDuration(0.1), 0.3);
  assert.equal(clampThumbnailIntroDuration(1.5), 1.5);
  assert.equal(clampThumbnailIntroDuration(12), 5.0);

  assert.deepEqual(
    resolveThumbnailPrependDimensions({ srcW: 720, srcH: 1280, targetAspectRatio: 'original' }),
    { width: 720, height: 1280 }
  );
  assert.deepEqual(
    resolveThumbnailPrependDimensions({ srcW: 720, srcH: 1280, targetAspectRatio: '16:9' }),
    { width: 1280, height: 720 }
  );
  assert.deepEqual(
    resolveThumbnailPrependDimensions({ srcW: 1080, srcH: 1920, targetAspectRatio: '1:1' }),
    { width: 1080, height: 1080 }
  );
});

test('REAL FFmpeg thumbnail prepend produces exact target dimensions, preserves audio, and adds intro duration cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw_thumb_prepend_test_'));
  try {
    const srcVideo = path.join(tmpDir, 'main.mp4');
    const thumbPng = path.join(tmpDir, 'thumb.png');
    const outCrop = path.join(tmpDir, 'merged_crop.mp4');
    const outPad = path.join(tmpDir, 'merged_pad.mp4');

    // Create 2.0s 720x1280 MP4 with stereo 44.1kHz AAC audio
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=navy:s=720x1280:r=30:d=2.0',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100:duration=2.0',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-ac',
        '2',
        '-ar',
        '44100',
        srcVideo
      ],
      { stdio: 'pipe' }
    );

    // Create 1280x720 landscape PNG thumbnail to verify portrait 720x1280 adaptation for BOTH crop and pad
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=1280x720:duration=0.1:rate=1',
        '-frames:v',
        '1',
        thumbPng
      ],
      { stdio: 'pipe' }
    );

    for (const [mode, outPath] of [
      ['crop', outCrop],
      ['pad', outPad]
    ] as const) {
      const { filterComplex, videoMap, audioMap } = buildThumbnailPrependFfmpegFilter({
        targetW: 720,
        targetH: 1280,
        targetFps: 30,
        introDurationSec: 1.5,
        fitMode: mode,
        hasMainAudio: true
      });
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-loop',
          '1',
          '-t',
          '1.5',
          '-i',
          thumbPng,
          '-i',
          srcVideo,
          '-filter_complex',
          filterComplex,
          '-map',
          videoMap,
          '-map',
          audioMap!,
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-ar',
          '44100',
          '-ac',
          '2',
          outPath
        ],
        { stdio: 'pipe' }
      );

      const probeJson = JSON.parse(
        execFileSync(
          'ffprobe',
          [
            '-v',
            'error',
            '-show_entries',
            'stream=codec_type,width,height:format=duration',
            '-of',
            'json',
            outPath
          ],
          { encoding: 'utf8' }
        )
      );
      const vStream = probeJson.streams.find((s: any) => s.codec_type === 'video');
      const aStream = probeJson.streams.find((s: any) => s.codec_type === 'audio');
      const durationSec = Number(probeJson.format.duration);

      assert.equal(vStream?.width, 720, `${mode} width mismatch`);
      assert.equal(vStream?.height, 1280, `${mode} height mismatch`);
      assert.ok(aStream, `${mode} missing audio stream`);
      assert.ok(
        durationSec >= 3.25 && durationSec <= 3.75,
        `${mode} expected ~3.50s (1.5s thumb + 2.0s main), got ${durationSec}s`
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('sanitizeBurmeseTitle, extractLocalFallbackTitles, and normalizeDirectorAnalysisResult enforce 5 strictly Burmese-only titles', () => {
  assert.equal(sanitizeBurmeseTitle('The Shadow Revenge Movie'), '');
  assert.equal(sanitizeBurmeseTitle('《怨尸》 Horror Film'), '');
  assert.equal(
    sanitizeBurmeseTitle('ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ (The Blood Curse)'),
    'ကျောကုန်းပေါ်က သွေးစာလုံး ကျိန်စာ'
  );

  const fallbackFromEnglish = extractLocalFallbackTitles({
    rawTitle: 'Amazing_Action_Movie_2026.mp4',
    scriptText: 'A young detective discovers a hidden secret inside an abandoned mansion.',
    cues: [{ text: 'He opened the locked door and saw a shadow.' }]
  });
  assert.equal(fallbackFromEnglish.length, 5);
  for (const title of fallbackFromEnglish) {
    assert.ok(/[\u1000-\u109F]{3,}/.test(title), `Expected Burmese title, got: ${title}`);
    assert.ok(!/[A-Za-z]/.test(title), `Unexpected English letters in title: ${title}`);
  }

  const normalized = normalizeDirectorAnalysisResult({
    raw: {
      suggested_titles: [
        'The Cursed House',
        'ကျောကုန်းပေါ်က သွေးစာလုံး (Blood Script)',
        '《怨尸》',
        'နောက်ဆုံးတံခါးနောက်က လျှို့ဝှက်ချက်',
        'Dark Twist Ending'
      ],
      selected_title: 'The Cursed House'
    },
    rawTitle: 'horror_clip_01.mp4',
    partNumber: 1,
    aspectRatio: '9:16'
  });
  assert.equal(normalized.suggested_titles.length, 5);
  assert.equal(normalized.suggested_titles[0], 'ကျောကုန်းပေါ်က သွေးစာလုံး');
  assert.equal(normalized.selected_title, 'ကျောကုန်းပေါ်က သွေးစာလုံး');
  for (const title of normalized.suggested_titles) {
    assert.ok(/[\u1000-\u109F]{3,}/.test(title), `Expected Burmese title, got: ${title}`);
    assert.ok(!/[A-Za-z\u4E00-\u9FFF]/.test(title), `Unexpected foreign chars in title: ${title}`);
  }
});

