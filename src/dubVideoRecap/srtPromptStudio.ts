/**
 * Pure SRT Prompt Studio Logic for `Dub Video — RECAP LONG` (SRT Prompt Dub Studio).
 *
 * Workflow:
 * 1. User uploads a video.
 * 2. User copies `MASTER_MYANMAR_SRT_RECAP_PROMPT` and sends it with their video to Gemini.
 * 3. User pastes the translated `.srt` output returned by Gemini.
 * 4. Parser extracts timed cues, optionally normalizes Myanmar TTS spelling (`ယောက်ျား -> ယောက်ကျား`,
 *    `သူဌေး -> သဌေး`, trailing `။`), flags any foreign scripts, and feeds directly into
 *    Microsoft Free Myanmar AI Voices (`my-MM-ThihaNeural` / `my-MM-NilarNeural` + 12 Free AI presets)
 *    or Paid Pro AI voices, mutes original audio, and merges Voice + Video into a final MP4.
 */

import type { DubScriptSegment } from './types';

export const MASTER_MYANMAR_SRT_RECAP_PROMPT = `You are a professional Myanmar movie recap narrator and subtitle (SRT) creator.
Your task is to watch/listen to the attached video and generate a complete, source-faithful Myanmar Movie Recap in standard \`.srt\` format.

### STEP 1: SILENT VIDEO & CHARACTER CONTINUITY ANALYSIS
Before writing the SRT, internally analyze the video to establish:
- **Character Identities & Genders:** Identify all characters, their biological genders, appearances, and relationships.
- **Speaker Resolution:** Track exactly WHO is speaking to WHOM in every scene so speaker roles and reactions are never swapped.

### STEP 2: SOURCE-FAITHFUL RECAP RULES (CRITICAL)
- **SOURCE IS THE ONLY FACTUAL AUTHORITY:** Base your narration strictly on the actual spoken dialogue in the video. Use visual context ONLY to identify speakers, genders, and relationships. Do NOT invent hidden motives, backstory, or events not supported by the dialogue.
- **DO NOT OVER-SUMMARIZE:** Retain the FULL detail, conversational nuances, and approximate length of the original dialogue. Do not reduce a long argument or emotional speech into a single dry sentence. Narrate *what* they said, *how* they reasoned, and *every specific detail/number/reason* they mentioned.
- **RECAP NARRATION STYLE:** Convert conversations into engaging third-person Myanmar story narration or reported speech (e.g., "...လို့ ပြောခဲ့ပါတယ်", "...ဆိုပြီး ငြင်းဆိုခဲ့ပါတယ်"). Use natural, casual spoken Myanmar (ပါးစပ်ပြောစကား), NOT stiff formal bookish Burmese.

### STEP 3: STRICT NAMES, PRONOUNS & TTS RULES (MUST OBEY)
1. **NO FOREIGN CHARACTERS:** NEVER output any Chinese characters, English alphabets, or other foreign scripts. Every single word must be in Myanmar script so it does not crash the Myanmar TTS engine.
2. **NAME TRANSLITERATION & ANTI-HALLUCINATION:**
   - If a character has a known name in THIS video, transliterate it into Myanmar spoken phonetics (e.g., "Li Wei" -> "လီဝေ", "Lin" -> "လင်း") and use it consistently from their first appearance.
   - **WARNING:** DO NOT hallucinate or invent names that do not exist in this specific video. If no name is spoken, use clear descriptive identifiers based on appearance or role (e.g., ကောင်လေး, ကောင်မလေး, သဌေး, မျက်မှန်တပ်ထားသူ). Do not blindly use "သူ" or "အမျိုးသား" for everyone.
3. **GENDER & PRONOUN ACCURACY:**
   - Male characters must NEVER use female-exclusive pronouns ("ရှင်", "ကျွန်မ").
   - Female characters must NEVER use male-exclusive pronouns ("ကျွန်တော်").
   - When translating second-person address ("you" / "你"), carefully check the speaker and listener's gender and relationship before choosing "မင်း", "နင်", "ခင်ဗျား", or "ရှင်".
4. **MANDATORY TTS SPELLING SUBSTITUTIONS:**
   - Always write "ယောက်ျား" as **"ယောက်ကျား"**.
   - Always write "သူဌေး" as **"သဌေး"**.
   - Never output speaker tags like \`[M]\` or \`[F]\`.
5. **TTS PUNCTUATION:** Every completed Myanmar sentence MUST end with **"။"** to create a natural breathing pause for TTS.

### STEP 4: SRT TIMING & SEGMENTATION RULES
- Output valid \`.srt\` format with sequential numbering and exact timestamps (\`HH:MM:SS,mmm --> HH:MM:SS,mmm\`).
- Keep subtitle segments naturally paced for TTS (ideally between **3.8 to 9.0 seconds** per block, and around **50–60 Myanmar characters** per block).
- Split overly long speeches into natural sentence chunks that match the exact timing of the audio. Do not skip any meaningful dialogue from start to finish.

### OUTPUT FORMAT:
Output ONLY the raw \`.srt\` content inside a single code block so it is easy to copy. Do NOT include any introductory text, character analysis summary, or explanations outside the SRT.`;

export const EXAMPLE_MYANMAR_SRT_SAMPLE = `1
00:00:00,500 --> 00:00:05,200
ကောင်လေးက သူတို့အိမ်ရဲ့ ဈေးကွက်ကို ကယ်တင်ဖို့ ဒီနေရာကနေ ပထမဆုံး ဓားချက် စမယ်လို့ သူ့အဖေကို ပြောလိုက်ပါတယ်။

2
00:00:05,300 --> 00:00:11,500
ပထမတစ်ချက် ဖြတ်အပြီးမှာတော့ အင်္ကျီအမည်းဝတ် လူကြီးက သန်းရှစ်ဆယ် တန်ရဲ့လား မသိဘူး၊ အခု အရှုံးပေးလို့ရတယ်ဆိုပြီး လှောင်ရယ်ပါတယ်။

3
00:00:11,600 --> 00:00:17,400
ကောင်လေးက ညာဘက် နှစ်မီလီမီတာ ရွှေ့ဖြတ်ဖို့ ပြောတော့ အင်္ကျီအမည်းဝတ် လူကြီးက ဒုတိယ ဓားချက်ကို စမ်းချင်လို့လားလို့ မေးလိုက်ပါတယ်။

4
00:00:17,500 --> 00:00:22,000
ဒါပေမဲ့ ကောင်လေးကတော့ ဒုတိယ ဓားချက်မှာ သူတို့ ရယ်နိုင်တော့မှာ မဟုတ်ဘူးလို့ ခပ်တည်တည် ပြန်ပြောလိုက်ပါတယ်။

5
00:00:22,100 --> 00:00:27,000
အင်္ကျီအမည်းဝတ် လူကြီးက နှစ်မီလီမီတာ ရွှေ့တာ ဖရဲသီး ဖြတ်နေတာ မှတ်နေလားဆိုပြီး ကျောက်တုံးယူ ထွက်သွားဖို့ ပြောပါတယ်။

6
00:00:27,100 --> 00:00:33,200
ကောင်လေးက ပျက်ရင် တာဝန်ယူမယ် ပြောပြီး ဖြတ်ခိုင်းသလို အင်္ကျီအမည်းဝတ် လူကြီးကလည်း သူ့ကို စိတ်ကုန်သွားအောင် ဖြတ်လိုက်ဖို့ ပြောပါတယ်။

7
00:00:33,300 --> 00:00:38,300
လက်ပိုက်ရပ်နေတဲ့ လူငယ်ကလည်း ဒီတစ်ချက်မှာမှ အစိမ်း မပေါ်ရင် ညာဘက် နှစ်မီလီမီတာ ထပ်ရွှေ့ဦးမှာလားလို့ လှောင်ပြောင်ပါတယ်။

8
00:00:38,400 --> 00:00:42,250
နောက်ဆုံးမှာတော့ ရွှေဆွဲကြိုးဝတ် လူကြီးကလည်း သန်းရှစ်ဆယ်က ရှစ်ဆယ် ဘယ်လို ဆင်းမလဲဆိုပြီး ဝိုင်းရယ်နေကြပါတော့တယ်။`;

const FOREIGN_SCRIPT_RE = /[A-Za-z\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;
const MYANMAR_CHAR_RE = /[\u1000-\u109F]/;

/**
 * Applies mandatory Myanmar TTS spelling & punctuation cleanups from the Master Recap Prompt:
 * - `ယောက်ျား` -> `ယောက်ကျား`
 * - `သူဌေး` -> `သဌေး`
 * - Removes speaker tags like `[M]`, `[F]`, `[Male]`, `[Female]`
 * - Strips stray markdown formatting (`**`, `` ` ``, `#`)
 * - Ensures completed Myanmar sentences end cleanly with `။` for natural TTS breathing pauses
 */
export function sanitizeMyanmarTtsSrtText(raw: string): string {
  let clean = String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\[(?:M|F|Male|Female|Speaker\s*\d*)\]\s*/gi, '')
    .replace(/[*`#]+/g, '')
    .replace(/ယောက်ျား/g, 'ယောက်ကျား')
    .replace(/သူဌေး/g, 'သဌေး')
    .replace(/\s+/g, ' ')
    .trim();

  if (clean && MYANMAR_CHAR_RE.test(clean) && !/[။?!…]$/.test(clean)) {
    clean = `${clean}။`;
  }
  return clean;
}

/**
 * Parses SRT/VTT timestamps (`HH:MM:SS,mmm`, `HH:MM:SS.mmm`, or `MM:SS,mmm`) into integer milliseconds.
 */
export function parseSrtTimestampToMs(raw: string): number | null {
  const s = String(raw || '').trim();
  const full = s.match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (full) {
    const h = Number(full[1]);
    const m = Number(full[2]);
    const sec = Number(full[3]);
    const ms = Number(full[4].padEnd(3, '0'));
    if ([h, m, sec, ms].every(Number.isFinite)) {
      return ((h * 3600 + m * 60 + sec) * 1000) + ms;
    }
  }
  const short = s.match(/^(\d{1,2}):(\d{2})[,.](\d{1,3})$/);
  if (short) {
    const m = Number(short[1]);
    const sec = Number(short[2]);
    const ms = Number(short[3].padEnd(3, '0'));
    if ([m, sec, ms].every(Number.isFinite)) {
      return ((m * 60 + sec) * 1000) + ms;
    }
  }
  return null;
}

export function formatMsToSrtTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms || 0));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const rem = safe % 1000;
  return (
    `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:` +
    `${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`
  );
}

export interface ParsedSrtResult {
  segments: DubScriptSegment[];
  warnings: string[];
  foreignCharLineIds: number[];
  totalDurationMs: number;
}

/**
 * Strips optional markdown code fences and parses raw `.srt` text into clean, ordered,
 * monotonic `DubScriptSegment[]` items ready for Burmese TTS & MP4 merging.
 */
export function parseSrtToDubScriptSegments(
  rawInput: string,
  options?: { sanitizeForTts?: boolean }
): ParsedSrtResult {
  const warnings: string[] = [];
  let text = String(rawInput || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Extract inside ```srt ... ``` or ``` ... ``` code fence if the user copied the whole Gemini markdown block
  const fenceMatch = text.match(/```(?:srt|subrip|text)?\s*\n([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1] && fenceMatch[1].includes('-->')) {
    text = fenceMatch[1];
  }

  const lines = text.split('\n');
  const rawCues: Array<{ startMs: number; endMs: number; text: string }> = [];
  const timeRangeRe = /(\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3})/;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    const m = line.match(timeRangeRe);
    if (!m) {
      i++;
      continue;
    }

    const startMs = parseSrtTimestampToMs(m[1]);
    const endMs = parseSrtTimestampToMs(m[2]);
    i++;

    const textLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (!cur) {
        i++;
        break;
      }
      // Stop if next line is an index number immediately followed by a timestamp line
      if (/^\d+$/.test(cur) && i + 1 < lines.length && timeRangeRe.test(lines[i + 1])) {
        break;
      }
      if (timeRangeRe.test(cur)) {
        break;
      }
      textLines.push(cur);
      i++;
    }

    if (startMs === null || endMs === null) {
      warnings.push(`Skipped invalid timestamp line: ${line}`);
      continue;
    }

    const rawText = textLines.join(' ').replace(/\s+/g, ' ').trim();
    if (!rawText) {
      warnings.push(`Skipped empty cue at ${m[1]}.`);
      continue;
    }

    const finalText = options?.sanitizeForTts ? sanitizeMyanmarTtsSrtText(rawText) : rawText;
    const safeStart = Math.max(0, startMs);
    const safeEnd = Math.max(safeStart + 250, endMs);
    rawCues.push({ startMs: safeStart, endMs: safeEnd, text: finalText });
  }

  rawCues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  const foreignCharLineIds: number[] = [];
  const segments: DubScriptSegment[] = rawCues.map((cue, idx) => {
    const id = idx;
    if (FOREIGN_SCRIPT_RE.test(cue.text)) {
      foreignCharLineIds.push(idx + 1);
    }
    return {
      id,
      startMs: cue.startMs,
      endMs: cue.endMs,
      durationMs: Math.max(250, cue.endMs - cue.startMs),
      text: cue.text,
      reviewed: true,
      userEdited: true
    };
  });

  if (foreignCharLineIds.length > 0) {
    warnings.push(
      `Line(s) #${foreignCharLineIds.slice(0, 6).join(', ')} contain non-Myanmar characters (English/Chinese) which may sound unnatural in Myanmar TTS.`
    );
  }

  const totalDurationMs = segments.length > 0 ? segments[segments.length - 1].endMs : 0;

  return {
    segments,
    warnings,
    foreignCharLineIds,
    totalDurationMs
  };
}

export function formatSegmentsBackToSrt(segments: DubScriptSegment[]): string {
  return [...(segments || [])]
    .sort((a, b) => a.startMs - b.startMs || a.id - b.id)
    .map((seg, idx) => {
      const start = formatMsToSrtTimestamp(seg.startMs);
      const end = formatMsToSrtTimestamp(Math.max(seg.startMs + 250, seg.endMs));
      return `${idx + 1}\n${start} --> ${end}\n${(seg.text || '').trim()}`;
    })
    .join('\n\n');
}
