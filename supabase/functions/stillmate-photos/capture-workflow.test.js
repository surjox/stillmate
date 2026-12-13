import assert from "node:assert/strict";
import test from "node:test";
import {
  captureParticipantSquare,
  applyLocalPhotoConfirmation,
  applyFilterToRgba,
  canStartCountdown,
  calculateExportLayout,
  createFrameModels,
  createUploadCoordinator,
  drawImageWithFilter,
  encodeJpegCanvas,
  formatSessionTimestamp,
  getCanvasFilter,
  getCoverCrop,
  getImageFilterForSource,
  getParticipantImageFilter,
  getParticipantPhotoFilter,
  getStableOperationId,
  isUploadContextCurrent,
  isSessionSnapshotCurrent,
  isUsableVideoFrame,
  normalizeFrameCount,
  supportedFrameCounts,
  waitForUsableVideoFrame,
} from "../../../capture-workflow.js";
import {
  createFilteredPhotoReceipt,
  filteredPhotoContract,
  isFilteredPhotoReceipt,
} from "./photo-processing-contract.js";

function makeStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

function makeVideo() {
  const listeners = new Map();
  return {
    readyState: 0,
    videoWidth: 0,
    videoHeight: 0,
    addEventListener(name, callback) {
      const callbacks = listeners.get(name) || new Set();
      callbacks.add(callback);
      listeners.set(name, callbacks);
    },
    removeEventListener(name, callback) {
      listeners.get(name)?.delete(callback);
    },
    dispatch(name) {
      for (const callback of listeners.get(name) || []) callback();
    },
  };
}

function makeJpegCanvas() {
  return {
    width: 300,
    height: 300,
    toDataURL: () => "data:image/jpeg;base64,/9j/2Q==",
  };
}

test("filtered-photo receipt requires the exact contract, filter, and uploaded image hashes", () => {
  const sourceImageSha256 = "a".repeat(64);
  const processedImageSha256 = "b".repeat(64);
  for (const filter of ["natural", "warm", "faded", "mono"]) {
    const receipt = createFilteredPhotoReceipt(
      filter,
      sourceImageSha256,
      processedImageSha256,
    );
    assert.equal(receipt.processing_contract, filteredPhotoContract);
    assert.equal(isFilteredPhotoReceipt(receipt, {
      filter,
      sourceImageSha256,
      processedImageSha256,
    }), true);
  }
  const receipt = createFilteredPhotoReceipt("warm", sourceImageSha256, processedImageSha256);

  assert.equal(receipt.processing_contract, filteredPhotoContract);
  assert.equal(isFilteredPhotoReceipt(receipt, {
    filter: "warm",
    sourceImageSha256,
    processedImageSha256,
  }), true);
  assert.equal(isFilteredPhotoReceipt({ submitted: true }, {
    filter: "warm",
    sourceImageSha256,
    processedImageSha256,
  }), false);
  assert.equal(isFilteredPhotoReceipt({ ...receipt, processed_filter: "mono" }, {
    filter: "warm",
    sourceImageSha256,
    processedImageSha256,
  }), false);
  assert.equal(isFilteredPhotoReceipt({ ...receipt, processed_image_sha256: "c".repeat(64) }, {
    filter: "warm",
    sourceImageSha256,
    processedImageSha256,
  }), false);
  assert.throws(() => createFilteredPhotoReceipt("sepia", sourceImageSha256, processedImageSha256));
});

test("frame selection supports every configured session size", () => {
  for (const frameCount of supportedFrameCounts) {
    assert.equal(normalizeFrameCount(String(frameCount)), frameCount);
    assert.equal(createFrameModels(frameCount).length, frameCount);
  }
  for (const invalid of [0, 1, 7, 2.5, "invalid"]) {
    assert.throws(() => normalizeFrameCount(invalid), /2 and 6/);
  }
});

test("session timestamps display the same instant in the user's timezone", () => {
  const timestamp = "2026-12-13T00:00:00.000Z";
  assert.equal(formatSessionTimestamp(timestamp, "Asia/Dhaka"), "13 DEC 2026 · 06:00 AM");
  assert.equal(formatSessionTimestamp(timestamp, "Asia/Kolkata"), "13 DEC 2026 · 05:30 AM");
  assert.equal(formatSessionTimestamp(timestamp, "Europe/London"), "13 DEC 2026 · 12:00 AM");
  assert.equal(formatSessionTimestamp(timestamp, "America/New_York"), "12 DEC 2026 · 07:00 PM");
  assert.equal(
    formatSessionTimestamp("2026-07-01T00:00:00.000Z", "Europe/London"),
    "01 JUL 2026 · 01:00 AM",
  );
  assert.equal(
    formatSessionTimestamp("2026-07-01T00:00:00.000Z", "America/New_York"),
    "30 JUN 2026 · 08:00 PM",
  );
  assert.throws(() => formatSessionTimestamp("not-a-date", "Asia/Dhaka"), /timestamp is invalid/);
});

test("A and B can submit consecutive frames with distinct operation IDs", async () => {
  const storage = makeStorage();
  let id = 0;
  const coordinator = createUploadCoordinator();
  for (const participant of ["A", "B"]) {
    for (const frameNumber of [1, 2, 3]) {
      const frame = {};
      const key = `stillmate-upload:s:${participant}:${frameNumber}`;
      const operationId = getStableOperationId(frame, key, storage, () => `op-${++id}`);
      let uploads = 0;
      await coordinator.run(key, async () => { uploads += 1; });
      assert.equal(uploads, 1);
      assert.equal(frame.pendingOperationId, operationId);
    }
  }
  assert.equal(id, 6);
});

test("A and B advance to the next frame after every confirmed upload", () => {
  const frames = Array.from({ length: 3 }, (_, index) => ({
    index,
    state: "active",
    participantAPhoto: null,
    participantBPhoto: null,
  }));
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const progress = applyLocalPhotoConfirmation(
      frames,
      "A",
      frameIndex,
      `a-photo-${frameIndex + 1}`,
      "natural",
      "warm"
    );
    assert.equal(progress.nextIndex, frameIndex < 2 ? frameIndex + 1 : -1);
    assert.equal(progress.status, frameIndex < 2 ? "participant_a_capturing" : "waiting_for_participant_b");
  }
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
    const progress = applyLocalPhotoConfirmation(
      frames,
      "B",
      frameIndex,
      `b-photo-${frameIndex + 1}`,
      "faded",
      "mono"
    );
    assert.equal(progress.nextIndex, frameIndex < 2 ? frameIndex + 1 : -1);
    assert.equal(progress.status, frameIndex < 2 ? "participant_b_capturing" : "completed");
  }
});

test("new participant captures retain the unfiltered source and selected filter metadata", () => {
  const rawPhoto = "data:image/jpeg;base64,unfiltered";
  const processedPhoto = "data:image/jpeg;base64,processed";
  const frame = {
    state: "review",
    participantAPhoto: null,
    participantBPhoto: null,
  };

  applyLocalPhotoConfirmation(
    [frame],
    "A",
    0,
    processedPhoto,
    "warm",
    "natural",
    rawPhoto,
  );

  assert.equal(frame.participantAPhoto, processedPhoto);
  assert.equal(frame.dataA, processedPhoto);
  assert.equal(frame.participantASourcePhoto, rawPhoto);
  assert.equal(frame.participantAPhotoProcessed, true);
  assert.equal(frame.filterA, "warm");
  assert.equal(frame.uploadFilterA, "warm");
  assert.equal(frame.sourceIsUnfilteredA, true);
});

test("failed upload retries retain the original operation, image, and filter", async () => {
  const storage = makeStorage();
  const frame = {};
  const key = "stillmate-upload:s:A:2";
  const operationId = getStableOperationId(frame, key, storage, () => "same-operation");
  const request = {
    operationId,
    image: "same-image",
    filter: "warm",
  };
  const coordinator = createUploadCoordinator();
  let attempts = 0;
  await assert.rejects(coordinator.run(key, async () => {
    attempts += 1;
    throw new Error("offline");
  }), /offline/);
  assert.equal(
    getStableOperationId(frame, key, storage, () => "different-operation"),
    operationId
  );
  await coordinator.run(key, async () => {
    attempts += 1;
    return request;
  });
  assert.equal(attempts, 2);
  assert.deepEqual(request, { operationId, image: "same-image", filter: "warm" });
});

test("operation IDs remain stable for an in-tab retry when session storage is unavailable", () => {
  const frame = {};
  const unavailableStorage = {
    getItem() { throw new Error("storage blocked"); },
    setItem() { throw new Error("storage blocked"); },
  };
  let created = 0;
  const first = getStableOperationId(
    frame,
    "stillmate-upload:s:A:1",
    unavailableStorage,
    () => `op-${++created}`,
  );
  const retry = getStableOperationId(
    frame,
    "stillmate-upload:s:A:1",
    unavailableStorage,
    () => `op-${++created}`,
  );
  assert.equal(first, retry);
  assert.equal(created, 1);
  assert.equal(frame.operationStorageUnavailable, true);
});

test("duplicate confirmation shares one in-flight upload", async () => {
  const coordinator = createUploadCoordinator();
  let uploads = 0;
  let release;
  const upload = () => coordinator.run("session:A:1", async () => {
    uploads += 1;
    await new Promise(resolve => { release = resolve; });
  });
  const first = upload();
  const second = upload();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads, 1);
  release();
  await Promise.all([first, second]);
});

test("late upload results do not match a newer frame context", () => {
  const original = {
    sessionId: "session",
    participant: "B",
    frameNumber: 1,
    operationId: "old",
  };
  assert.equal(isUploadContextCurrent(original, { ...original }), true);
  assert.equal(isUploadContextCurrent(original, { ...original, frameNumber: 2 }), false);
  assert.equal(isUploadContextCurrent(original, { ...original, operationId: "new" }), false);
});

test("a session poll started before a local transition is discarded", () => {
  assert.equal(isSessionSnapshotCurrent(4, 4), true);
  assert.equal(isSessionSnapshotCurrent(4, 5), false);
});

test("countdown readiness rejects an uninitialized camera and accepts a ready frame", async () => {
  const video = makeVideo();
  assert.equal(isUsableVideoFrame(video), false);
  assert.equal(canStartCountdown(false, video, "active"), false);
  assert.equal(canStartCountdown(true, video, "active"), false);
  const waiting = waitForUsableVideoFrame(video, { timeoutMs: 100 });
  video.readyState = 2;
  video.videoWidth = 640;
  video.videoHeight = 480;
  video.dispatch("loadeddata");
  await waiting;
  assert.equal(isUsableVideoFrame(video), true);
  assert.equal(canStartCountdown(true, video, "active"), true);
});

test("camera readiness times out instead of capturing an empty frame", async () => {
  await assert.rejects(
    waitForUsableVideoFrame(makeVideo(), { timeoutMs: 5 }),
    /still connecting/
  );
});

test("capture can wait for a fresh camera frame", async () => {
  let callback;
  const video = {
    readyState: 2,
    videoWidth: 640,
    videoHeight: 480,
    requestVideoFrameCallback: handler => {
      callback = handler;
      return 1;
    },
  };
  const waiting = waitForUsableVideoFrame(video, {
    timeoutMs: 100,
    requireFreshFrame: true,
  });
  callback();
  await waiting;
});

test("empty or invalid canvas output is rejected", () => {
  assert.throws(() => encodeJpegCanvas({ width: 0, height: 300, toDataURL: () => "data:," }), /empty/);
  assert.throws(() => encodeJpegCanvas({ ...makeJpegCanvas(), toDataURL: () => "data:," }), /JPEG/);
  assert.equal(encodeJpegCanvas(makeJpegCanvas()), "data:image/jpeg;base64,/9j/2Q==");
});

test("portrait and landscape cameras use the same centered square crop", () => {
  assert.deepEqual(getCoverCrop(720, 1280), {
    sx: 0,
    sy: 280,
    sw: 720,
    sh: 720,
  });
  assert.deepEqual(getCoverCrop(1920, 1080), {
    sx: 420,
    sy: 0,
    sw: 1080,
    sh: 1080,
  });
  assert.throws(() => getCoverCrop(0, 1080), /positive/);
});

test("participant filter state and export filters stay independent", () => {
  const frame = {
    filterA: "warm",
    filterB: "mono",
    uploadFilterA: "warm",
    uploadFilterB: "mono",
    sourceIsUnfilteredA: true,
    sourceIsUnfilteredB: true,
    participantAPhotoProcessed: true,
    participantBPhotoProcessed: false,
  };
  assert.equal(getParticipantPhotoFilter(frame, "A"), "warm");
  assert.equal(getParticipantPhotoFilter(frame, "B"), "mono");
  assert.equal(getParticipantImageFilter(frame, "A"), "natural");
  assert.equal(getParticipantImageFilter(frame, "B"), "mono");
  assert.equal(getImageFilterForSource("warm", true), "warm");
  assert.equal(getImageFilterForSource("warm", false), "natural");
  assert.equal(getImageFilterForSource("mono", false), "natural");
  assert.throws(() => getParticipantImageFilter(frame, "C"), /participant/i);
});

test("all four selected filters are applied by the shared canvas export path", () => {
  const filters = {
    natural: "none",
    warm: "sepia(0.18) saturate(1.12) brightness(1.03)",
    faded: "sepia(0.12) saturate(0.72) contrast(0.88) brightness(1.08)",
    mono: "grayscale(1) contrast(1.08)",
  };
  for (const [filter, expectedCanvasFilter] of Object.entries(filters)) {
    let activeFilter = null;
    let appliedFilter = null;
    const context = {
      save() {},
      restore() {},
      set filter(value) { activeFilter = value; },
      drawImage() { appliedFilter = activeFilter; },
    };
    drawImageWithFilter(context, {}, 0, 0, 10, 10, filter);
    assert.equal(appliedFilter, expectedCanvasFilter);
  }
  assert.equal(getCanvasFilter("mono"), "grayscale(1) contrast(1.08)");
});

test("filter recipes change actual pixel data without mutating the source", () => {
  const original = new Uint8ClampedArray([80, 130, 200, 255]);
  const outputs = ["natural", "warm", "faded", "mono"].map(filter => {
    const pixels = new Uint8ClampedArray(original);
    applyFilterToRgba(pixels, filter);
    assert.equal(pixels[3], 255);
    return [...pixels];
  });

  assert.deepEqual([...original], [80, 130, 200, 255]);
  assert.notDeepEqual(outputs[0], outputs[1]);
  assert.notDeepEqual(outputs[0], outputs[2]);
  assert.notDeepEqual(outputs[0], outputs[3]);
  assert.equal(outputs[3][0], outputs[3][1]);
  assert.equal(outputs[3][1], outputs[3][2]);
});

test("canvas export applies pixel filters when CanvasRenderingContext2D.filter is unavailable", () => {
  const sourcePixels = new Uint8ClampedArray([80, 130, 200, 255]);
  let exportedPixels;
  const context = {
    save() {},
    restore() {},
    drawImage() {},
    getImageData() {
      return { data: new Uint8ClampedArray(sourcePixels) };
    },
    putImageData(imageData) {
      exportedPixels = [...imageData.data];
    },
  };

  drawImageWithFilter(context, {}, 0, 0, 1, 1, "mono");

  assert.notDeepEqual(exportedPixels, [...sourcePixels]);
  assert.equal(exportedPixels[0], exportedPixels[1]);
  assert.equal(exportedPixels[1], exportedPixels[2]);
  assert.equal(exportedPixels[3], 255);
});

test("editing a captured participant filter preserves the original and updates its export recipe", () => {
  const originalPhoto = "data:image/jpeg;base64,original";
  const frame = {
    participantAPhoto: originalPhoto,
    filterA: "warm",
    uploadFilterA: "warm",
    sourceIsUnfilteredA: true,
    participantBPhoto: "data:image/jpeg;base64,other",
    filterB: "mono",
    uploadFilterB: "mono",
    sourceIsUnfilteredB: true,
  };
  frame.filterA = "faded";
  assert.equal(frame.participantAPhoto, originalPhoto);
  assert.equal(getParticipantPhotoFilter(frame, "A"), "faded");
  assert.equal(getImageFilterForSource(
    getParticipantPhotoFilter(frame, "A"),
    frame.sourceIsUnfilteredA,
  ), "faded");
  assert.equal(getParticipantPhotoFilter(frame, "B"), "mono");
});

test("export canvas stays high resolution within the pixel budget", () => {
  const fourFrameLayout = calculateExportLayout(4, "classic", 14_000_000);
  const sixFrameLayout = calculateExportLayout(6, "classic", 14_000_000);
  assert.ok(fourFrameLayout.width >= 1600);
  assert.ok(sixFrameLayout.width >= 1400);
  assert.ok(sixFrameLayout.width * sixFrameLayout.height <= 14_000_000);
  assert.equal(calculateExportLayout(4, "collab").frameHeight, 838);
  const noMetadata = calculateExportLayout(4, "classic", 14_000_000, false, false);
  assert.equal(noMetadata.headerHeight, 0);
  assert.equal(noMetadata.footerHeight, 62);
});

test("participant square capture uses the local camera without remote-photo retrieval", () => {
  const calls = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({}),
    toDataURL: () => "data:image/jpeg;base64,/9j/2Q==",
  };
  const video = { readyState: 2, videoWidth: 640, videoHeight: 480 };
  const dataUrl = captureParticipantSquare(
    canvas,
    video,
    (...args) => calls.push(["draw", ...args.slice(1)])
  );
  assert.equal(dataUrl, "data:image/jpeg;base64,/9j/2Q==");
  assert.equal(canvas.width, 480);
  assert.equal(canvas.height, 480);
  assert.deepEqual(calls, [
    ["draw", video, 0, 0, 480, 480],
  ]);
});
