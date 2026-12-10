import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PERSISTED_DIRECTOR_JOB_KEY,
  PERSISTED_JOB_TTL_MS,
  buildRecapStudioJobKey,
  savePersistedDirectorJob,
  loadPersistedDirectorJob,
  clearPersistedDirectorJob,
  savePersistedRecapStudioJob,
  loadPersistedRecapStudioJob,
  clearPersistedRecapStudioJob,
  type StorageLike
} from './recapJobPersistence';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    }
  };
}

test('Pro Director Flow job persistence saves, loads across reload, expires after TTL, and clears cleanly', () => {
  const store = createMemoryStorage();
  const now = 1_700_000_000_000;

  savePersistedDirectorJob(
    {
      jobId: 'orig_12345_abc',
      startedAt: now,
      status: 'running',
      fileName: 'ghost_house.mp4',
      category: 'Mystery / Thriller / True Crime',
      targetLanguage: 'Burmese',
      subtitleLanguage: 'English',
      aspectRatio: '9:16'
    },
    store
  );

  const loaded = loadPersistedDirectorJob(store, now + 45_000);
  assert.ok(loaded);
  assert.equal(loaded.jobId, 'orig_12345_abc');
  assert.equal(loaded.status, 'running');
  assert.equal(loaded.fileName, 'ghost_house.mp4');

  // Expired after TTL -> cleared automatically
  const expired = loadPersistedDirectorJob(store, now + PERSISTED_JOB_TTL_MS + 1000);
  assert.equal(expired, null);
  assert.equal(store.getItem(PERSISTED_DIRECTOR_JOB_KEY), null);

  // Explicit clear works
  savePersistedDirectorJob({ jobId: 'orig_999', startedAt: now, status: 'completed' }, store);
  assert.ok(loadPersistedDirectorJob(store, now + 100));
  clearPersistedDirectorJob(store);
  assert.equal(loadPersistedDirectorJob(store, now + 100), null);
});

test('Recap Studio job persistence isolates Free Mode vs Credit Mode keys and survives reload', () => {
  const store = createMemoryStorage();
  const now = 1_700_000_000_000;

  assert.notEqual(buildRecapStudioJobKey(true), buildRecapStudioJobKey(false));

  savePersistedRecapStudioJob(
    true,
    {
      jobId: 'recap_free_888',
      startedAt: now,
      isFreeTier: true,
      originalFilename: 'movie.mp4',
      videoTitle: 'Movie Recap',
      durationSec: 120,
      mode: 'recap',
      scriptStyle: 'narrator',
      narrationTone: 'Dramatic',
      targetLanguage: 'my',
      voiceGender: 'male',
      aspectRatio: '9:16'
    },
    store
  );

  assert.equal(loadPersistedRecapStudioJob(false, store, now + 5000), null);
  const freeLoaded = loadPersistedRecapStudioJob(true, store, now + 5000);
  assert.ok(freeLoaded);
  assert.equal(freeLoaded.jobId, 'recap_free_888');
  assert.equal(freeLoaded.aspectRatio, '9:16');

  clearPersistedRecapStudioJob(true, store);
  assert.equal(loadPersistedRecapStudioJob(true, store, now + 5000), null);
});

test('Pro Director completedSnapshot preserves resized video, Thumbnail state, script, and activeResizeJob across reloads', () => {
  const store = createMemoryStorage();
  const now = 1_700_000_000_000;

  savePersistedDirectorJob(
    {
      jobId: 'orig_done_777',
      startedAt: now,
      status: 'completed',
      aspectRatio: '9:16',
      completedSnapshot: {
        outputVideoUrl: '/api/original-recap/video/orig_done_777_size_16x9_pad_720p.mp4',
        baseOutputVideoUrl: '/api/original-recap/video/orig_done_777.mp4',
        preThumbOutputVideoUrl: '',
        exportAspectRatio: '16:9',
        exportFitMode: 'pad',
        exportOutputHD: false,
        appliedExportKey: '16:9|pad|false',
        appliedExportDims: { outW: 1280, outH: 720 },
        title: 'ညသန်းခေါင်အိမ်ကြီး',
        masterSummary: 'အိမ်ကြီးထဲက လျှို့ဝှက်ချက်အကြောင်း',
        sentences: [{ index: 1, text: 'ပထမအခန်းမှာ မင်းသားက အိမ်ကြီးထဲ ဝင်သွားပါတယ်။' }],
        subtitleTimeline: [
          { index: 1, startSec: 0, endSec: 4.5, text: 'ပထမအခန်းမှာ မင်းသားက အိမ်ကြီးထဲ ဝင်သွားပါတယ်။' }
        ],
        activeResizeJob: {
          resizeJobId: 'resize_12345_abcd',
          aspectRatio: '1:1',
          fitMode: 'crop',
          outputHD: true,
          startedAt: now + 10_000
        }
      }
    },
    store
  );

  const loaded = loadPersistedDirectorJob(store, now + 20_000);
  assert.ok(loaded);
  assert.equal(loaded.status, 'completed');
  assert.ok(loaded.completedSnapshot);
  assert.equal(
    loaded.completedSnapshot.outputVideoUrl,
    '/api/original-recap/video/orig_done_777_size_16x9_pad_720p.mp4'
  );
  assert.equal(loaded.completedSnapshot.baseOutputVideoUrl, '/api/original-recap/video/orig_done_777.mp4');
  assert.equal(loaded.completedSnapshot.appliedExportDims?.outW, 1280);
  assert.equal(loaded.completedSnapshot.appliedExportDims?.outH, 720);
  assert.equal(loaded.completedSnapshot.sentences?.length, 1);
  assert.equal(loaded.completedSnapshot.activeResizeJob?.resizeJobId, 'resize_12345_abcd');

  // After 16 minutes, stale activeResizeJob is automatically dropped while completedSnapshot stays intact!
  const laterLoaded = loadPersistedDirectorJob(store, now + 17 * 60 * 1000);
  assert.ok(laterLoaded?.completedSnapshot);
  assert.equal(laterLoaded.completedSnapshot.activeResizeJob, null);
  assert.equal(
    laterLoaded.completedSnapshot.outputVideoUrl,
    '/api/original-recap/video/orig_done_777_size_16x9_pad_720p.mp4'
  );
});

