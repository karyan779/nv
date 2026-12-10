export type ThumbnailLayoutId =
  | 'poster_gold_3d'
  | 'cinema_hook'
  | 'viral_split'
  | 'dramatic_spotlight';

export type ThumbnailPartNumber = number | null;

export interface VideoFrameOption {
  id: string;
  label: string;
  timeSec: number;
  dataUrl: string;
  isReusedPart1Image?: boolean;
  isAiPoster?: boolean;
}

export interface ThumbnailCandidate {
  id: string;
  label: string;
  subtitle: string;
  timeSec: number;
  frameDataUrl: string;
  layoutId: ThumbnailLayoutId;
  isReusedPart1Image?: boolean;
  isAiPoster?: boolean;
  isFullAiRendered?: boolean;
}

export interface ThumbnailDirectorAnalysis {
  original_title: string;
  detected_genre_burmese?: string;
  visual_hook_summary?: string;
  summary_burmese: string;
  suggested_titles: string[];
  selected_title: string;
  best_frame_indices?: number[];
  scene_descriptions_en: string[];
  thumbnail_image_prompt: string;
}

export type ThumbnailFontId =
  | 'noto_sans'
  | 'noto_serif'
  | 'padauk'
  | 'poster_round';

export type ThumbnailColorPresetId =
  | 'molten_gold'
  | 'inferno_crimson'
  | 'electric_cyan'
  | 'royal_violet'
  | 'emerald_venom'
  | 'pure_platinum';

export interface SavedSeriesPreset {
  id: string;
  baseTitle: string;
  partNumber: number;
  layoutId: ThumbnailLayoutId;
  titleFontId?: ThumbnailFontId;
  titleColorId?: ThumbnailColorPresetId;
  frameDataUrl: string;
  aspectRatio: string;
  channelTag?: string;
  savedAt: number;
}

const SERIES_STORAGE_KEY_PREFIX = 'ttak_saved_series_thumbnails_v1';
const MAX_SAVED_SERIES_PRESETS = 8;

const MYANMAR_DIGITS = ['၀', '၁', '၂', '၃', '၄', '၅', '၆', '၇', '၈', '၉'];

export function toMyanmarNumeral(n: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  return String(safe)
    .split('')
    .map((ch) => {
      const idx = Number(ch);
      return Number.isInteger(idx) && idx >= 0 && idx <= 9 ? MYANMAR_DIGITS[idx] : ch;
    })
    .join('');
}

export function formatPartBadgeLabel(partNumber: ThumbnailPartNumber): string {
  if (!partNumber || partNumber < 1) return '';
  return `အပိုင်း (${toMyanmarNumeral(partNumber)})`;
}

export function stripPartSuffixFromTitle(rawTitle: string): string {
  const trimmed = String(rawTitle || '').trim();
  if (!trimmed) return '';
  return trimmed
    .replace(
      /\s*(?:[-–—|·:]\s*)?(?:\(\s*)?(?:အပိုင်း|အပိုင်|Part|Ep\.?|Episode)\s*(?:\(\s*[\d၀-၉]+\s*\)|[\d၀-၉]+)\s*(?:\)\s*)?$/i,
      ''
    )
    .replace(/\s*\(\s*[\d၀-၉]+\s*\)\s*$/, '')
    .trim();
}

export function formatSeriesTitleWithPart(
  baseTitle: string,
  partNumber: ThumbnailPartNumber
): string {
  const clean = stripPartSuffixFromTitle(baseTitle);
  if (!clean) return formatPartBadgeLabel(partNumber);
  const badge = formatPartBadgeLabel(partNumber);
  return badge ? `${clean} — ${badge}` : clean;
}

/**
 * Splits text into grapheme/syllable-safe clusters so Myanmar combining vowel signs,
 * medials, asat, and stacked consonants under virama stay attached to their base consonant.
 */
export function splitBurmeseClusters(text: string): string[] {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];

  const clusters: string[] = [];
  const isDependentMark = (cp: number) =>
    (cp >= 0x102b && cp <= 0x103f) ||
    (cp >= 0x1056 && cp <= 0x1059) ||
    (cp >= 0x105e && cp <= 0x1060) ||
    (cp >= 0x1062 && cp <= 0x1064) ||
    (cp >= 0x1067 && cp <= 0x106d) ||
    (cp >= 0x1071 && cp <= 0x1074) ||
    (cp >= 0x1082 && cp <= 0x108d) ||
    cp === 0x109d ||
    (cp >= 0x0300 && cp <= 0x036f);

  for (const ch of Array.from(clean)) {
    const cp = ch.codePointAt(0) || 0;
    if (clusters.length > 0 && isDependentMark(cp)) {
      clusters[clusters.length - 1] += ch;
    } else if (clusters.length > 0 && clusters[clusters.length - 1].endsWith('\u1039')) {
      clusters[clusters.length - 1] += ch;
    } else {
      clusters.push(ch);
    }
  }
  return clusters;
}

/**
 * Splits Burmese / multilingual headline text into balanced lines while keeping
 * Myanmar combining vowel signs, medials, asat, and virama attached to their base consonant.
 */
export function wrapBurmeseHeadlineLines(
  text: string,
  maxCharsPerLine = 20,
  maxLines = 3
): string[] {
  const clusters = splitBurmeseClusters(text);
  if (clusters.length === 0) return [];

  const lines: string[] = [];
  let currentClusters: string[] = [];
  let lastSpaceClusterIdx = -1;

  for (const cluster of clusters) {
    currentClusters.push(cluster);
    if (cluster === ' ') {
      lastSpaceClusterIdx = currentClusters.length - 1;
    }

    if (currentClusters.length >= maxCharsPerLine && cluster !== ' ') {
      if (lastSpaceClusterIdx > Math.floor(currentClusters.length * 0.4)) {
        const linePart = currentClusters.slice(0, lastSpaceClusterIdx).join('').trim();
        currentClusters = currentClusters.slice(lastSpaceClusterIdx + 1);
        lastSpaceClusterIdx = currentClusters.lastIndexOf(' ');
        if (linePart) lines.push(linePart);
      } else {
        lines.push(currentClusters.join('').trim());
        currentClusters = [];
        lastSpaceClusterIdx = -1;
      }

      if (lines.length >= maxLines) {
        break;
      }
    }
  }

  const remaining = currentClusters.join('').trim();
  if (remaining && lines.length < maxLines) {
    lines.push(remaining);
  } else if (remaining && lines.length === maxLines) {
    const lastIdx = lines.length - 1;
    const combinedClusters = splitBurmeseClusters(`${lines[lastIdx]} ${remaining}`);
    if (combinedClusters.length <= maxCharsPerLine + 4) {
      lines[lastIdx] = combinedClusters.join('').trim();
    } else {
      lines[lastIdx] = `${lines[lastIdx]}…`;
    }
  }

  return lines.filter(Boolean);
}

/**
 * Balances movie poster Burmese headlines into symmetrical, commanding 2-line (or 3-line)
 * theatrical lockups (e.g. "ကျောကုန်းပေါ်က" / "သွေးစာလုံး ကျိန်စာ") without breaking
 * Myanmar combining vowel marks or medials.
 */
export function balancePosterHeadlineLines(
  text: string,
  isLandscape = false
): string[] {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const clusters = splitBurmeseClusters(clean);
  if (isLandscape) {
    return wrapBurmeseHeadlineLines(clean, 19, 2);
  }
  if (clusters.length <= 7) {
    return [clean];
  }

  // Prefer a balanced 2-line split at the space closest to the midpoint for titles up to ~20 clusters
  if (clusters.length <= 22) {
    const mid = Math.floor(clusters.length / 2);
    let bestSpaceIdx = -1;
    let bestDist = Infinity;
    for (let i = 2; i < clusters.length - 2; i++) {
      if (clusters[i] === ' ') {
        const dist = Math.abs(i - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestSpaceIdx = i;
        }
      }
    }
    if (bestSpaceIdx > 0 && bestDist <= Math.ceil(clusters.length * 0.28)) {
      const line1 = clusters.slice(0, bestSpaceIdx).join('').trim();
      const line2 = clusters.slice(bestSpaceIdx + 1).join('').trim();
      if (line1 && line2) {
        return [line1, line2];
      }
    }
    // If no good space exists (continuous Burmese text), split cleanly at the midpoint cluster
    if (clusters.length <= 18) {
      const line1 = clusters.slice(0, mid).join('').trim();
      const line2 = clusters.slice(mid).join('').trim();
      if (line1 && line2) return [line1, line2];
    }
  }

  return wrapBurmeseHeadlineLines(clean, 11, 3);
}

/**
 * Resolves high-resolution PNG export canvas dimensions matching the project's aspect ratio.
 */
export function resolveThumbnailDimensions(aspectRatio: string): {
  width: number;
  height: number;
  cssAspect: string;
} {
  switch (aspectRatio) {
    case '16:9':
      return { width: 1280, height: 720, cssAspect: '16 / 9' };
    case '4:5':
      return { width: 1080, height: 1350, cssAspect: '4 / 5' };
    case '4:3':
      return { width: 1280, height: 960, cssAspect: '4 / 3' };
    case '1:1':
      return { width: 1080, height: 1080, cssAspect: '1 / 1' };
    case '9:16':
    default:
      return { width: 1080, height: 1920, cssAspect: '9 / 16' };
  }
}

/**
 * Cleans and validates that a recap title is strictly written in Burmese (Myanmar Unicode).
 * Removes foreign parentheticals/brackets (e.g. "(The Curse)" or "《怨尸》") and rejects
 * titles that are predominantly English/Latin/CJK or lack Myanmar characters.
 */
export function sanitizeBurmeseTitle(raw: string): string {
  const withoutForeignBrackets = String(raw || '')
    .replace(/\([^()\u1000-\u109F]*\)/g, ' ')
    .replace(/\[[^\[\]\u1000-\u109F]*\]/g, ' ')
    .replace(/《[^》\u1000-\u109F]*》/g, ' ')
    .replace(/[“”"']/g, '')
    .replace(/[။\.!]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const clean = stripPartSuffixFromTitle(withoutForeignBrackets)
    .replace(/^[-–—:|/\\]+|[-–—:|/\\]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean || clean.length < 4) return '';

  const myanmarMatches = clean.match(/[\u1000-\u109F]/g) || [];
  if (myanmarMatches.length < 3) return '';

  // Strip stray Latin/CJK words if Burmese text is already substantial, or reject mostly-foreign titles
  const foreignMatches = clean.match(/[A-Za-z\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0E00-\u0E7F]/g) || [];
  if (foreignMatches.length > 0) {
    // Reject if foreign characters are a major part of the title
    if (foreignMatches.length > myanmarMatches.length * 0.25) {
      return '';
    }
    const burmeseOnly = clean
      .replace(/[A-Za-z\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0E00-\u0E7F]+/g, ' ')
      .replace(/\(\s*\)/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[-–—:|/\\]+|[-–—:|/\\]+$/g, '')
      .trim();
    const remainMyanmar = burmeseOnly.match(/[\u1000-\u109F]/g) || [];
    if (remainMyanmar.length < 3) return '';
    return burmeseOnly;
  }

  return clean;
}

const DEFAULT_BURMESE_FALLBACK_TITLES = [
  'ဘယ်သူမှ မထင်မှတ်ထားတဲ့ လျှို့ဝှက်အမှန်တရား',
  'နောက်ဆုံးစက္ကန့်အထိ ရင်ခုန်ရမယ့် ဇာတ်သိမ်း',
  'အတိတ်က ကျိန်စာကြောင့် ပြောင်းလဲသွားတဲ့ ဘဝ',
  'တိတ်ဆိတ်မှုနောက်ကွယ်က ကြောက်မက်ဖွယ် လျှို့ဝှက်ချက်',
  'အသက်နဲ့ရင်းပြီး ဖော်ထုတ်ခဲ့ရတဲ့ အဖြစ်မှန်'
];

/**
 * Derives video-matched strictly Burmese fallback recap titles directly from the video's
 * generated script/cues and title so all 5 title options are always 100% Burmese.
 */
export function extractLocalFallbackTitles(params: {
  scriptText?: string;
  cues?: Array<{ text: string }>;
  rawTitle?: string;
  scriptStyle?: string;
}): string[] {
  const cues = Array.isArray(params.cues)
    ? params.cues.map((c) => String(c?.text || '').trim()).filter((t) => t.length >= 6)
    : [];
  const rawTitle = stripPartSuffixFromTitle(
    String(params.rawTitle || '')
      .replace(/\.(mp4|mov|webm|mkv|avi)$/i, '')
      .replace(/SaveTik\.co_\d+[^ ]*/i, '')
      .replace(/[_-]+/g, ' ')
      .trim()
  );

  const candidates: string[] = [];
  const pushClean = (val: string) => {
    const clean = sanitizeBurmeseTitle(val);
    if (!clean || clean.length < 4) return;
    const clusters = splitBurmeseClusters(clean);
    let clipped = clean;
    if (clusters.length > 34) {
      const slice = clusters.slice(0, 34);
      const lastSpace = slice.lastIndexOf(' ');
      clipped =
        lastSpace >= 16
          ? slice.slice(0, lastSpace).join('').trim()
          : slice.join('').trim();
    }
    if (!candidates.some((c) => c === clipped)) {
      candidates.push(clipped);
    }
  };

  if (cues.length > 0) {
    pushClean(cues[0]);
    const midCue = cues[Math.floor(cues.length * 0.45)];
    if (midCue) pushClean(midCue);
    const climaxCue = cues[Math.max(0, cues.length - 2)];
    if (climaxCue) pushClean(climaxCue);
  }

  if (params.scriptText && candidates.length < 5) {
    const sentences = params.scriptText
      .split(/[။\n.!?]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 8);
    for (const s of sentences.slice(0, 5)) {
      pushClean(s);
    }
  }

  if (rawTitle && !/^(recap|video|movie clip|dramatic movie clip)$/i.test(rawTitle)) {
    pushClean(rawTitle);
  }

  for (const fallback of DEFAULT_BURMESE_FALLBACK_TITLES) {
    if (candidates.length >= 5) break;
    pushClean(fallback);
  }

  return candidates.slice(0, 5);
}

/**
 * Formats the exact user-requested "thumbnail_image_prompt" template,
 * dynamically syncing selected Burmese title, Part badge, and aspect ratio.
 */
export function buildThumbnailImagePromptTemplate(params: {
  sceneDescriptionEn: string;
  selectedTitle: string;
  partNumber?: ThumbnailPartNumber;
  aspectRatio?: string;
}): string {
  const ratio =
    params.aspectRatio === '16:9' ||
    params.aspectRatio === '1:1' ||
    params.aspectRatio === '4:5' ||
    params.aspectRatio === '4:3'
      ? params.aspectRatio
      : '9:16';
  const orientation = ratio === '16:9' || ratio === '4:3' ? 'horizontal' : 'vertical';
  const cleanScene =
    String(params.sceneDescriptionEn || '')
      .replace(/^dramatic scene depicting\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim() ||
    'a tense protagonist standing inside a dimly lit shadowy corridor surrounded by eerie sparks and dramatic rim lighting';
  const cleanTitle =
    stripPartSuffixFromTitle(params.selectedTitle) || 'မထင်မှတ်ထားတဲ့ လျှို့ဝှက်ဇာတ်လမ်း';
  const partText = formatPartBadgeLabel(
    params.partNumber === undefined ? 1 : params.partNumber
  );

  const badgeClause = partText
    ? `At the top center, bold glowing cinematic Burmese typography reading '${cleanTitle}' and directly below it a sleek red badge with the text '${partText}'. Render only the Burmese text listed above. Do not add any other words, Chinese/English text, watermarks, or borders.`
    : `At the top center, bold glowing cinematic Burmese typography reading '${cleanTitle}'. Render only the Burmese text listed above. Do not add any other words, Chinese/English text, watermarks, or borders.`;

  return `Flat front-facing full-bleed ultra-photorealistic 8K live-action cinematic movie recap poster photograph for a ${orientation} ${ratio} video thumbnail, shot on ARRI Alexa 35mm lens. Dramatic live-action scene depicting ${cleanScene}. High-contrast dramatic cinema lighting, real human skin pores and natural fabric texture, suspenseful theatrical atmosphere, drifting glowing embers. Strictly live-action photography — NO cartoon, NO anime, NO illustration. ${badgeClause}`;
}

/**
 * Builds the exact natural Burmese + cinematic direction prompt for 1-click pasting into Gemini App
 * alongside the movie clip to produce Nano Banana 2.1 posters identical to the reference style.
 */
export function buildGeminiAppQuickPrompt(params: {
  selectedTitle: string;
  partNumber?: ThumbnailPartNumber;
  aspectRatio?: string;
  sceneDescriptionEn?: string;
}): string {
  const ratio =
    params.aspectRatio === '16:9' ||
    params.aspectRatio === '1:1' ||
    params.aspectRatio === '4:5' ||
    params.aspectRatio === '4:3'
      ? params.aspectRatio
      : '9:16';
  const cleanTitle =
    stripPartSuffixFromTitle(params.selectedTitle) || 'မထင်မှတ်ထားတဲ့ လျှို့ဝှက်ဇာတ်လမ်း';
  const partText = formatPartBadgeLabel(
    params.partNumber === undefined ? 1 : params.partNumber
  );
  const sceneHint = String(params.sceneDescriptionEn || '').trim();

  const partClause = partText ? ` နဲ့ ${partText} အနီရောင်ရွှေကွပ် Badge ကိုပါ` : '';
  return `ဒီဗီဒီယိုထဲက အဓိကဇာတ်ကောင်နဲ့ အထင်ရှားဆုံး Scene ကိုယူပြီး 8K ရုပ်ရှင် Movie Poster ပုံလှလှလေး ဖန်တီးပေးပါ။ အပေါ်အလယ်မှာ "${cleanTitle}" ခေါင်းစဉ်ကို 3D ရွှေလိမ္မော်ရောင် တောက်ပတဲ့ မြန်မာစာလုံးကြီးကြီး${partClause} ထည့်သွင်းပြီး ${ratio} အရွယ်အစား၊ မီးပွားအလင်းအမှောင် (dramatic lighting & glowing embers) တွေနဲ့ အလှဆုံးထုတ်ပေးပါ။${sceneHint ? ` Scene focus: ${sceneHint}` : ''}`;
}

/**
 * Builds an AI image generation prompt for ultra-photorealistic live-action movie poster photography
 * (with clean dark atmospheric upper third) so crisp Burmese 3D typography + red Part badge overlay cleanly.
 */
export function buildCleanPosterArtworkPrompt(params: {
  sceneDescriptionEn: string;
  aspectRatio?: string;
  styleVariant?: 'crimson_corridor' | 'golden_drama' | 'dark_mystery';
}): string {
  const ratio =
    params.aspectRatio === '16:9' ||
    params.aspectRatio === '1:1' ||
    params.aspectRatio === '4:5' ||
    params.aspectRatio === '4:3'
      ? params.aspectRatio
      : '9:16';
  const cleanScene =
    String(params.sceneDescriptionEn || '').replace(/\s+/g, ' ').trim() ||
    'dramatic close-up live-action portrait of a tense Asian protagonist inside a dimly lit atmospheric room with intense emotional expression';
  const moodBoost =
    params.styleVariant === 'golden_drama'
      ? 'blazing warm amber rim lighting against deep obsidian shadows, subtle floating golden embers, anamorphic bokeh'
      : params.styleVariant === 'dark_mystery'
        ? 'cold moody teal-cyan shadows paired with deep crimson key lighting, atmospheric haze, fine drifting glowing sparks'
        : 'moody dark green-teal shadows and dramatic crimson-amber theatrical backlighting, razor-sharp 35mm film grain, subtle drifting orange fire embers';

  return `Ultra-photorealistic 8K live-action Asian cinema movie poster photograph (${ratio} aspect ratio), shot on ARRI Alexa 65 with 35mm lens, shallow depth of field, authentic human skin pores and natural clothing fabric texture. Dramatic live-action movie still depicting ${cleanScene}. ${moodBoost}. Frame the realistic human protagonist prominently in the lower two-thirds, with deep dark moody uncluttered atmospheric shadows in the top third reserved for typography. Strictly live-action photographic realism — NO cartoon, NO anime, NO vector art, NO painting, NO illustration, NO text, NO letters, NO Burmese/Chinese/English words, NO logos, NO watermarks, NO borders.`;
}

/**
 * Builds an Image-to-Image poster transformation prompt that takes a REAL video keyframe
 * and dramatically upgrades the actual character & scene into an ultra-photorealistic live-action
 * movie recap poster (preserving real character identity, iconic marks/props, and setting while
 * adding cinema lighting, glowing embers, and clean dark upper-third negative space).
 */
export function buildSceneTransformPosterPrompt(params: {
  sceneDescriptionEn: string;
  aspectRatio?: string;
  styleVariant?: 'crimson_corridor' | 'golden_drama' | 'dark_mystery';
  directPromptWithText?: boolean;
  selectedTitle?: string;
  partNumber?: ThumbnailPartNumber;
}): string {
  const ratio =
    params.aspectRatio === '16:9' ||
    params.aspectRatio === '1:1' ||
    params.aspectRatio === '4:5' ||
    params.aspectRatio === '4:3' ||
    params.aspectRatio === '3:4'
      ? params.aspectRatio
      : '9:16';
  const orientation = ratio === '16:9' || ratio === '4:3' ? 'horizontal' : 'vertical';
  const cleanScene =
    String(params.sceneDescriptionEn || '').replace(/\s+/g, ' ').trim() ||
    'dramatic live-action protagonist from the reference video frame with heightened suspenseful expression and theatrical lighting';

  const moodBoost =
    params.styleVariant === 'golden_drama'
      ? 'blazing warm amber and golden rim lighting, deep theatrical contrast, subtle floating glowing sparks and embers'
      : params.styleVariant === 'dark_mystery'
        ? 'cold moody cyan shadows paired with deep crimson rim highlights, atmospheric depth, razor-sharp 35mm live-action detail and drifting embers'
        : 'moody dark teal-and-crimson theatrical horror/thriller film lighting, authentic ultra-sharp skin pores and fabric texture, subtle drifting fiery orange embers';

  const cleanTitle = stripPartSuffixFromTitle(params.selectedTitle || '');
  const partText = formatPartBadgeLabel(
    params.partNumber === undefined ? 1 : params.partNumber
  );

  const textDirective =
    params.directPromptWithText && cleanTitle
      ? partText
        ? `At the top center inside the dark atmospheric headroom, place bold glowing 3D molten gold-orange Burmese movie poster typography reading '${cleanTitle}', and directly underneath it an ornate crimson-red badge with thin gold trim reading '${partText}'. Render ONLY this exact Burmese text and no other words.`
        : `At the top center inside the dark atmospheric headroom, place bold glowing 3D molten gold-orange Burmese movie poster typography reading '${cleanTitle}'. Render ONLY this exact Burmese text and no other words.`
      : 'Keep the upper third clean, dark, moody atmospheric negative space reserved for typography. Strictly NO added text, NO letters, NO Burmese/Chinese/English words, NO logos, NO borders.';

  return `Using the attached real live-action video frame as the exact character and scene reference, transform it into a flat front-facing full-bleed ultra-photorealistic 8K live-action ${orientation} ${ratio} theatrical movie poster photograph, shot on ARRI Alexa 35mm lens. STRICTLY preserve the real main character's face, body, hair, pose, clothing, iconic marks/props, and real setting from the reference frame — do NOT replace them with a different person and do NOT turn it into a cartoon or drawing. Enhance the real footage into cinematic blockbuster movie still photography: ${cleanScene}. Apply ${moodBoost}. Frame the hero character prominently in the lower two-thirds, seamlessly extending and darkening the top third into moody atmospheric shadows. Cleanly remove any original video subtitles, Chinese/English captions, TikTok/channel watermarks, or black letterbox bars from the source frame. Strictly live-action photographic realism — NO cartoon, NO anime, NO vector illustration, NO painting. ${textDirective}`;
}

/**
 * Picks up to 3 distinct hero frames from a multi-frame video scan using AI-selected indices,
 * falling back cleanly to balanced opening/middle/climax picks when indices are missing.
 */
export function selectBestFramesByIndices(
  scannedFrames: VideoFrameOption[],
  bestIndices?: number[] | null
): VideoFrameOption[] {
  const validFrames = scannedFrames.filter((f) => Boolean(f?.dataUrl));
  if (validFrames.length <= 3) return validFrames;

  const picked: VideoFrameOption[] = [];
  const used = new Set<number>();

  if (Array.isArray(bestIndices)) {
    for (const rawIdx of bestIndices) {
      const idx = Math.floor(Number(rawIdx));
      if (Number.isInteger(idx) && idx >= 0 && idx < validFrames.length && !used.has(idx)) {
        used.add(idx);
        picked.push(validFrames[idx]);
        if (picked.length >= 3) break;
      }
    }
  }

  const defaultFallbacks = [
    Math.min(validFrames.length - 1, Math.floor(validFrames.length * 0.2)),
    Math.min(validFrames.length - 1, Math.floor(validFrames.length * 0.52)),
    Math.min(validFrames.length - 1, Math.floor(validFrames.length * 0.84))
  ];
  for (const idx of defaultFallbacks) {
    if (picked.length >= 3) break;
    if (!used.has(idx) && validFrames[idx]) {
      used.add(idx);
      picked.push(validFrames[idx]);
    }
  }
  for (let i = 0; i < validFrames.length && picked.length < 3; i++) {
    if (!used.has(i)) {
      used.add(i);
      picked.push(validFrames[i]);
    }
  }

  const roleLabels = ['AI Hero Scene', 'Dramatic Turning Point', 'Climax Scene'];
  return picked.slice(0, 3).map((frame, i) => ({
    ...frame,
    label: roleLabels[i] || frame.label
  }));
}

/**
 * Normalizes AI Director analysis JSON and builds resilient local fallbacks when offline.
 */
export function normalizeDirectorAnalysisResult(params: {
  raw?: Partial<ThumbnailDirectorAnalysis> | null;
  scriptText?: string;
  cues?: Array<{ text: string }>;
  rawTitle?: string;
  scriptStyle?: string;
  partNumber?: ThumbnailPartNumber;
  aspectRatio?: string;
}): ThumbnailDirectorAnalysis {
  const localFallbacks = extractLocalFallbackTitles({
    scriptText: params.scriptText,
    cues: params.cues,
    rawTitle: params.rawTitle,
    scriptStyle: params.scriptStyle
  });

  const rawTitles = Array.isArray(params.raw?.suggested_titles)
    ? params.raw!.suggested_titles
        .map((t) => sanitizeBurmeseTitle(String(t || '').trim()))
        .filter((t) => t.length >= 4)
    : [];
  const suggested_titles = Array.from(
    new Set([...rawTitles, ...localFallbacks, ...DEFAULT_BURMESE_FALLBACK_TITLES])
  ).slice(0, 5);

  const selected_title =
    sanitizeBurmeseTitle(String(params.raw?.selected_title || '').trim()) ||
    suggested_titles[0] ||
    'မထင်မှတ်ထားတဲ့ ဇာတ်လမ်းအလှည့်အပြောင်း';

  const original_title = String(params.raw?.original_title || '').trim() || 'Unknown';
  const summary_burmese =
    String(params.raw?.summary_burmese || '').trim() ||
    (localFallbacks.slice(0, 2).join('။ ') + '။');

  const rawScenes = Array.isArray(params.raw?.scene_descriptions_en)
    ? params.raw!.scene_descriptions_en.map((s) => String(s || '').trim()).filter(Boolean)
    : [];
  const defaultScenes = [
    'close-up live-action photograph of a shocked Asian protagonist standing inside a dimly lit eerie corridor under cold fluorescent shadows, intense dramatic rim light and subtle glowing orange embers',
    'dramatic medium-shot live-action movie still of the main character in deep emotional tension facing an unseen threat, warm amber key lighting against deep cinematic shadows',
    'intense high-contrast live-action cinema close-up of the protagonist in a climactic confrontation inside a dark interior room, sharp facial detail, cold teal shadows and fiery amber rim highlights'
  ];
  const scene_descriptions_en = [
    rawScenes[0] || defaultScenes[0],
    rawScenes[1] || defaultScenes[1],
    rawScenes[2] || defaultScenes[2]
  ];

  const thumbnail_image_prompt = buildThumbnailImagePromptTemplate({
    sceneDescriptionEn: scene_descriptions_en[0],
    selectedTitle: selected_title,
    partNumber: params.partNumber === undefined ? 1 : params.partNumber,
    aspectRatio: params.aspectRatio
  });

  const detected_genre_burmese =
    String(params.raw?.detected_genre_burmese || '').trim() || undefined;
  const visual_hook_summary =
    String(params.raw?.visual_hook_summary || '').trim() || undefined;
  const best_frame_indices = Array.isArray(params.raw?.best_frame_indices)
    ? Array.from(
        new Set(
          params.raw!.best_frame_indices
            .map((n) => Math.floor(Number(n)))
            .filter((n) => Number.isInteger(n) && n >= 0 && n < 12)
        )
      ).slice(0, 3)
    : undefined;

  return {
    original_title,
    detected_genre_burmese,
    visual_hook_summary,
    summary_burmese,
    suggested_titles,
    selected_title,
    best_frame_indices:
      best_frame_indices && best_frame_indices.length > 0 ? best_frame_indices : undefined,
    scene_descriptions_en,
    thumbnail_image_prompt
  };
}

export interface PosterThemeVisualSpec {
  id: ThumbnailLayoutId;
  headlinePlacement: 'top' | 'bottom';
  badgeStyle: 'crimson_gold_ribbon' | 'crimson_banner';
  gradientStops: [string, string, string, string];
  outlineColor: string;
  glowColor: string;
  emberTint: 'gold_orange' | 'crimson_fire' | 'icy_amber';
  canvasFilter: string;
}

export const POSTER_THEME_SPECS: Record<ThumbnailLayoutId, PosterThemeVisualSpec> = {
  poster_gold_3d: {
    id: 'poster_gold_3d',
    headlinePlacement: 'top',
    badgeStyle: 'crimson_gold_ribbon',
    gradientStops: ['#fffef0', '#fde047', '#f97316', '#c2410c'],
    outlineColor: '#1b0601',
    glowColor: 'rgba(249, 115, 22, 0.94)',
    emberTint: 'gold_orange',
    canvasFilter: 'contrast(1.16) saturate(1.18) brightness(0.95)'
  },
  cinema_hook: {
    id: 'cinema_hook',
    headlinePlacement: 'bottom',
    badgeStyle: 'crimson_gold_ribbon',
    gradientStops: ['#ffffff', '#fef08a', '#fb923c', '#dc2626'],
    outlineColor: '#160405',
    glowColor: 'rgba(220, 38, 38, 0.92)',
    emberTint: 'crimson_fire',
    canvasFilter: 'contrast(1.16) saturate(1.22) brightness(0.95)'
  },
  viral_split: {
    id: 'viral_split',
    headlinePlacement: 'bottom',
    badgeStyle: 'crimson_gold_ribbon',
    gradientStops: ['#fef9c3', '#facc15', '#f59e0b', '#b45309'],
    outlineColor: '#050b14',
    glowColor: 'rgba(245, 158, 11, 0.88)',
    emberTint: 'icy_amber',
    canvasFilter: 'contrast(1.15) saturate(1.14) brightness(0.96)'
  },
  dramatic_spotlight: {
    id: 'dramatic_spotlight',
    headlinePlacement: 'top',
    badgeStyle: 'crimson_gold_ribbon',
    gradientStops: ['#fff7ed', '#fdba74', '#f59e0b', '#9a3412'],
    outlineColor: '#120703',
    glowColor: 'rgba(245, 158, 11, 0.9)',
    emberTint: 'gold_orange',
    canvasFilter: 'contrast(1.14) saturate(1.16)'
  }
};

export interface ThumbnailFontOption {
  id: ThumbnailFontId;
  label: string;
  labelMy: string;
  sampleMy: string;
  fontFamily: string;
  fontWeight: number;
  loadSpec: string;
  sizeMultiplier: number;
}

export const THUMBNAIL_FONT_OPTIONS: ThumbnailFontOption[] = [
  {
    id: 'noto_sans',
    label: 'Cinema Bold',
    labelMy: 'ရုပ်ရှင် Bold',
    sampleMy: 'ကျိန်စာ',
    fontFamily: '"Noto Sans Myanmar", "Pyidaungsu", "Padauk", sans-serif',
    fontWeight: 900,
    loadSpec: '900 48px "Noto Sans Myanmar"',
    sizeMultiplier: 1.0
  },
  {
    id: 'noto_serif',
    label: 'Classic Serif',
    labelMy: 'ဂန္ထဝင် Serif',
    sampleMy: 'ကျိန်စာ',
    fontFamily: '"Noto Serif Myanmar", Georgia, "Noto Sans Myanmar", serif',
    fontWeight: 800,
    loadSpec: '800 48px "Noto Serif Myanmar"',
    sizeMultiplier: 0.96
  },
  {
    id: 'padauk',
    label: 'Modern Clean',
    labelMy: 'ပိတောက် Clean',
    sampleMy: 'ကျိန်စာ',
    fontFamily: '"Padauk", "Noto Sans Myanmar", sans-serif',
    fontWeight: 700,
    loadSpec: '700 48px "Padauk"',
    sizeMultiplier: 1.04
  },
  {
    id: 'poster_round',
    label: 'Poster Round',
    labelMy: 'ပိုစတာ အဝိုင်း',
    sampleMy: 'ကျိန်စာ',
    fontFamily: '"Pyidaungsu", "Myanmar Text", "Padauk", "Noto Sans Myanmar", sans-serif',
    fontWeight: 800,
    loadSpec: '700 48px "Padauk"',
    sizeMultiplier: 0.98
  }
];

export interface ThumbnailColorPreset {
  id: ThumbnailColorPresetId;
  label: string;
  labelMy: string;
  swatchCss: string;
  gradientStops: [string, string, string, string];
  baseShadowStop: string;
  outlineColor: string;
  contourColor: string;
  glowColor: string;
  emberTint: 'gold_orange' | 'crimson_fire' | 'icy_amber';
}

export const THUMBNAIL_COLOR_PRESETS: ThumbnailColorPreset[] = [
  {
    id: 'molten_gold',
    label: 'Molten Gold',
    labelMy: 'ရွှေမီးတောက်',
    swatchCss: 'linear-gradient(180deg, #fffef0 0%, #fde047 40%, #f97316 78%, #c2410c 100%)',
    gradientStops: ['#fffef0', '#fde047', '#f97316', '#c2410c'],
    baseShadowStop: '#7c2d12',
    outlineColor: '#1b0601',
    contourColor: '#2a0901',
    glowColor: 'rgba(249, 115, 22, 0.94)',
    emberTint: 'gold_orange'
  },
  {
    id: 'inferno_crimson',
    label: 'Inferno Red',
    labelMy: 'သွေးနီမီးလျှံ',
    swatchCss: 'linear-gradient(180deg, #fff1f2 0%, #fda4af 32%, #ef4444 68%, #991b1b 100%)',
    gradientStops: ['#fff1f2', '#fca5a5', '#ef4444', '#991b1b'],
    baseShadowStop: '#450a0a',
    outlineColor: '#1a0204',
    contourColor: '#2d0509',
    glowColor: 'rgba(239, 68, 68, 0.95)',
    emberTint: 'crimson_fire'
  },
  {
    id: 'electric_cyan',
    label: 'Electric Cyan',
    labelMy: 'ရေခဲပြာတောက်',
    swatchCss: 'linear-gradient(180deg, #f0f9ff 0%, #7dd3fc 38%, #06b6d4 75%, #0369a1 100%)',
    gradientStops: ['#f0f9ff', '#7dd3fc', '#06b6d4', '#0369a1'],
    baseShadowStop: '#0c4a6e',
    outlineColor: '#020b18',
    contourColor: '#06192e',
    glowColor: 'rgba(6, 182, 212, 0.92)',
    emberTint: 'icy_amber'
  },
  {
    id: 'royal_violet',
    label: 'Royal Violet',
    labelMy: 'ခရမ်းရောင်တောက်',
    swatchCss: 'linear-gradient(180deg, #faf5ff 0%, #d8b4fe 38%, #a855f7 74%, #6b21a8 100%)',
    gradientStops: ['#faf5ff', '#d8b4fe', '#a855f7', '#6b21a8'],
    baseShadowStop: '#3b0764',
    outlineColor: '#12031e',
    contourColor: '#230738',
    glowColor: 'rgba(168, 85, 247, 0.92)',
    emberTint: 'icy_amber'
  },
  {
    id: 'emerald_venom',
    label: 'Emerald Venom',
    labelMy: 'မြစိမ်းတောက်',
    swatchCss: 'linear-gradient(180deg, #ecfdf5 0%, #6ee7b7 38%, #10b981 74%, #047857 100%)',
    gradientStops: ['#ecfdf5', '#6ee7b7', '#10b981', '#047857'],
    baseShadowStop: '#064e3b',
    outlineColor: '#02150e',
    contourColor: '#04261a',
    glowColor: 'rgba(16, 185, 129, 0.9)',
    emberTint: 'icy_amber'
  },
  {
    id: 'pure_platinum',
    label: 'Pure Silver',
    labelMy: 'ငွေဖြူတောက်',
    swatchCss: 'linear-gradient(180deg, #ffffff 0%, #f1f5f9 42%, #cbd5e1 76%, #64748b 100%)',
    gradientStops: ['#ffffff', '#f1f5f9', '#cbd5e1', '#64748b'],
    baseShadowStop: '#334155',
    outlineColor: '#05070c',
    contourColor: '#0f172a',
    glowColor: 'rgba(226, 232, 240, 0.85)',
    emberTint: 'icy_amber'
  }
];

export function resolveThumbnailFontOption(fontId?: ThumbnailFontId | string | null): ThumbnailFontOption {
  return THUMBNAIL_FONT_OPTIONS.find((f) => f.id === fontId) || THUMBNAIL_FONT_OPTIONS[0];
}

export function resolveThumbnailColorPreset(
  colorId?: ThumbnailColorPresetId | string | null
): ThumbnailColorPreset {
  return THUMBNAIL_COLOR_PRESETS.find((c) => c.id === colorId) || THUMBNAIL_COLOR_PRESETS[0];
}

export const LAYOUT_OPTIONS: Array<{
  id: ThumbnailLayoutId;
  label: string;
  subtitle: string;
}> = [
  {
    id: 'poster_gold_3d',
    label: '3D Gold Poster',
    subtitle: 'Top molten 3D gold · Crimson ribbon badge'
  },
  {
    id: 'cinema_hook',
    label: 'Inferno Crimson',
    subtitle: 'Blazing lower 3D title · Gold-crimson lockup'
  },
  {
    id: 'viral_split',
    label: 'Teal Noir Gold',
    subtitle: 'Noir spotlight frame · High-impact 3D gold'
  },
  {
    id: 'dramatic_spotlight',
    label: 'Spotlight Poster',
    subtitle: 'Centered cover headline · Gold frame'
  }
];

/**
 * Builds the 3 ready-to-save Thumbnail candidates.
 * - For normal / Part 1 flow: Card 1 uses the screenshot-matched 3D Gold Poster layout,
 *   while Cards 2 & 3 showcase Cinema Hook & Viral Bold poster styles.
 * - For Part 1 -> Part 2 continuation: injects the saved Part 1 thumbnail picture into Card 1
 *   AND keeps the exact Part 1 Title with `အပိုင်း (၂)` auto-stamped across all 3 options!
 */
export function buildThumbnailCandidates(params: {
  frames: VideoFrameOption[];
  reusedPart1Preset?: SavedSeriesPreset | null;
  partNumber: ThumbnailPartNumber;
}): ThumbnailCandidate[] {
  const frames = params.frames.filter((f) => Boolean(f?.dataUrl));
  const fallbackFrame = frames[0]?.dataUrl || '';

  const f0 = frames[0]?.dataUrl || fallbackFrame;
  const f1 = frames[1]?.dataUrl || f0;
  const f2 = frames[2]?.dataUrl || f1 || f0;

  if (params.reusedPart1Preset && params.reusedPart1Preset.frameDataUrl) {
    const preset = params.reusedPart1Preset;
    const partLabel = formatPartBadgeLabel(params.partNumber || 2);
    return [
      {
        id: 'thumb-card-1',
        label: `အရင် ပုံ + ${partLabel || 'Auto'}`,
        subtitle: `Saved Part ${preset.partNumber} Poster · Auto Updated`,
        timeSec: frames[0]?.timeSec || 0,
        frameDataUrl: preset.frameDataUrl,
        layoutId: preset.layoutId || 'poster_gold_3d',
        isReusedPart1Image: true,
        isAiPoster: Boolean(frames[0]?.isAiPoster)
      },
      {
        id: 'thumb-card-2',
        label: frames[1]?.label || 'Dramatic Poster 2',
        subtitle: LAYOUT_OPTIONS[1].label,
        timeSec: frames[1]?.timeSec || 0,
        frameDataUrl: f1 || preset.frameDataUrl,
        layoutId: 'cinema_hook',
        isAiPoster: Boolean(frames[1]?.isAiPoster)
      },
      {
        id: 'thumb-card-3',
        label: frames[2]?.label || 'Climax Poster 3',
        subtitle: LAYOUT_OPTIONS[2].label,
        timeSec: frames[2]?.timeSec || 0,
        frameDataUrl: f2 || preset.frameDataUrl,
        layoutId: 'viral_split',
        isAiPoster: Boolean(frames[2]?.isAiPoster)
      }
    ];
  }

  return [
    {
      id: 'thumb-card-1',
      label: frames[0]?.label || 'Key Poster Hook',
      subtitle: LAYOUT_OPTIONS[0].label,
      timeSec: frames[0]?.timeSec || 0,
      frameDataUrl: f0,
      layoutId: 'poster_gold_3d',
      isAiPoster: Boolean(frames[0]?.isAiPoster)
    },
    {
      id: 'thumb-card-2',
      label: frames[1]?.label || 'Turning Point',
      subtitle: LAYOUT_OPTIONS[1].label,
      timeSec: frames[1]?.timeSec || 0,
      frameDataUrl: f1,
      layoutId: 'cinema_hook',
      isAiPoster: Boolean(frames[1]?.isAiPoster)
    },
    {
      id: 'thumb-card-3',
      label: frames[2]?.label || 'Climax Scene',
      subtitle: LAYOUT_OPTIONS[2].label,
      timeSec: frames[2]?.timeSec || 0,
      frameDataUrl: f2,
      layoutId: 'viral_split',
      isAiPoster: Boolean(frames[2]?.isAiPoster)
    }
  ];
}

export function buildPart2ContinuationCandidates(params: {
  preset: SavedSeriesPreset;
  currentVideoFrames: VideoFrameOption[];
  targetPartNumber?: number;
}): {
  baseTitle: string;
  partNumber: number;
  layoutId: ThumbnailLayoutId;
  titleFontId: ThumbnailFontId;
  titleColorId: ThumbnailColorPresetId;
  candidates: ThumbnailCandidate[];
} {
  const partNumber = Math.max(2, params.targetPartNumber ?? params.preset.partNumber + 1);
  const baseTitle = stripPartSuffixFromTitle(params.preset.baseTitle) || params.preset.baseTitle;
  const candidates = buildThumbnailCandidates({
    frames: params.currentVideoFrames,
    reusedPart1Preset: params.preset,
    partNumber
  });
  return {
    baseTitle,
    partNumber,
    layoutId: params.preset.layoutId || 'poster_gold_3d',
    titleFontId: params.preset.titleFontId || 'noto_sans',
    titleColorId: params.preset.titleColorId || 'molten_gold',
    candidates
  };
}

function getSeriesStorageKey(userId?: string): string {
  const cleanUser = (userId || 'guest').replace(/[^a-zA-Z0-9_-]/g, '');
  return `${SERIES_STORAGE_KEY_PREFIX}_${cleanUser || 'guest'}`;
}

export function loadSavedSeriesPresets(userId?: string): SavedSeriesPreset[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(getSeriesStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is SavedSeriesPreset =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.baseTitle === 'string' &&
          typeof item.frameDataUrl === 'string' &&
          item.frameDataUrl.length > 20
      )
      .slice(0, MAX_SAVED_SERIES_PRESETS);
  } catch {
    return [];
  }
}

export function saveSeriesPreset(
  preset: Omit<SavedSeriesPreset, 'id' | 'savedAt'> & { id?: string },
  userId?: string
): SavedSeriesPreset[] {
  const existing = loadSavedSeriesPresets(userId);
  const cleanBase = stripPartSuffixFromTitle(preset.baseTitle) || preset.baseTitle.trim();
  const nextItem: SavedSeriesPreset = {
    id: preset.id || `series_${Date.now()}`,
    baseTitle: cleanBase,
    partNumber: Math.max(1, Math.floor(preset.partNumber || 1)),
    layoutId: preset.layoutId || 'cinema_hook',
    titleFontId: preset.titleFontId || 'noto_sans',
    titleColorId: preset.titleColorId || 'molten_gold',
    frameDataUrl: preset.frameDataUrl,
    aspectRatio: preset.aspectRatio || '9:16',
    channelTag: preset.channelTag,
    savedAt: Date.now()
  };

  // Replace existing series with the same baseTitle so Part 1 -> Part 2 updates cleanly
  const deduped = existing.filter(
    (item) =>
      stripPartSuffixFromTitle(item.baseTitle).toLowerCase() !== cleanBase.toLowerCase() &&
      item.id !== nextItem.id
  );
  const nextList = [nextItem, ...deduped].slice(0, MAX_SAVED_SERIES_PRESETS);

  if (typeof window !== 'undefined' && window.localStorage) {
    const key = getSeriesStorageKey(userId);
    for (let limit = nextList.length; limit >= 1; limit--) {
      try {
        window.localStorage.setItem(key, JSON.stringify(nextList.slice(0, limit)));
        return nextList.slice(0, limit);
      } catch {
        // Trim oldest entries if localStorage quota is tight
      }
    }
  }
  return nextList;
}

export function deleteSeriesPreset(presetId: string, userId?: string): SavedSeriesPreset[] {
  const existing = loadSavedSeriesPresets(userId);
  const next = existing.filter((p) => p.id !== presetId);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(getSeriesStorageKey(userId), JSON.stringify(next));
    } catch {}
  }
  return next;
}

export type GeminiThumbnailPromptStyleId =
  | 'gemini_video_my'
  | 'gemini_video_en_cinema'
  | 'gemini_video_thriller'
  | 'gemini_video_drama'
  | 'gemini_video_split'
  | 'gemini_video_clean';

export interface GeminiThumbnailPromptItem {
  id: GeminiThumbnailPromptStyleId;
  labelMy: string;
  labelEn: string;
  badge: string;
  descriptionMy: string;
  descriptionEn: string;
  prompt: string;
}

export type ThumbnailPrependFitMode = 'crop' | 'pad';

function describeAspectRatioForPrompt(aspectRatio?: string): {
  ratio: string;
  orientationEn: string;
  orientationMy: string;
} {
  const r = String(aspectRatio || '9:16').trim();
  if (r === '16:9') {
    return {
      ratio: '16:9',
      orientationEn: 'Widescreen Landscape 16:9 (YouTube / Cinema)',
      orientationMy: '16:9 အလျားလိုက် (YouTube / Cinema)'
    };
  }
  if (r === '1:1') {
    return {
      ratio: '1:1',
      orientationEn: 'Square 1:1 (Facebook / Instagram Feed)',
      orientationMy: '1:1 စတုရန်း (Facebook / Feed)'
    };
  }
  if (r === '4:5') {
    return {
      ratio: '4:5',
      orientationEn: 'Vertical Portrait 4:5 (Facebook / Instagram)',
      orientationMy: '4:5 ဒေါင်လိုက် (Facebook / IG)'
    };
  }
  if (r === '3:4') {
    return {
      ratio: '3:4',
      orientationEn: 'Portrait 3:4 (Classic Poster)',
      orientationMy: '3:4 ပိုစတာအချိုး'
    };
  }
  return {
    ratio: '9:16',
    orientationEn: 'Vertical Full-Screen Portrait 9:16 (TikTok / Reels / Shorts)',
    orientationMy: '9:16 ဒေါင်လိုက်အပြည့် (TikTok / Reels / Shorts)'
  };
}

/**
 * Builds a comprehensive 6-style prompt suite specifically designed for attaching
 * the recap video + pasting the prompt into the Gemini App to generate a ready-to-use
 * movie recap thumbnail containing BOTH the selected Title and Part badge (အပိုင်း (X)).
 *
 * CRITICAL: Every prompt strictly commands Gemini to extract REAL characters, outfits,
 * and iconic scenes directly from the user's attached video — NEVER injecting generic
 * fallback scene text (e.g. dark corridors/hallways) that would override the real video!
 */
export function buildGeminiThumbnailPromptSuite(params: {
  selectedTitle: string;
  partNumber: ThumbnailPartNumber;
  aspectRatio?: string;
  storySummary?: string;
  sceneHint?: string;
  originalMovieTitle?: string;
}): GeminiThumbnailPromptItem[] {
  const cleanTitle =
    stripPartSuffixFromTitle(params.selectedTitle || '') ||
    'မထင်မှတ်ထားတဲ့ ဇာတ်လမ်းအလှည့်အပြောင်း';
  const partBadge = formatPartBadgeLabel(params.partNumber);
  const fullHeadline = partBadge ? `${cleanTitle} — ${partBadge}` : cleanTitle;
  const ar = describeAspectRatioForPrompt(params.aspectRatio);

  const partInstructionMy = partBadge
    ? `• အပိုင်းစာသား (Part Badge) — "${partBadge}" ကို အနီရောင်နဲ့ ရွှေရောင်ဘောင်ခတ်ထားတဲ့ Cinema Badge လှလှလေးထဲမှာ ထင်ထင်ရှားရှား ထည့်ပေးပါ။`
    : `• အပိုင်းစာသား (Part Badge) မထည့်ပါနဲ့ (ခေါင်းစဉ်တစ်ခုတည်းသာ သပ်သပ်ရပ်ရပ် ထည့်ပေးပါ)။`;

  const partInstructionEn = partBadge
    ? `- Episode Part Plaque: Render the EXACT Burmese text "${partBadge}" inside a sleek crimson-red and brushed-gold cinematic ribbon badge placed cleanly right beneath the main title.`
    : `- Do NOT render any part number or episode badge; render ONLY the main Burmese title cleanly.`;

  return [
    {
      id: 'gemini_video_my',
      labelMy: 'Video ထဲက အကောင်းဆုံး Scene (မြန်မာ)',
      labelEn: 'Best Real Video Scene (Burmese)',
      badge: 'Recommended',
      descriptionMy: 'တွဲပို့ထားတဲ့ Video ထဲက တကယ့်ဇာတ်ကောင်နဲ့ အလှဆုံး/စိတ်ဝင်စားဖို့အကောင်းဆုံး Scene တစ်ခုကို တိုက်ရိုက်ယူပြီး Thumbnail ထုတ်ပေးမယ့် Prompt။',
      descriptionEn: 'Extracts the real hero scene & exact characters directly from your attached video in Burmese.',
      prompt: [
        `အခုတွဲပို့ထားတဲ့ Video ကို အစအဆုံး သေချာကြည့်ပြီး အဲ့ဒီ Video ထဲက တကယ့်အကောင်းဆုံးနဲ့ စိတ်ဝင်စားဖို့အကောင်းဆုံး Scene (ဇာတ်ဝင်ခန်း) တစ်ခုကို တိုက်ရိုက်ရွေးယူကာ Movie Recap Thumbnail ပုံ ၁ ပုံ ဖန်တီးပေးပါ။`,
        ``,
        `[မဖြစ်မနေ လိုက်နာရမည့် Video Scene စည်းကမ်း]`,
        `• Video ထဲမှာ တကယ်ပါနေတဲ့ အဓိကဇာတ်ကောင်ရဲ့ မျက်နှာ၊ ဆံပင်၊ အဝတ်အစား နဲ့ တကယ့်နောက်ခံနေရာ (Real Scene & Background from this exact video) ကိုပဲ တစ်ထပ်တည်းအတိအကျ ယူသုံးပေးပါ။`,
        `• Video ထဲမှာ မပါတဲ့ တခြားလူစိမ်းမျက်နှာတွေ၊ စိတ်ကူးယဉ် စင်္ကြံလမ်း/အခန်းမှောင်တွေ လုံးဝအသစ်ထွင်မထည့်ပါနဲ့။`,
        `• Video ထဲက မူရင်းစာတန်းတွေ၊ Watermark တွေ၊ Logo တွေကို လုံးဝဖယ်ရှားပြီး 8K ရုပ်ရှင်ပိုစတာလို ကြည်လင်ပြတ်သားအောင် ပြန်ပြင်ပေးပါ။`,
        `• ပုံအချိုး (Aspect Ratio): ${ar.orientationMy}`,
        ``,
        `[ပုံပေါ်တွင် မဖြစ်မနေ ထည့်ရမည့် စာသားများ — စာလုံးပေါင်းအတိအကျ]`,
        `• အဓိကခေါင်းစဉ် (Main Title) — "${cleanTitle}" ကို ဇာတ်ကောင်မျက်နှာမဖုံးဘဲ လွတ်တဲ့အပိုင်းမှာ 3D ရွှေရောင်ဖောင်းကြွ မြန်မာစာလုံးကြီးကြီး (Bold Metallic Gold 3D Burmese text with black outline & shadow) နဲ့ ဖတ်ရလွယ်အောင် ရေးပေးပါ။`,
        partInstructionMy,
        `• အပေါ်က မြန်မာစာသားကလွဲပြီး တခြား အင်္ဂလိပ်စာ၊ တရုတ်စာ၊ ရေစာ လုံးဝမထည့်ပါနဲ့။`
      ].join('\n')
    },
    {
      id: 'gemini_video_en_cinema',
      labelMy: 'အရှိန်အမြင့်ဆုံး Climax Scene (8K)',
      labelEn: 'Peak Climax Frame (8K Poster)',
      badge: 'Climax 8K',
      descriptionMy: 'Video ထဲက အက်ရှင်/ထိပ်တိုက်တွေ့ဆုံမှု အပြင်းထန်ဆုံး Climax Scene အစစ်ကို 8K ရုပ်ရှင်ပိုစတာအဖြစ် ပြောင်းပေးမယ့် Prompt။',
      descriptionEn: 'Selects the most dramatic climax/action frame directly from your attached video with exact characters & setting.',
      prompt: [
        `Watch the entire attached video and extract the SINGLE MOST DRAMATIC CLIMAX OR PEAK ACTION SCENE directly from this video to create ONE ultra-sharp 8K movie recap thumbnail (${ar.ratio} — ${ar.orientationEn}).`,
        ``,
        `STRICT VIDEO-FIDELITY RULES (CRITICAL):`,
        `- You MUST base the image 100% on a REAL frame/moment actually shown in the attached video.`,
        `- Faithfully keep the EXACT real actor(s), facial features, hairstyle, clothing/costume, props, and real physical location/environment visible in the attached video.`,
        `- DO NOT invent generic characters, DO NOT place anyone in a fake dark hallway/corridor, and DO NOT invent scenes that are not in the attached video.`,
        `- Remove all original video subtitles, Chinese/English captions, blur bars, and watermarks cleanly; enhance sharpness, lighting depth, and film clarity to true 8K live-action cinema poster quality.`,
        ``,
        `MANDATORY BURMESE TYPOGRAPHY (SPELL EXACTLY AS WRITTEN — ZERO TYPOS):`,
        `- Main Headline: Render the EXACT Myanmar Unicode text "${cleanTitle}" in large, bold, ultra-legible 3D gold beveled lettering with thick black outline and drop shadow, positioned cleanly so it never covers the characters' faces.`,
        partInstructionEn,
        `- Do NOT add any other random words, English labels, or watermarks.`
      ].join('\n')
    },
    {
      id: 'gemini_video_thriller',
      labelMy: 'မျက်နှာအမူအရာ အနီးကပ် (Close-Up)',
      labelEn: 'Intense Facial Close-Up',
      badge: 'High CTR',
      descriptionMy: 'Video ထဲက ဇာတ်ကောင်ရဲ့ အံ့သြမှု/ဒေါသ/ကြောက်ရွံ့မှု အပြင်းထန်ဆုံး မျက်နှာအနီးကပ် Close-Up Scene ကို ယူထုတ်မယ့် Prompt။',
      descriptionEn: 'Captures the strongest emotional facial close-up of the real protagonist from your attached video.',
      prompt: [
        `Scan the attached video and find the EXACT moment where the main character shows the strongest, most intense facial expression (shock, anger, tears, fear, or fierce determination), then turn that REAL video moment into a high-CTR movie recap thumbnail (${ar.ratio} — ${ar.orientationEn}).`,
        ``,
        `FRAMING & VIDEO ACCURACY:`,
        `- Tight, cinematic close-up portrait of the EXACT real main character from the attached video — keep their real face, hair, costume, and real background from that scene (blurred softly with shallow depth-of-field).`,
        `- NEVER replace the character with a generic person and NEVER invent an unrelated hallway/corridor background.`,
        `- Enhance skin detail, eye catchlights, and dramatic contrast from the original scene while removing all video subtitles and watermarks.`,
        ``,
        `EXACT TEXT OVERLAY (MYANMAR UNICODE):`,
        `- Main Title: "${cleanTitle}" in crisp, heavy 3D golden-amber Burmese display typography with strong dark outline placed cleanly at the bottom or top margin away from the eyes.`,
        partInstructionEn,
        `- Render ONLY the exact Burmese text specified above; no other words anywhere on the image.`
      ].join('\n')
    },
    {
      id: 'gemini_video_drama',
      labelMy: 'ဇာတ်ကောင် ထိပ်တိုက်တွေ့ခန်း (Face-Off)',
      labelEn: 'Character Confrontation Poster',
      badge: 'Drama',
      descriptionMy: 'Video ထဲက အဓိကဇာတ်ကောင် ၂ ဦး ထိပ်တိုက်ရင်ဆိုင်နေတဲ့ Scene အစစ်ကို ရုပ်ရှင်ပိုစတာပုံစံ ထုတ်ပေးမယ့် Prompt။',
      descriptionEn: 'Extracts the strongest two-character face-off or emotional confrontation directly from your attached video.',
      prompt: [
        `Watch the attached video and pick the single most compelling TWO-CHARACTER CONFRONTATION, STANDOFF, OR EMOTIONAL INTERACTION actually shown in the video, and transform that real scene into a theatrical movie recap thumbnail (${ar.ratio} — ${ar.orientationEn}).`,
        ``,
        `SCENE & CHARACTER FIDELITY:`,
        `- Keep the EXACT real people, outfits, poses, props, and real location from the attached video (e.g., courtyard, palace, living room, street, office — whatever is actually in the video!).`,
        `- NEVER invent fake characters or generic dark corridors not present in the video.`,
        `- Apply rich theatrical cinema lighting and 8K photo clarity matching the real scene's mood; completely erase original video captions and watermarks.`,
        ``,
        `EXACT TEXT OVERLAY (MYANMAR UNICODE):`,
        `- Main Title: "${cleanTitle}" in commanding embossed metallic gold Burmese lettering with thick black stroke and cinematic shadow.`,
        partInstructionEn,
        `- Only render the exact Burmese title${partBadge ? ' and part badge' : ''}; zero extra text or logos.`
      ].join('\n')
    },
    {
      id: 'gemini_video_split',
      labelMy: 'Video Scene ၂ ခု နှိုင်းယှဉ် (Split 2-Scene)',
      labelEn: '2-Scene Split (Start vs Climax)',
      badge: 'Viral Split',
      descriptionMy: 'Video ထဲက အစပိုင်း Scene ၁ ခုနဲ့ အဆုံး/Climax Scene ၁ ခုကို ၂ ခြမ်းခွဲနှိုင်းယှဉ်ပြမယ့် Viral Thumbnail Prompt။',
      descriptionEn: 'Combines TWO different real moments from your attached video (opening vs climax twist) in a crisp split layout.',
      prompt: [
        `Watch the attached video from beginning to end and create a viral 2-PANEL SPLIT movie recap thumbnail (${ar.ratio} — ${ar.orientationEn}) using TWO DIFFERENT REAL SCENES taken directly from the attached video:`,
        `- Panel 1 (Top/Left): A real opening or setup moment from the first half of the attached video.`,
        `- Panel 2 (Bottom/Right): The biggest twist, confrontation, or shocking climax moment from the second half of the attached video.`,
        ``,
        `STRICT RULES:`,
        `- Both panels MUST faithfully show the real actors, costumes, props, and authentic locations from the attached video (zero invented characters, zero fake hallways, zero cartoons).`,
        `- Cleanly separate the two panels with a sleek thin cinematic divider and remove all original video subtitles/watermarks.`,
        ``,
        `EXACT TEXT OVERLAY (MYANMAR UNICODE):`,
        `- Place the main Burmese title "${cleanTitle}" prominently across the center/upper dark cinematic band in bold white-and-gold 3D typography with heavy black outline.`,
        partInstructionEn,
        `- Render ONLY the exact Burmese text specified above (${fullHeadline}).`
      ].join('\n')
    },
    {
      id: 'gemini_video_clean',
      labelMy: 'Video အကောင်းဆုံး Scene (စာမပါ ပုံသီးသန့်)',
      labelEn: 'Best Video Scene (Clean No-Text)',
      badge: 'No Text',
      descriptionMy: 'Video ထဲက အကောင်းဆုံး Scene ကို စာသားလုံးဝမပါဘဲ 8K ပုံသီးသန့်ထုတ်ပြီး ဒီ App ထဲမှာ မြန်မာစာတန်း Auto ကပ်ချင်သူများအတွက်။',
      descriptionEn: 'Extracts & upscales the single best real frame from your attached video with zero text so you can overlay Burmese title here.',
      prompt: [
        `Watch the attached video and pick the SINGLE BEST, MOST VISUALLY STRIKING REAL SCENE from the video to recreate as ONE clean, text-free 8K live-action movie poster frame (${ar.ratio} — ${ar.orientationEn}).`,
        ``,
        `STRICT RULES:`,
        `- Keep the EXACT real character(s), clothing, props, and actual background location from the attached video — do NOT invent different characters or fake dark corridors.`,
        `- Remove all subtitles, captions, blur boxes, and watermarks from the video and upscale the real scene to crisp 8K theatrical film photography quality.`,
        `- Leave clean visual breathing room near the top edge for adding a title later.`,
        `- STRICTLY ZERO TEXT, ZERO LETTERS, ZERO NUMBERS, ZERO LOGOS anywhere on the image.`
      ].join('\n')
    }
  ];
}

/**
 * Safely parses a local generated MP4 filename from either a server API URL
 * (`/api/recap/video/<name>` or `/api/original-recap/video/<name>`) or a bare filename.
 * Rejects path traversal, subdirectories, and non-MP4 files.
 */
export function parseSafeLocalVideoFilename(videoUrlOrFilename: string): string | null {
  const raw = String(videoUrlOrFilename || '').trim();
  if (!raw) return null;
  const withoutQuery = raw.split('?')[0].split('#')[0];
  let candidate = withoutQuery;
  if (withoutQuery.startsWith('/api/recap/video/')) {
    candidate = withoutQuery.slice('/api/recap/video/'.length);
  } else if (withoutQuery.startsWith('/api/original-recap/video/')) {
    candidate = withoutQuery.slice('/api/original-recap/video/'.length);
  } else if (/^https?:\/\//i.test(withoutQuery)) {
    try {
      const parsed = new URL(withoutQuery);
      if (parsed.pathname.startsWith('/api/recap/video/')) {
        candidate = parsed.pathname.slice('/api/recap/video/'.length);
      } else if (parsed.pathname.startsWith('/api/original-recap/video/')) {
        candidate = parsed.pathname.slice('/api/original-recap/video/'.length);
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    return null;
  }
  if (!candidate || candidate.includes('/') || candidate.includes('\\') || candidate.includes('..')) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+\.mp4$/i.test(candidate)) {
    return null;
  }
  return candidate;
}

export function clampThumbnailIntroDuration(sec: number): number {
  const n = Number(sec);
  if (!Number.isFinite(n)) return 1.5;
  return Math.round(Math.min(5.0, Math.max(0.3, n)) * 100) / 100;
}

/**
 * Resolves exact even target video dimensions when prepending a thumbnail intro.
 * When `targetAspectRatio` is omitted or `'original'`, preserves the source video's exact dimensions.
 */
export function resolveThumbnailPrependDimensions(params: {
  srcW: number;
  srcH: number;
  targetAspectRatio?: string;
}): { width: number; height: number } {
  const safeSrcW = Math.max(160, Math.floor((Number(params.srcW) || 720) / 2) * 2);
  const safeSrcH = Math.max(160, Math.floor((Number(params.srcH) || 1280) / 2) * 2);
  const ar = String(params.targetAspectRatio || 'original').trim();
  if (!ar || ar === 'original') {
    return { width: safeSrcW, height: safeSrcH };
  }
  const isHd = Math.max(safeSrcW, safeSrcH) >= 1400;
  const presets: Record<string, { width: number; height: number }> = isHd
    ? {
        '9:16': { width: 1080, height: 1920 },
        '16:9': { width: 1920, height: 1080 },
        '1:1': { width: 1080, height: 1080 },
        '4:5': { width: 1080, height: 1350 },
        '3:4': { width: 1080, height: 1440 }
      }
    : {
        '9:16': { width: 720, height: 1280 },
        '16:9': { width: 1280, height: 720 },
        '1:1': { width: 720, height: 720 },
        '4:5': { width: 720, height: 900 },
        '3:4': { width: 720, height: 960 }
      };
  return presets[ar] || { width: safeSrcW, height: safeSrcH };
}

/**
 * Builds a deterministic FFmpeg `filter_complex` string that prepends a still thumbnail image
 * (input 0, looped for `introDurationSec`) cleanly ahead of the main recap video (input 1),
 * ensuring matching dimensions, SAR=1, FPS, yuv420p, and synchronized 44.1kHz stereo audio.
 */
export function buildThumbnailPrependFfmpegFilter(params: {
  targetW: number;
  targetH: number;
  targetFps: number;
  introDurationSec: number;
  fitMode: ThumbnailPrependFitMode;
  hasMainAudio: boolean;
}): { filterComplex: string; videoMap: string; audioMap: string | null } {
  const w = Math.max(160, Math.floor(params.targetW / 2) * 2);
  const h = Math.max(160, Math.floor(params.targetH / 2) * 2);
  const fps = Math.max(15, Math.min(60, Math.round(params.targetFps || 30)));
  const dur = clampThumbnailIntroDuration(params.introDurationSec);

  const bgW = Math.max(180, Math.floor(w / 4 / 2) * 2);
  const bgH = Math.max(180, Math.floor(h / 4 / 2) * 2);
  const thumbChain =
    params.fitMode === 'pad'
      ? `[0:v]scale=${bgW}:${bgH}:force_original_aspect_ratio=increase:flags=fast_bilinear,crop=${bgW}:${bgH},boxblur=6:2,scale=${w}:${h}:flags=bilinear,setsar=1[tbg];` +
        `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=bilinear,setsar=1[tfg];` +
        `[tbg][tfg]overlay=(W-w)/2:(H-h)/2,fps=${fps},format=yuv420p,trim=duration=${dur},setpts=PTS-STARTPTS[vthumb]`
      : `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=${fps},format=yuv420p,trim=duration=${dur},setpts=PTS-STARTPTS[vthumb]`;

  const mainVideoChain =
    `[1:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fps},format=yuv420p,setpts=PTS-STARTPTS[vmain]`;

  if (params.hasMainAudio) {
    const thumbAudioChain = `anullsrc=r=44100:cl=stereo,atrim=duration=${dur},asetpts=PTS-STARTPTS[athumb]`;
    const mainAudioChain = `[1:a]aformat=sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[amain]`;
    const concatChain = `[vthumb][athumb][vmain][amain]concat=n=2:v=1:a=1[vout][aout]`;
    return {
      filterComplex: `${thumbChain};${mainVideoChain};${thumbAudioChain};${mainAudioChain};${concatChain}`,
      videoMap: '[vout]',
      audioMap: '[aout]'
    };
  }

  const concatChain = `[vthumb][vmain]concat=n=2:v=1:a=0[vout]`;
  return {
    filterComplex: `${thumbChain};${mainVideoChain};${concatChain}`,
    videoMap: '[vout]',
    audioMap: null
  };
}

