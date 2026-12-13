export const supportedFrameCounts = Object.freeze([2, 3, 4, 5, 6]);

export function normalizeFrameCount(value) {
  const frameCount = Number(value);
  if (!Number.isInteger(frameCount) || !supportedFrameCounts.includes(frameCount)) {
    throw new RangeError("Choose between 2 and 6 frames.");
  }
  return frameCount;
}

export function formatSessionTimestamp(timestamp, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) throw new Error("The session timestamp is invalid.");
  const localDate = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(date).toUpperCase();
  const timeParts = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h12",
    timeZone,
  }).formatToParts(date);
  const localTime = timeParts.map(part => part.value).join("").replace(/\u202f/g, " ");
  return `${localDate} · ${localTime}`;
}

export function createFrameModels(frameCount) {
  return Array.from({ length: normalizeFrameCount(frameCount) }, (_, index) => ({
    index,
    state: "empty",
    dataUrl: null,
    reviewDataUrl: null,
    dataA: null,
    dataB: null,
    participantAPhoto: null,
    participantBPhoto: null,
    participantASourcePhoto: null,
    participantBSourcePhoto: null,
    participantAPhotoProcessed: false,
    participantBPhotoProcessed: false,
    filter: "natural",
    filterA: "natural",
    filterB: "natural",
    uploadFilterA: "natural",
    uploadFilterB: "natural",
    sourceIsUnfilteredA: false,
    sourceIsUnfilteredB: false,
    pendingFilter: null,
    pendingProcessedA: null,
    pendingProcessedB: null,
    pendingOperationId: null,
    operationStorageUnavailable: false,
    uploadAttempted: false,
    uploading: false,
    error: null,
  }));
}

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

      const events = ["loadedmetadata", "loadeddata", "canplay", "playing", "timeupdate", "resize"];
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
  drawCoverVideo
) {
  const sourceSide = Math.min(video.videoWidth, video.videoHeight);
  if (!sourceSide) throw new Error("The camera has not produced a usable frame.");
  const outputSide = Math.min(sourceSide, 1600);
  canvas.width = outputSide;
  canvas.height = outputSide;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The photograph canvas is unavailable.");
  drawCoverVideo(context, video, 0, 0, outputSide, outputSide);
  return encodeJpegCanvas(canvas);
}

export function getCoverCrop(sourceWidth, sourceHeight, targetAspect = 1) {
  if (![sourceWidth, sourceHeight, targetAspect].every(Number.isFinite) ||
      sourceWidth <= 0 || sourceHeight <= 0 || targetAspect <= 0) {
    throw new RangeError("Video dimensions and target aspect ratio must be positive.");
  }
  const sourceAspect = sourceWidth / sourceHeight;
  if (sourceAspect > targetAspect) {
    const width = sourceHeight * targetAspect;
    return {
      sx: (sourceWidth - width) / 2,
      sy: 0,
      sw: width,
      sh: sourceHeight,
    };
  }
  const height = sourceWidth / targetAspect;
  return {
    sx: 0,
    sy: (sourceHeight - height) / 2,
    sw: sourceWidth,
    sh: height,
  };
}

export function getParticipantPhotoFilter(frame, participant) {
  if (participant === "A") return frame.filterA || "natural";
  if (participant === "B") return frame.filterB || "natural";
  throw new Error("Unknown participant.");
}

export function getImageFilterForSource(filter, sourceIsUnfiltered) {
  if (!sourceIsUnfiltered) return "natural";
  return filter;
}

export function getParticipantImageFilter(frame, side) {
  if (side !== "A" && side !== "B") throw new Error("Unknown participant.");
  if (frame[`participant${side}PhotoProcessed`] === true) return "natural";
  return getImageFilterForSource(
    frame[`filter${side}`] || "natural",
    frame[`sourceIsUnfiltered${side}`] === true,
  );
}

const filterRecipes = {
  natural: { css: "none", operations: [] },
  warm: {
    css: "sepia(0.18) saturate(1.12) brightness(1.03)",
    operations: [["sepia", 0.18], ["saturate", 1.12], ["brightness", 1.03]],
  },
  faded: {
    css: "sepia(0.12) saturate(0.72) contrast(0.88) brightness(1.08)",
    operations: [["sepia", 0.12], ["saturate", 0.72], ["contrast", 0.88], ["brightness", 1.08]],
  },
  mono: {
    css: "grayscale(1) contrast(1.08)",
    operations: [["grayscale", 1], ["contrast", 1.08]],
  },
};

export function getCanvasFilter(filter) {
  if (!Object.hasOwn(filterRecipes, filter)) throw new Error("Unknown photograph filter.");
  const recipe = filterRecipes[filter];
  return recipe.css;
}

export function applyFilterToRgba(data, filter) {
  if (!Object.hasOwn(filterRecipes, filter)) throw new Error("Unknown photograph filter.");
  const recipe = filterRecipes[filter];
  if (data.length % 4 !== 0) throw new RangeError("RGBA pixel data must contain complete pixels.");

  for (let index = 0; index < data.length; index += 4) {
    let red = data[index];
    let green = data[index + 1];
    let blue = data[index + 2];

    for (const [operation, amount] of recipe.operations) {
      if (operation === "brightness") {
        red *= amount;
        green *= amount;
        blue *= amount;
      } else if (operation === "contrast") {
        red = (red - 127.5) * amount + 127.5;
        green = (green - 127.5) * amount + 127.5;
        blue = (blue - 127.5) * amount + 127.5;
      } else if (operation === "saturate" || operation === "grayscale") {
        const redWeight = operation === "grayscale" ? 0.2126 : 0.213;
        const greenWeight = operation === "grayscale" ? 0.7152 : 0.715;
        const blueWeight = operation === "grayscale" ? 0.0722 : 0.072;
        const luminance = redWeight * red + greenWeight * green + blueWeight * blue;
        const saturation = operation === "grayscale" ? 1 - amount : amount;
        red = luminance + (red - luminance) * saturation;
        green = luminance + (green - luminance) * saturation;
        blue = luminance + (blue - luminance) * saturation;
      } else if (operation === "sepia") {
        const sepiaRed = 0.393 * red + 0.769 * green + 0.189 * blue;
        const sepiaGreen = 0.349 * red + 0.686 * green + 0.168 * blue;
        const sepiaBlue = 0.272 * red + 0.534 * green + 0.131 * blue;
        red += (sepiaRed - red) * amount;
        green += (sepiaGreen - green) * amount;
        blue += (sepiaBlue - blue) * amount;
      }
    }

    data[index] = red;
    data[index + 1] = green;
    data[index + 2] = blue;
  }
  return data;
}

export function drawImageWithFilter(context, image, x, y, width, height, filter) {
  const canvasFilter = getCanvasFilter(filter);
  context.save();
  try {
    if ("filter" in context) {
      context.filter = canvasFilter;
      context.drawImage(image, x, y, width, height);
      return;
    }
    context.drawImage(image, x, y, width, height);
    if (filter === "natural") return;
    if (typeof context.getImageData !== "function" || typeof context.putImageData !== "function") {
      throw new Error("This browser cannot apply photograph filters to the exported image.");
    }
    const pixels = context.getImageData(x, y, width, height);
    applyFilterToRgba(pixels.data, filter);
    context.putImageData(pixels, x, y);
  } finally {
    context.restore();
  }
}

export function getStableOperationId(frame, storageKey, storage, createId) {
  let storedOperationId = null;
  try {
    storedOperationId = storage.getItem(storageKey);
  } catch {
    frame.operationStorageUnavailable = true;
  }
  const operationId = frame.pendingOperationId || storedOperationId || createId();
  frame.pendingOperationId = operationId;
  try {
    storage.setItem(storageKey, operationId);
  } catch {
    frame.operationStorageUnavailable = true;
  }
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
  nextFilter,
  sourceImageData = imageData
) {
  if (participant !== "A" && participant !== "B") {
    throw new Error("The participant is invalid.");
  }
  const frame = frames[frameIndex];
  if (!frame) throw new Error("The confirmed frame is no longer available.");
  const photoProperty = participant === "A" ? "participantAPhoto" : "participantBPhoto";
  const sourceProperty = participant === "A" ? "participantASourcePhoto" : "participantBSourcePhoto";
  const processedProperty = participant === "A" ? "participantAPhotoProcessed" : "participantBPhotoProcessed";
  const dataProperty = participant === "A" ? "dataA" : "dataB";
  if (frame[photoProperty] && frame[photoProperty] !== imageData) {
    throw new Error("A different photograph is already confirmed in this frame.");
  }

  frame[photoProperty] = imageData;
  frame[dataProperty] = imageData;
  frame[sourceProperty] = sourceImageData;
  frame[processedProperty] = true;
  frame[participant === "A" ? "filterA" : "filterB"] = filter;
  frame[participant === "A" ? "uploadFilterA" : "uploadFilterB"] = filter;
  frame[participant === "A" ? "sourceIsUnfilteredA" : "sourceIsUnfilteredB"] = true;
  frame.state = "empty";
  frame.reviewDataUrl = null;
  frame.pendingA = null;
  frame.pendingB = null;
  frame.pendingProcessedA = null;
  frame.pendingProcessedB = null;
  frame.pendingFilter = null;
  frame.pendingOperationId = null;
  frame.operationStorageUnavailable = false;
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
