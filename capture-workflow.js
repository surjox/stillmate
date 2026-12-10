export function isUsableVideoFrame(video) {
  return Boolean(
    video &&
    video.readyState >= 2 &&
    video.videoWidth > 0 &&
    video.videoHeight > 0
  );
}

export function canStartCountdown(cameraReady, video, frameState) {
  return Boolean(cameraReady && frameState === "active" && isUsableVideoFrame(video));
}

export async function waitForUsableVideoFrame(
  video,
  { timeoutMs = 10000, requireFreshFrame = false } = {}
) {
  if (!isUsableVideoFrame(video)) {
    await new Promise((resolve, reject) => {
      if (!video?.addEventListener) {
        reject(new Error("The camera has not produced a usable frame."));
        return;
      }

      const events = ["loadeddata", "canplay", "playing", "timeupdate"];
      const cleanup = () => {
        clearTimeout(timeout);
        events.forEach(event => video.removeEventListener(event, check));
        video.removeEventListener("error", fail);
      };
      const check = () => {
        if (!isUsableVideoFrame(video)) return;
        cleanup();
        resolve();
      };
      const fail = () => {
        cleanup();
        reject(new Error("The camera could not provide a usable frame."));
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("The camera is still connecting. Wait for the preview and retry."));
      }, timeoutMs);

      events.forEach(event => video.addEventListener(event, check));
      video.addEventListener("error", fail);
      check();
    });
  }

  if (requireFreshFrame && typeof video.requestVideoFrameCallback === "function") {
    await new Promise((resolve, reject) => {
      let callbackId;
      const timeout = setTimeout(() => {
        if (typeof video.cancelVideoFrameCallback === "function") {
          video.cancelVideoFrameCallback(callbackId);
        }
        reject(new Error("The camera did not produce a new frame in time."));
      }, timeoutMs);
      callbackId = video.requestVideoFrameCallback(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }

  if (!isUsableVideoFrame(video)) {
    throw new Error("The camera has not produced a usable frame.");
  }
}

export function encodeJpegCanvas(canvas, quality = 0.96) {
  if (!canvas?.width || !canvas?.height) {
    throw new Error("The photograph canvas is empty.");
  }

  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error("The photograph canvas did not produce a JPEG image.");

  const bytes = atob(match[1]);
  if (bytes.length < 4 ||
      bytes.charCodeAt(0) !== 0xff ||
      bytes.charCodeAt(1) !== 0xd8 ||
      bytes.charCodeAt(2) !== 0xff) {
    throw new Error("The photograph canvas produced an invalid JPEG image.");
  }
  return dataUrl;
}

export function captureParticipantSquare(
  canvas,
  video,
  filter,
  drawCoverVideo,
  applyFilter
) {
  const sourceSide = Math.min(video.videoWidth, video.videoHeight);
  if (!sourceSide) throw new Error("The camera has not produced a usable frame.");
  const outputSide = Math.min(sourceSide, 1600);
  canvas.width = outputSide;
  canvas.height = outputSide;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The photograph canvas is unavailable.");
  drawCoverVideo(context, video, 0, 0, outputSide, outputSide);
  applyFilter(context, filter, 0, 0, outputSide, outputSide);
  return encodeJpegCanvas(canvas);
}

export function getStableOperationId(frame, storageKey, storage, createId) {
  const operationId = frame.pendingOperationId || storage.getItem(storageKey) || createId();
  frame.pendingOperationId = operationId;
  storage.setItem(storageKey, operationId);
  return operationId;
}

export function createUploadCoordinator() {
  const inFlight = new Map();
  return {
    run(key, operation) {
      const existing = inFlight.get(key);
      if (existing) return existing;

      const pending = Promise.resolve().then(operation);
      inFlight.set(key, pending);
      pending.then(
        () => { if (inFlight.get(key) === pending) inFlight.delete(key); },
        () => { if (inFlight.get(key) === pending) inFlight.delete(key); }
      );
      return pending;
    }
  };
}

export function isUploadContextCurrent(context, current) {
  return Boolean(
    context &&
    current &&
    context.sessionId === current.sessionId &&
    context.participant === current.participant &&
    context.frameNumber === current.frameNumber &&
    context.operationId === current.operationId
  );
}

export function isSessionSnapshotCurrent(revisionAtStart, currentRevision) {
  return revisionAtStart === currentRevision;
}

export function applyLocalPhotoConfirmation(
  frames,
  participant,
  frameIndex,
  imageData,
  filter,
  nextFilter
) {
  if (participant !== "A" && participant !== "B") {
    throw new Error("The participant is invalid.");
  }
  const frame = frames[frameIndex];
  if (!frame) throw new Error("The confirmed frame is no longer available.");
  const photoProperty = participant === "A" ? "participantAPhoto" : "participantBPhoto";
  const dataProperty = participant === "A" ? "dataA" : "dataB";
  if (frame[photoProperty] && frame[photoProperty] !== imageData) {
    throw new Error("A different photograph is already confirmed in this frame.");
  }

  frame[photoProperty] = imageData;
  frame[dataProperty] = imageData;
  frame.filter = filter;
  frame.state = "empty";
  frame.reviewDataUrl = null;
  frame.pendingA = null;
  frame.pendingB = null;
  frame.pendingFilter = null;
  frame.pendingOperationId = null;
  frame.uploadAttempted = false;
  frame.uploading = false;

  const ownPhotoProperty = participant === "A" ? "participantAPhoto" : "participantBPhoto";
  const nextIndex = frames.findIndex(item => !item[ownPhotoProperty]);
  if (nextIndex >= 0) {
    frames[nextIndex].state = "active";
    frames[nextIndex].filter = nextFilter;
    frames[nextIndex].pendingFilter = null;
  }

  return {
    nextIndex,
    status: participant === "A"
      ? nextIndex >= 0 ? "participant_a_capturing" : "waiting_for_participant_b"
      : nextIndex >= 0 ? "participant_b_capturing" : "completed",
  };
}

export function calculateExportLayout(
  frameCount,
  mode,
  maxPixels = 16_000_000,
  includeTimestamp = true,
  hasCaption = true
) {
  const outerWidth = 1800;
  const padding = 62;
  const contentWidth = outerWidth - padding * 2;
  const headerHeight = includeTimestamp ? 145 : 0;
  const headerGap = 0;
  const frameGap = 34;
  const footerGap = 0;
  const footerHeight = hasCaption ? 180 : 62;
  const frameHeight = mode === "classic" ? contentWidth : contentWidth / 2;
  const outerHeight = padding * 2 + headerHeight + headerGap +
    frameHeight * frameCount + frameGap * (frameCount - 1) +
    footerGap + footerHeight;
  const scale = Math.min(1, Math.sqrt(maxPixels / (outerWidth * outerHeight)));
  return {
    scale,
    width: Math.floor(outerWidth * scale),
    height: Math.floor(outerHeight * scale),
    padding,
    contentWidth,
    headerHeight,
    headerGap,
    frameGap,
    footerGap,
    footerHeight,
    frameHeight,
  };
}
