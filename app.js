import { createClient } from "@supabase/supabase-js";
import {
  captureParticipantSquare,
  createUploadCoordinator,
  encodeJpegCanvas,
  getStableOperationId,
  isSessionSnapshotCurrent,
  isUploadContextCurrent,
  applyLocalPhotoConfirmation,
  canStartCountdown,
  isUsableVideoFrame,
  waitForUsableVideoFrame,
} from "./capture-workflow.js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabasePublicKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabasePublicKey
  ? createClient(supabaseUrl, supabasePublicKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  })
  : null;

const framesEl = document.getElementById("frames");
const photoStripEl = document.getElementById("photoStrip");
const stripColumnEl = document.querySelector(".strip-column");
const videoEl = document.getElementById("cameraVideo");
const canvasEl = document.getElementById("captureCanvas");
const captureButton = document.getElementById("captureButton");
const confirmButton = document.getElementById("confirmButton");
const retakeButton = document.getElementById("retakeButton");
const retryButton = document.getElementById("retryButton");
const retrySessionButton = document.getElementById("retrySessionButton");
const reviewActions = document.getElementById("reviewActions");
const exportButton = document.getElementById("exportButton");
const cameraStatusText = document.getElementById("cameraStatusText");
const cameraStatusDot = document.getElementById("cameraStatusDot");
const captureHint = document.getElementById("captureHint");
const frameStatus = document.getElementById("frameStatus");
const stepCount = document.getElementById("stepCount");
const sessionTime = document.getElementById("sessionTime");
const sessionLabel = document.getElementById("sessionLabel");
const frameCountSelect = document.getElementById("frameCountSelect");
const invitePanel = document.getElementById("invitePanel");
const inviteLink = document.getElementById("inviteLink");
const copyInviteButton = document.getElementById("copyInviteButton");

let frameCount = 4;
let mode = "classic";
let participant = "A";
let selectedFilter = "natural";
let activeIndex = 0;
let countdownTimer = null;
let sessionTimer = null;
let sessionSeconds = 0;
let stream = null;
let frames = [];
let collabSessionStatus = "participant_a_capturing";
let participantAFrameIndex = 0;
let participantBFrameIndex = 0;
let sessionId = null;
let participantToken = null;
let invitationToken = null;
let sessionPollingTimer = null;
let lastPhotoUrlRefreshAt = 0;
let loadingSession = false;
let queuedSessionReload = false;
let queuedReloadStartsCamera = false;
let localStateRevision = 0;
let cameraGeneration = 0;
let cameraReady = false;
const uploadCoordinator = createUploadCoordinator();

const urlParams = new URLSearchParams(window.location.search);
const fragmentParams = new URLSearchParams(window.location.hash.slice(1));
sessionId = fragmentParams.get("session") || urlParams.get("session");
participantToken = fragmentParams.get("token") || urlParams.get("token");
mode = sessionId && participantToken ? "collab" : mode;
frameCountSelect.disabled = mode === "collab";

document.getElementById("stripDate").textContent =
  new Intl.DateTimeFormat("en", { month: "short", day: "2-digit", year: "numeric" }).format(new Date()).toUpperCase();

function makeFrames() {
  frames = Array.from({ length: frameCount }, (_, index) => ({
    index,
    state: "empty",
    dataUrl: null,
    reviewDataUrl: null,
    dataA: null,
    dataB: null,
    participantAPhoto: null,
    participantBPhoto: null,
    filter: "natural",
    pendingFilter: null,
    pendingOperationId: null,
    uploadAttempted: false,
    uploading: false,
    error: null
  }));
  participantAFrameIndex = 0;
  participantBFrameIndex = 0;
  collabSessionStatus = "participant_a_capturing";
  activeIndex = mode === "collab" ? -1 : 0;
  if (activeIndex >= 0) {
    frames[activeIndex].state = "active";
    frames[activeIndex].filter = selectedFilter;
  }
}

function markLocalStateChange() {
  localStateRevision += 1;
}

function startSessionTimer() {
  clearInterval(sessionTimer);
  sessionTimer = setInterval(() => {
    sessionSeconds += 1;
    sessionTime.textContent =
      `${String(Math.floor(sessionSeconds / 60)).padStart(2, "0")}:${String(sessionSeconds % 60).padStart(2, "0")}`;
  }, 1000);
}

function setCameraStatus(status) {
  cameraStatusDot.className = "status-dot";
  if (status === "live") {
    cameraStatusDot.classList.add("live");
    cameraStatusText.textContent = "Camera live";
  } else if (status === "error") {
    cameraStatusDot.classList.add("error");
    cameraStatusText.textContent = "Camera unavailable";
  } else {
    cameraStatusText.textContent = "Connecting camera";
  }
}

function stopCamera() {
  cameraGeneration += 1;
  cameraReady = false;
  if (stream) {
    stream.getTracks().forEach(track => track.stop());
    stream = null;
  }
  videoEl.srcObject = null;
  captureButton.disabled = true;
  cameraStatusDot.className = "status-dot";
  cameraStatusText.textContent = "Camera stopped";
}

function stopSessionPolling() {
  clearInterval(sessionPollingTimer);
  sessionPollingTimer = null;
}

function showInvitePanel() {
  if (!sessionId || !invitationToken) return;
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = new URLSearchParams({
    session: sessionId,
    token: invitationToken
  }).toString();
  inviteLink.value = url.toString();
  invitePanel.hidden = false;
  captureHint.textContent = "Waiting for Participant B";
}

async function invokePhotoApi(body) {
  if (!supabase) {
    throw new Error("Together, Apart needs VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY configured.");
  }
  const { data, error } = await supabase.functions.invoke("stillmate-photos", { body });
  if (error) {
    let responseBody = null;
    if (error.context?.json) {
      try {
        responseBody = await error.context.json();
      } catch {
        responseBody = null;
      }
    }
    throw new Error(responseBody?.error || error.message || "Supabase request failed.");
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

function setSessionLink(session, token) {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = new URLSearchParams({ session, token }).toString();
  history.replaceState(null, "", url);
}

async function createCollaborativeSession() {
  const created = await invokePhotoApi({
    action: "create-session",
    frameCount
  });
  sessionId = created.sessionId;
  participantToken = created.token;
  invitationToken = created.invitationToken;
  participant = "A";
  sessionStorage.setItem(`stillmate-invite:${sessionId}`, invitationToken);
  setSessionLink(sessionId, participantToken);
  await loadCollaborativeSession();
  subscribeToCollaborativeSession();
}

async function loadCollaborativeSession({ startCameraAfter = true } = {}) {
  if (!sessionId || !participantToken) return;
  if (loadingSession) {
    queuedSessionReload = true;
    queuedReloadStartsCamera ||= startCameraAfter;
    return;
  }
  loadingSession = true;
  try {
    const requestSessionId = sessionId;
    const requestToken = participantToken;
    const revisionAtStart = localStateRevision;
    const previousFrames = frames;
    const refreshPhotoUrls = Date.now() - lastPhotoUrlRefreshAt >= 4 * 60 * 1000;
    const localTransient = activeIndex >= 0 &&
      ["review", "countdown", "error"].includes(frames[activeIndex]?.state)
      ? { index: activeIndex, state: frames[activeIndex].state, frame: frames[activeIndex] }
      : null;
    const result = await invokePhotoApi({
      action: "get-session",
      sessionId,
      token: participantToken,
      knownPhotoIds: previousFrames.flatMap(frame =>
        [frame.participantAPhotoId, frame.participantBPhotoId].filter(Boolean)
      ),
      refreshPhotoUrls
    });
    if (mode !== "collab" || sessionId !== requestSessionId || participantToken !== requestToken) return;
    if (!isSessionSnapshotCurrent(revisionAtStart, localStateRevision)) {
      queuedSessionReload = true;
      queuedReloadStartsCamera ||= startCameraAfter;
      return;
    }
    if (refreshPhotoUrls) lastPhotoUrlRefreshAt = Date.now();
    participant = result.participant;
    frameCount = result.frameCount;
    frameCountSelect.value = String(frameCount);
    frameCountSelect.disabled = true;
    collabSessionStatus = result.status;
    participantAFrameIndex = 0;
    participantBFrameIndex = 0;

    const photosByFrame = Array.from({ length: frameCount }, () => ({}));
    for (const photo of result.photos) {
      const frame = photosByFrame[photo.frame_number - 1];
      if (!frame) continue;
      frame.filter = photo.filter;
      const property = photo.participant === "A" ? "participantAPhoto" : "participantBPhoto";
      const idProperty = photo.participant === "A" ? "participantAPhotoId" : "participantBPhotoId";
      const previous = previousFrames[photo.frame_number - 1];
      const cachedUrl = previous?.[idProperty] === photo.id ? previous[property] : null;
      frame[property] = photo.signed_url || cachedUrl;
      frame[idProperty] = photo.id;
      if (!frame[property]) throw new Error("A stored photograph is missing its authorized image URL.");
    }

    frames = photosByFrame.map((photoFrame, index) => {
      const photoA = photoFrame.participantAPhoto || null;
      const photoB = photoFrame.participantBPhoto || null;
      if (photoA) participantAFrameIndex += 1;
      if (photoB) participantBFrameIndex += 1;
      return {
        index,
        state: "empty",
        dataUrl: null,
        reviewDataUrl: null,
        dataA: photoA,
        dataB: photoB,
        participantAPhoto: photoA,
        participantBPhoto: photoB,
        participantAPhotoId: photoFrame.participantAPhotoId || null,
        participantBPhotoId: photoFrame.participantBPhotoId || null,
        filter: photoFrame.filter || "natural",
        error: null
      };
    });
    if (localTransient && localTransient.index < frames.length) {
      const restored = localTransient.frame;
      const currentFrame = frames[localTransient.index];
      const ownPhoto = participant === "A"
        ? currentFrame.participantAPhoto
        : currentFrame.participantBPhoto;
      if (!ownPhoto) {
        frames[localTransient.index] = {
          ...currentFrame,
          state: localTransient.state,
          reviewDataUrl: restored.reviewDataUrl,
          pendingA: restored.pendingA,
          pendingB: restored.pendingB,
          pendingFilter: restored.pendingFilter,
          pendingOperationId: restored.pendingOperationId,
          uploadAttempted: restored.uploadAttempted,
          uploading: restored.uploading,
          error: restored.error
        };
        activeIndex = localTransient.index;
      }
    }

    invitePanel.hidden = true;
    retrySessionButton.hidden = true;
    const restoredTransient = localTransient &&
      frames[localTransient.index]?.state === localTransient.state;
    if (!restoredTransient) activeIndex = -1;

    if (restoredTransient && localTransient.state === "review") {
      captureHint.textContent = "Review your photograph";
    } else if (restoredTransient && localTransient.state === "countdown") {
      captureHint.textContent = "Countdown in progress";
    } else if (restoredTransient && localTransient.state === "error") {
      captureHint.textContent = localTransient.frame.error || "Camera unavailable";
    } else if (participant === "A") {
      if (participantAFrameIndex >= frameCount ||
          collabSessionStatus === "waiting_for_participant_b" ||
          collabSessionStatus === "participant_b_capturing" ||
          collabSessionStatus === "completed") {
        collabSessionStatus = participantBFrameIndex >= frameCount
          ? "completed"
          : "waiting_for_participant_b";
        activeIndex = -1;
        invitationToken = sessionStorage.getItem(`stillmate-invite:${sessionId}`);
        showInvitePanel();
        if (collabSessionStatus === "completed") captureHint.textContent = "Strip complete";
      } else {
        activeIndex = frames.findIndex(frame => !frame.participantAPhoto);
        collabSessionStatus = "participant_a_capturing";
      }
    } else if (collabSessionStatus === "waiting_for_participant_b" ||
        collabSessionStatus === "participant_b_capturing" ||
        collabSessionStatus === "completed") {
      if (participantBFrameIndex >= frameCount) {
        collabSessionStatus = "completed";
        activeIndex = -1;
        captureHint.textContent = "Strip complete";
      } else {
        collabSessionStatus = "participant_b_capturing";
        activeIndex = frames.findIndex(frame => !frame.participantBPhoto);
      }
    } else {
      activeIndex = -1;
      captureHint.textContent = "Waiting for Participant A";
    }

    if (activeIndex >= 0) {
      if (!restoredTransient) {
        frames[activeIndex].state = "active";
        captureHint.textContent = "Camera preview is active";
      }
    }
    sessionLabel.textContent = "TOGETHER, APART";
    render();

    if (startCameraAfter && activeIndex >= 0 && frames[activeIndex].state === "active" && !cameraReady) void startCamera();
    else if (activeIndex < 0 && stream) stopCamera();
  } catch (error) {
    captureHint.textContent = `Session unavailable: ${error.message}`;
    if (error.message.toLowerCase().includes("expired")) stopSessionPolling();
    retrySessionButton.hidden = false;
    render();
  } finally {
    loadingSession = false;
    if (queuedSessionReload) {
      const shouldStartCamera = queuedReloadStartsCamera;
      queuedSessionReload = false;
      queuedReloadStartsCamera = false;
      queueMicrotask(() => void loadCollaborativeSession({ startCameraAfter: shouldStartCamera }));
    }
  }
}

function subscribeToCollaborativeSession() {
  if (!sessionId || !participantToken) return;
  stopSessionPolling();
  sessionPollingTimer = setInterval(() => {
    void loadCollaborativeSession({ startCameraAfter: false });
  }, 15000);
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setFrameError("Camera is not supported in this browser.");
    setCameraStatus("error");
    return;
  }

  if (cameraReady) return;
  const generation = ++cameraGeneration;
  cameraReady = false;
  captureButton.disabled = true;
  try {
    setCameraStatus("connecting");
    retryButton.hidden = true;
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    });
    if (generation !== cameraGeneration || mode !== "classic" && activeIndex < 0) {
      newStream.getTracks().forEach(track => track.stop());
      return;
    }
    stream?.getTracks().forEach(track => track.stop());
    stream = newStream;
    videoEl.hidden = false;
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.srcObject = stream;
    if (activeIndex >= 0 && frames[activeIndex]?.state === "error") {
      frames[activeIndex].state = "active";
    }
    render();
    await videoEl.play();
    await waitForUsableVideoFrame(videoEl, { timeoutMs: 12000 });
    if (generation !== cameraGeneration) return;
    cameraReady = true;
    setCameraStatus("live");
    captureHint.textContent = "Camera preview is active";
    markLocalStateChange();
    render();
  } catch (error) {
    if (generation !== cameraGeneration) return;
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    videoEl.srcObject = null;
    cameraReady = false;
    setCameraStatus("error");
    captureButton.disabled = true;
    setFrameError(error.name === "NotAllowedError"
      ? "Camera access was not allowed."
      : error.message || "A camera could not be started.");
  }
}

function setFrameError(message, index = activeIndex) {
  const frame = frames[index];
  if (!frame) return;
  frame.state = "error";
  frame.error = message;
  frame.uploading = false;
  captureButton.disabled = true;
  reviewActions.hidden = true;
  retryButton.hidden = false;
  retryButton.textContent = cameraReady ? "Retry capture" : "Retry camera";
  captureHint.textContent = message;
  markLocalStateChange();
  render();
}

function getActiveFrame() {
  return frames.find(frame => frame.state === "active" || frame.state === "countdown" || frame.state === "review");
}

function makeCameraPreview(filter) {
  videoEl.hidden = false;
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.className = `camera-preview filter-${filter}`;
  return videoEl;
}

function render() {
  framesEl.innerHTML = "";
  photoStripEl.classList.toggle("collaborative", mode === "collab");
  stripColumnEl.classList.toggle("collaborative", mode === "collab");

  frames.forEach((frame, index) => {
    const frameEl = document.createElement("div");
    frameEl.className = `frame ${frame.state}`;
    frameEl.dataset.index = String(index);

    if (mode === "classic") {
      if (frame.state === "active" || frame.state === "countdown") {
        frameEl.appendChild(makeCameraPreview(frame.filter));
      } else if (frame.state === "review") {
        frameEl.appendChild(makeImage(frame.reviewDataUrl, `Review photograph ${index + 1}`, frame.filter, "review-image"));
      } else if (frame.state === "completed") {
        frameEl.appendChild(makeImage(frame.dataUrl, `Completed photograph ${index + 1}`, frame.filter, "completed-image"));
        frameEl.className += " clickable";
        frameEl.title = "Click to edit this frame's filter";
      } else if (frame.state === "error") {
        frameEl.appendChild(makeError(frame.error));
      }
    } else {
      renderCollaborativeFrame(frameEl, frame);
    }

    const number = document.createElement("span");
    number.className = "frame-number";
    number.textContent = String(index + 1).padStart(2, "0");
    frameEl.appendChild(number);

    if (frame.state === "countdown" && mode === "classic") {
      const countdown = document.createElement("div");
      countdown.className = "countdown-overlay";
      countdown.id = "countdownOverlay";
      frameEl.appendChild(countdown);
    }

    frameEl.addEventListener("click", () => {
      if (frame.state === "completed") editCompletedFrame(index);
    });
    framesEl.appendChild(frameEl);
  });

  updateChrome();
  if (cameraReady && stream && activeIndex >= 0 && frames[activeIndex]?.state === "active") {
    queueMicrotask(() => {
      if (!cameraReady || !stream || activeIndex < 0 ||
          frames[activeIndex]?.state !== "active" || !videoEl.paused) return;
      videoEl.play().catch(error => {
        cameraReady = false;
        setCameraStatus("error");
        setFrameError(error.message || "The camera preview could not resume.");
      });
    });
  }
}

function makeImage(src, alt, filter, className) {
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt;
  img.className = `${className} filter-${filter}`;
  img.addEventListener("error", () => {
    if (mode === "collab" && !img.dataset.refreshAttempted) {
      img.dataset.refreshAttempted = "true";
      void loadCollaborativeSession({ startCameraAfter: false });
    }
  });
  return img;
}

function appendCountdown(container) {
  const countdown = document.createElement("div");
  countdown.className = "countdown-overlay";
  countdown.id = "countdownOverlay";
  container.appendChild(countdown);
}

function makeError(message) {
  const error = document.createElement("div");
  error.className = "camera-error";
  error.innerHTML = `<strong>Camera error</strong><span>${message || "Unable to capture"}</span>`;
  return error;
}

function renderCollaborativeFrame(frameEl, frame) {
  const split = document.createElement("div");
  split.className = "collaborative-frame";

  const left = document.createElement("div");
  const right = document.createElement("div");
  left.className = "collaborative-half";
  right.className = "collaborative-half";

  const photoA = frame.participantAPhoto || frame.dataA;
  const photoB = frame.participantBPhoto || frame.dataB;

  if (frame.state === "completed" || (photoA && photoB)) {
    frame.participantAPhoto = photoA;
    frame.participantBPhoto = photoB;
    left.appendChild(makeImage(photoA, "Participant A photograph", frame.filter, "completed-image"));
    right.appendChild(makeImage(photoB, "Participant B photograph", frame.filter, "completed-image"));
  } else if (frame.state === "review") {
    if (participant === "A") {
      left.appendChild(makeImage(frame.pendingA || frame.reviewDataUrl, "Participant A review", frame.filter, "review-image"));
      right.className += " placeholder-half";
      right.innerHTML = "<span>Participant B<br>waiting</span>";
    } else {
      if (photoA) left.appendChild(makeImage(photoA, "Participant A photograph", frame.filter, "completed-image"));
      else {
        left.className += " placeholder-half";
        left.innerHTML = "<span>Participant A<br>waiting</span>";
      }
      right.appendChild(makeImage(frame.pendingB || frame.reviewDataUrl, "Participant B review", frame.filter, "review-image"));
    }
  } else if (frame.state === "active" || frame.state === "countdown") {
    if (participant === "A") {
      left.className += " video-mirrored";
      left.appendChild(makeCameraPreview(frame.filter));
      right.className += " placeholder-half";
      right.innerHTML = "<span>Participant B<br>waiting</span>";
      if (frame.state === "countdown") appendCountdown(left);
    } else {
      if (photoA) {
        left.appendChild(makeImage(photoA, "Participant A photograph", frame.filter, "completed-image"));
      } else {
        left.className += " placeholder-half";
        left.innerHTML = "<span>Participant A<br>waiting</span>";
      }
      right.className += " video-mirrored";
      right.appendChild(makeCameraPreview(frame.filter));
      if (frame.state === "countdown") appendCountdown(right);
    }
  } else if (frame.state === "empty") {
    if (photoA) {
      left.appendChild(makeImage(photoA, "Participant A photograph", frame.filter, "completed-image"));
    } else {
      left.className += " placeholder-half";
    }
    if (photoB) {
      right.appendChild(makeImage(photoB, "Participant B photograph", frame.filter, "completed-image"));
    } else {
      right.className += " placeholder-half";
    }
  } else if (frame.state === "error") {
    frameEl.appendChild(makeError(frame.error));
  }

  split.append(left, right);
  frameEl.appendChild(split);
}

function updateChrome() {
  const frame = getActiveFrame();
  const completedCount = mode === "collab"
    ? frames.filter(item => item.participantAPhoto && item.participantBPhoto).length
    : frames.filter(item => item.state === "completed").length;
  frameStatus.textContent = activeIndex >= 0 ? `FRAME ${activeIndex + 1} OF ${frameCount}` : "STRIP COMPLETE";
  stepCount.textContent = `${String(activeIndex >= 0 ? activeIndex + 1 : frameCount).padStart(2, "0")} / ${String(frameCount).padStart(2, "0")}`;

  if (frame?.state === "review") {
    captureButton.disabled = true;
    reviewActions.hidden = false;
    confirmButton.disabled = Boolean(frame.uploading);
    confirmButton.textContent = frame.uploading
      ? "Uploading…"
      : frame.uploadAttempted ? "Retry upload" : "Confirm";
    retakeButton.disabled = Boolean(frame.uploadAttempted);
  } else if (frame?.state === "error") {
    captureButton.disabled = true;
    reviewActions.hidden = true;
  } else if (frame?.state === "active") {
    captureButton.disabled = !cameraReady || !isUsableVideoFrame(videoEl);
    reviewActions.hidden = true;
  } else {
    if (activeIndex < 0) captureButton.disabled = true;
    reviewActions.hidden = true;
  }

  exportButton.disabled = completedCount !== frameCount;
  document.querySelectorAll(".filter-button").forEach(button => {
    const isActive = button.dataset.filter === selectedFilter;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-checked", String(isActive));
  });
}

function editCompletedFrame(index) {
  const frame = frames[index];
  activeIndex = index;
  frame.reviewDataUrl = frame.dataUrl;
  frame.state = "review";
  frame.filter = selectedFilter;
  captureHint.textContent = "Editing completed frame";
  render();
}

function beginCountdown() {
  if (!stream || activeIndex < 0 ||
      !canStartCountdown(cameraReady, videoEl, frames[activeIndex]?.state)) {
    captureHint.textContent = "The camera is still connecting. Wait for the live preview and retry.";
    captureButton.disabled = true;
    return;
  }
  const frameIndex = activeIndex;
  const frame = frames[frameIndex];
  frame.filter = selectedFilter;
  frame.pendingFilter = selectedFilter;
  frame.state = "countdown";
  markLocalStateChange();
  captureButton.disabled = true;
  let count = 3;
  clearInterval(countdownTimer);
  render();

  const countdown = () => {
    if (activeIndex !== frameIndex || frames[frameIndex] !== frame || frame.state !== "countdown") {
      clearInterval(countdownTimer);
      return;
    }
    const overlay = document.getElementById("countdownOverlay");
    if (overlay) {
      overlay.textContent = count;
      overlay.style.animation = "none";
      void overlay.offsetWidth;
      overlay.style.animation = "";
    }
    if (count === 0) {
      clearInterval(countdownTimer);
      void capturePhoto(frameIndex, frame);
      return;
    }
    count -= 1;
  };
  countdown();
  countdownTimer = setInterval(countdown, 850);
}

function getVisibleSourceRect(source, destWidth, destHeight) {
  const sourceWidth = source.videoWidth || 1280;
  const sourceHeight = source.videoHeight || 720;
  const scale = Math.max(destWidth / sourceWidth, destHeight / sourceHeight);
  const cropWidth = destWidth / scale;
  const cropHeight = destHeight / scale;
  return {
    sx: (sourceWidth - cropWidth) / 2,
    sy: (sourceHeight - cropHeight) / 2,
    sw: cropWidth,
    sh: cropHeight
  };
}

function drawCoverVideo(ctx, source, x, y, width, height) {
  const crop = getVisibleSourceRect(source, width, height);
  ctx.save();
  ctx.translate(x + width, y);
  ctx.scale(-1, 1);
  ctx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
  ctx.restore();
}

function applyFilterToCanvas(ctx, filter) {
  if (filter === "natural") return;
  const image = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
  const pixels = image.data;
  for (let i = 0; i < pixels.length; i += 4) {
    const red = pixels[i];
    const green = pixels[i + 1];
    const blue = pixels[i + 2];
    if (filter === "mono") {
      const gray = red * 0.299 + green * 0.587 + blue * 0.114;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = gray;
    } else if (filter === "warm") {
      pixels[i] = Math.min(255, red * 1.06 + 8);
      pixels[i + 1] = Math.min(255, green * 1.02 + 3);
      pixels[i + 2] = Math.min(255, blue * 0.88);
    } else if (filter === "faded") {
      pixels[i] = Math.min(255, red * 0.92 + 18);
      pixels[i + 1] = Math.min(255, green * 0.92 + 18);
      pixels[i + 2] = Math.min(255, blue * 0.92 + 16);
    }
  }
  ctx.putImageData(image, 0, 0);
}

function applyFilterToCanvasRegion(ctx, filter, x, y, width, height) {
  if (filter === "natural") return;
  const image = ctx.getImageData(x, y, width, height);
  const pixels = image.data;
  for (let i = 0; i < pixels.length; i += 4) {
    const red = pixels[i];
    const green = pixels[i + 1];
    const blue = pixels[i + 2];
    if (filter === "mono") {
      const gray = red * 0.299 + green * 0.587 + blue * 0.114;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = gray;
    } else if (filter === "warm") {
      pixels[i] = Math.min(255, red * 1.06 + 8);
      pixels[i + 1] = Math.min(255, green * 1.02 + 3);
      pixels[i + 2] = Math.min(255, blue * 0.88);
    } else if (filter === "faded") {
      pixels[i] = Math.min(255, red * 0.92 + 18);
      pixels[i + 1] = Math.min(255, green * 0.92 + 18);
      pixels[i + 2] = Math.min(255, blue * 0.92 + 16);
    }
  }
  ctx.putImageData(image, x, y);
}

async function capturePhoto(frameIndex, frame) {
  if (activeIndex !== frameIndex || frames[frameIndex] !== frame || frame.state !== "countdown") return;
  try {
    await waitForUsableVideoFrame(videoEl, { timeoutMs: 4000, requireFreshFrame: true });
    if (activeIndex !== frameIndex || frames[frameIndex] !== frame || frame.state !== "countdown") return;
    const filter = frame.pendingFilter || frame.filter;
    if (mode === "classic") {
      const ctx = canvasEl.getContext("2d");
      if (!ctx) throw new Error("The photograph canvas is unavailable.");
      canvasEl.width = 600;
      canvasEl.height = 600;
      drawCoverVideo(ctx, videoEl, 0, 0, 600, 600);
      applyFilterToCanvas(ctx, filter);
      frame.reviewDataUrl = encodeJpegCanvas(canvasEl);
      frame.filter = filter;
      frame.state = "review";
      captureHint.textContent = "Review your photograph";
    } else {
      const participantPhoto = captureParticipantSquare(
        canvasEl,
        videoEl,
        filter,
        drawCoverVideo,
        applyFilterToCanvasRegion
      );
      frame.reviewDataUrl = participantPhoto;
      if (participant === "A") {
        frame.pendingA = participantPhoto;
      } else {
        frame.pendingB = participantPhoto;
      }
      frame.filter = filter;
      captureHint.textContent = `Review Participant ${participant}'s photograph`;
      frame.state = "review";
    }
    frame.uploadAttempted = false;
    frame.uploading = false;
    markLocalStateChange();
    render();
  } catch (error) {
    setFrameError(error.message || "The photograph could not be captured.", frameIndex);
  }
}

confirmButton.addEventListener("click", async () => {
  const frameIndex = activeIndex;
  const frame = frames[frameIndex];
  if (!frame || frame.state !== "review") return;

  if (mode === "classic") {
    frame.dataUrl = frame.reviewDataUrl;
    frame.state = "completed";
    frame.filter = selectedFilter;
    advanceToNextFrame();
  } else {
    if (frame.uploading) return;
    frame.uploading = true;
    frame.uploadAttempted = true;
    markLocalStateChange();
    render();
    try {
      await submitCollaborativePhoto(frame);
    } catch (error) {
      const currentFrame = frames[frameIndex];
      if (activeIndex === frameIndex && currentFrame?.state === "review") {
        currentFrame.uploading = false;
        captureHint.textContent = `Upload failed: ${error.message}`;
        render();
      }
    }
    return;
  }
  render();
});

async function submitCollaborativePhoto(frame) {
  const imageData = participant === "A" ? frame.pendingA : frame.pendingB;
  if (!imageData) throw new Error("The captured photograph is missing.");

  const uploadSessionId = sessionId;
  const uploadParticipant = participant;
  const uploadToken = participantToken;
  const frameNumber = frame.index + 1;
  const filter = frame.pendingFilter || frame.filter;
  const operationStorageKey = `stillmate-upload:${uploadSessionId}:${uploadParticipant}:${frameNumber}`;
  const operationId = getStableOperationId(
    frame,
    operationStorageKey,
    sessionStorage,
    () => crypto.randomUUID()
  );
  const uploadContext = {
    sessionId: uploadSessionId,
    participant: uploadParticipant,
    frameNumber,
    operationId,
  };
  const uploadKey = `${uploadSessionId}:${uploadParticipant}:${frameNumber}`;

  await uploadCoordinator.run(uploadKey, () => invokePhotoApi({
    action: "submit-photo",
    sessionId: uploadSessionId,
    token: uploadToken,
    frameNumber,
    operationId,
    filter,
    imageBase64: imageData.slice(imageData.indexOf(",") + 1)
  }));

  sessionStorage.removeItem(operationStorageKey);
  const currentFrame = frames[frameNumber - 1];
  const currentOperationId = currentFrame?.pendingOperationId;
  if (!isUploadContextCurrent(uploadContext, {
    sessionId,
    participant,
    frameNumber: activeIndex + 1,
    operationId: currentOperationId
  })) {
    markLocalStateChange();
    void loadCollaborativeSession({ startCameraAfter: true });
    return;
  }

  markLocalStateChange();
  const progress = applyLocalPhotoConfirmation(
    frames,
    uploadParticipant,
    frameNumber - 1,
    imageData,
    filter,
    selectedFilter
  );

  participantAFrameIndex = frames.filter(item => item.participantAPhoto).length;
  participantBFrameIndex = frames.filter(item => item.participantBPhoto).length;
  activeIndex = progress.nextIndex;
  collabSessionStatus = progress.status;
  if (activeIndex >= 0) {
    captureHint.textContent = "Camera preview is active";
  } else {
    if (uploadParticipant === "A") {
      invitationToken = sessionStorage.getItem(`stillmate-invite:${sessionId}`);
      showInvitePanel();
    } else {
      captureHint.textContent = "Strip complete";
    }
  }
  render();
  if (activeIndex < 0 && stream) stopCamera();
  void loadCollaborativeSession({ startCameraAfter: true });
}

function advanceToNextFrame() {
  const nextEmpty = frames.find(item => item.state === "empty");
  if (!nextEmpty) {
    activeIndex = -1;
    captureButton.disabled = true;
    reviewActions.hidden = true;
    captureHint.textContent = "Strip complete";
  } else {
    activeIndex = nextEmpty.index;
    nextEmpty.state = "active";
    nextEmpty.filter = selectedFilter;
    captureHint.textContent = "Camera preview is active";
  }
  exportButton.disabled = frames.some(item => item.state !== "completed");
}

retakeButton.addEventListener("click", () => {
  const frame = frames[activeIndex];
  if (!frame || frame.uploadAttempted) return;
  frame.reviewDataUrl = null;
  frame.pendingA = null;
  frame.pendingB = null;
  frame.pendingFilter = null;
  frame.state = "active";
  markLocalStateChange();
  captureHint.textContent = "Camera preview is active";
  captureButton.disabled = !cameraReady || !isUsableVideoFrame(videoEl);
  retryButton.hidden = true;
  render();
});

captureButton.addEventListener("click", beginCountdown);
retryButton.addEventListener("click", () => {
  const frame = frames[activeIndex];
  if (cameraReady && stream && frame?.state === "error") {
    frame.state = "active";
    frame.error = null;
    retryButton.hidden = true;
    captureHint.textContent = "Camera preview is active";
    markLocalStateChange();
    render();
  } else {
    void startCamera();
  }
});
retrySessionButton.addEventListener("click", async () => {
  retrySessionButton.disabled = true;
  try {
    if (sessionId && participantToken) {
      await loadCollaborativeSession();
      subscribeToCollaborativeSession();
    } else {
      await createCollaborativeSession();
    }
  } catch (error) {
    captureHint.textContent = `Session retry failed: ${error.message}`;
  } finally {
    retrySessionButton.disabled = false;
  }
});

document.querySelectorAll(".filter-button").forEach(button => {
  button.addEventListener("click", () => {
    selectedFilter = button.dataset.filter;
    const active = getActiveFrame();
    if (active) {
      active.filter = selectedFilter;
      if (active.state === "active") active.pendingFilter = selectedFilter;
    }
    markLocalStateChange();
    render();
  });
});

document.querySelectorAll(".mode-option").forEach(button => {
  button.addEventListener("click", async () => {
    mode = button.dataset.mode;
    document.querySelectorAll(".mode-option").forEach(option => {
      const isActive = option === button;
      option.classList.toggle("active", isActive);
      option.setAttribute("aria-checked", String(isActive));
    });
    sessionLabel.textContent = mode === "classic" ? "CLASSIC BOOTH" : "TOGETHER, APART";
    if (mode === "collab") {
      frameCountSelect.disabled = true;
      invitePanel.hidden = true;
      makeFrames();
      render();
      try {
        if (sessionId && participantToken) {
          await loadCollaborativeSession();
          subscribeToCollaborativeSession();
        } else {
          await createCollaborativeSession();
        }
      } catch (error) {
        captureHint.textContent = `Could not start Together, Apart: ${error.message}`;
        retrySessionButton.hidden = false;
      }
      return;
    }

    stopSessionPolling();
    frameCountSelect.disabled = false;
    invitePanel.hidden = true;
    activeIndex = 0;
    makeFrames();
    render();
    if (!stream) void startCamera();
  });
});

frameCountSelect.addEventListener("change", () => {
  if (mode === "collab") return;
  frameCount = Number(frameCountSelect.value);
  makeFrames();
  render();
});

document.getElementById("fullscreenButton").addEventListener("click", async () => {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    else await document.exitFullscreen();
  } catch (_) {}
});

exportButton.addEventListener("click", async () => {
  const output = document.createElement("canvas");
  const frameWidth = 600;
  const classicFrameHeight = 600;
  const collabFrameHeight = 300;
  const frameHeight = mode === "classic" ? classicFrameHeight : collabFrameHeight;
  output.width = frameWidth;
  output.height = 170 + frameHeight * frameCount + 14 * (frameCount - 1);
  const ctx = output.getContext("2d");
  ctx.fillStyle = "#fbfaf7";
  ctx.fillRect(0, 0, output.width, output.height);
  ctx.fillStyle = "#25241f";
  ctx.textAlign = "left";
  ctx.font = "28px Georgia";
  ctx.fillText("stillmate", 30, 55);
  ctx.font = "14px monospace";
  ctx.textAlign = "right";
  ctx.fillText(document.getElementById("stripDate").textContent, frameWidth - 30, 55);

  try {
    for (let i = 0; i < frameCount; i += 1) {
      const y = 82 + i * (frameHeight + 14);
      if (mode === "classic") {
        const image = await loadExportImage(frames[i].dataUrl);
        ctx.drawImage(image, 0, y, frameWidth, frameHeight);
      } else {
        const imageA = await loadExportImage(frames[i].participantAPhoto);
        const imageB = await loadExportImage(frames[i].participantBPhoto);
        ctx.drawImage(imageA, 0, y, frameWidth / 2, frameHeight);
        ctx.drawImage(imageB, frameWidth / 2, y, frameWidth / 2, frameHeight);
      }
    }
  } catch (error) {
    captureHint.textContent = `Export failed: ${error.message}`;
    return;
  }

  ctx.fillStyle = "#25241f";
  ctx.textAlign = "left";
  ctx.font = "13px monospace";
  ctx.fillText("MEMORIES, MADE STILL.", 30, output.height - 28);
  ctx.textAlign = "right";
  ctx.fillText("✦", frameWidth - 30, output.height - 28);

  const link = document.createElement("a");
  link.download = `stillmate-${mode}-strip.jpg`;
  link.href = output.toDataURL("image/jpeg", 0.94);
  link.click();
});

function loadExportImage(src) {
  return new Promise((resolve, reject) => {
    if (!src) {
      reject(new Error("A required photo is missing."));
      return;
    }
    const image = new Image();
    if (!src.startsWith("data:")) image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("A photo could not be loaded. Refresh the session and retry."));
    image.src = src;
  });
}

copyInviteButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(inviteLink.value);
    copyInviteButton.textContent = "Link copied";
  } catch (_) {
    inviteLink.select();
  }
});

makeFrames();
sessionLabel.textContent = mode === "classic"
  ? "CLASSIC BOOTH"
  : "TOGETHER, APART";
document.querySelectorAll(".mode-option").forEach(option => {
  const isActive = option.dataset.mode === mode;
  option.classList.toggle("active", isActive);
  option.setAttribute("aria-checked", String(isActive));
});
startSessionTimer();
if (mode === "collab" && sessionId && participantToken) {
  invitePanel.hidden = true;
  frames = Array.from({ length: frameCount }, (_, index) => ({
    index,
    state: "empty",
    dataUrl: null,
    reviewDataUrl: null,
    dataA: null,
    dataB: null,
    participantAPhoto: null,
    participantBPhoto: null,
    filter: "natural",
    error: null
  }));
  render();
  void loadCollaborativeSession().then(() => subscribeToCollaborativeSession());
} else {
  startCamera();
}
