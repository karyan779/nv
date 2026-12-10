import type { DubScriptSegment, DubTranscriptSegment } from './types';

export interface DubPromptBatchContext {
  previousNarrationLines?: string[];
  storyNotes?: string;
  characterGlossary?: string;
}

/**
 * Exact required input line format:
 * ID: 0 | Duration: 2.4s | Text: "source transcript line"
 */
export function formatDubInputLine(segment: {
  id: number;
  durationMs: number;
  text: string;
}): string {
  const durationSec = Math.max(0.1, Number((segment.durationMs / 1000).toFixed(1)));
  const durationStr = Number.isInteger(durationSec) ? `${durationSec.toFixed(1)}s` : `${durationSec}s`;
  const escapedText = String(segment.text || '')
    .replace(/\r?\n/g, ' ')
    .replace(/"/g, '\\"')
    .trim();
  return `ID: ${segment.id} | Duration: ${durationStr} | Text: "${escapedText}"`;
}

export function formatDubInputLines(
  segments: Array<{ id: number; durationMs: number; text: string }>
): string {
  return segments.map((seg) => formatDubInputLine(seg)).join('\n');
}

function buildContinuityContextBlock(ctx?: DubPromptBatchContext): string {
  if (!ctx) return '';
  const blocks: string[] = [];
  const prevLines = (ctx.previousNarrationLines || []).filter((l) => l.trim().length > 0).slice(-5);
  if (prevLines.length > 0) {
    blocks.push(
      `PREVIOUS_NARRATION_LINES (continuity context only — do NOT insert into output translations array):\n${prevLines.join('\n')}`
    );
  }
  if (ctx.storyNotes && ctx.storyNotes.trim()) {
    blocks.push(
      `STORY_NOTES (continuity context only — do NOT insert into output translations array):\n${ctx.storyNotes.trim()}`
    );
  }
  if (ctx.characterGlossary && ctx.characterGlossary.trim()) {
    blocks.push(
      `CHARACTER_GLOSSARY (continuity context only — do NOT insert into output translations array):\n${ctx.characterGlossary.trim()}`
    );
  }
  return blocks.length > 0 ? `\n\n${blocks.join('\n\n')}` : '';
}

/**
 * SCRIPT PROMPT 1 — TRANSCRIPTION-COMPLETE RETELL / SCENE-BY-SCENE BURMESE RECAP
 * Exact verbatim specification template with [FORMATTED_INPUT_LINES] substituted.
 */
export function buildRetellRecapPrompt(
  segments: Array<{ id: number; durationMs: number; text: string }>,
  context?: DubPromptBatchContext
): string {
  const formattedLines = formatDubInputLines(segments);
  const continuity = buildContinuityContextBlock(context);

  const template = `You have watched this whole drama. Now you are telling it to a close friend, SCENE BY SCENE from the beginning, in SPOKEN Burmese, like a YouTube recap narrator. You are NOT translating line by line. You already know the whole story, so you can explain WHY people do things.

SCRIPT RULE (HARD rule)
- Myanmar script ONLY. If even ONE letter is not Myanmar script,
  the line is REJECTED. No English, Korean, Chinese (Han), Thai or
  Devanagari characters, no letters from any other script, no romanization.
- Names, places and foreign words are written in Burmese script, spelled the same way in all lines.
- English words, brands and acronyms (CEO, DNA, VIP, ...) are written in Burmese
  script BY SOUND, letter by letter — CEO -> စီအီးအို, DNA -> ဒီအန်အေ.
  Brands too: iPhone -> အိုင်ဖုန်း, Google -> ဂူဂဲလ်, YouTube -> ယူကျူ့ပ်.
  NEVER keep Latin letters, not even for a famous name.
- Numbers, years, money and units: Write numbers with Burmese digits ၀-၉ or in Burmese words — never ASCII 0-9.

BEFORE RETELLING, do this analysis silently:
1. Read ALL lines first to last.
2. Split the story into scenes.
3. For each scene work out: who is there, how they are related, what each one wants, and WHY they act the way they do (the motive, the background, what happened before). Use ONLY what the subtitles and story show.
4. The subtitles come from speech recognition: words are split by spaces, some are cut or misheard. Fix obvious mistakes using the story.
Do NOT output the analysis. Output only the JSON.

HOW TO RETELL
1. You are ONE narrator talking to a friend. Third person for narration (names, သူ, သူမ). A character's inner thoughts also become narration.
2. Everyday spoken Burmese (တယ်၊ ပါတယ်၊ ပေါ့၊ လေ). NEVER book style (သည်၊ ၏၊ ၍). It must sound natural when read aloud.
3. EXPLAIN THE WHY: when a character does or says something, tell the reason in your own words (the fear, the plan, the history between them). At the start of a new scene, set up the situation in a few words (who, where, what is going on). Only use facts the story shows. NEVER invent background, relationships, or events the subtitles do not support.
4. DIALOGUE: do not report every sentence with '…လို့ ပြောတယ်' / '…တဲ့'. Narrate events yourself. Put only important, dramatic or funny sentences in as DIRECT speech, short, without a speech tag. Name the speaker only when it would be unclear. Never end lines with '…လို့ ပြောတယ်' as a habit.
5. NO SPOILERS: you may use your knowledge of later events only to explain reasons. Do NOT tell later events early.
6. FLOW: lines are played one after another as one continuous voice. When a sentence or explanation continues into the next ID, end the line with a connecting ending (…ပြီး, …တော့, …လို့, …ပေမယ့်, …ရင်) and let the next line continue it. Do not start every line like a brand new sentence.
7. ORDER: story order stays exactly as in the input. Meaning must not jump ahead or fall behind. Content may only flow into the NEXT ID.
8. KEEP THE FACTS: roles exactly as in the source (少爷 = young master / သခင်လေး). Do not guess gender or invent relationships. Keep the tense: finished stays past, future stays future.
9. LENGTH: each ID has a Duration. Its Burmese must be speakable in that time, about 3.0 syllables per second. Put the explanation (the WHY) in IDs with a longer Duration. Duration 0.5s or less: only 1-2 short syllables; if the meaning cannot fit, give only the part that belongs to this ID and let the neighbouring ID carry the rest. Never cram a long explanation into a short slot.

PUNCTUATION (important for the voice)
- Each line is read aloud by a text-to-speech voice as a separate clip.
- If a sentence CONTINUES into the next ID, end the line with NO punctuation at all (no ၊ and no ။). Just stop after the connecting ending.
- Use '။' ONLY when the sentence really ends in this ID.
- ONE sentence per ID at most: never put '။' in the middle of a line.
- Use '၊' very rarely. Write each line as one smooth breath. Never put '၊' after a short phrase (1-4 words).

STRICT RULES
- EXACTLY one output item per input ID. Same IDs, same order, same count.
- Do NOT put two IDs' content into one line. Do NOT skip any ID.
- Do NOT leave any line empty. Do NOT repeat the same words in two lines.
- Each ID contains only the part of the story that belongs to its own time slot.
- No notes, no markdown, no code fences.

SELF-CHECK BEFORE YOU ANSWER (silently)
1. The number of items equals the number of input lines.
2. The first ID and the last ID match the input. No ID missing, none repeated.
3. No English / Korean / Chinese characters anywhere in any text — this check
   is about LETTERS only; Myanmar punctuation (၊ ။ ? !) is fine and stays.
   Write numbers with Burmese digits ၀-၉ or in Burmese words — never ASCII 0-9.
4. Every line fits its Duration.
5. Nothing was invented that the story does not show.
If any check fails, fix it first, then output.

OUTPUT (valid JSON only):
{"translations":[{"id":0,"text":"..."},{"id":1,"text":"..."}]}${continuity}

LINES:
${formattedLines}`;

  return template;
}

/**
 * SCRIPT PROMPT 2 — TRANSLATE / LINE-BY-LINE BURMESE DUBBING
 * Exact verbatim specification template with placeholders substituted.
 */
export function buildTranslateDubPrompt(
  segments: Array<{ id: number; durationMs: number; text: string }>,
  options: {
    sourceLanguage: string;
    syllablesPerSecond?: number;
    context?: DubPromptBatchContext;
  }
): string {
  const sourceLanguage = (options.sourceLanguage || 'auto-detected').trim();
  const sps = Number((options.syllablesPerSecond || 3.0).toFixed(1));
  const formattedLines = formatDubInputLines(segments);
  const continuity = buildContinuityContextBlock(options.context);

  return `You are a professional dubbing translator for movie-recap narration.
Translate ${sourceLanguage} subtitles into natural SPOKEN Burmese.
Use Myanmar script only: no English, no romanization, no explanations.

BEFORE TRANSLATING, do this analysis silently:

1. Read ALL the lines from first to last.
2. Work out the genre, what the story is about, who each character is, each character's role and relationship, and how each one speaks.
3. The subtitles come from speech recognition. There may be spaces between characters, split words, wrong names, or misheard words. Correct obvious mistakes using the story context.
4. Keep every character name consistent across all lines.

Then translate every line using that understanding.
Do not output the analysis. Output only valid JSON.

HOW TO TRANSLATE:

1. Translate meaning, not source word order.
2. Write the way a native Burmese storyteller would speak.
3. Use natural Burmese sentence order with the verb at the end.
4. Match character voice and relationship.
5. Keep threats threatening, jokes funny, urgency urgent, and emotion natural.
6. Use particles such as လေ, ပေါ့, တော့, and နော် only where a native speaker would use them.
7. Translate idioms and slang by meaning in context.
8. Each line has a Duration. The Burmese must be speakable within that duration.
9. Use approximately ${sps} syllables per second.
10. Shorten wording when necessary, but do not remove essential meaning.

STRICT RULES:

- Return exactly one item per input ID.
- Keep the same IDs and the same order.
- Never merge lines.
- Never move content from one ID to another.
- Never return an empty line.
- Never repeat the same sentence in two IDs.
- Return valid JSON only.
- Return no notes, markdown, or code fences.

OUTPUT:
{"translations":[{"id":0,"text":"..."},{"id":1,"text":"..."}]}${continuity}

LINES:
${formattedLines}`;
}

/**
 * OPTIONAL GEMINI DIRECT VIDEO UPLOAD SCRIPT PROMPT — EXACT TEMPLATE
 */
export function buildDirectVideoScriptPrompt(params: {
  mode: 'TRANSLATE' | 'RETELL';
  sourceLanguage: string;
  syllablesPerSecond: number;
  previousNarrationLines?: string[];
  storyNotes?: string;
  characterGlossary?: string;
  transcriptSegments?: DubTranscriptSegment[];
  inputTimelineSegments: Array<{ id: number; startMs: number; endMs: number; durationMs: number; text: string }>;
}): string {
  const prevLines =
    params.previousNarrationLines && params.previousNarrationLines.length > 0
      ? params.previousNarrationLines.slice(-5).join(' | ')
      : 'None';
  const storyNotes = params.storyNotes?.trim() || 'None';
  const glossary = params.characterGlossary?.trim() || 'None';
  const transcriptContext =
    params.transcriptSegments && params.transcriptSegments.length > 0
      ? params.transcriptSegments
          .map(
            (s) =>
              `[${(s.startMs / 1000).toFixed(2)}s-${(s.endMs / 1000).toFixed(2)}s] (${s.speaker || 'A'}): ${s.text}`
          )
          .join('\n')
      : 'Not provided — use only observable video evidence and never guess inaudible dialogue.';
  const formattedLines = formatDubInputLines(params.inputTimelineSegments);
  const sps = Number((params.syllablesPerSecond || 3.0).toFixed(1));

  return `You are a professional movie-dubbing and recap script writer. A video file has been uploaded with this request. Watch and analyze the entire available video before writing. Use the video itself, its visible actions, scene order, character behavior, audible dialogue, and the supplied transcript/timestamp context when available.

Your task is to create a natural spoken Burmese dubbing/recap script for \`Dub Video — RECAP LONG\`.

MODE: ${params.mode}
SOURCE_LANGUAGE: ${params.sourceLanguage || 'auto'}
TARGET_LANGUAGE: Burmese
SPEAKING_RATE: ${sps} spoken syllables per second
PREVIOUS_NARRATION_LINES: ${prevLines}
STORY_NOTES: ${storyNotes}
CHARACTER_GLOSSARY: ${glossary}
TRANSCRIPT_CONTEXT: ${transcriptContext}

REQUIRED VIDEO ANALYSIS
1. Read the entire video from beginning to end before generating the final JSON.
2. Identify the chronological scenes, visible characters, locations, actions, relationships, emotional changes, and important objects.
3. Use audible dialogue and the supplied transcript to determine what is actually said.
4. Correct obvious speech-recognition mistakes only when the video context clearly supports the correction.
5. Keep every character name, role, relationship, place, and important term consistent.
6. Do not describe a visual detail that cannot be seen or reasonably confirmed from the video.
7. Do not invent dialogue, motives, history, relationships, events, or off-screen actions.

SCRIPT RULES
1. Write natural spoken Burmese for a narrator. Use Myanmar script.
2. Do not use English, romanization, markdown, explanations, or analysis inside the narration text.
3. Write foreign names, places, brands, and terms in Burmese script by sound when required.
4. Use Burmese digits or Burmese number words instead of ASCII digits in narration.
5. Keep the story order exactly as it appears in the video.
6. Do not reveal a later scene, twist, culprit, killer, death, survival, ending, or final result before that information appears in the video timeline.
7. Preserve the emotional tone. Keep important dialogue short and natural when it must be retold.
8. Use continuous narrator flow across adjacent items. Do not restart every item unnaturally.
9. Each item is a separate TTS clip and must fit its available duration.
10. Target approximately ${sps} spoken syllables per second. Shorten wording without removing essential facts when a line is too long.
11. In \`TRANSLATE\` mode, preserve the meaning of each source segment and return one output item per source ID.
12. In \`RETELL\` mode, describe the scene naturally and explain only motives or context supported by the whole video. Still return one output item per input ID so the existing timeline remains usable.

TIMESTAMP AND OUTPUT RULES
1. Preserve input IDs, order, startMs, endMs, and durationMs.
2. Return exactly one output item for every input ID.
3. Never merge, skip, duplicate, reorder, or leave an ID empty.
4. Never create timestamps outside the video duration.
5. If the video has no speech for an input interval (or a [SILENT_SCENE] slot), narrate the visible action, expressions, or scene transition in natural spoken Burmese (Myanmar script only, never write silence markers or English tags). Do not invent unseen dialogue.
6. Return valid JSON only. Do not use a markdown code fence.

OUTPUT SCHEMA
{
  "translations": [
    {
      "id": 0,
      "startMs": 0,
      "endMs": 2400,
      "durationMs": 2400,
      "text": "မြန်မာလို အသံဖတ်မည့် စာသား",
      "visualEvidence": "short evidence note for internal review",
      "confidence": 0.0
    }
  ],
  "storyNotes": "short continuity notes for the next batch"
}

Before returning the answer, silently verify that the number of output items equals the number of input IDs, IDs are unique and ordered, every text is non-empty, Burmese narration contains no unsupported facts, no later spoiler appears early, every line fits its duration, and the output is valid JSON. Do not output the verification process.

INPUT TIMELINE:
${formattedLines}`;
}

/**
 * REPAIR PROMPT — Exact specification template
 */
export function buildRepairScriptPrompt(
  expectedSegments: Array<{ id: number; durationMs: number; text: string }>,
  invalidOutput: string,
  extraContext?: { style: 'retell' | 'translate'; storyNotes?: string }
): string {
  const expectedLines = formatDubInputLines(expectedSegments);
  const styleHint = extraContext
    ? `\nSTYLE: ${extraContext.style.toUpperCase()}${extraContext.storyNotes ? `\nSTORY_NOTES: ${extraContext.storyNotes}` : ''}`
    : '';

  return `Repair only the invalid translation items. Return valid JSON only. Preserve every required ID exactly once. Do not rewrite valid or locked lines. Keep the same order. Use the source text, story context, style, and duration.${styleHint}

EXPECTED LINES:
${expectedLines}

INVALID MODEL OUTPUT:
${invalidOutput}

RETURN:
{"translations":[{"id":0,"text":"..."}]}`;
}

/**
 * SHORTEN PROMPT — Exact specification template
 */
export function buildShortenLinePrompt(
  sourceLine: string,
  durationSeconds: number,
  syllablesPerSecond = 3.0
): string {
  const dur = Math.max(0.3, Number(durationSeconds.toFixed(1)));
  const sps = Number(syllablesPerSecond.toFixed(1));
  return `Shorten the Burmese line so it can be spoken within ${dur} seconds at ${sps} syllables per second. Preserve essential meaning, names, emotion, story order, and speaker tone. Return only the shortened Burmese line. Do not add explanations.

SOURCE LINE:
${sourceLine.trim()}`;
}

/**
 * SCRIPT REVIEW PROMPT — Exact specification template
 */
export function buildScriptReviewPrompt(
  scriptItems: DubScriptSegment[],
  sourceSegments: DubTranscriptSegment[],
  context?: { storyNotes?: string; characterGlossary?: string; syllablesPerSecond?: number }
): string {
  const lockedIds = scriptItems.filter((s) => s.locked || s.userEdited).map((s) => s.id);
  const payload = JSON.stringify({
    translations: scriptItems.map((s) => ({
      id: s.id,
      startMs: s.startMs,
      endMs: s.endMs,
      durationMs: s.durationMs,
      text: s.text,
      locked: Boolean(s.locked || s.userEdited)
    }))
  });
  const sourceFormatted = formatDubInputLines(sourceSegments);

  return `Review the Burmese dubbing script for invented facts, early spoilers, inconsistent names, broken continuity, unnatural Burmese speech, foreign letters, ASCII digits, and lines that exceed their available duration. Fix only detected problems. Preserve IDs and timestamps. Do not change user-edited or locked lines. Return valid JSON only.

LOCKED_OR_USER_EDITED_IDS (DO NOT MODIFY): ${lockedIds.length > 0 ? lockedIds.join(', ') : 'None'}
SPEAKING_RATE: ${(context?.syllablesPerSecond || 3.0).toFixed(1)} syllables per second
STORY_NOTES: ${context?.storyNotes?.trim() || 'None'}
CHARACTER_GLOSSARY: ${context?.characterGlossary?.trim() || 'None'}

SOURCE TIMELINE:
${sourceFormatted}

CURRENT SCRIPT JSON:
${payload}

RETURN:
{"translations":[{"id":0,"text":"..."}]}`;
}
