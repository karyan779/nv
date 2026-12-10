import type {
  DubLongVideoPartCheckpoint,
  DubScriptSegment,
  DubScriptValidationResult,
  DubTranscriptSegment,
  DubValidationIssue
} from './types';

// Disallowed non-Myanmar letters: Latin, Han/CJK, Hangul, Thai, Devanagari, Cyrillic, Arabic, etc.
const FOREIGN_LETTER_REGEX =
  /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/;

// ASCII digits 0-9 are forbidden in narration (Burmese digits ၀-၉ or Burmese words must be used)
const ASCII_DIGIT_REGEX = /[0-9]/;

// Markdown / code fence artifacts inside narration text
const MARKDOWN_ARTIFACT_REGEX = /```|^\s*#{1,6}\s|\*\*|__\S|^\s*[-*]\s+/m;

// Myanmar consonant/independent vowel range for approximate spoken syllable estimation
const MYANMAR_SYLLABLE_NUCLEUS_REGEX = /[\u1000-\u102A\u103F\u104E](?!\u103A)/g;

export function estimateBurmeseSyllables(text: string): number {
  const cleaned = String(text || '').trim();
  if (!cleaned) return 0;
  const matches = cleaned.match(MYANMAR_SYLLABLE_NUCLEUS_REGEX);
  if (matches && matches.length > 0) {
    return matches.length;
  }
  // Fallback for Burmese digits / short exclamations
  const compact = cleaned.replace(/[\s၊။?!.,'"“”‘’()—–-]+/g, '');
  return Math.max(1, Math.ceil(compact.length / 2));
}

export function checkDurationFit(
  text: string,
  durationMs: number,
  syllablesPerSecond = 3.0
): { fits: boolean; syllables: number; maxSyllables: number } {
  const durationSec = Math.max(0.25, durationMs / 1000);
  const syllables = estimateBurmeseSyllables(text);
  // Allow modest spoken tolerance (+45% or +3 syllables) so natural narration isn't falsely flagged,
  // while catching genuinely crammed lines for repair/shortening.
  const baseMax = durationSec * syllablesPerSecond;
  const maxSyllables =
    durationSec <= 0.55
      ? 4
      : Math.max(4, Math.ceil(baseMax * 1.45 + 2));
  return {
    fits: syllables <= maxSyllables,
    syllables,
    maxSyllables
  };
}

export function extractJsonCandidateFromRaw(raw: string): {
  cleaned: string;
  hadMarkdownFence: boolean;
} {
  const trimmed = String(raw || '').trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    return { cleaned: fenceMatch[1].trim(), hadMarkdownFence: true };
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace > 0 || (lastBrace >= 0 && lastBrace < trimmed.length - 1)) {
    return {
      cleaned: trimmed.slice(Math.max(0, firstBrace), lastBrace + 1).trim(),
      hadMarkdownFence: true
    };
  }
  return { cleaned: trimmed, hadMarkdownFence: false };
}

/**
 * Validates Gemini or Manual pasted JSON against all 14 contract rules:
 * 1. Parse JSON
 * 2. Confirm translations exists
 * 3. Confirm every returned ID is numeric
 * 4. Confirm every expected ID appears exactly once
 * 5. Confirm order matches expected IDs
 * 6. Confirm no text is empty
 * 7. Confirm no markdown/commentary remains
 * 8. Confirm Myanmar script only (no foreign letters, no ASCII digits)
 * 9. Confirm duration fit (approx syllables/sec)
 * 10. Split valid vs invalid/missing lines so valid lines can be saved immediately
 *     and only invalid/missing lines go to repair, never overwriting locked/user-edited lines.
 */
export function validateDubScriptJsonResponse(
  rawText: string,
  expectedSegments: Array<{ id: number; startMs: number; endMs: number; durationMs: number }>,
  options?: {
    syllablesPerSecond?: number;
    existingScript?: DubScriptSegment[];
  }
): DubScriptValidationResult {
  const issues: DubValidationIssue[] = [];
  const sps = options?.syllablesPerSecond ?? 3.0;
  const expectedIds = expectedSegments.map((s) => s.id);
  const expectedMap = new Map(expectedSegments.map((s) => [s.id, s]));
  const existingMap = new Map((options?.existingScript || []).map((s) => [s.id, s]));

  const { cleaned, hadMarkdownFence } = extractJsonCandidateFromRaw(rawText);
  if (hadMarkdownFence) {
    issues.push({
      id: null,
      code: 'MARKDOWN_OR_COMMENTARY',
      message: 'Response contained markdown code fences or extra commentary around JSON.'
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    issues.push({
      id: null,
      code: 'JSON_PARSE',
      message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`
    });
    return {
      ok: false,
      validItems: [],
      invalidIds: [],
      missingIds: [...expectedIds],
      issues
    };
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { translations?: unknown }).translations)
  ) {
    issues.push({
      id: null,
      code: 'MISSING_TRANSLATIONS',
      message: 'JSON object must contain a "translations" array.'
    });
    return {
      ok: false,
      validItems: [],
      invalidIds: [],
      missingIds: [...expectedIds],
      issues
    };
  }

  const rawList = (parsed as { translations: unknown[]; storyNotes?: unknown }).translations;
  const storyNotes =
    typeof (parsed as { storyNotes?: unknown }).storyNotes === 'string'
      ? String((parsed as { storyNotes?: string }).storyNotes).trim()
      : undefined;

  const seenIds = new Set<number>();
  const returnedOrder: number[] = [];
  const validItems: DubScriptSegment[] = [];
  const invalidIdSet = new Set<number>();

  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object') {
      issues.push({
        id: null,
        code: 'NON_NUMERIC_ID',
        message: `Entry at index ${i} is not an object.`
      });
      continue;
    }

    const rawId = entry.id;
    const numericId = typeof rawId === 'number' ? rawId : Number.NaN;
    if (!Number.isInteger(numericId) || numericId < 0) {
      issues.push({
        id: null,
        code: 'NON_NUMERIC_ID',
        message: `Entry at index ${i} has non-numeric ID (${String(rawId)}).`
      });
      continue;
    }

    if (seenIds.has(numericId)) {
      issues.push({
        id: numericId,
        code: 'DUPLICATE_ID',
        message: `Duplicate ID ${numericId} returned.`
      });
      invalidIdSet.add(numericId);
      continue;
    }
    seenIds.add(numericId);
    returnedOrder.push(numericId);

    const expected = expectedMap.get(numericId);
    if (!expected) {
      issues.push({
        id: numericId,
        code: 'UNEXPECTED_ID',
        message: `Unexpected ID ${numericId} not present in input timeline.`
      });
      continue;
    }

    // Never overwrite locked or user-edited lines
    const existing = existingMap.get(numericId);
    if (existing && (existing.locked || existing.userEdited)) {
      validItems.push(existing);
      continue;
    }

    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    const lineIssues: string[] = [];

    if (!text) {
      issues.push({
        id: numericId,
        code: 'EMPTY_TEXT',
        message: `ID ${numericId}: empty narration text.`
      });
      lineIssues.push('Empty text');
    } else {
      if (MARKDOWN_ARTIFACT_REGEX.test(text)) {
        issues.push({
          id: numericId,
          code: 'MARKDOWN_OR_COMMENTARY',
          message: `ID ${numericId}: contains markdown formatting.`
        });
        lineIssues.push('Markdown formatting detected');
      }
      if (FOREIGN_LETTER_REGEX.test(text)) {
        issues.push({
          id: numericId,
          code: 'NON_BURMESE_SCRIPT',
          message: `ID ${numericId}: contains non-Myanmar letters (Latin/CJK/Thai/etc.).`
        });
        lineIssues.push('Non-Myanmar letters detected');
      }
      if (ASCII_DIGIT_REGEX.test(text)) {
        issues.push({
          id: numericId,
          code: 'ASCII_DIGITS',
          message: `ID ${numericId}: contains ASCII digits 0-9 instead of Burmese digits ၀-၉.`
        });
        lineIssues.push('ASCII digits detected');
      }
      const fit = checkDurationFit(text, expected.durationMs, sps);
      if (!fit.fits) {
        issues.push({
          id: numericId,
          code: 'DURATION_OVERFLOW',
          message: `ID ${numericId}: ~${fit.syllables} syllables exceeds safe limit (${fit.maxSyllables}) for ${(expected.durationMs / 1000).toFixed(1)}s.`
        });
        lineIssues.push(`Too long for ${(expected.durationMs / 1000).toFixed(1)}s`);
      }
    }

    if (lineIssues.length > 0) {
      invalidIdSet.add(numericId);
    } else {
      validItems.push({
        id: numericId,
        startMs: expected.startMs,
        endMs: expected.endMs,
        durationMs: expected.durationMs,
        text,
        visualEvidence:
          typeof entry.visualEvidence === 'string' ? entry.visualEvidence.trim() : undefined,
        confidence:
          typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
            ? entry.confidence
            : undefined,
        reviewed: false,
        locked: false,
        userEdited: false,
        validationIssues: []
      });
    }
  }

  const missingIds: number[] = [];
  for (const expId of expectedIds) {
    if (!seenIds.has(expId)) {
      const existing = existingMap.get(expId);
      if (existing && (existing.locked || existing.userEdited)) {
        validItems.push(existing);
      } else {
        missingIds.push(expId);
        issues.push({
          id: expId,
          code: 'MISSING_ID',
          message: `Expected ID ${expId} is missing from response.`
        });
      }
    }
  }

  // Verify order of expected IDs
  const filteredExpectedOrder = expectedIds.filter((id) => seenIds.has(id));
  const filteredReturnedOrder = returnedOrder.filter((id) => expectedMap.has(id));
  for (let i = 0; i < filteredExpectedOrder.length; i++) {
    if (filteredExpectedOrder[i] !== filteredReturnedOrder[i]) {
      issues.push({
        id: filteredReturnedOrder[i] ?? null,
        code: 'WRONG_ORDER',
        message: `Output IDs are out of order at position ${i} (expected ${filteredExpectedOrder[i]}, got ${filteredReturnedOrder[i]}).`
      });
      break;
    }
  }

  // Sort validItems by expected timeline order
  const orderIdx = new Map(expectedIds.map((id, idx) => [id, idx]));
  validItems.sort((a, b) => (orderIdx.get(a.id) ?? 0) - (orderIdx.get(b.id) ?? 0));

  const invalidIds = Array.from(invalidIdSet).sort(
    (a, b) => (orderIdx.get(a) ?? 0) - (orderIdx.get(b) ?? 0)
  );

  // Strict pass: zero blocking issues (markdown fence alone is allowed only if JSON parsed cleanly and all IDs valid)
  const blockingIssues = issues.filter((iss) => iss.code !== 'MARKDOWN_OR_COMMENTARY');
  const ok =
    blockingIssues.length === 0 &&
    missingIds.length === 0 &&
    invalidIds.length === 0 &&
    validItems.length === expectedIds.length;

  return {
    ok,
    validItems,
    invalidIds,
    missingIds,
    issues,
    storyNotes
  };
}

/**
 * Merges newly validated script items into existing script while strictly preserving
 * any locked or user-edited lines and maintaining input timeline ID order.
 */
export function mergeScriptPreservingLocked(
  expectedTimeline: Array<{ id: number; startMs: number; endMs: number; durationMs: number }>,
  existingScript: DubScriptSegment[],
  incomingValid: DubScriptSegment[]
): DubScriptSegment[] {
  const existingMap = new Map(existingScript.map((s) => [s.id, s]));
  const incomingMap = new Map(incomingValid.map((s) => [s.id, s]));

  return expectedTimeline.map((slot) => {
    const prev = existingMap.get(slot.id);
    if (prev && (prev.locked || prev.userEdited)) {
      return {
        ...prev,
        startMs: slot.startMs,
        endMs: slot.endMs,
        durationMs: slot.durationMs
      };
    }
    const next = incomingMap.get(slot.id);
    if (next) {
      return {
        ...next,
        startMs: slot.startMs,
        endMs: slot.endMs,
        durationMs: slot.durationMs
      };
    }
    if (prev) {
      return {
        ...prev,
        startMs: slot.startMs,
        endMs: slot.endMs,
        durationMs: slot.durationMs
      };
    }
    return {
      id: slot.id,
      startMs: slot.startMs,
      endMs: slot.endMs,
      durationMs: slot.durationMs,
      text: '',
      validationIssues: ['Pending generation or repair']
    };
  });
}

/**
 * Splits a long transcript into ordered batches for Gemini while preserving IDs and continuity.
 */
export function buildTranscriptBatches(
  segments: DubTranscriptSegment[],
  maxLinesPerBatch = 90
): DubTranscriptSegment[][] {
  if (segments.length <= maxLinesPerBatch) return [segments];
  const batches: DubTranscriptSegment[][] = [];
  for (let i = 0; i < segments.length; i += maxLinesPerBatch) {
    batches.push(segments.slice(i, i + maxLinesPerBatch));
  }
  return batches;
}

const BURMESE_DIGIT_MAP = ['၀', '၁', '၂', '၃', '၄', '၅', '၆', '၇', '၈', '၉'];

export function normalizeBurmeseDigits(text: string): string {
  return String(text || '').replace(/[0-9]/g, (d) => BURMESE_DIGIT_MAP[Number(d)] ?? d);
}

/**
 * Fills silent/non-dialogue gaps (>= minGapMs) across the full video timeline for RETELL
 * movie recap mode so intro, action, silent tension, and outro scenes receive Burmese narration
 * instead of being silent while spoken-only segments play.
 */
export function fillRetellVisualGapSegments(
  segments: DubTranscriptSegment[],
  totalDurationMs: number,
  options?: {
    minGapMs?: number;
    chunkMs?: number;
    marginMs?: number;
  }
): DubTranscriptSegment[] {
  const minGapMs = Math.max(1500, options?.minGapMs ?? 3500);
  const chunkMs = Math.max(3000, options?.chunkMs ?? 6500);
  const marginMs = Math.max(0, options?.marginMs ?? 150);

  const sorted = [...(segments || [])]
    .map((s) => ({
      ...s,
      startMs: Math.max(0, Math.round(s.startMs)),
      endMs: Math.max(Math.round(s.startMs) + 250, Math.round(s.endMs))
    }))
    .sort((a, b) => a.startMs - b.startMs || a.id - b.id);

  const maxSegEnd = sorted.reduce((m, s) => Math.max(m, s.endMs), 0);
  const safeTotalMs = Math.max(1000, Math.round(totalDurationMs || 0), maxSegEnd);

  const combined: DubTranscriptSegment[] = [];

  const pushGapChunks = (gapStartMs: number, gapEndMs: number) => {
    const gapLen = gapEndMs - gapStartMs;
    if (gapLen < minGapMs) return;

    let pos = gapStartMs;
    while (pos < gapEndMs) {
      const remaining = gapEndMs - pos;
      let nextEnd = Math.min(gapEndMs, pos + chunkMs);
      const afterEnd = gapEndMs - nextEnd;
      if (afterEnd > 0 && afterEnd < 2800) {
        nextEnd = gapEndMs;
      }
      if (remaining < 2000 && combined.length > 0 && combined[combined.length - 1].speaker === 'SCENE') {
        const prev = combined[combined.length - 1];
        prev.endMs = gapEndMs;
        prev.durationMs = Math.max(250, prev.endMs - prev.startMs);
        break;
      }
      combined.push({
        id: 0,
        startMs: pos,
        endMs: nextEnd,
        durationMs: Math.max(250, nextEnd - pos),
        speaker: 'SCENE',
        text: '[SILENT_SCENE — No spoken dialogue here. Watch this video interval and narrate what is visibly happening on screen in natural spoken Burmese (Myanmar script only, no silence tags).]',
        confidence: 1.0,
        words: []
      });
      pos = nextEnd;
    }
  };

  let cursorMs = 0;
  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i];
    const gapStart = cursorMs === 0 ? 0 : cursorMs + marginMs;
    const gapEnd = seg.startMs - marginMs;
    if (gapEnd > gapStart) {
      pushGapChunks(gapStart, gapEnd);
    }
    combined.push({
      ...seg,
      durationMs: Math.max(250, seg.endMs - seg.startMs)
    });
    cursorMs = Math.max(cursorMs, seg.endMs);
  }

  const tailStart = sorted.length === 0 ? 0 : cursorMs + marginMs;
  if (safeTotalMs > tailStart) {
    pushGapChunks(tailStart, safeTotalMs);
  }

  return combined.map((seg, idx) => ({
    ...seg,
    id: idx
  }));
}

/**
 * Post-repair salvage: rescues remaining blank/unrepaired lines from raw Gemini responses
 * (converting ASCII digits -> Burmese digits, stripping markdown/stray Latin artifacts, and
 * keeping duration-overflow Burmese lines so ttsAndAligner can speed-fit/shorten them instead of
 * dropping an entire scene to silence).
 */
export function salvageUnrepairedScriptLines(
  rawTexts: string[],
  expectedSegments: Array<{ id: number; startMs: number; endMs: number; durationMs: number }>,
  existingScript: DubScriptSegment[]
): DubScriptSegment[] {
  const existingMap = new Map(existingScript.map((s) => [s.id, s]));
  const expectedMap = new Map(expectedSegments.map((s) => [s.id, s]));
  const salvagedMap = new Map<number, DubScriptSegment>();

  for (const raw of rawTexts) {
    if (!raw || !raw.trim()) continue;
    const { cleaned } = extractJsonCandidateFromRaw(raw);
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { translations?: unknown }).translations)) {
      continue;
    }
    for (const entry of (parsed as { translations: unknown[] }).translations) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const id = typeof obj.id === 'number' ? obj.id : Number.NaN;
      if (!Number.isInteger(id)) continue;
      const expected = expectedMap.get(id);
      if (!expected) continue;

      const prev = existingMap.get(id);
      if (prev && (prev.locked || prev.userEdited || prev.text.trim().length > 0)) continue;
      if (salvagedMap.has(id)) continue;

      let text = typeof obj.text === 'string' ? obj.text.trim() : '';
      if (!text) continue;

      // Normalize digits and strip markdown / stray non-Myanmar tokens
      text = normalizeBurmeseDigits(text)
        .replace(/```+/g, '')
        .replace(/\*\*|__/g, '')
        .replace(
          /[A-Za-z\u00C0-\u024F\u0400-\u04FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]+/g,
          ' '
        )
        .replace(/\(\s*\)|\[\s*\]/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();

      const myanmarChars = text.match(/[\u1000-\u109F]/g);
      if (!myanmarChars || myanmarChars.length < 2) continue;

      salvagedMap.set(id, {
        id,
        startMs: expected.startMs,
        endMs: expected.endMs,
        durationMs: expected.durationMs,
        text,
        visualEvidence:
          typeof obj.visualEvidence === 'string' ? obj.visualEvidence.trim() : undefined,
        confidence:
          typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)
            ? obj.confidence
            : undefined,
        reviewed: false,
        locked: false,
        userEdited: false,
        validationIssues: []
      });
    }
  }

  if (salvagedMap.size === 0) return existingScript;

  const updated = existingScript.map((item) => salvagedMap.get(item.id) || item);
  const inExisting = new Set(updated.map((s) => s.id));
  for (const [id, item] of salvagedMap.entries()) {
    if (!inExisting.has(id)) updated.push(item);
  }
  return updated.sort((a, b) => a.startMs - b.startMs || a.id - b.id);
}

function formatSrtTimestamp(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const hours = Math.floor(safeMs / 3_600_000);
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000);
  const seconds = Math.floor((safeMs % 60_000) / 1000);
  const millis = safeMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function formatVttTimestamp(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const hours = Math.floor(safeMs / 3_600_000);
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000);
  const seconds = Math.floor((safeMs % 60_000) / 1000);
  const millis = safeMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function generateSrtFromScript(segments: DubScriptSegment[]): string {
  const nonEmpty = segments
    .filter((s) => s.text && s.text.trim().length > 0 && s.endMs > s.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.id - b.id);

  return nonEmpty
    .map(
      (seg, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(seg.startMs)} --> ${formatSrtTimestamp(seg.endMs)}\n${seg.text.trim()}`
    )
    .join('\n\n')
    .concat(nonEmpty.length > 0 ? '\n' : '');
}

export function generateVttFromScript(segments: DubScriptSegment[]): string {
  const nonEmpty = segments
    .filter((s) => s.text && s.text.trim().length > 0 && s.endMs > s.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.id - b.id);

  const body = nonEmpty
    .map(
      (seg) =>
        `${formatVttTimestamp(seg.startMs)} --> ${formatVttTimestamp(seg.endMs)}\n${seg.text.trim()}`
    )
    .join('\n\n');

  return `WEBVTT\n\n${body}${body ? '\n' : ''}`;
}

/**
 * Long-video part planner:
 * - Threshold: 20 minutes (1,200,000 ms)
 * - Part length: ~25 minutes (1,500,000 ms)
 * - Continuity overlap: ~3 seconds (3,000 ms)
 * - Trims duplicate overlap on concatenation via `trimOverlapStartMs`.
 */
export const LONG_VIDEO_THRESHOLD_MS = 20 * 60 * 1000;
export const LONG_VIDEO_PART_DURATION_MS = 25 * 60 * 1000;
export const LONG_VIDEO_OVERLAP_MS = 3 * 1000;

export function planLongVideoParts(
  totalDurationMs: number,
  options?: {
    thresholdMs?: number;
    partDurationMs?: number;
    overlapMs?: number;
  }
): DubLongVideoPartCheckpoint[] {
  const safeTotal = Math.max(1000, Math.round(totalDurationMs));
  const thresholdMs = options?.thresholdMs ?? LONG_VIDEO_THRESHOLD_MS;
  const partDurationMs = options?.partDurationMs ?? LONG_VIDEO_PART_DURATION_MS;
  const overlapMs = options?.overlapMs ?? LONG_VIDEO_OVERLAP_MS;
  const now = Date.now();

  if (safeTotal < thresholdMs) {
    return [
      {
        partIndex: 0,
        startMs: 0,
        endMs: safeTotal,
        durationMs: safeTotal,
        trimOverlapStartMs: 0,
        status: 'IDLE',
        verified: false,
        attempts: 0,
        updatedAt: now
      }
    ];
  }

  const parts: DubLongVideoPartCheckpoint[] = [];
  let cursorMs = 0;
  let partIndex = 0;

  while (cursorMs < safeTotal) {
    const startMs = partIndex === 0 ? 0 : Math.max(0, cursorMs - overlapMs);
    const nominalEndMs = Math.min(safeTotal, cursorMs + partDurationMs);
    // Avoid creating a tiny trailing part (< 2 minutes); absorb into current part
    const remainingAfter = safeTotal - nominalEndMs;
    const endMs = remainingAfter > 0 && remainingAfter < 120_000 ? safeTotal : nominalEndMs;
    const trimOverlapStartMs = partIndex === 0 ? 0 : cursorMs - startMs;

    parts.push({
      partIndex,
      startMs,
      endMs,
      durationMs: Math.max(1000, endMs - startMs),
      trimOverlapStartMs,
      status: 'IDLE',
      verified: false,
      attempts: 0,
      updatedAt: now
    });

    if (endMs >= safeTotal) break;
    cursorMs = endMs;
    partIndex++;
  }

  return parts;
}
